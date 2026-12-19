-- Undo 20261220100000_chat_sync_position.sql. The app keeps working without
-- it: catching up falls back to reading the newest page again.
DROP TRIGGER IF EXISTS trg_replies_touch_parent ON public.messages;
DROP TRIGGER IF EXISTS trg_attachments_touch_message ON public.message_attachments;
DROP TRIGGER IF EXISTS trg_reactions_touch_message ON public.message_reactions;
DROP TRIGGER IF EXISTS trg_messages_touch_updated_at ON public.messages;
DROP FUNCTION IF EXISTS public.messages_touch_parent();
DROP FUNCTION IF EXISTS public.messages_touch_updated_at();
DROP INDEX IF EXISTS public.idx_messages_conversation_updated;
ALTER TABLE public.messages DROP COLUMN IF EXISTS updated_at;
