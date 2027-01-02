-- Reverses 20270102120000_shop_checklists_stock. DROPS every checklist and stock count: back up first.
BEGIN;
DROP FUNCTION IF EXISTS public.shop_order_return_stock(UUID, UUID);
DROP FUNCTION IF EXISTS public.shop_order_take_stock(UUID, JSONB, UUID);
DROP FUNCTION IF EXISTS public.shop_stock_change(UUID, NUMERIC, TEXT, TEXT, UUID);
DROP TABLE IF EXISTS public.shop_chat_channels;
DROP TABLE IF EXISTS public.shop_hamper_options;
DROP TABLE IF EXISTS public.shop_stock_moves;
DROP TABLE IF EXISTS public.shop_stock;
DROP TABLE IF EXISTS public.shop_order_tasks;
ALTER TABLE public.shop_orders DROP COLUMN IF EXISTS stock_taken_at, DROP COLUMN IF EXISTS chat_message_id;
NOTIFY pgrst, 'reload schema';
COMMIT;
