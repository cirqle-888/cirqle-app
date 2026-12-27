-- Rollback for 20261227090000_cron_caller_sync.sql
--
-- Removes the function only. The two Vault entries stay as the app last wrote
-- them, so the minute jobs keep working; the app simply stops keeping them in
-- step (its daily run finds no function and carries on).
--
-- To stop the minute jobs themselves:
--   select cron.unschedule('cirqle-tick');
--   select cron.unschedule('cirqle-social-dispatch');

DROP FUNCTION IF EXISTS public.sync_cron_caller(TEXT, TEXT);
