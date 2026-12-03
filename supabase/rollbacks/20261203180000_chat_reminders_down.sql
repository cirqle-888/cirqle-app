-- Undo 20261203180000_chat_reminders.sql.
-- Reminder messages already posted in chats stay (they are ordinary messages).
DROP TABLE IF EXISTS public.chat_reminders;
