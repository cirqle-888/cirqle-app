-- ============================================================================
-- OPTIONAL — a minute-by-minute tick for scheduled messages and reminders.
--
-- Vercel's free plan only runs crons daily, so by default a scheduled message
-- or a reminder goes out when the next person's app refreshes its chat list
-- (every 90 s on the chat page). To deliver on the minute even when nobody has
-- the app open, let the database call the app once a minute.
--
-- Run in the Supabase SQL editor after filling in the two placeholders:
--   <APP_URL>      e.g. https://app.cirqle.work   (no trailing slash)
--   <CRON_SECRET>  the CRON_SECRET value from Vercel → Settings → Environment Variables
--
-- The secret is kept in Vault, not in the job text.
-- To stop: select cron.unschedule('cirqle-tick');
-- ============================================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select vault.create_secret('<CRON_SECRET>', 'cirqle_cron_secret', 'Bearer token the app expects on /api/cron/*');
select vault.create_secret('<APP_URL>', 'cirqle_app_url', 'Where the Cirqle app is served');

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
