-- ============================================================================
-- Who may CHANGE these tables with a staff login, outside the app's own checks.
--
-- Each had a rule saying "any signed-in person may do anything", so a staff
-- login used directly against the database could change clients, quotations or
-- money allocations whatever the person's designation. Writing now needs a
-- permission the matching screen already asks for (admins always pass).
--
-- READING is unchanged on purpose: a refused read shows as missing numbers,
-- not as an error, so it needs its own step with each screen checked.
-- The server's own key is not affected by any of this.
--
-- Safe to run twice. Undo: supabase/rollbacks/20261222110000_staff_write_rules_down.sql
-- ============================================================================

-- True when the signed-in person holds any of these permissions.
CREATE OR REPLACE FUNCTION public.has_any_permission(perm_keys text[])
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM unnest(perm_keys) k WHERE public.has_permission(auth.uid(), k))
$$;
REVOKE ALL ON FUNCTION public.has_any_permission(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_any_permission(text[]) TO authenticated, service_role;


-- clients
DROP POLICY IF EXISTS "clients_authenticated" ON public.clients;
DROP POLICY IF EXISTS clients_staff_read ON public.clients;
CREATE POLICY clients_staff_read ON public.clients FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS clients_staff_insert ON public.clients;
CREATE POLICY clients_staff_insert ON public.clients FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['clients.create', 'clients.edit', 'clients.create_draft', 'billing.edit', 'settings.access'])));
DROP POLICY IF EXISTS clients_staff_update ON public.clients;
CREATE POLICY clients_staff_update ON public.clients FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['clients.create', 'clients.edit', 'clients.create_draft', 'billing.edit', 'settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['clients.create', 'clients.edit', 'clients.create_draft', 'billing.edit', 'settings.access'])));
DROP POLICY IF EXISTS clients_staff_delete ON public.clients;
CREATE POLICY clients_staff_delete ON public.clients FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['clients.create', 'clients.edit', 'clients.create_draft', 'billing.edit', 'settings.access'])));

-- quotations
DROP POLICY IF EXISTS "quotations_authenticated" ON public.quotations;
DROP POLICY IF EXISTS quotations_staff_read ON public.quotations;
CREATE POLICY quotations_staff_read ON public.quotations FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS quotations_staff_insert ON public.quotations;
CREATE POLICY quotations_staff_insert ON public.quotations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit'])));
DROP POLICY IF EXISTS quotations_staff_update ON public.quotations;
CREATE POLICY quotations_staff_update ON public.quotations FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit'])));
DROP POLICY IF EXISTS quotations_staff_delete ON public.quotations;
CREATE POLICY quotations_staff_delete ON public.quotations FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit'])));

-- quotation_items
DROP POLICY IF EXISTS "quotation_items_authenticated" ON public.quotation_items;
DROP POLICY IF EXISTS quotation_items_staff_read ON public.quotation_items;
CREATE POLICY quotation_items_staff_read ON public.quotation_items FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS quotation_items_staff_insert ON public.quotation_items;
CREATE POLICY quotation_items_staff_insert ON public.quotation_items FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit'])));
DROP POLICY IF EXISTS quotation_items_staff_update ON public.quotation_items;
CREATE POLICY quotation_items_staff_update ON public.quotation_items FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit'])));
DROP POLICY IF EXISTS quotation_items_staff_delete ON public.quotation_items;
CREATE POLICY quotation_items_staff_delete ON public.quotation_items FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit'])));

-- discount_logs
DROP POLICY IF EXISTS "discount_logs_authenticated" ON public.discount_logs;
DROP POLICY IF EXISTS discount_logs_staff_read ON public.discount_logs;
CREATE POLICY discount_logs_staff_read ON public.discount_logs FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS discount_logs_staff_insert ON public.discount_logs;
CREATE POLICY discount_logs_staff_insert ON public.discount_logs FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));
DROP POLICY IF EXISTS discount_logs_staff_update ON public.discount_logs;
CREATE POLICY discount_logs_staff_update ON public.discount_logs FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));
DROP POLICY IF EXISTS discount_logs_staff_delete ON public.discount_logs;
CREATE POLICY discount_logs_staff_delete ON public.discount_logs FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));

-- invoice_change_logs
DROP POLICY IF EXISTS "invoice_change_logs_authenticated" ON public.invoice_change_logs;
DROP POLICY IF EXISTS invoice_change_logs_staff_read ON public.invoice_change_logs;
CREATE POLICY invoice_change_logs_staff_read ON public.invoice_change_logs FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS invoice_change_logs_staff_insert ON public.invoice_change_logs;
CREATE POLICY invoice_change_logs_staff_insert ON public.invoice_change_logs FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));
DROP POLICY IF EXISTS invoice_change_logs_staff_update ON public.invoice_change_logs;
CREATE POLICY invoice_change_logs_staff_update ON public.invoice_change_logs FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));
DROP POLICY IF EXISTS invoice_change_logs_staff_delete ON public.invoice_change_logs;
CREATE POLICY invoice_change_logs_staff_delete ON public.invoice_change_logs FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow'])));

-- invoice_expense_items
DROP POLICY IF EXISTS "authenticated all" ON public.invoice_expense_items;
DROP POLICY IF EXISTS invoice_expense_items_staff_read ON public.invoice_expense_items;
CREATE POLICY invoice_expense_items_staff_read ON public.invoice_expense_items FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS invoice_expense_items_staff_insert ON public.invoice_expense_items;
CREATE POLICY invoice_expense_items_staff_insert ON public.invoice_expense_items FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow', 'cashbook.edit'])));
DROP POLICY IF EXISTS invoice_expense_items_staff_update ON public.invoice_expense_items;
CREATE POLICY invoice_expense_items_staff_update ON public.invoice_expense_items FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow', 'cashbook.edit']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow', 'cashbook.edit'])));
DROP POLICY IF EXISTS invoice_expense_items_staff_delete ON public.invoice_expense_items;
CREATE POLICY invoice_expense_items_staff_delete ON public.invoice_expense_items FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'billing.view_workflow', 'cashbook.edit'])));

