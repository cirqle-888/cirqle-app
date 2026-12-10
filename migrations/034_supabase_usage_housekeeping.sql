-- ============================================================================
-- 034 — Supabase usage housekeeping. Safe to run twice.
--
-- 1. chat_tick_due(): lets the minute tick (/api/cron/tick) ask ONE small
--    question — "is any scheduled message or reminder due?" — instead of
--    reading two tables every minute of the day. The app works without this
--    function (it falls back to the two reads); with it a quiet minute costs
--    one request instead of two.
--
-- 2. A daily job that trims pg_cron's own run log. `cirqle-tick` runs every
--    minute, so cron.job_run_details gains 1,440 rows a day and was the
--    largest table in the database (27 MB of ~100 MB). Three days of history
--    is kept, which is plenty to see whether the tick is running.
--    pg_net's answers (net._http_response) are trimmed too where that table
--    exists; pg_net already drops them after a few hours, this is a backstop.
--
-- Run in the Supabase SQL editor (as the default `postgres` role).
-- Undo: 034_supabase_usage_housekeeping_down.sql
-- ============================================================================

-- ── 1. Is anything due? ─────────────────────────────────────────────────────
-- plpgsql, so creating it does not fail on a database where the two chat
-- tables have not been created yet. Same conditions as lib/chat/scheduled.ts
-- and lib/chat/reminders.ts.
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

-- Only the server (service role) asks. Nobody signed in, and nobody anonymous.
revoke all on function public.chat_tick_due() from public;
revoke all on function public.chat_tick_due() from anon, authenticated;
grant execute on function public.chat_tick_due() to service_role;

-- ── 2. Trim the cron run log, daily ─────────────────────────────────────────
do $$
declare
  job text := $job$delete from cron.job_run_details where end_time < now() - interval '3 days';$job$;
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron is not installed here: nothing to trim, no job scheduled.';
    return;
  end if;

  if to_regclass('net._http_response') is not null then
    job := job || $job$ delete from net._http_response where created < now() - interval '1 day';$job$;
  end if;

  -- Same name → replaces the earlier schedule, so running this twice leaves one job.
  perform cron.schedule('cirqle-housekeeping', '17 21 * * *', job);  -- 21:17 UTC = 02:47 IST

  -- And once now, so the space is free for reuse today rather than tomorrow.
  delete from cron.job_run_details where end_time < now() - interval '3 days';
end;
$$;

-- Check:
--   select jobname, schedule, active from cron.job;
--   select count(*), min(start_time) from cron.job_run_details;
--   select pg_size_pretty(pg_total_relation_size('cron.job_run_details'));
-- The size shown shrinks only after Postgres' own autovacuum has passed; the
-- freed space is reused by new rows straight away either way.
