-- Undo 035. The cash book entries the sync wrote stay; only the links go,
-- so a later sync would treat every finance entry as new.
begin;
drop table if exists public.finance_sync_links;
commit;
