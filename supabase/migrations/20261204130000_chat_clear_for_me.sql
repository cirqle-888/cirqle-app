-- "Clear chat" for one person: messages up to cleared_at are hidden for them
-- only. Nothing is deleted, so the clear can be undone (the app offers that
-- for 30 days) by putting cleared_at back to cleared_prev_at.
alter table public.chat_conversation_preferences
  add column if not exists cleared_at timestamptz,
  add column if not exists cleared_prev_at timestamptz;

comment on column public.chat_conversation_preferences.cleared_at is
  'Messages created at or before this are hidden for this employee (Clear chat).';
comment on column public.chat_conversation_preferences.cleared_prev_at is
  'cleared_at before the latest clear, so the latest clear can be undone.';
