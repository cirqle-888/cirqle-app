-- Undo 20261211090000_one_client_group_per_client.sql.
-- The database stops enforcing one live client group per client (the app still
-- opens the existing group).
DROP INDEX IF EXISTS public.uq_conv_client_group;
