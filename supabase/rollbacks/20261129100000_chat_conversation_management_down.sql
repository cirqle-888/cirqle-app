-- Before rolling back the app, preserve personal hidden/deleted choices and
-- leave soft-deleted shared rooms archived. No messages are removed.
begin;
update public.conversation_members cm
set hidden_at = coalesce(p.deleted_at, p.archived_at, cm.hidden_at)
from public.chat_conversation_preferences p
where p.conversation_id = cm.conversation_id and p.employee_id = cm.employee_id;
drop table if exists public.chat_conversation_preferences;
alter table public.conversations drop column if exists deleted_at;
commit;
