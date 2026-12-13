-- Rollback for 20261213170000_tick_due_workspace_reminders.sql: chat_tick_due()
-- back to the two chat tables only (as in migrations/034).
create or replace function public.chat_tick_due()
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  return exists (
           select 1 from public.chat_scheduled_messages
            where send_at <= now() and sent_at is null and cancelled_at is null)
      or exists (
           select 1 from public.chat_reminders
            where remind_at <= now() and delivered_at is null and cancelled_at is null);
end;
$$;

revoke all on function public.chat_tick_due() from public;
revoke all on function public.chat_tick_due() from anon, authenticated;
grant execute on function public.chat_tick_due() to service_role;
