-- ============================================================================
-- Chat reminders.
--
-- Anyone in a chat can set a reminder for the whole room: "Post the Diwali
-- reel on Memoura's page", for now or for a time. At that time it is posted
-- in the chat as a reminder message and every member's devices ring.
--
-- Delivered by lib/chat/reminders.ts: whenever anyone's chat list refreshes,
-- and every minute by /api/cron/tick if pg_cron is set up
-- (supabase/optional/pg_cron_minute_tick.sql).
--
-- Read and written only through the service role; the browser never queries it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.chat_reminders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id      uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  created_by           uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  title                text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 500),
  note                 text CHECK (note IS NULL OR char_length(note) <= 4000),
  remind_at            timestamptz NOT NULL,
  -- Ring for a while on every member's device, not just a chime.
  ring                 boolean NOT NULL DEFAULT true,
  delivered_at         timestamptz,
  delivered_message_id uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  cancelled_at         timestamptz,
  error                text,
  created_at           timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_reminders_due_idx
  ON public.chat_reminders (remind_at)
  WHERE delivered_at IS NULL AND cancelled_at IS NULL;
CREATE INDEX IF NOT EXISTS chat_reminders_conversation_idx
  ON public.chat_reminders (conversation_id, remind_at);

ALTER TABLE public.chat_reminders ENABLE ROW LEVEL SECURITY;
-- No policies: anon and authenticated see nothing; the service role bypasses RLS.
