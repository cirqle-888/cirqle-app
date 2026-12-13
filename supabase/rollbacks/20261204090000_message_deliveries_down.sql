-- Undo 20261204090000_message_deliveries.sql.
-- Delivered ticks fall back to sent; messages are not touched.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'message_deliveries') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.message_deliveries;
  END IF;
END
$$;
DROP TABLE IF EXISTS public.message_deliveries;
COMMIT;
