-- Employees page: store each person's pay day (1–31).
-- The app already shows a "Pay day" picker (Settings and the new profile),
-- but the live table has no column, so the choice was silently dropped.
-- Safe to run twice. Nothing else changes; empty means "the 1st" as today.
-- Undo: supabase/rollbacks/20261226100000_employee_salary_day_down.sql

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS salary_day smallint;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.employees'::regclass
       AND conname = 'employees_salary_day_range'
  ) THEN
    ALTER TABLE public.employees
      ADD CONSTRAINT employees_salary_day_range
      CHECK (salary_day IS NULL OR salary_day BETWEEN 1 AND 31);
  END IF;
END $$;

COMMENT ON COLUMN public.employees.salary_day IS
  'Day of the month this person is paid (1-31). NULL = the 1st.';
