-- ───────────────────────────────────────────────────────────────────────────
-- Design previews: comments from the client, placed on the design.
--
-- On a preview link (/preview/<token>) the client can tap a spot on the design
-- and write what they would like changed there, or leave a comment about the
-- design as a whole. Staff see every comment on the client's page and mark it
-- done.
--
--   design_preview_comments   one row per comment, tied to the version that
--                             was on screen. `number` is what the pin on the
--                             design and the list both show (1, 2, 3 … within
--                             one version). The "where" columns are all null
--                             for a comment about the whole design.
--
-- Where a pin sits is kept twice over, because one design is laid out
-- differently on a phone and on a computer:
--   anchor, anchor_x, anchor_y   the element that was tapped (a path of tag
--                                names and positions, or an id) and the spot
--                                inside it, as fractions of its box. Follows
--                                the element wherever a screen size puts it.
--   pin_x, pin_y, frame_width    the spot on the page itself (x as a fraction
--                                of the page's width, y in pixels from its
--                                top) and how wide the screen was. Used when
--                                the element cannot be found again.
--
-- Everything in a row was typed or sent by someone holding the link, so all of
-- it is untrusted text: the limits below are the same ones the server checks
-- (lib/design-previews/comments.ts), and the app only ever shows it as text.
--
-- Like the other design_preview tables this one is read and written by server
-- code only (service role): RLS is on with no policy, and the browser roles
-- hold no grant.
--
-- Needs 031_design_previews.sql. Safe to run twice.
-- Rollback: 032_design_preview_comments_down.sql
-- ───────────────────────────────────────────────────────────────────────────
begin;

create table if not exists public.design_preview_comments (
  id uuid primary key default gen_random_uuid(),
  preview_id uuid not null references public.design_previews(id) on delete cascade,
  version integer not null check (version >= 1),
  number integer not null check (number >= 1),
  -- The name the client typed. Not an employee, not checked against anything.
  author_name text not null check (char_length(author_name) between 2 and 120),
  body text not null check (char_length(body) between 1 and 2000 and char_length(btrim(body)) >= 1),

  -- Which page of the design: a path inside the version, e.g. "about/index.html".
  page text check (page is null or char_length(page) between 1 and 512),
  frame_width integer check (frame_width is null or frame_width between 100 and 10000),
  pin_x real check (pin_x is null or (pin_x >= 0 and pin_x <= 1)),
  pin_y integer check (pin_y is null or (pin_y >= 0 and pin_y <= 1000000)),
  anchor text check (anchor is null or char_length(anchor) between 1 and 1200),
  anchor_x real check (anchor_x is null or (anchor_x >= 0 and anchor_x <= 1)),
  anchor_y real check (anchor_y is null or (anchor_y >= 0 and anchor_y <= 1)),
  -- A few words of the design from where the pin is, so staff can tell what it
  -- is about without opening the design.
  near_text text check (near_text is null or char_length(near_text) <= 120),

  resolved_at timestamptz,
  resolved_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),

  -- Also what stops two comments sent at once from taking the same number.
  constraint design_preview_comments_number_unique unique (preview_id, version, number),
  -- A pin is whole or absent: a page, a spot on it, and the width it was seen at.
  constraint design_preview_comments_pin_whole check (
    (page is null and frame_width is null and pin_x is null and pin_y is null
      and anchor is null and anchor_x is null and anchor_y is null and near_text is null)
    or (page is not null and frame_width is not null and pin_x is not null and pin_y is not null)
  ),
  constraint design_preview_comments_anchor_whole check (
    (anchor is null and anchor_x is null and anchor_y is null)
    or (anchor is not null and anchor_x is not null and anchor_y is not null)
  )
);
alter table public.design_preview_comments enable row level security;
revoke all on public.design_preview_comments from anon, authenticated;
grant all on public.design_preview_comments to service_role;
-- The rate limit counts a preview's recent comments.
create index if not exists design_preview_comments_recent_idx
  on public.design_preview_comments(preview_id, created_at desc);

comment on table public.design_preview_comments is
  'A comment a client left on one version of a design preview, with where on the design it was placed. Server code only. Every text column is untrusted input.';

commit;
