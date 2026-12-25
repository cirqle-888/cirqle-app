-- ============================================================================
-- OPTIONAL but REQUIRED for on-time posts: wake the social dispatcher every
-- minute, from the database, with every app closed.
--
-- Why: Vercel's Hobby plan runs crons once a day, so /api/cron/social-publisher
-- (07:00 UTC) alone would post a 7:30 PM item the next morning. This is the
-- ONE primary dispatch trigger; the daily Vercel cron stays as a safety net.
-- Slow media work runs in /api/cron/social-dispatch, never in the chat tick.
--
-- Before running:
--   1. Apply migration 20261225100000_chat_social_publishing.sql.
--   2. Vault already has cirqle_cron_secret and cirqle_app_url if
--      pg_cron_minute_tick.sql was run. If not, create them (see that file).
--      The secret stays in Vault; nothing secret is written here.
--
-- Enable:   run this file in the Supabase SQL editor.
-- Disable:  select cron.unschedule('cirqle-social-dispatch');
-- Health:   select * from public.social_dispatch_heartbeat;
--           select status, return_message, start_time from cron.job_run_details
--             where jobid = (select jobid from cron.job where jobname = 'cirqle-social-dispatch')
--             order by start_time desc limit 5;
-- ============================================================================

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

select cron.schedule(
  'cirqle-social-dispatch',
  '* * * * *',
  $$
  select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'cirqle_app_url') || '/api/cron/social-dispatch',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cirqle_cron_secret')
    ),
    timeout_milliseconds := 5000
  );
  $$
);
