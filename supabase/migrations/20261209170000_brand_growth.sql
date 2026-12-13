-- Brand growth: a content plan, Instagram benchmarks and weekly targets for
-- each of Cirqle's own brands (Cirqle Works, Cirqle Flyers, Memoura, ...).
--
-- The brand's own audience numbers already arrive every day through the Meta
-- sync (social_accounts, social_account_insights_daily, social_media_items).
-- These tables add what the sync has no place for:
--
--   brand_content_plan         what the brand will post, when, and how far it is
--   brand_benchmarks           Instagram shops the brand watches (and itself)
--   brand_benchmark_snapshots  one reading per shop per day, taken through
--                              Instagram Business Discovery: followers, posts,
--                              reels and average likes + comments
--   brand_growth_targets       the numbers to reach and by when
--
-- Read and written by server actions and the MCP server only (service role),
-- like client_setup. Safe to run twice.
-- Rollback: supabase/rollbacks/20261209170000_brand_growth_down.sql
begin;

create table if not exists public.brand_content_plan (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  post_date date not null,
  post_time time,
  content_type text not null default 'post'
    check (content_type in ('post', 'reel', 'story', 'carousel', 'video', 'other')),
  title text not null check (char_length(title) between 1 and 200),
  offer text check (offer is null or char_length(offer) <= 200),
  status text not null default 'to_make'
    check (status in ('to_make', 'ready', 'scheduled', 'posted', 'skipped')),
  notes text check (notes is null or char_length(notes) <= 2000),
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists brand_content_plan_brand_date_idx
  on public.brand_content_plan(brand_id, post_date, post_time) where deleted_at is null;

create table if not exists public.brand_benchmarks (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  ig_username text not null check (ig_username ~ '^[a-z0-9._]{1,30}$'),
  base text check (base is null or char_length(base) <= 60),
  is_self boolean not null default false,
  display_order integer not null default 0,
  last_error text check (last_error is null or char_length(last_error) <= 500),
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  archived_at timestamptz,
  unique (brand_id, ig_username)
);

create table if not exists public.brand_benchmark_snapshots (
  id uuid primary key default gen_random_uuid(),
  benchmark_id uuid not null references public.brand_benchmarks(id) on delete cascade,
  taken_on date not null,
  followers integer check (followers is null or followers >= 0),
  media_count integer check (media_count is null or media_count >= 0),
  posts_28d integer check (posts_28d is null or posts_28d >= 0),
  reels_28d integer check (reels_28d is null or reels_28d >= 0),
  avg_interactions numeric(12, 1) check (avg_interactions is null or avg_interactions >= 0),
  last_post_at timestamptz,
  created_at timestamptz not null default now(),
  unique (benchmark_id, taken_on)
);
create index if not exists brand_benchmark_snapshots_taken_idx
  on public.brand_benchmark_snapshots(benchmark_id, taken_on desc);

create table if not exists public.brand_growth_targets (
  brand_id uuid not null references public.brands(id) on delete cascade,
  metric text not null check (metric in ('followers', 'reel_views', 'interactions_28d', 'posts_28d')),
  target numeric(14, 1) not null check (target >= 0),
  due_on date,
  updated_at timestamptz not null default now(),
  primary key (brand_id, metric)
);

alter table public.brand_content_plan enable row level security;
alter table public.brand_benchmarks enable row level security;
alter table public.brand_benchmark_snapshots enable row level security;
alter table public.brand_growth_targets enable row level security;
revoke all on public.brand_content_plan, public.brand_benchmarks,
  public.brand_benchmark_snapshots, public.brand_growth_targets from anon, authenticated;
grant all on public.brand_content_plan, public.brand_benchmarks,
  public.brand_benchmark_snapshots, public.brand_growth_targets to service_role;

comment on table public.brand_content_plan is
  'What one of Cirqle''s own brands will post, and its progress. Server actions only. deleted_at is a soft delete.';
comment on table public.brand_benchmarks is
  'Instagram accounts a Cirqle brand compares itself with; is_self marks its own. Server actions only.';
comment on table public.brand_benchmark_snapshots is
  'One Business Discovery reading per watched account per day. Server actions only.';
comment on table public.brand_growth_targets is
  'A Cirqle brand''s growth targets for the Weekly check. Server actions only.';
commit;
