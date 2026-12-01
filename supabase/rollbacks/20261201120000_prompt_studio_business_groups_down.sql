-- Undo 20261201120000_prompt_studio_business_groups.sql. Team templates saved
-- under a new group are moved to Agency Services first, so the old check holds.
BEGIN;
UPDATE public.prompt_templates SET category = 'agency'
  WHERE category IN ('brand','website','sales','accounts','ops');
ALTER TABLE public.prompt_templates DROP CONSTRAINT IF EXISTS prompt_templates_category_check;
ALTER TABLE public.prompt_templates ADD CONSTRAINT prompt_templates_category_check
  CHECK (category IN ('flyer','ad','film','product','agency','fix'));
COMMIT;
