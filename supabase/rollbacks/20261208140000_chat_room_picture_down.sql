-- Undo 20261208140000_chat_room_picture.sql.
-- Picture files already uploaded stay in storage.
ALTER TABLE public.conversations DROP COLUMN IF EXISTS picture_url;
