-- Undo 20261204150000_chat_attachment_originals.sql.
-- Original files already in storage are not deleted; only the links to them go.
BEGIN;
ALTER TABLE public.conversations DROP COLUMN IF EXISTS keep_originals;
ALTER TABLE public.message_attachments
  DROP COLUMN IF EXISTS height,
  DROP COLUMN IF EXISTS width,
  DROP COLUMN IF EXISTS original_size_bytes,
  DROP COLUMN IF EXISTS original_storage_path;
COMMIT;
