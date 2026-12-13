-- Rollback for 20261213120000_payroll_adjustments_allow_second_correction.sql.
-- Fails if a month already has two correction rows for one employee; merge
-- or delete the extra rows first.
BEGIN;
DROP INDEX IF EXISTS public.payroll_adjustments_source_idx;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.payroll_adjustments'::regclass AND contype = 'u'
  ) THEN
    ALTER TABLE public.payroll_adjustments
      ADD CONSTRAINT payroll_adjustments_employee_month_reason_key
      UNIQUE (employee_id, source_month, source_year, reason);
  END IF;
END $$;
COMMIT;
