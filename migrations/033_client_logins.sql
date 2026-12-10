-- 033: client logins — the accounts Cirqle manages for a client.
--
-- Passwords and secret notes are stored ENCRYPTED (AES-256-GCM, key in the
-- CLIENT_VAULT_KEY environment variable, never in the database). A leaked
-- database or backup therefore holds no readable password.
--
-- Server code only: row level security is on with NO policy, and the browser
-- roles are revoked, so neither the anon nor the signed-in key can read or
-- write these tables. The app reaches them with the service role, after its
-- own permission and department checks (clients/[id]/logins/actions.ts).
--
-- client_login_events is append-only: a trigger refuses UPDATE and DELETE,
-- for every role, so the record of who revealed a password cannot be edited.
--
-- Three new permissions, granted to NO role here. The owner assigns them in
-- Settings → Designations. Admins always pass.
--
-- Safe to run twice. Undo: 033_client_logins_down.sql.

begin;

create table if not exists public.client_logins (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  platform text not null check (platform in (
    'instagram', 'facebook', 'meta_business', 'google_account', 'google_business', 'youtube', 'tiktok',
    'linkedin', 'x', 'snapchat', 'whatsapp_business', 'website_admin', 'hosting', 'domain', 'email',
    'github', 'vercel', 'other'
  )),
  label text check (label is null or char_length(label) <= 120),
  login_url text check (login_url is null or login_url ~* '^https?://'),
  -- Plain: a username is not a secret, and staff need to see and copy it.
  username text not null check (char_length(username) between 1 and 200),
  -- vault:v1:<keyId>:<iv>:<ciphertext>:<tag> — never plain text.
  password_enc text check (password_enc is null or password_enc like 'vault:v1:%'),
  -- Where the code comes from ("owner's phone"). Never the codes themselves.
  twofa_note text check (twofa_note is null or char_length(twofa_note) <= 200),
  notes_enc text check (notes_enc is null or notes_enc like 'vault:v1:%'),
  owned_by text not null default 'client' check (owned_by in ('client', 'cirqle')),
  password_updated_at timestamptz,
  created_by uuid references public.employees(id) on delete set null,
  updated_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Soft delete. Restorable for 30 days, then removed for good by the app.
  deleted_at timestamptz
);
alter table public.client_logins enable row level security;
revoke all on public.client_logins from anon, authenticated;
grant all on public.client_logins to service_role;
create index if not exists client_logins_client_idx
  on public.client_logins(client_id) where deleted_at is null;

create table if not exists public.client_login_events (
  id uuid primary key default gen_random_uuid(),
  login_id uuid references public.client_logins(id) on delete set null,
  client_id uuid references public.clients(id) on delete set null,
  action text not null check (action in (
    'created', 'updated', 'password_revealed', 'password_copied', 'notes_revealed', 'deleted', 'restored'
  )),
  actor_id uuid references public.employees(id) on delete set null,
  at timestamptz not null default now()
);
alter table public.client_login_events enable row level security;
revoke all on public.client_login_events from anon, authenticated;
grant all on public.client_login_events to service_role;
create index if not exists client_login_events_client_idx
  on public.client_login_events(client_id, at desc);
create index if not exists client_login_events_actor_idx
  on public.client_login_events(actor_id, at desc);

-- Append-only. The service role bypasses row level security, so this has to be
-- a trigger. The foreign keys above still set login_id / client_id / actor_id
-- to null when the row they point at is removed: that is the one change let
-- through, and it can only ever blank a reference, never rewrite the record.
create or replace function public.client_login_events_append_only()
returns trigger language plpgsql as $$
begin
  if tg_op = 'UPDATE'
     and new.id = old.id and new.action = old.action and new.at = old.at
     and (new.login_id is null or new.login_id is not distinct from old.login_id)
     and (new.client_id is null or new.client_id is not distinct from old.client_id)
     and (new.actor_id is null or new.actor_id is not distinct from old.actor_id)
     and pg_trigger_depth() > 1 then
    return new;
  end if;
  raise exception 'client_login_events is append-only (attempted %)', tg_op;
end $$;
drop trigger if exists client_login_events_no_mutate on public.client_login_events;
create trigger client_login_events_no_mutate
  before update or delete on public.client_login_events
  for each row execute function public.client_login_events_append_only();

comment on table public.client_logins is
  'Accounts Cirqle manages for a client. password_enc and notes_enc are AES-256-GCM ciphertext; the key is not in the database. Server code only.';
comment on table public.client_login_events is
  'Append-only record of who created, changed, revealed or copied a client login. Server code only.';

insert into public.permissions (module, action, key, label, description, display_order) values
  ('clients', 'logins_view', 'clients.logins_view', 'See client logins',
   'See the Logins card on a client: platforms and usernames, and copy a username. Not passwords.', 60),
  ('clients', 'logins_manage', 'clients.logins_manage', 'Add and edit client logins',
   'Add, edit and delete client logins. Can type a new password, cannot read a saved one.', 61),
  ('clients', 'logins_reveal', 'clients.logins_reveal', 'Reveal client passwords',
   'Reveal and copy saved passwords and secret notes. Every reveal is recorded.', 62)
on conflict (key) do nothing;

commit;
