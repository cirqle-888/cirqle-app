-- Lock down money and job-queue functions that anyone could call.
--
-- Found on 2026-12-06 with the database linter (lints 0028 and 0029): these
-- functions are SECURITY DEFINER, so they run with the owner's rights and skip
-- row level security, and Postgres grants EXECUTE on every new function to
-- PUBLIC. So the `anon` role (anybody holding the public key that ships in the
-- web app) and every signed-in employee could call them straight through
-- /rest/v1/rpc/…:
--
--   apply_invoice_payment, increment_invoice_paid,
--   recompute_invoice_from_allocations   change an invoice's paid amount/status
--   dequeue_jobs                         marks queued background jobs as running
--   increment_ai_cache_hit               writes to ad_ai_cache
--   assign_org_creator_role,
--   assign_org_invite_role               leftovers; their `memberships` table is gone
--
-- The app calls these only with the service-role client (checked: every
-- `.rpc(` call in src/ except my_unit_route_level / my_unit_route_lock, which
-- are not touched here). The one database caller, the trigger function
-- sync_allocations_to_invoices, is SECURITY DEFINER and owned by postgres, so
-- it keeps working. Functions that RLS policies use (is_conversation_member,
-- current_employee_id, has_permission, …) are deliberately left alone.
--
-- Safe to run twice. Nothing is dropped and no data changes.
-- To undo: GRANT EXECUTE ON FUNCTION <name>(<args>) TO anon, authenticated;

DO $$
DECLARE
  fn regprocedure;
  sig text;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'public.apply_invoice_payment(uuid, numeric)',
    'public.increment_invoice_paid(uuid, numeric, numeric)',
    'public.recompute_invoice_from_allocations(uuid)',
    'public.dequeue_jobs(text, integer)',
    'public.dequeue_jobs(uuid, integer)',
    'public.requeue_stale_jobs(integer)',
    'public.increment_ai_cache_hit(uuid)',
    'public.assign_org_creator_role(uuid)',
    'public.assign_org_invite_role(uuid, text)'
  ]
  LOOP
    fn := to_regprocedure(sig);
    IF fn IS NULL THEN
      RAISE NOTICE 'skipped (not present): %', sig;
      CONTINUE;
    END IF;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END
$$;

-- Check: every row should say false, false.
-- select p.oid::regprocedure as fn,
--        has_function_privilege('anon', p.oid, 'EXECUTE')          as anon_can_run,
--        has_function_privilege('authenticated', p.oid, 'EXECUTE') as employee_can_run
--   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
--  where n.nspname = 'public'
--    and p.proname in ('apply_invoice_payment','increment_invoice_paid',
--        'recompute_invoice_from_allocations','dequeue_jobs','requeue_stale_jobs',
--        'increment_ai_cache_hit','assign_org_creator_role','assign_org_invite_role');
