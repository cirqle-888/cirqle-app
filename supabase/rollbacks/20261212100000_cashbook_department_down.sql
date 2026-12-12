-- Rollback for 20261212100000_cashbook_department.sql.
BEGIN;
DROP INDEX IF EXISTS public.cashbook_entries_department_idx;
ALTER TABLE public.cashbook_entries DROP COLUMN IF EXISTS department_id;
COMMIT;
