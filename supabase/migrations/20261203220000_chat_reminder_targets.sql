-- ============================================================================
-- Reminders about a message, for chosen people.
--
-- "Review and approve this design" set from a message's menu: the reminder
-- remembers which message it is about (quoted when it is posted) and, when
-- set for particular people rather than the whole room, who it rings.
-- NULL recipient_ids keeps the original meaning: everyone in the chat.
-- ============================================================================

ALTER TABLE public.chat_reminders
  ADD COLUMN IF NOT EXISTS message_id    uuid REFERENCES public.messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS recipient_ids uuid[];
