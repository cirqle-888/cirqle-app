-- Client setup: everything gathered once, when a client signs.
--
-- Two tables, both read and written by server actions only (service role):
--
--   client_setup   one row per client. `profile` holds what the clients table
--                  and the Client Card have no place for: the people to talk
--                  to, the agreement's dates and scope, competitors and
--                  benchmarks as a list, who holds which access.
--   client_assets  the client's files and links: logo originals, brand guide,
--                  photos, past designs, the signed agreement. A row is either
--                  an upload (storage_path, in the private `client-assets`
--                  bucket), a link (a Drive file or folder, any address), or a
--                  post taken from the client's connected Meta page.
--
-- Safe to run twice.
begin;

create table if not exists public.client_setup (
  client_id uuid primary key references public.clients(id) on delete cascade,
  profile jsonb not null default '{}'::jsonb,
  updated_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.client_setup enable row level security;
revoke all on public.client_setup from anon, authenticated;
grant all on public.client_setup to service_role;

create table if not exists public.client_assets (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  kind text not null check (kind in ('logo', 'brand', 'photo', 'reference', 'document', 'agreement')),
  title text not null check (char_length(title) between 1 and 200),
  source text not null check (source in ('upload', 'link', 'meta')),
  url text check (url is null or url ~* '^https?://'),
  storage_path text,
  thumb_url text,
  mime_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  note text check (note is null or char_length(note) <= 500),
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  -- An upload has a stored file and nothing else does; anything else has an address.
  constraint client_assets_file_or_link check (
    (source = 'upload' and storage_path is not null)
    or (source <> 'upload' and storage_path is null and url is not null)
  )
);
alter table public.client_assets enable row level security;
revoke all on public.client_assets from anon, authenticated;
grant all on public.client_assets to service_role;
create index if not exists client_assets_client_idx
  on public.client_assets(client_id, created_at desc) where deleted_at is null;

comment on table public.client_setup is
  'Client onboarding details with no column of their own. Server actions only.';
comment on table public.client_assets is
  'A client''s files and links. Uploads live in the private client-assets bucket. deleted_at is a soft delete.';
commit;
