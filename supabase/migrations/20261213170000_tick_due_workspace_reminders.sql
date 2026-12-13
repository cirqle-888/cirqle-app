-- chat_tick_due() also answers "yes" when a personal-workspace reminder is due,
-- so the minute tick (/api/cron/tick) sends workspace reminders on time instead
-- of once a day. Same conditions as lib/reminders/workspace.ts. Safe to run twice.
-- Undo: supabase/rollbacks/20261213170000_tick_due_workspace_reminders_down.sql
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
            where remind_at <= now() and delivered_at is null and cancelled_at is null)
      or exists (
           select 1 from public.workspace_items
            where remind_at <= now() and reminded_at is null and is_done = false);
end;
$$;

revoke all on function public.chat_tick_due() from public;
revoke all on function public.chat_tick_due() from anon, authenticated;
grant execute on function public.chat_tick_due() to service_role;
