-- ============================================================================
-- Shop customers, and shop payments in the Cash Book
-- ============================================================================
-- Additive and idempotent. Safe to re-run.
--
-- 1. shop_customers: what the team saves about a Memoura buyer on top of their
--    orders (birthday, anniversary, a note), one row per brand and phone. The
--    customer list itself is worked out from shop_orders by phone number, so
--    no order needs to point at this table.
-- 2. cashbook_entries.shop_order_id: a receipt made by recording a payment on
--    an order points back at that order.
-- 3. Cash Book category "Shop Sales" (revenue) for those receipts.
--
-- Buyers' birthdays and phones are personal data: server-only, like
-- shop_orders (RLS on, no policy, no browser grants).
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.shop_customers (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id     UUID REFERENCES public.brands(id) ON DELETE CASCADE,
  -- Last 10 digits of the phone: how orders are matched to this row.
  phone_key    TEXT NOT NULL CHECK (phone_key ~ '^[0-9]{7,10}$'),
  name         TEXT,
  birthday     DATE,
  anniversary  DATE,
  notes        TEXT,
  created_by   UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One row per brand and phone. NULL brand is treated as one more brand.
CREATE UNIQUE INDEX IF NOT EXISTS shop_customers_brand_phone_key
  ON public.shop_customers (COALESCE(brand_id, '00000000-0000-0000-0000-000000000000'::uuid), phone_key);

DROP TRIGGER IF EXISTS update_shop_customers_modtime ON public.shop_customers;
CREATE TRIGGER update_shop_customers_modtime
  BEFORE UPDATE ON public.shop_customers FOR EACH ROW
  EXECUTE FUNCTION update_updated_at();

ALTER TABLE public.shop_customers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_customers FROM anon, authenticated;

COMMENT ON TABLE public.shop_customers IS 'Saved details about a shop buyer (birthday, anniversary, note), by brand + phone. Server-only: personal data.';

-- ── Cash Book link ──────────────────────────────────────────────────────────
ALTER TABLE public.cashbook_entries
  ADD COLUMN IF NOT EXISTS shop_order_id UUID REFERENCES public.shop_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS cashbook_entries_shop_order_idx
  ON public.cashbook_entries (shop_order_id) WHERE shop_order_id IS NOT NULL;
COMMENT ON COLUMN public.cashbook_entries.shop_order_id IS
  'The shop order (Memoura) this receipt was recorded on, from the Orders screen.';

-- ── Cash Book category, only when missing ──────────────────────────────────
INSERT INTO public.cashbook_categories (name, type, category_group, statement_section, account_code, default_scope, is_active, display_order)
SELECT 'Shop Sales', 'inflow', 'Revenue', 'revenue', 'revenue.shop_sales', 'company', TRUE, 4
 WHERE NOT EXISTS (SELECT 1 FROM public.cashbook_categories WHERE lower(name) = 'shop sales');

NOTIFY pgrst, 'reload schema';

COMMIT;
