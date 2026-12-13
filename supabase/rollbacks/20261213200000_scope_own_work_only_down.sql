-- Undo 20261213200000_scope_own_work_only: removes the restriction key and its grants, and Prompt Studio from the Own work only designation.
BEGIN;
DELETE FROM public.designation_permissions
 WHERE permission_id IN (SELECT id FROM public.permissions WHERE key = 'scope.own_work_only');
DELETE FROM public.permissions WHERE key = 'scope.own_work_only';
DELETE FROM public.designation_permissions
 WHERE designation_id IN (SELECT id FROM public.designations WHERE name = 'Own work only')
   AND permission_id IN (SELECT id FROM public.permissions WHERE key = 'prompt_studio.view');
COMMIT;
