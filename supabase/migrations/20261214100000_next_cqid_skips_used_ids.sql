-- ============================================================================
-- next_cqid() never hands out a CQID that is already taken (2026-12-14)
-- ============================================================================
-- The counter (cqid_seq) fell behind the employees table: rows had been added
-- with their CQID written by hand, which does not move the counter. The app
-- then offered CQID004 again and adding an employee failed on the unique id.
-- The counter was put right by hand; this makes it unable to happen again:
-- next_cqid() skips any number already used and carries on from there.
-- Safe to re-run. Rollback: supabase/rollbacks/20261214100000_next_cqid_skips_used_ids_down.sql
-- ============================================================================

CREATE OR REPLACE FUNCTION public.next_cqid()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  candidate text;
BEGIN
  LOOP
    candidate := 'CQID' || LPAD(nextval('public.cqid_seq')::text, 3, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.employees WHERE cqid = candidate);
  END LOOP;
  RETURN candidate;
END
$$;
