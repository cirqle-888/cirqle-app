-- ============================================================================
-- Cash book bills — one expense entry, many line items, photos, and a brand
-- ============================================================================
-- Additive and idempotent. Safe to re-run. Nothing existing is changed.
--
-- A shop bill (say a Memoura materials bill) is ONE cash-book entry. Its items,
-- bill photos and the order it was bought for hang off that entry, so the
-- entry's amount stays the single number every report already reads:
--
--   amount paid = sum of line items − discount
--
-- Brands already exist (20261122100000). NULL brand_id still means the default
-- brand, Cirqle Works, so every existing entry is Cirqle Works with no backfill.
--
-- Rollback: supabase/rollbacks/20261211120000_cashbook_bills_down.sql
-- ============================================================================

BEGIN;

-- ── Brands: a short code for reports and exports ("CW", "MEM") ─────────────
ALTER TABLE public.brands ADD COLUMN IF NOT EXISTS short_code TEXT;
COMMENT ON COLUMN public.brands.short_code IS 'Short label for reports and exports, e.g. CW, MEM.';

-- Both brands are already seeded on a database that ran 20261122100000; this
-- only fills a gap. Cirqle Works becomes the default only when no brand is.
INSERT INTO public.brands (name, slug, color, is_default, display_order)
SELECT 'Cirqle Works', 'cirqle-works', '#1a2744',
       NOT EXISTS (SELECT 1 FROM public.brands WHERE is_default), 0
 WHERE NOT EXISTS (SELECT 1 FROM public.brands WHERE slug = 'cirqle-works' OR lower(name) = 'cirqle works');
INSERT INTO public.brands (name, slug, color, is_default, display_order)
SELECT 'Memoura', 'memoura', '#6b1f4a', FALSE, 2
 WHERE NOT EXISTS (SELECT 1 FROM public.brands WHERE slug = 'memoura' OR lower(name) = 'memoura');

UPDATE public.brands SET short_code = 'CW'  WHERE slug = 'cirqle-works'  AND short_code IS NULL;
UPDATE public.brands SET short_code = 'CF'  WHERE slug = 'cirqle-flyers' AND short_code IS NULL;
UPDATE public.brands SET short_code = 'MEM' WHERE slug = 'memoura'       AND short_code IS NULL;

-- ── Bill fields on the entry ───────────────────────────────────────────────
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS vendor      TEXT;
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS bill_amount NUMERIC(14,2);
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS discount    NUMERIC(14,2);
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS paid_via    TEXT;
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS bill_notes  TEXT;
ALTER TABLE public.cashbook_entries ADD COLUMN IF NOT EXISTS task_id     UUID REFERENCES public.tasks(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.cashbook_entries.vendor      IS 'Shop / vendor the bill is from.';
COMMENT ON COLUMN public.cashbook_entries.bill_amount IS 'Bill total before discount (sum of line items), in the entry currency.';
COMMENT ON COLUMN public.cashbook_entries.discount    IS 'Discount on the bill. amount = bill_amount − discount.';
COMMENT ON COLUMN public.cashbook_entries.paid_via    IS 'How it was paid: cash, upi, card, bank, other.';
COMMENT ON COLUMN public.cashbook_entries.task_id     IS 'The project / order this expense was for (optional).';

CREATE INDEX IF NOT EXISTS cashbook_entries_task_idx ON public.cashbook_entries (task_id) WHERE task_id IS NOT NULL;

-- ── Line items ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cashbook_entry_items (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cashbook_entry_id UUID NOT NULL REFERENCES public.cashbook_entries(id) ON DELETE CASCADE,
  position          INTEGER NOT NULL DEFAULT 0,
  name              TEXT NOT NULL,
  qty               NUMERIC(12,3) NOT NULL DEFAULT 1,
  rate              NUMERIC(14,2) NOT NULL DEFAULT 0,
  amount            NUMERIC(14,2) NOT NULL DEFAULT 0,
  category          TEXT,                              -- Materials, Equipment, Printing, …
  -- Reusable equipment (a cutter, a printer): bought once, used for many
  -- orders, so it is left out of the per-order cost.
  is_reusable       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cashbook_entry_items_entry_idx ON public.cashbook_entry_items (cashbook_entry_id, position);

-- ── Bill photos ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cashbook_entry_attachments (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cashbook_entry_id UUID NOT NULL REFERENCES public.cashbook_entries(id) ON DELETE CASCADE,
  storage_key       TEXT NOT NULL,                     -- object key in the R2 bucket
  file_name         TEXT NOT NULL,
  mime_type         TEXT,
  size_bytes        BIGINT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS cashbook_entry_attachments_entry_idx ON public.cashbook_entry_attachments (cashbook_entry_id);

-- Money detail: read and written through the server (service role) only, the
-- same server actions that check cashbook permissions. No browser access.
ALTER TABLE public.cashbook_entry_items       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cashbook_entry_attachments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cashbook_entry_items       FROM anon, authenticated;
REVOKE ALL ON public.cashbook_entry_attachments FROM anon, authenticated;

COMMIT;
