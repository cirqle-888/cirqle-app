-- Save a task's contributions and tools in ONE transaction.
--
-- The contributions save used to delete contributions and task_tools and then
-- insert the new rows in separate requests. If an insert failed (bad id,
-- network drop) the deletes stayed and the task lost all its contributions
-- and tools. This function does the delete + insert together, so a failure
-- rolls everything back.
--
-- Called only by the server with the service-role key
-- (dashboard/contributions/actions.ts saveTaskContributions).
-- Safe to run twice. Rollback: supabase/rollbacks/20261213110000_replace_task_contributions_down.sql

CREATE OR REPLACE FUNCTION public.replace_task_contributions(
  p_task_id uuid,
  p_contributions jsonb,
  p_tool_ids uuid[]
) RETURNS void
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.contributions WHERE task_id = p_task_id;
  DELETE FROM public.task_tools WHERE task_id = p_task_id;

  INSERT INTO public.contributions (task_id, employee_id, parameter_id, value)
  SELECT p_task_id,
         (r->>'employee_id')::uuid,
         (r->>'parameter_id')::uuid,
         (r->>'value')::numeric
  FROM jsonb_array_elements(COALESCE(p_contributions, '[]'::jsonb)) AS r
  WHERE COALESCE((r->>'value')::numeric, 0) > 0
    AND r->>'employee_id' IS NOT NULL;

  INSERT INTO public.task_tools (task_id, tool_id)
  SELECT p_task_id, t FROM unnest(COALESCE(p_tool_ids, '{}'::uuid[])) AS t;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_task_contributions(uuid, jsonb, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.replace_task_contributions(uuid, jsonb, uuid[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_task_contributions(uuid, jsonb, uuid[]) TO service_role;
