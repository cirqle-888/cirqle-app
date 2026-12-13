-- Rollback for 20261213110000_replace_task_contributions.sql.
BEGIN;
DROP FUNCTION IF EXISTS public.replace_task_contributions(uuid, jsonb, uuid[]);
COMMIT;
