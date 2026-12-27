-- ============================================================================
-- OPTIONAL — a minute-by-minute tick for scheduled messages and reminders.
--
-- Vercel's free plan only runs crons daily, so by default a scheduled message
-- or a reminder goes out when the next person's app refreshes its chat list
-- (every 90 s on the chat page). To deliver on the minute even when nobody has
-- the app open, let the database call the app once a minute.
--
-- The job reads two values from Vault: where the app is served
-- (cirqle_app_url) and the token the app expects on /api/cron/*
-- (cirqle_cron_secret). Nobody pastes them in. The app writes both itself
-- from its daily run of /api/cron/tick, and corrects them when either changes
-- (src/lib/cron/caller-sync.ts, migration 20261227090000_cron_caller_sync.sql).
--
-- This file used to ask for the two values as placeholders to fill in. The
-- host shows that token to nobody once it is saved, so the placeholders
-- themselves were stored and the job failed on every run, unseen.
--
-- To turn on:
--   1. Run migration 20261227090000_cron_caller_sync.sql.
--   2. Run this file in the Supabase SQL editor.
--   3. Wait for the app's next daily run of /api/cron/tick (00:15 UTC, within
--      the hour). Its row in cron_runs then says "caller": "updated ...",
--      and the job below starts to succeed.
-- Until then the job runs every minute to no effect: it has no address to call.
-- To stop: select cron.unschedule('cirqle-tick');
-- ============================================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'cirqle-tick',
  '* * * * *',
  $$
  select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'cirqle_app_url') || '/api/cron/tick',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cirqle_cron_secret')
    ),
    timeout_milliseconds := 20000
  );
  $$
);

-- Check it is running:
--   select jobid, jobname, schedule, active from cron.job;
--   select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;
-- Check the two values are there, without showing them:
--   select name, updated_at from vault.secrets where name in ('cirqle_app_url', 'cirqle_cron_secret');
--   select summary -> 'caller' from public.cron_runs where cron_name = 'tick' order by ran_at desc limit 3;
