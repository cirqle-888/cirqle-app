-- Undo 20261225100000_visibility_rules: every brand / department goes back to
-- the automatic rules. Drops only the two new tables.
BEGIN;
DROP TABLE IF EXISTS public.visibility_place_settings;
DROP TABLE IF EXISTS public.visibility_rules;
NOTIFY pgrst, 'reload schema';
COMMIT;
