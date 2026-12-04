-- ============================================================================
-- chat_unread_badge: the number on the phone app's icon.
--
-- How many of a person's chats hold a message they have not read: the same
-- rule as the Chat tab's badge in the app. A muted chat counts only when the
-- unread message @mentions them. Archived and deleted chats do not count.
--
-- Read by the server when it sends a phone push (lib/push/native-send.ts), so
-- the icon shows the right number while the app is closed. Service role only.
-- ============================================================================

BEGIN;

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
          AND (COALESCE(cm.notify_level, 'all') <> 'none'
               OR COALESCE(m.metadata -> 'mentions', '[]'::jsonb) ? p_employee_id::text)
     )
$$;

REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM anon;
REVOKE ALL ON FUNCTION chat_unread_badge(uuid) FROM authenticated;
GRANT EXECUTE ON FUNCTION chat_unread_badge(uuid) TO service_role;

COMMIT;
