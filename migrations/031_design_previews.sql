-- ───────────────────────────────────────────────────────────────────────────
-- Design previews: a finished website / app design, shown to the client.
--
-- Staff upload a zip of static files on the client page. The client opens a
-- no-login link (/preview/<token>), clicks through the real HTML inside a
-- device frame, and approves it or asks for changes.
--
--   design_previews           one row per design. Holds the link (only the
--                             SHA-256 of its token, like ad_report_shares),
--                             the review status and which version is live.
--   design_preview_versions   one row per upload. The files of version n live
--                             in the private `design-previews` bucket under
--                             storage_prefix ("<preview id>/v<n>").
--   design_preview_feedback   one row per decision the client records, tied
--                             to the version that was on their screen.
--
-- All three are read and written by server code only (service role): the
-- dashboard through server actions, the client through the token-checked
-- /preview routes. Same rule as client_setup / client_assets, so RLS is on
-- with no policy and the browser roles hold no grant.
--
-- The bucket is PRIVATE. Its files are untrusted HTML and JavaScript, and are
-- only ever served by /preview/<token>/site/…, which sandboxes every response.
--
-- Safe to run twice. Rollback: 031_design_previews_down.sql
-- ───────────────────────────────────────────────────────────────────────────
begin;

create table if not exists public.design_previews (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  kind text not null default 'website' check (kind in ('website', 'app')),
  default_device text not null default 'desktop' check (default_device in ('desktop', 'tablet', 'mobile')),
  -- SHA-256 (hex) of the link's token. The token itself is never stored.
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  status text not null default 'draft' check (status in ('draft', 'shared', 'approved', 'changes_requested')),
  -- 0 until the first upload has finished; then the version the link shows.
  current_version integer not null default 0 check (current_version >= 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.design_previews enable row level security;
revoke all on public.design_previews from anon, authenticated;
grant all on public.design_previews to service_role;
create index if not exists design_previews_client_idx
  on public.design_previews(client_id, created_at desc);

create table if not exists public.design_preview_versions (
  id uuid primary key default gen_random_uuid(),
  preview_id uuid not null references public.design_previews(id) on delete cascade,
  version integer not null check (version >= 1),
  storage_prefix text not null,
  -- Both stay 0 while an upload is still being unpacked; such a row is never served.
  file_count integer not null default 0 check (file_count >= 0),
  total_bytes bigint not null default 0 check (total_bytes >= 0),
  uploaded_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Also what stops two uploads at once from taking the same number.
  constraint design_preview_versions_unique unique (preview_id, version)
);
alter table public.design_preview_versions enable row level security;
revoke all on public.design_preview_versions from anon, authenticated;
grant all on public.design_preview_versions to service_role;

create table if not exists public.design_preview_feedback (
  id uuid primary key default gen_random_uuid(),
  preview_id uuid not null references public.design_previews(id) on delete cascade,
  version integer not null check (version >= 1),
  decision text not null check (decision in ('approved', 'changes_requested')),
  -- The name the client typed. Not an employee, not checked against anything.
  client_name text not null check (char_length(client_name) between 1 and 120),
  note text check (note is null or char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  -- "Changes" with no reason sends the designer back to guess.
  constraint design_preview_feedback_changes_need_note check (
    decision <> 'changes_requested' or (note is not null and char_length(btrim(note)) >= 3)
  )
);
alter table public.design_preview_feedback enable row level security;
revoke all on public.design_preview_feedback from anon, authenticated;
grant all on public.design_preview_feedback to service_role;
create index if not exists design_preview_feedback_preview_idx
  on public.design_preview_feedback(preview_id, created_at desc);

comment on table public.design_previews is
  'A website/app design shown to a client through a no-login link. Server code only. token_hash is the SHA-256 of the link token.';
comment on table public.design_preview_versions is
  'One upload of a design preview. Files are in the private design-previews bucket under storage_prefix.';
comment on table public.design_preview_feedback is
  'What the client decided about one version of a design preview, and the name they gave.';

-- Private bucket, and kept private if it already exists: the files are
-- untrusted and must never be reachable by a public storage address.
insert into storage.buckets (id, name, public)
values ('design-previews', 'design-previews', false)
on conflict (id) do update set public = false;

commit;
