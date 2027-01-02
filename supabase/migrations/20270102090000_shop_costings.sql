-- ============================================================================
-- Shop costings — what each Memoura hamper costs to make, its plans and prices
-- ============================================================================
-- Additive and idempotent. Safe to re-run.
--
-- One row per hamper. The plans (Small, Classic, ...) and the cost items are
-- JSON on that row, because they are always read and saved together: an item's
-- quantity only means something next to the plans it is counted for.
--
-- plans: [{ key, name, price, status: confirmed|proposed, labour,
--           delivery: extra|free, courier }]
-- items: [{ name, now, target, estimate, qty: { <plan key>: number } }]
-- addons: [{ name, cost, price, status, estimate }]  optional things a customer
--         can add to any plan, each with its own extra price
--
-- Internal figures (cost and margin). Server-only: RLS on, no browser grants,
-- and NOT part of the public /api/shop/memoura answer. The app reads and
-- writes behind orders.manage.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.shop_costings (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop        TEXT NOT NULL DEFAULT 'memoura',
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,
  note        TEXT,
  waste_pct   NUMERIC(5,2) NOT NULL DEFAULT 5,
  plans       JSONB NOT NULL DEFAULT '[]'::jsonb,
  items       JSONB NOT NULL DEFAULT '[]'::jsonb,
  addons      JSONB NOT NULL DEFAULT '[]'::jsonb,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS shop_costings_slug_key ON public.shop_costings (shop, slug);

DROP TRIGGER IF EXISTS update_shop_costings_modtime ON public.shop_costings;
CREATE TRIGGER update_shop_costings_modtime BEFORE UPDATE ON public.shop_costings
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE public.shop_costings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_costings FROM anon, authenticated;

COMMENT ON TABLE public.shop_costings IS 'Cost items, plans and prices of each Memoura hamper. Internal: server-only, behind orders.manage.';

-- No figures here on purpose: what things cost is not for the code repository.
-- The hampers are added on the page, or by the private copy of this file.

NOTIFY pgrst, 'reload schema';

COMMIT;
