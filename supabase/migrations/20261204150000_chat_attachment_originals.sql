-- Chat pictures are sent shrunk for speed. When the sender asks for full
-- quality (or the room keeps originals), the untouched file is stored beside
-- the shrunk one, for Save HD, printing and sharing with clients. The pixel
-- size lets a bubble reserve a picture's space before it loads, so the chat
-- no longer hops while pictures arrive.
alter table public.message_attachments
  add column if not exists original_storage_path text,
  add column if not exists original_size_bytes bigint,
  add column if not exists width integer,
  add column if not exists height integer;

-- A room that keeps originals: every picture sent there is kept in full
-- quality without the sender having to ask (client rooms, print work).
alter table public.conversations
  add column if not exists keep_originals boolean not null default false;