-- cashbook_payroll_allocations
DROP POLICY IF EXISTS "cashbook_payroll_allocations_authenticated" ON public.cashbook_payroll_allocations;
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_read ON public.cashbook_payroll_allocations;
CREATE POLICY cashbook_payroll_allocations_staff_read ON public.cashbook_payroll_allocations FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_insert ON public.cashbook_payroll_allocations;
CREATE POLICY cashbook_payroll_allocations_staff_insert ON public.cashbook_payroll_allocations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'payroll.edit', 'payroll.mark_paid'])));
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_update ON public.cashbook_payroll_allocations;
CREATE POLICY cashbook_payroll_allocations_staff_update ON public.cashbook_payroll_allocations FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'payroll.edit', 'payroll.mark_paid']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'payroll.edit', 'payroll.mark_paid'])));
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_delete ON public.cashbook_payroll_allocations;
CREATE POLICY cashbook_payroll_allocations_staff_delete ON public.cashbook_payroll_allocations FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'payroll.edit', 'payroll.mark_paid'])));

-- services
DROP POLICY IF EXISTS "services_authenticated" ON public.services;
DROP POLICY IF EXISTS services_staff_read ON public.services;
CREATE POLICY services_staff_read ON public.services FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS services_staff_insert ON public.services;
CREATE POLICY services_staff_insert ON public.services FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'tasks.view_pricing', 'settings.access'])));
DROP POLICY IF EXISTS services_staff_update ON public.services;
CREATE POLICY services_staff_update ON public.services FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'tasks.view_pricing', 'settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['billing.edit', 'tasks.view_pricing', 'settings.access'])));
DROP POLICY IF EXISTS services_staff_delete ON public.services;
CREATE POLICY services_staff_delete ON public.services FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['billing.edit', 'tasks.view_pricing', 'settings.access'])));

-- parameters
DROP POLICY IF EXISTS "parameters_authenticated" ON public.parameters;
DROP POLICY IF EXISTS parameters_staff_read ON public.parameters;
CREATE POLICY parameters_staff_read ON public.parameters FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS parameters_staff_insert ON public.parameters;
CREATE POLICY parameters_staff_insert ON public.parameters FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS parameters_staff_update ON public.parameters;
CREATE POLICY parameters_staff_update ON public.parameters FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS parameters_staff_delete ON public.parameters;
CREATE POLICY parameters_staff_delete ON public.parameters FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access'])));

-- contribution_groups
DROP POLICY IF EXISTS "contribution_groups_authenticated" ON public.contribution_groups;
DROP POLICY IF EXISTS contribution_groups_staff_read ON public.contribution_groups;
CREATE POLICY contribution_groups_staff_read ON public.contribution_groups FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS contribution_groups_staff_insert ON public.contribution_groups;
CREATE POLICY contribution_groups_staff_insert ON public.contribution_groups FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS contribution_groups_staff_update ON public.contribution_groups;
CREATE POLICY contribution_groups_staff_update ON public.contribution_groups FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS contribution_groups_staff_delete ON public.contribution_groups;
CREATE POLICY contribution_groups_staff_delete ON public.contribution_groups FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access'])));

-- tools
DROP POLICY IF EXISTS "tools_authenticated" ON public.tools;
DROP POLICY IF EXISTS tools_staff_read ON public.tools;
CREATE POLICY tools_staff_read ON public.tools FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS tools_staff_insert ON public.tools;
CREATE POLICY tools_staff_insert ON public.tools FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS tools_staff_update ON public.tools;
CREATE POLICY tools_staff_update ON public.tools FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS tools_staff_delete ON public.tools;
CREATE POLICY tools_staff_delete ON public.tools FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access'])));

-- cashbook_invoice_allocations
DROP POLICY IF EXISTS "Enable insert access for authenticated users" ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS "Enable update access for authenticated users" ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS "Enable delete access for authenticated users" ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_insert ON public.cashbook_invoice_allocations;
CREATE POLICY cashbook_invoice_allocations_staff_insert ON public.cashbook_invoice_allocations FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'billing.edit'])));
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_update ON public.cashbook_invoice_allocations;
CREATE POLICY cashbook_invoice_allocations_staff_update ON public.cashbook_invoice_allocations FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'billing.edit']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'billing.edit'])));
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_delete ON public.cashbook_invoice_allocations;
CREATE POLICY cashbook_invoice_allocations_staff_delete ON public.cashbook_invoice_allocations FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['cashbook.edit', 'billing.edit'])));

-- group_services
DROP POLICY IF EXISTS "Enable all access for admin users" ON public.group_services;
DROP POLICY IF EXISTS group_services_staff_insert ON public.group_services;
CREATE POLICY group_services_staff_insert ON public.group_services FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS group_services_staff_update ON public.group_services;
CREATE POLICY group_services_staff_update ON public.group_services FOR UPDATE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access']))) WITH CHECK ((SELECT public.has_any_permission(ARRAY['settings.access'])));
DROP POLICY IF EXISTS group_services_staff_delete ON public.group_services;
CREATE POLICY group_services_staff_delete ON public.group_services FOR DELETE TO authenticated
  USING ((SELECT public.has_any_permission(ARRAY['settings.access'])));
