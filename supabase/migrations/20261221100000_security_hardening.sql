-- ============================================================================
-- Security and performance hardening from the 2026-12-20 audit
-- (Supabase advisors: function_search_path_mutable, anon_security_definer_
-- function_executable, duplicate_index).
--
-- 1. Pins search_path on every public function that had none, so a function
--    can't be tricked into using an object from another schema. Uses
--    "public, extensions, pg_temp", which is what the functions resolve today.
-- 2. Takes EXECUTE away from the signed-out (anon) role on internal SECURITY
--    DEFINER functions: trigger functions, permission helpers and next_cqid().
--    anon has no table privileges, so no app path needs them. The QR menu
--    qr_menu_public_* / qr_menu_manage_* functions stay open: public menus
--    and token links use them signed out.
-- 3. Drops four indexes that duplicate another index on the same column.
--
-- Safe to run twice. Undo: supabase/rollbacks/20261221100000_security_hardening_down.sql
-- ============================================================================

ALTER FUNCTION public.apply_invoice_payment(uuid,numeric) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.assign_org_creator_role(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.assign_org_invite_role(uuid,text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.assign_payslip_number() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.auto_attach_expense_to_invoice() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.auto_create_allocation_on_entry() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.cascade_cashbook_entry_soft_delete() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.client_login_events_append_only() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.credit_ad_wallet(uuid,uuid,numeric,text,uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.current_employee_designation_has(text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.current_user_org_id() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.current_user_role() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.dequeue_jobs(text,integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.dequeue_jobs(uuid,integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.derive_cashbook_scope() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.derive_task_scope() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.ensure_retainer_invoice_lines(date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.find_or_create_client_month_draft(uuid,date,text,numeric) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.generate_hr_reference_number(text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.generate_receipt_number(text,text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.has_permission(uuid,text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.increment_ai_cache_hit(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.is_current_employee_admin() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.is_month_payroll_finalized(integer,integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.is_task_date_payroll_finalized(date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.log_allocation_audit() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_agreements_guard() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_append_only() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_capital_balance() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_capital_guard() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_confirm_run(uuid,uuid,jsonb,jsonb,jsonb) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_record_capital(jsonb) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_reviews_guard() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_runs_guard() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_settle(jsonb) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_settlements_limit() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.profit_share_valuations_guard() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rate_to_inr_for(text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.recalc_invoice_totals(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.recalculate_invoice(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.recompute_invoice_from_allocations(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.requeue_stale_jobs(integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.restamp_agreement_item_work_values(uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.service_scope_audit_append_only() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_task_billing_inr() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_task_retainer_coverage() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_task_work_value() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.sync_allocations_to_invoices() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.sync_invoice_payments() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.sync_payroll_payments() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_allocations_updated_at_column() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.validate_cashbook_allocation() SET search_path = public, extensions, pg_temp;

REVOKE EXECUTE ON FUNCTION public.auto_attach_task_to_invoice() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.auto_attach_task_to_invoice() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.log_allocation_audit() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.log_allocation_audit() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.social_calendar_enables_publishing() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.social_calendar_enables_publishing() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.strip_waived_task_invoice_lines() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.strip_waived_task_invoice_lines() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_allocations_to_invoices() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.sync_allocations_to_invoices() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_cashbook_ad_wallet() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.sync_cashbook_ad_wallet() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.sync_invoice_payments() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.sync_invoice_payments() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.next_cqid() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.next_cqid() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.current_employee_designation_has(text) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.current_employee_designation_has(text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.current_employee_id() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.current_employee_id() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.current_user_org_id() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.current_user_org_id() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.current_user_role() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.current_user_role() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_permission(uuid,text) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.has_permission(uuid,text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.is_conversation_member(uuid) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.is_conversation_member(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.is_current_employee_admin() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.is_current_employee_admin() TO authenticated, service_role;

DROP INDEX IF EXISTS public.idx_invoice_expense_items_cashbook;             -- same as idx_invoice_expense_items_cashbook_entry_id (and the unique key)
DROP INDEX IF EXISTS public.idx_invoice_expense_items_cashbook_entry_id;    -- covered by unique invoice_expense_items_cashbook_entry_id_key
DROP INDEX IF EXISTS public.idx_invoice_expense_items_invoice;              -- same as idx_invoice_expense_items_invoice_id
DROP INDEX IF EXISTS public.task_assignments_employee_idx;                  -- same as idx_task_assignments_employee_id
