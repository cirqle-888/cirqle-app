-- Undo 20261222100000_chat_change_log.sql. The phone app falls back to reading
-- each chat's newest page.
DROP TRIGGER IF EXISTS trg_chat_log_message ON public.messages;
DROP TRIGGER IF EXISTS trg_chat_log_reaction ON public.message_reactions;
DROP TRIGGER IF EXISTS trg_chat_log_attachment ON public.message_attachments;
DROP TRIGGER IF EXISTS trg_chat_log_reads ON public.message_reads;
DROP TRIGGER IF EXISTS trg_chat_log_deliveries ON public.message_deliveries;
DROP TRIGGER IF EXISTS trg_chat_log_plays ON public.message_plays;
DROP TRIGGER IF EXISTS trg_chat_log_member ON public.conversation_members;
DROP TRIGGER IF EXISTS trg_chat_log_preference ON public.chat_conversation_preferences;
DROP TRIGGER IF EXISTS trg_chat_log_conversation ON public.conversations;
DROP FUNCTION IF EXISTS public.chat_log_message(), public.chat_log_message_part(), public.chat_log_receipts(),
  public.chat_log_member(), public.chat_log_preference(), public.chat_log_conversation(),
  public.chat_feed(uuid, text, integer), public.chat_changes_prune(integer);
DROP TABLE IF EXISTS public.chat_changes, public.chat_changes_state;
NOTIFY pgrst, 'reload schema';
