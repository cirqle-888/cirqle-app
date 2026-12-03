-- Undo 20261203120000_system_status.sql.
-- The System status page then reports that it cannot read storage figures;
-- nothing else in the app calls this function.
DROP FUNCTION IF EXISTS public.system_status();
