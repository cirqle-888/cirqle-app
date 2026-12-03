-- Undo 20261203150000_employee_name_visibility.sql.
-- Everyone goes back to seeing CQIDs only; the settings page says it needs the migration.
DROP TABLE IF EXISTS public.employee_name_visibility;
