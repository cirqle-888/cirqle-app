-- Finished work leaves the chat list by itself, and comes back as easily.
--
-- When a task becomes done / delivered / invoiced / cancelled, or a request
-- becomes completed / delivered / cancelled / archived, its work chat is
-- archived FOR EACH MEMBER (chat_conversation_preferences, the same personal
-- archive a direct chat uses). The room itself stays open: nobody loses it,
-- anyone can still post, and it is listed under Archived chats.
--
-- It comes back on its own when:
--   * someone writes in it (a new message that is not a system line), or
--   * the work is reopened (status moves back out of the finished set).
-- And by hand from Archived chats → Restore.
--
-- Only archives made here are undone here (auto_archived): a chat someone
-- archived themselves stays archived.
--
-- Safe to run twice. To undo: drop the three triggers and two functions, then
--   UPDATE chat_conversation_preferences SET archived_at = NULL, auto_archived = false WHERE auto_archived;

ALTER TABLE public.chat_conversation_preferences
  ADD COLUMN IF NOT EXISTS auto_archived boolean NOT NULL DEFAULT false;

-- Archive (closing = true) or bring back (closing = false) the work chats of one record.
CREATE OR REPLACE FUNCTION public.chat_work_closed_sync(p_col text, p_id uuid, p_closing boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_closing THEN
    EXECUTE format($q$
      INSERT INTO public.chat_conversation_preferences (conversation_id, employee_id, archived_at, auto_archived)
      SELECT c.id, m.employee_id, now(), true
      FROM public.conversations c
      JOIN public.conversation_members m ON m.conversation_id = c.id
      WHERE c.%I = $1 AND c.archived_at IS NULL AND c.deleted_at IS NULL
      ON CONFLICT (conversation_id, employee_id) DO UPDATE
        SET archived_at = now(), auto_archived = true
        WHERE chat_conversation_preferences.archived_at IS NULL
          AND chat_conversation_preferences.deleted_at IS NULL
    $q$, p_col) USING p_id;
  ELSE
    EXECUTE format($q$
      UPDATE public.chat_conversation_preferences p
      SET archived_at = NULL, auto_archived = false
      FROM public.conversations c
      WHERE p.conversation_id = c.id AND c.%I = $1 AND p.auto_archived
    $q$, p_col) USING p_id;
  END IF;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.chat_work_closed_sync(text, uuid, boolean) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_work_status_changed()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  finished text[];
  col text;
  was boolean;
  now_closed boolean;
BEGIN
  IF TG_TABLE_NAME = 'tasks' THEN
    finished := ARRAY['done', 'delivered', 'invoiced', 'cancelled']; col := 'task_id';
  ELSE
    finished := ARRAY['completed', 'delivered', 'cancelled', 'archived']; col := 'request_id';
  END IF;
  was := OLD.status = ANY (finished);
  now_closed := NEW.status = ANY (finished);
  IF now_closed AND NOT was THEN
    PERFORM public.chat_work_closed_sync(col, NEW.id, true);
  ELSIF was AND NOT now_closed THEN
    PERFORM public.chat_work_closed_sync(col, NEW.id, false);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Tidying the chat list must never stop a status change.
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.chat_work_status_changed() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS chat_work_closed ON public.tasks;
CREATE TRIGGER chat_work_closed AFTER UPDATE OF status ON public.tasks
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.chat_work_status_changed();

DROP TRIGGER IF EXISTS chat_work_closed ON public.task_requests;
CREATE TRIGGER chat_work_closed AFTER UPDATE OF status ON public.task_requests
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION public.chat_work_status_changed();

-- Someone wrote in an auto-archived work chat: it is back in everyone's list.
CREATE OR REPLACE FUNCTION public.chat_work_message_unarchive()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.kind <> 'system' THEN
    UPDATE public.chat_conversation_preferences
    SET archived_at = NULL, auto_archived = false
    WHERE conversation_id = NEW.conversation_id AND auto_archived;
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.chat_work_message_unarchive() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS chat_work_message_unarchive ON public.messages;
CREATE TRIGGER chat_work_message_unarchive AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_work_message_unarchive();

-- Work that is already finished today goes to the archive once, now.
SELECT public.chat_work_closed_sync('task_id', t.id, true)
FROM public.tasks t WHERE t.status IN ('done', 'delivered', 'invoiced', 'cancelled')
  AND EXISTS (SELECT 1 FROM public.conversations c WHERE c.task_id = t.id);
SELECT public.chat_work_closed_sync('request_id', r.id, true)
FROM public.task_requests r WHERE r.status IN ('completed', 'delivered', 'cancelled', 'archived')
  AND EXISTS (SELECT 1 FROM public.conversations c WHERE c.request_id = r.id);
