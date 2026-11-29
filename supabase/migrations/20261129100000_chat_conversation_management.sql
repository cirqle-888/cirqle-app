-- Separate personal chat organization from shared room lifecycle.
-- Personal aliases must NOT be columns on conversation_members: its SELECT
-- policy exposes all members to their peers. This table is service-role only.
begin;

create table if not exists public.chat_conversation_preferences (
  conversation_id uuid not null,
  employee_id uuid not null,
  custom_name text check (custom_name is null or char_length(custom_name) between 1 and 80),
  archived_at timestamptz,
  deleted_at timestamptz,
  primary key (conversation_id, employee_id),
  foreign key (conversation_id, employee_id)
    references public.conversation_members(conversation_id, employee_id) on delete cascade
);
alter table public.chat_conversation_preferences add column if not exists manually_unread boolean not null default false;
alter table public.chat_conversation_preferences enable row level security;
revoke all on public.chat_conversation_preferences from anon, authenticated;
grant all on public.chat_conversation_preferences to service_role;
create index if not exists chat_conversation_preferences_employee_idx
  on public.chat_conversation_preferences(employee_id);

alter table public.conversations add column if not exists deleted_at timestamptz;
create index if not exists conversations_deleted_idx
  on public.conversations(deleted_at) where deleted_at is not null;

-- Preserve old Delete-for-me choices, except chats already revived by a newer
-- message. New personal archive/delete choices persist until explicitly restored.
insert into public.chat_conversation_preferences(conversation_id, employee_id, deleted_at)
select cm.conversation_id, cm.employee_id, cm.hidden_at
from public.conversation_members cm
join public.conversations c on c.id = cm.conversation_id
where cm.hidden_at is not null and c.type = 'dm'
  and not exists (select 1 from public.messages m
    where m.conversation_id = cm.conversation_id and m.created_at > cm.hidden_at)
on conflict (conversation_id, employee_id) do nothing;
update public.conversation_members cm set hidden_at = null
from public.conversations c where c.id = cm.conversation_id and c.type = 'dm' and cm.hidden_at is not null;

comment on column public.conversations.deleted_at is
  'Soft deletion only. Messages and membership are retained; restore clears archived_at and deleted_at.';
commit;
