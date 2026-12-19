-- ============================================================================
-- Chat: a sync position per chat (native apps, phase 2).
--
-- Each chat kept on a device remembers the moment it was last brought up to
-- date. On reconnect, on resume and on a push, the app asks only for what
-- changed in that chat after that moment: new messages, edits, deletions,
-- reactions and new thread replies. Before this, catching up meant reading
-- the newest page again, and a change to an older message was never seen.
--
-- messages.updated_at   when the row last changed. Set on insert, moved on
--                       every update, and moved when one of its reactions,
--                       attachments or thread replies changes.
--
-- Safe to run twice. Undo: supabase/rollbacks/20261220100000_chat_sync_position_down.sql.
-- ============================================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS updated_at timestamptz;

-- Existing rows: the latest thing that happened to them.
UPDATE public.messages
   SET updated_at = GREATEST(created_at, COALESCE(edited_at, created_at), COALESCE(deleted_at, created_at))
 WHERE updated_at IS NULL;

ALTER TABLE public.messages
  ALTER COLUMN updated_at SET DEFAULT now(),
  ALTER COLUMN updated_at SET NOT NULL;

-- "What changed in this chat after X" is one index range.
CREATE INDEX IF NOT EXISTS idx_messages_conversation_updated
  ON public.messages (conversation_id, updated_at);

-- Every update moves the row's position forward.
CREATE OR REPLACE FUNCTION public.messages_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_touch_updated_at ON public.messages;
CREATE TRIGGER trg_messages_touch_updated_at
  BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.messages_touch_updated_at();

-- A reaction, an attachment or a thread reply changes how its message looks,
-- so the message's position moves too.
CREATE OR REPLACE FUNCTION public.messages_touch_parent()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target uuid;
BEGIN
  IF TG_TABLE_NAME = 'messages' THEN
    target := COALESCE(NEW.parent_id, OLD.parent_id);
  ELSIF TG_OP = 'DELETE' THEN
    target := OLD.message_id;
  ELSE
    target := NEW.message_id;
  END IF;
  IF target IS NOT NULL THEN
    UPDATE public.messages SET updated_at = now() WHERE id = target;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.messages_touch_parent() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_reactions_touch_message ON public.message_reactions;
CREATE TRIGGER trg_reactions_touch_message
  AFTER INSERT OR DELETE ON public.message_reactions
  FOR EACH ROW EXECUTE FUNCTION public.messages_touch_parent();

DROP TRIGGER IF EXISTS trg_attachments_touch_message ON public.message_attachments;
CREATE TRIGGER trg_attachments_touch_message
  AFTER INSERT OR DELETE ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION public.messages_touch_parent();

DROP TRIGGER IF EXISTS trg_replies_touch_parent ON public.messages;
CREATE TRIGGER trg_replies_touch_parent
  AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.parent_id IS NOT NULL)
  EXECUTE FUNCTION public.messages_touch_parent();
