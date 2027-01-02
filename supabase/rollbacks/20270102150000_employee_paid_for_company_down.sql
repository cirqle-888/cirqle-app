-- Reverses 20270102150000_employee_paid_for_company. DROPS every "gave to company" entry: back up first.
BEGIN;
DROP TABLE IF EXISTS public.employee_paid_for_company;
NOTIFY pgrst, 'reload schema';
COMMIT;
