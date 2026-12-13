-- Chat unread counts and the sidebar's last-message preview count only main-room
-- messages: thread replies (parent_id set) are not shown in the room, so they no
-- longer make it look unread with nothing new to see. Safe to run twice.
-- Undo: supabase/rollbacks/20261213170001_chat_unread_roots_only_down.sql

BEGIN;

CREATE OR REPLACE FUNCTION chat_sidebar_summary(
  p_employee_id      uuid,
  p_conversation_ids uuid[]
)
RETURNS TABLE (
  conversation_id  uuid,
  last_body        text,
  last_kind        text,
  last_deleted_at  timestamptz,
  last_created_at  timestamptz,
  last_sender_name text,
  last_sender_cqid text,
  unread_count     integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH last_msg AS (
    -- Uses idx_messages_conv_created (conversation_id, created_at DESC).
    SELECT DISTINCT ON (m.conversation_id)
           m.conversation_id, m.body, m.kind, m.deleted_at, m.created_at, m.sender_id
      FROM messages m
     WHERE m.conversation_id = ANY (p_conversation_ids)
       AND m.parent_id IS NULL
     ORDER BY m.conversation_id, m.created_at DESC
  ),
  unread AS (
    SELECT cm.conversation_id, COUNT(m.id)::int AS n
      FROM conversation_members cm
      LEFT JOIN messages m
        ON m.conversation_id = cm.conversation_id
       AND m.created_at > cm.last_read_at
       AND m.sender_id <> p_employee_id
       AND m.deleted_at IS NULL
       AND m.parent_id IS NULL
     WHERE cm.employee_id = p_employee_id
       AND cm.conversation_id = ANY (p_conversation_ids)
     GROUP BY cm.conversation_id
  )
  SELECT ids.id,
         lm.body, lm.kind, lm.deleted_at, lm.created_at,
         e.name, e.cqid,
         COALESCE(u.n, 0)
    FROM unnest(p_conversation_ids) AS ids(id)
    LEFT JOIN last_msg  lm ON lm.conversation_id = ids.id
    LEFT JOIN employees e  ON e.id = lm.sender_id
    LEFT JOIN unread    u  ON u.conversation_id = ids.id
$$;

REVOKE ALL ON FUNCTION chat_sidebar_summary(uuid, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION chat_sidebar_summary(uuid, uuid[]) FROM anon;
REVOKE ALL ON FUNCTION chat_sidebar_summary(uuid, uuid[]) FROM authenticated;
GRANT EXECUTE ON FUNCTION chat_sidebar_summary(uuid, uuid[]) TO service_role;

CREATE OR REPLACE FUNCTION chat_unread_badge(p_employee_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COUNT(*)::int
    FROM conversation_members cm
    JOIN conversations c ON c.id = cm.conversation_id
   WHERE cm.employee_id = p_employee_id
     AND c.archived_at IS NULL
     AND c.deleted_at IS NULL
     AND EXISTS (
       -- Uses idx_messages_conv_created (conversation_id, created_at DESC).
       SELECT 1
         FROM messages m
        WHERE m.conversation_id = cm.conversation_id
          AND m.created_at > cm.last_read_at
          AND m.sender_id <> p_employee_id
          AND m.deleted_at IS NULL
          AND m.parent_id IS NULL
          AND (COALESCE(cm.notify_level, 'all') <> 'none'
               OR COALESCE(m.metadata -> 'mentions', '[]'::jsonb) ? p_employee_id::text)
     )
$$;

REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM anon;
REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION chat_unread_badge(uuid) TO service_role;

COMMIT;
