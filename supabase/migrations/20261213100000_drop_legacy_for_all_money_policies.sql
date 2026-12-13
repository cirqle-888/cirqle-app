-- ============================================================================
-- Drop the legacy FOR ALL policies on money tables (audit SEC-API-4)
-- ============================================================================
-- migrations/001_designations_and_self_registration.sql created one permissive
-- FOR ALL policy per money table, keyed on a VIEW permission:
--
--   invoices_all                ON invoices               (billing.view_invoices)
--   payments_all                ON payments               (billing.view_invoices)
--   payroll_all                 ON payroll                (payroll.view)
--   cashbook_all                ON cashbook_entries       (cashbook.view)
--   client_service_pricing_all  ON client_service_pricing (billing.view_pricing OR billing.edit)
--
-- They were never dropped. Postgres ORs permissive policies, so next to the
-- proper per-command policies (invoices_insert/update/delete on billing.edit,
-- payments_write on billing.edit, payroll_*_perm on payroll.edit /
-- payroll.mark_paid, cashbook_*_perm on cashbook.edit) a view-only employee
-- could still INSERT, UPDATE and DELETE these rows with the browser key.
-- Checked live on 13 Dec 2026: all five were still present.
--
-- This migration drops ONLY those five. Reads keep working: where a table is
-- left with no SELECT policy, a SELECT-only policy with the same view rule is
-- added. client_service_pricing never had per-command write policies, so it
-- gets write policies on billing.edit (the browser quick-set price on the
-- Tasks page upserts it).
--
-- Also re-asserts the employees UPDATE column grant. employees_update_perm
-- lets a user update their own row (auth.uid() = auth_id), but the role-level
-- grant from 20260830120000 only allows avatar_url and current_workspace_id,
-- so salary, role and designation are not writable by self. Re-stated here so
-- that stays true even if a later grant widened it.
--
-- Safe to re-run. Rollback: supabase/rollbacks/20261213100000_drop_legacy_for_all_money_policies_rollback.sql
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS invoices_all               ON public.invoices;
DROP POLICY IF EXISTS payments_all               ON public.payments;
DROP POLICY IF EXISTS payroll_all                ON public.payroll;
DROP POLICY IF EXISTS cashbook_all               ON public.cashbook_entries;
DROP POLICY IF EXISTS client_service_pricing_all ON public.client_service_pricing;

-- Add a policy only when the table has none for that exact command, so the
-- per-command policies already live are never replaced. A FOR ALL policy does
-- NOT count: payments_write (FOR ALL, billing.edit) must not stop view-only
-- staff from getting a SELECT policy.
CREATE OR REPLACE FUNCTION pg_temp.ensure_policy(
  p_table text, p_name text, p_cmd text, p_rule text
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = p_table AND cmd = p_cmd
  ) THEN
    RETURN;
  END IF;
  IF p_cmd = 'INSERT' THEN
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT WITH CHECK (%s)', p_name, p_table, p_rule);
  ELSIF p_cmd = 'UPDATE' THEN
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE USING (%s) WITH CHECK (%s)', p_name, p_table, p_rule, p_rule);
  ELSE
    EXECUTE format('CREATE POLICY %I ON public.%I FOR %s USING (%s)', p_name, p_table, p_cmd, p_rule);
  END IF;
END $$;

SELECT pg_temp.ensure_policy('invoices', 'invoices_select', 'SELECT',
  $r$current_employee_designation_has('billing.view_invoices')$r$);
SELECT pg_temp.ensure_policy('payments', 'payments_select', 'SELECT',
  $r$current_employee_designation_has('billing.view_invoices')$r$);
SELECT pg_temp.ensure_policy('payroll', 'payroll_select', 'SELECT',
  $r$current_employee_designation_has('payroll.view')$r$);
SELECT pg_temp.ensure_policy('cashbook_entries', 'cashbook_select', 'SELECT',
  $r$current_employee_designation_has('cashbook.view')$r$);

SELECT pg_temp.ensure_policy('client_service_pricing', 'client_service_pricing_select', 'SELECT',
  $r$current_employee_designation_has('billing.view_pricing') OR current_employee_designation_has('billing.edit')$r$);
SELECT pg_temp.ensure_policy('client_service_pricing', 'client_service_pricing_insert', 'INSERT',
  $r$current_employee_designation_has('billing.edit')$r$);
SELECT pg_temp.ensure_policy('client_service_pricing', 'client_service_pricing_update', 'UPDATE',
  $r$current_employee_designation_has('billing.edit')$r$);
SELECT pg_temp.ensure_policy('client_service_pricing', 'client_service_pricing_delete', 'DELETE',
  $r$current_employee_designation_has('billing.edit')$r$);

-- employees: self-update limited to two harmless columns (see header).
REVOKE UPDATE ON public.employees FROM authenticated;
GRANT UPDATE (avatar_url, current_workspace_id) ON public.employees TO authenticated;

COMMIT;
