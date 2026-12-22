-- Undo 20261222110000_staff_write_rules.sql: back to "any signed-in person".


-- clients
DROP POLICY IF EXISTS clients_staff_read ON public.clients;
DROP POLICY IF EXISTS clients_staff_insert ON public.clients;
DROP POLICY IF EXISTS clients_staff_update ON public.clients;
DROP POLICY IF EXISTS clients_staff_delete ON public.clients;
DROP POLICY IF EXISTS "clients_authenticated" ON public.clients;
CREATE POLICY "clients_authenticated" ON public.clients FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- quotations
DROP POLICY IF EXISTS quotations_staff_read ON public.quotations;
DROP POLICY IF EXISTS quotations_staff_insert ON public.quotations;
DROP POLICY IF EXISTS quotations_staff_update ON public.quotations;
DROP POLICY IF EXISTS quotations_staff_delete ON public.quotations;
DROP POLICY IF EXISTS "quotations_authenticated" ON public.quotations;
CREATE POLICY "quotations_authenticated" ON public.quotations FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- quotation_items
DROP POLICY IF EXISTS quotation_items_staff_read ON public.quotation_items;
DROP POLICY IF EXISTS quotation_items_staff_insert ON public.quotation_items;
DROP POLICY IF EXISTS quotation_items_staff_update ON public.quotation_items;
DROP POLICY IF EXISTS quotation_items_staff_delete ON public.quotation_items;
DROP POLICY IF EXISTS "quotation_items_authenticated" ON public.quotation_items;
CREATE POLICY "quotation_items_authenticated" ON public.quotation_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- discount_logs
DROP POLICY IF EXISTS discount_logs_staff_read ON public.discount_logs;
DROP POLICY IF EXISTS discount_logs_staff_insert ON public.discount_logs;
DROP POLICY IF EXISTS discount_logs_staff_update ON public.discount_logs;
DROP POLICY IF EXISTS discount_logs_staff_delete ON public.discount_logs;
DROP POLICY IF EXISTS "discount_logs_authenticated" ON public.discount_logs;
CREATE POLICY "discount_logs_authenticated" ON public.discount_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- invoice_change_logs
DROP POLICY IF EXISTS invoice_change_logs_staff_read ON public.invoice_change_logs;
DROP POLICY IF EXISTS invoice_change_logs_staff_insert ON public.invoice_change_logs;
DROP POLICY IF EXISTS invoice_change_logs_staff_update ON public.invoice_change_logs;
DROP POLICY IF EXISTS invoice_change_logs_staff_delete ON public.invoice_change_logs;
DROP POLICY IF EXISTS "invoice_change_logs_authenticated" ON public.invoice_change_logs;
CREATE POLICY "invoice_change_logs_authenticated" ON public.invoice_change_logs FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- invoice_expense_items
DROP POLICY IF EXISTS invoice_expense_items_staff_read ON public.invoice_expense_items;
DROP POLICY IF EXISTS invoice_expense_items_staff_insert ON public.invoice_expense_items;
DROP POLICY IF EXISTS invoice_expense_items_staff_update ON public.invoice_expense_items;
DROP POLICY IF EXISTS invoice_expense_items_staff_delete ON public.invoice_expense_items;
DROP POLICY IF EXISTS "authenticated all" ON public.invoice_expense_items;
CREATE POLICY "authenticated all" ON public.invoice_expense_items FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- cashbook_payroll_allocations
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_read ON public.cashbook_payroll_allocations;
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_insert ON public.cashbook_payroll_allocations;
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_update ON public.cashbook_payroll_allocations;
DROP POLICY IF EXISTS cashbook_payroll_allocations_staff_delete ON public.cashbook_payroll_allocations;
DROP POLICY IF EXISTS "cashbook_payroll_allocations_authenticated" ON public.cashbook_payroll_allocations;
CREATE POLICY "cashbook_payroll_allocations_authenticated" ON public.cashbook_payroll_allocations FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- services
DROP POLICY IF EXISTS services_staff_read ON public.services;
DROP POLICY IF EXISTS services_staff_insert ON public.services;
DROP POLICY IF EXISTS services_staff_update ON public.services;
DROP POLICY IF EXISTS services_staff_delete ON public.services;
DROP POLICY IF EXISTS "services_authenticated" ON public.services;
CREATE POLICY "services_authenticated" ON public.services FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- parameters
DROP POLICY IF EXISTS parameters_staff_read ON public.parameters;
DROP POLICY IF EXISTS parameters_staff_insert ON public.parameters;
DROP POLICY IF EXISTS parameters_staff_update ON public.parameters;
DROP POLICY IF EXISTS parameters_staff_delete ON public.parameters;
DROP POLICY IF EXISTS "parameters_authenticated" ON public.parameters;
CREATE POLICY "parameters_authenticated" ON public.parameters FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- contribution_groups
DROP POLICY IF EXISTS contribution_groups_staff_read ON public.contribution_groups;
DROP POLICY IF EXISTS contribution_groups_staff_insert ON public.contribution_groups;
DROP POLICY IF EXISTS contribution_groups_staff_update ON public.contribution_groups;
DROP POLICY IF EXISTS contribution_groups_staff_delete ON public.contribution_groups;
DROP POLICY IF EXISTS "contribution_groups_authenticated" ON public.contribution_groups;
CREATE POLICY "contribution_groups_authenticated" ON public.contribution_groups FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- tools
DROP POLICY IF EXISTS tools_staff_read ON public.tools;
DROP POLICY IF EXISTS tools_staff_insert ON public.tools;
DROP POLICY IF EXISTS tools_staff_update ON public.tools;
DROP POLICY IF EXISTS tools_staff_delete ON public.tools;
DROP POLICY IF EXISTS "tools_authenticated" ON public.tools;
CREATE POLICY "tools_authenticated" ON public.tools FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- cashbook_invoice_allocations
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_insert ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_update ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS cashbook_invoice_allocations_staff_delete ON public.cashbook_invoice_allocations;
DROP POLICY IF EXISTS "Enable insert access for authenticated users" ON public.cashbook_invoice_allocations;
CREATE POLICY "Enable insert access for authenticated users" ON public.cashbook_invoice_allocations FOR INSERT TO authenticated WITH CHECK (true);
DROP POLICY IF EXISTS "Enable update access for authenticated users" ON public.cashbook_invoice_allocations;
CREATE POLICY "Enable update access for authenticated users" ON public.cashbook_invoice_allocations FOR UPDATE TO authenticated USING (true);
DROP POLICY IF EXISTS "Enable delete access for authenticated users" ON public.cashbook_invoice_allocations;
CREATE POLICY "Enable delete access for authenticated users" ON public.cashbook_invoice_allocations FOR DELETE TO authenticated USING (true);

-- group_services
DROP POLICY IF EXISTS group_services_staff_insert ON public.group_services;
DROP POLICY IF EXISTS group_services_staff_update ON public.group_services;
DROP POLICY IF EXISTS group_services_staff_delete ON public.group_services;
DROP POLICY IF EXISTS "Enable all access for admin users" ON public.group_services;
CREATE POLICY "Enable all access for admin users" ON public.group_services FOR ALL USING (true) WITH CHECK (true);

DROP FUNCTION IF EXISTS public.has_any_permission(text[]);
