-- Undo 20261204130000_chat_clear_for_me.sql.
-- Chats someone cleared show their old messages again.
BEGIN;
ALTER TABLE public.chat_conversation_preferences DROP COLUMN IF EXISTS cleared_prev_at;
ALTER TABLE public.chat_conversation_preferences DROP COLUMN IF EXISTS cleared_at;
COMMIT;
