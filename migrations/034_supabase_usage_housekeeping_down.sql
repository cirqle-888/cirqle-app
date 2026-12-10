-- Undo 034. Safe to run twice. The app keeps working: the tick route falls
-- back to its two reads when chat_tick_due() is not there.
do $$
begin
  -- Two steps: the cron tables may only be named where pg_cron is installed.
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    if exists (select 1 from cron.job where jobname = 'cirqle-housekeeping') then
      perform cron.unschedule('cirqle-housekeeping');
    end if;
  end if;
end;
$$;

drop function if exists public.chat_tick_due();
