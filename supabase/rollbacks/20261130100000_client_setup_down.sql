-- Rolls back 20261130100000_client_setup.sql.
-- Files already uploaded stay in the client-assets bucket; remove them there if wanted.
begin;
drop table if exists public.client_assets;
drop table if exists public.client_setup;
commit;
