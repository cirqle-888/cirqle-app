-- ============================================================================
-- Delivered receipts for chat.
--
-- A row means `employee_id`'s app (any device: the web app, the phone app,
-- or a push notification that reached the phone) has received `message_id`.
-- Seen is still message_reads; a read also counts as delivered, so the app
-- treats "delivered" as deliveries ∪ reads.
--
-- Written only by the service role (chat actions and the push service
-- worker's route). Members may read their conversations' rows, like
-- message_reads, so the sender's ticks update live over realtime.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.message_deliveries (
  message_id       uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  employee_id      uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  conversation_id  uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  delivered_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, employee_id)
);

CREATE INDEX IF NOT EXISTS idx_message_deliveries_message ON public.message_deliveries (message_id);
CREATE INDEX IF NOT EXISTS idx_message_deliveries_conv ON public.message_deliveries (conversation_id, delivered_at DESC);

ALTER TABLE public.message_deliveries ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_deliveries_select ON public.message_deliveries;
CREATE POLICY message_deliveries_select ON public.message_deliveries
  FOR SELECT TO authenticated
  USING (public.is_conversation_member(conversation_id));

REVOKE ALL ON public.message_deliveries FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.message_deliveries FROM authenticated;
GRANT SELECT ON public.message_deliveries TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'message_deliveries'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.message_deliveries;
  END IF;
END $$;
