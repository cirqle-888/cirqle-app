-- ============================================================================
-- Chat stickers: each person's own sticker library.
--
-- The file lives in the chat-attachments bucket under stickers/<employee_id>/.
-- Sending a sticker creates an ordinary 'file' message (metadata.sticker) whose
-- attachment points at that file, so removing a sticker from the library
-- deletes only this row: messages already sent keep showing it.
--
-- Server only (service role, src/app/(dashboard)/dashboard/chat/sticker-actions.ts);
-- the browser never queries this table.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.chat_stickers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  storage_path  text NOT NULL,
  mime_type     text NOT NULL,
  size_bytes    integer,
  width         integer,
  height        integer,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

CREATE INDEX IF NOT EXISTS chat_stickers_owner_idx
  ON public.chat_stickers (employee_id, last_used_at DESC NULLS LAST, created_at DESC);

ALTER TABLE public.chat_stickers ENABLE ROW LEVEL SECURITY;
-- No policies: anon and authenticated see nothing; the service role bypasses RLS.
REVOKE ALL ON public.chat_stickers FROM anon, authenticated;
