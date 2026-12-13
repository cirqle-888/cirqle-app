-- Undo 20261208120000_chat_auto_archive_closed_work.sql.
-- Chats archived by the triggers come back to everyone's list; chats people
-- archived themselves stay archived.
BEGIN;
DROP TRIGGER IF EXISTS chat_work_closed ON public.tasks;
DROP TRIGGER IF EXISTS chat_work_closed ON public.task_requests;
DROP TRIGGER IF EXISTS chat_work_message_unarchive ON public.messages;
DROP FUNCTION IF EXISTS public.chat_work_status_changed();
DROP FUNCTION IF EXISTS public.chat_work_message_unarchive();
DROP FUNCTION IF EXISTS public.chat_work_closed_sync(text, uuid, boolean);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'chat_conversation_preferences'
                AND column_name = 'auto_archived') THEN
    UPDATE public.chat_conversation_preferences
       SET archived_at = NULL, auto_archived = false
     WHERE auto_archived;
  END IF;
END
$$;
ALTER TABLE public.chat_conversation_preferences DROP COLUMN IF EXISTS auto_archived;
COMMIT;
