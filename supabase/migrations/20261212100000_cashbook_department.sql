-- ============================================================================
-- Cash book — a department on each entry
-- ============================================================================
-- Additive and idempotent. Safe to re-run. Nothing existing is changed.
--
-- From 1 December 2026 the books are split by brand and by department, all
-- adding up to the parent company (Cirqle). Entries before that date stay the
-- parent company's and are not divided — that rule lives in the app
-- (BOOKS_SPLIT_FROM), not in the data, so nothing is rewritten here.
--
-- A department is a service category, the same one tasks, invoice lines and
-- the Department P&L use. It sits under a brand (service_categories.brand_id;
-- NULL = the default brand), so an entry with a department needs no brand of
-- its own. NULL department = shared / not one department's.
--
-- Rollback: supabase/rollbacks/20261212100000_cashbook_department_down.sql
-- ============================================================================

BEGIN;

ALTER TABLE public.cashbook_entries
  ADD COLUMN IF NOT EXISTS department_id UUID REFERENCES public.service_categories(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS cashbook_entries_department_idx
  ON public.cashbook_entries (department_id) WHERE department_id IS NOT NULL;

COMMENT ON COLUMN public.cashbook_entries.department_id IS
  'The department (service category) this entry belongs to. NULL = shared / none.';

COMMIT;
