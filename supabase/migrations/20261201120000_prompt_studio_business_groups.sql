-- Prompt Studio: five more template groups for the team's own (custom)
-- templates: Branding, Websites, Sales & Client Messages, Accounts &
-- Compliance, Team & Operations. Built-in templates live in code and need no
-- SQL; this only lets "My templates" be saved under the new groups.
-- Run AFTER 20261031090000_prompt_studio_flyer.sql. Safe to re-run.
BEGIN;
ALTER TABLE public.prompt_templates DROP CONSTRAINT IF EXISTS prompt_templates_category_check;
ALTER TABLE public.prompt_templates ADD CONSTRAINT prompt_templates_category_check
  CHECK (category IN ('flyer','ad','film','product','agency','brand','website','sales','accounts','ops','fix'));
COMMIT;
