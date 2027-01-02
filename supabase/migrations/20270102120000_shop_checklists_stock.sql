-- ============================================================================
-- Memoura: a checklist on every order, stock, and the website's hamper choices
-- ============================================================================
-- Additive and idempotent. Safe to re-run: seeds never overwrite an edit.
--
-- shop_order_tasks     the steps of one order, ticked by the team. A step can
--                      carry texts (the 30 notes of "30 notes for 30 days").
-- shop_stock           boxes, ribbons, packing and gift items. `uses` says what
--                      takes it: {"box:lilac": 1}, {"utasbih": 1, "ptasbih": 1}.
-- shop_stock_moves     every change to a count, with who and why. Never edited.
-- shop_hamper_options  what differs from the website's own hamper list.
-- shop_chat_channels   which chat channel is for hampers, polaroids, gifts and
--                      services. Each order has one thread in one of them.
--
-- Counts change only through the three functions below, which lock the row, so
-- two people at once cannot lose a change and an order is taken only once.
--
-- Server-only, like the other shop tables: RLS on, no browser grants.
-- ============================================================================

BEGIN;

ALTER TABLE public.shop_orders ADD COLUMN IF NOT EXISTS stock_taken_at TIMESTAMPTZ;
-- The message that starts the order's chat thread. Gone with the message.
ALTER TABLE public.shop_orders ADD COLUMN IF NOT EXISTS chat_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS public.shop_order_tasks (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    UUID NOT NULL REFERENCES public.shop_orders(id) ON DELETE CASCADE,
  section     TEXT NOT NULL,
  title       TEXT NOT NULL,
  lines       JSONB CHECK (lines IS NULL OR jsonb_typeof(lines) = 'array'),
  done        BOOLEAN NOT NULL DEFAULT FALSE,
  done_at     TIMESTAMPTZ,
  done_by     UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS shop_order_tasks_order_idx ON public.shop_order_tasks (order_id, sort);

CREATE TABLE IF NOT EXISTS public.shop_stock (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop        TEXT NOT NULL DEFAULT 'memoura',
  name        TEXT NOT NULL,
  grp         TEXT NOT NULL DEFAULT 'Packing',
  unit        TEXT NOT NULL DEFAULT 'pieces',
  on_hand     NUMERIC(12,2) NOT NULL DEFAULT 0,
  counted_at  TIMESTAMPTZ,                          -- empty = never counted; on_hand means nothing yet
  low_at      NUMERIC(12,2) NOT NULL DEFAULT 0,
  uses        JSONB NOT NULL DEFAULT '{}'::jsonb,
  note        TEXT,
  sort        INTEGER NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.shop_stock_moves (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_id    UUID NOT NULL REFERENCES public.shop_stock(id) ON DELETE CASCADE,
  order_id    UUID REFERENCES public.shop_orders(id) ON DELETE SET NULL,
  change      NUMERIC(12,2) NOT NULL,
  balance     NUMERIC(12,2) NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('bought','used','count','order','returned')),
  note        TEXT,
  created_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS shop_stock_moves_stock_idx ON public.shop_stock_moves (stock_id, created_at DESC);
CREATE INDEX IF NOT EXISTS shop_stock_moves_order_idx ON public.shop_stock_moves (order_id) WHERE order_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.shop_hamper_options (
  shop        TEXT NOT NULL DEFAULT 'memoura',
  kind        TEXT NOT NULL CHECK (kind IN ('box','ribbon','theme','item','plan','occasion')),
  kit         TEXT NOT NULL DEFAULT '',
  ref         TEXT NOT NULL CHECK (ref ~ '^[a-z0-9]{1,30}$'),
  mode        TEXT NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto','on','off')),
  name        TEXT,
  hex         TEXT,
  box         TEXT,
  ribbon      TEXT,
  prices      JSONB,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (shop, kind, kit, ref)
);

CREATE TABLE IF NOT EXISTS public.shop_chat_channels (
  shop             TEXT NOT NULL DEFAULT 'memoura',
  kind             TEXT NOT NULL CHECK (kind IN ('hampers','polaroids','gifts','services')),
  conversation_id  UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  PRIMARY KEY (shop, kind)
);

DROP TRIGGER IF EXISTS update_shop_order_tasks_modtime ON public.shop_order_tasks;
CREATE TRIGGER update_shop_order_tasks_modtime BEFORE UPDATE ON public.shop_order_tasks FOR EACH ROW EXECUTE FUNCTION update_updated_at();
DROP TRIGGER IF EXISTS update_shop_stock_modtime ON public.shop_stock;
CREATE TRIGGER update_shop_stock_modtime BEFORE UPDATE ON public.shop_stock FOR EACH ROW EXECUTE FUNCTION update_updated_at();
DROP TRIGGER IF EXISTS update_shop_hamper_options_modtime ON public.shop_hamper_options;
CREATE TRIGGER update_shop_hamper_options_modtime BEFORE UPDATE ON public.shop_hamper_options FOR EACH ROW EXECUTE FUNCTION update_updated_at();

ALTER TABLE public.shop_order_tasks    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_stock          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_stock_moves    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_hamper_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_chat_channels  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shop_order_tasks, public.shop_stock, public.shop_stock_moves, public.shop_hamper_options, public.shop_chat_channels FROM anon, authenticated;

-- ── Changing a count ─────────────────────────────────────────────────────────
-- 'bought' adds, 'used' takes away, 'count' sets the number that was counted.
CREATE OR REPLACE FUNCTION public.shop_stock_change(p_stock UUID, p_amount NUMERIC, p_reason TEXT, p_note TEXT, p_by UUID)
RETURNS NUMERIC LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v_old NUMERIC; v_new NUMERIC;
BEGIN
  SELECT on_hand INTO v_old FROM shop_stock WHERE id = p_stock AND deleted_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This stock item no longer exists.'; END IF;
  IF p_amount IS NULL OR p_amount < 0 OR (p_amount = 0 AND p_reason <> 'count') THEN RAISE EXCEPTION 'Enter a number above zero.'; END IF;
  v_new := CASE p_reason WHEN 'bought' THEN v_old + p_amount WHEN 'used' THEN v_old - p_amount WHEN 'count' THEN p_amount END;
  IF v_new IS NULL THEN RAISE EXCEPTION 'Unknown reason.'; END IF;
  UPDATE shop_stock SET on_hand = v_new, counted_at = CASE WHEN p_reason = 'used' THEN counted_at ELSE NOW() END WHERE id = p_stock;
  INSERT INTO shop_stock_moves (stock_id, change, balance, reason, note, created_by) VALUES (p_stock, v_new - v_old, v_new, p_reason, p_note, p_by);
  RETURN v_new;
END $$;

-- Take an order's materials out once. p_lines: [{"stock_id": "...", "qty": 2}].
-- Returns false when it was already taken. Items nobody has counted are skipped.
CREATE OR REPLACE FUNCTION public.shop_order_take_stock(p_order UUID, p_lines JSONB, p_by UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE l RECORD; v_new NUMERIC;
BEGIN
  PERFORM 1 FROM shop_orders WHERE id = p_order AND deleted_at IS NULL AND stock_taken_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  FOR l IN SELECT (x->>'stock_id')::uuid AS stock_id, SUM((x->>'qty')::numeric) AS qty FROM jsonb_array_elements(p_lines) x GROUP BY 1 ORDER BY 1 LOOP
    CONTINUE WHEN l.qty <= 0;
    UPDATE shop_stock SET on_hand = on_hand - l.qty WHERE id = l.stock_id AND deleted_at IS NULL AND counted_at IS NOT NULL RETURNING on_hand INTO v_new;
    IF FOUND THEN
      INSERT INTO shop_stock_moves (stock_id, order_id, change, balance, reason, created_by) VALUES (l.stock_id, p_order, -l.qty, v_new, 'order', p_by);
    END IF;
  END LOOP;
  UPDATE shop_orders SET stock_taken_at = NOW() WHERE id = p_order;
  RETURN TRUE;
END $$;

-- Put back exactly what the order took.
CREATE OR REPLACE FUNCTION public.shop_order_return_stock(p_order UUID, p_by UUID)
RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE l RECORD; v_new NUMERIC;
BEGIN
  PERFORM 1 FROM shop_orders WHERE id = p_order AND stock_taken_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN FALSE; END IF;
  FOR l IN SELECT stock_id, -SUM(change) AS qty FROM shop_stock_moves WHERE order_id = p_order GROUP BY 1 HAVING SUM(change) < 0 ORDER BY 1 LOOP
    UPDATE shop_stock SET on_hand = on_hand + l.qty WHERE id = l.stock_id RETURNING on_hand INTO v_new;
    INSERT INTO shop_stock_moves (stock_id, order_id, change, balance, reason, created_by) VALUES (l.stock_id, p_order, l.qty, v_new, 'returned', p_by);
  END LOOP;
  UPDATE shop_orders SET stock_taken_at = NULL WHERE id = p_order;
  RETURN TRUE;
END $$;

REVOKE ALL ON FUNCTION public.shop_stock_change(UUID, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_order_take_stock(UUID, JSONB, UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shop_order_return_stock(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shop_stock_change(UUID, NUMERIC, TEXT, TEXT, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_order_take_stock(UUID, JSONB, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.shop_order_return_stock(UUID, UUID) TO service_role;

-- ── Starting list: names only. Nobody has counted anything yet. ──────────────
INSERT INTO public.shop_stock (name, grp, unit, uses, sort)
SELECT v.name, v.grp, v.unit, v.uses::jsonb, v.sort FROM (VALUES
  ('Lilac hamper box',      'Boxes',      'boxes',  '{"box:lilac":1}', 10),
  ('White ribbon',          'Ribbons',    'metres', '{"ribbon:white":2}', 20),
  ('Tissue paper',          'Packing',    'sheets', '{"hamper":2}', 30),
  ('Mint seal sticker',     'Packing',    'pieces', '{"hamper":1}', 40),
  ('Thank-you card',        'Packing',    'pieces', '{"order":1}', 50),
  ('Courier box',           'Packing',    'pieces', '{"order":1}', 60),
  ('Gift wrap sheet',       'Packing',    'sheets', '{"wrap":1}', 70),
  ('Photo paper, A4',       'Printing',   'sheets', '{}', 80),
  ('A4 frame',              'Printing',   'pieces', '{"collage":1}', 90),
  ('A5 frame',              'Printing',   'pieces', '{"song":1}', 100),
  ('Glass jar with lid',    'Gift items', 'pieces', '{"jars":1}', 110),
  ('Tasbih',                'Gift items', 'pieces', '{"utasbih":1,"ptasbih":1}', 120),
  ('Dhikr counter',         'Gift items', 'pieces', '{"ucounter":1,"pcounter":1}', 130)
) AS v(name, grp, unit, uses, sort)
WHERE NOT EXISTS (SELECT 1 FROM public.shop_stock WHERE shop = 'memoura');

COMMENT ON TABLE public.shop_order_tasks    IS 'Checklist steps of a shop order. Server-only.';
COMMENT ON TABLE public.shop_stock          IS 'Memoura stock. Change counts only through shop_stock_change and the shop_order_*_stock functions.';
COMMENT ON TABLE public.shop_stock_moves    IS 'Every change to a stock count, with who and why. Append-only.';
COMMENT ON TABLE public.shop_hamper_options IS 'What differs from the website''s own hamper list: on/off, prices, added colours. Sent out as on/off by /api/shop/memoura.';

NOTIFY pgrst, 'reload schema';

COMMIT;
