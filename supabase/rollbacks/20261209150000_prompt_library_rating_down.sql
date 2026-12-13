-- Undo 20261209150000_prompt_library_rating.sql.
ALTER TABLE public.prompt_library DROP COLUMN IF EXISTS rating;
