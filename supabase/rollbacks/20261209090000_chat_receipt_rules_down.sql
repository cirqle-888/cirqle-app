-- Undo 20261209090000_chat_receipt_rules.sql.
-- Everyone sees the office team's "Seen" marks again.
DROP TABLE IF EXISTS public.chat_receipt_rules;
