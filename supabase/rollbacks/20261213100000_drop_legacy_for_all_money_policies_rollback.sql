-- ============================================================================
-- ROLLBACK for 20261213100000_drop_legacy_for_all_money_policies.sql
-- ============================================================================
-- Restores the five legacy FOR ALL policies exactly as
-- migrations/001_designations_and_self_registration.sql created them, and
-- removes the client_service_pricing per-command policies the migration added.
-- The SELECT policies it may have added are left in place: they only allow
-- what the restored FOR ALL policies allow anyway.
--
-- WARNING: this re-opens INSERT/UPDATE/DELETE on invoices, payments, payroll,
-- cashbook_entries and client_service_pricing to staff who hold only the VIEW
-- permission. Only use it if the migration demonstrably broke a production
-- flow, and re-apply as soon as that flow is fixed.
--
-- The employees UPDATE grant is not rolled back: it is the same grant that
-- 20260830120000 set.
-- ============================================================================

BEGIN;

DROP POLICY IF EXISTS client_service_pricing_insert ON public.client_service_pricing;
DROP POLICY IF EXISTS client_service_pricing_update ON public.client_service_pricing;
DROP POLICY IF EXISTS client_service_pricing_delete ON public.client_service_pricing;

DROP POLICY IF EXISTS client_service_pricing_all ON public.client_service_pricing;
CREATE POLICY client_service_pricing_all ON public.client_service_pricing FOR ALL USING (
  current_employee_designation_has('billing.view_pricing')
  OR current_employee_designation_has('billing.edit')
);
DROP POLICY IF EXISTS invoices_all ON public.invoices;
CREATE POLICY invoices_all ON public.invoices FOR ALL USING (
  current_employee_designation_has('billing.view_invoices')
);
DROP POLICY IF EXISTS payments_all ON public.payments;
CREATE POLICY payments_all ON public.payments FOR ALL USING (
  current_employee_designation_has('billing.view_invoices')
);
DROP POLICY IF EXISTS payroll_all ON public.payroll;
CREATE POLICY payroll_all ON public.payroll FOR ALL USING (
  current_employee_designation_has('payroll.view')
);
DROP POLICY IF EXISTS cashbook_all ON public.cashbook_entries;
CREATE POLICY cashbook_all ON public.cashbook_entries FOR ALL USING (
  current_employee_designation_has('cashbook.view')
);

COMMIT;
