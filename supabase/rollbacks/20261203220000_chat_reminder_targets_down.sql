-- Undo 20261203220000_chat_reminder_targets.sql.
ALTER TABLE public.chat_reminders
  DROP COLUMN IF EXISTS message_id,
  DROP COLUMN IF EXISTS recipient_ids;
