-- ============================================================================
-- Visibility rules — one page to decide what shows in each brand / department
-- ============================================================================
-- Additive and idempotent. Safe to re-run. Changes no existing row.
-- Undo: rollbacks/20261225100000_visibility_rules_down.sql
--
-- Cirqle is one platform with several brands (Cirqle Works, Cirqle Flyers,
-- Memoura …) and departments. Today a brand's clients and services are worked
-- out automatically (from what a client buys), and business partners are not
-- narrowed at all, so every partner shows in every brand. Memoura only has
-- customers: it should not see Cirqle's partners or agency clients.
--
-- Units → Visibility edits these two tables:
--
--   visibility_rules           one cell of the table: this client / partner /
--                              service is SHOWN in (or HIDDEN from) this brand
--                              or department, whatever the automatic rule says
--   visibility_place_settings  per brand / department and kind of item:
--                              "only ticked" — drop the automatic ones and
--                              show only what is ticked there
--
-- No row anywhere = exactly today's behaviour. A rule is a VIEW, never a
-- permission: it can only narrow what a person's role already lets them see
-- (and adds a ticked item only from what they may already see).
--
-- Server-only: RLS on, no browser grants. The app reads and writes with the
-- service role behind an Admin check.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.visibility_rules (
  item_type   TEXT NOT NULL CHECK (item_type IN ('client', 'partner', 'service')),
  item_id     UUID NOT NULL,
  place_type  TEXT NOT NULL CHECK (place_type IN ('brand', 'department')),
  place_id    UUID NOT NULL,
  mode        TEXT NOT NULL CHECK (mode IN ('show', 'hide')),
  updated_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (item_type, item_id, place_type, place_id)
);
CREATE INDEX IF NOT EXISTS visibility_rules_place_idx
  ON public.visibility_rules (place_type, place_id, item_type);

CREATE TABLE IF NOT EXISTS public.visibility_place_settings (
  place_type   TEXT NOT NULL CHECK (place_type IN ('brand', 'department')),
  place_id     UUID NOT NULL,
  item_type    TEXT NOT NULL CHECK (item_type IN ('client', 'partner', 'service')),
  only_ticked  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by   UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (place_type, place_id, item_type)
);

ALTER TABLE public.visibility_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visibility_place_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.visibility_rules FROM anon, authenticated;
REVOKE ALL ON public.visibility_place_settings FROM anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
