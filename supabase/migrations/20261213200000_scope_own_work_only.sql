-- ============================================================================
-- "Own work only" restriction (owner request 2026-12-13)
-- ============================================================================
-- A designation holding scope.own_work_only gets only the pages its other
-- permissions open: Approvals, My Planner and Apps Directory (open to every
-- other role) are hidden, and in chat the holder cannot start a direct
-- message or a new group. Admins are never restricted by it.
--
-- Granted to the "Own work only" designation (created 2026-12-13 for one
-- employee: chat, own tasks, own contributions), together with Prompt
-- Studio, which already narrows clients and template groups to the holder's
-- department. Safe to re-run.
-- Rollback: supabase/rollbacks/20261213200000_scope_own_work_only_down.sql
-- ============================================================================

BEGIN;

INSERT INTO public.permissions (module, action, key, label, description, display_order)
VALUES ('scope', 'own_work_only', 'scope.own_work_only',
  'Own work only',
  'Hides the pages every role gets (Approvals, My Planner, Apps Directory) and stops starting direct messages or new groups: the user works only in what they are given and chats only where they are added. Admins are never restricted.',
  19)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.designation_permissions (designation_id, permission_id, allowed)
SELECT d.id, p.id, true
  FROM public.designations d, public.permissions p
 WHERE d.name = 'Own work only' AND p.key IN ('scope.own_work_only', 'prompt_studio.view')
   AND NOT EXISTS (SELECT 1 FROM public.designation_permissions x WHERE x.designation_id = d.id AND x.permission_id = p.id);

COMMIT;
