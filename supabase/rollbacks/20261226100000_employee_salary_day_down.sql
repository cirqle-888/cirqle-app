-- Undo 20261226100000_employee_salary_day.sql.
-- Any saved pay days are lost; payroll goes back to "the 1st" for everyone.
ALTER TABLE public.employees DROP CONSTRAINT IF EXISTS employees_salary_day_range;
ALTER TABLE public.employees DROP COLUMN IF EXISTS salary_day;
