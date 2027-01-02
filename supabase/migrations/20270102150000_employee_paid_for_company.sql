-- Employee credit, the other way round: money an employee GAVE the company.
--
-- credit_ledger already records money the company gave an employee (Credit
-- Given) and how it came back. Nothing recorded the reverse: an employee who
-- pays a company bill from their own pocket, or lends the company cash, and
-- is owed it until the company pays it back. This table holds only that.
--
--   paid_for_company  the employee paid or lent this much; the company owes it
--   paid_back         the company paid some or all of it back
--
-- Owed to the employee = paid_for_company − paid_back, per person.
--
-- A memo, like credit_ledger rows written from the Credits tab: it moves no
-- Cash Book money and is not an expense. The bill itself still goes in the
-- Cash Book once (that is what puts it in P&L).
--
-- A separate table on purpose: credit_ledger is read by profit sharing, the
-- dashboard and client FIFO, which count its types as money owed TO the
-- company. Adding the reverse there would be miscounted by all of them.
--
-- Safe to run twice. Undo: supabase/rollbacks/20270102150000_employee_paid_for_company_down.sql

CREATE TABLE IF NOT EXISTS public.employee_paid_for_company (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  entry_type  text NOT NULL CHECK (entry_type IN ('paid_for_company', 'paid_back')),
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  entry_date  date NOT NULL DEFAULT current_date,
  notes       text,
  created_by  uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employee_paid_for_company_employee
  ON public.employee_paid_for_company (employee_id, entry_date);

-- Same rules as credit_ledger: payroll.view reads, payroll.edit writes.
-- The app itself reads and writes with the service role after its own checks.
ALTER TABLE public.employee_paid_for_company ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "employee_paid_select" ON public.employee_paid_for_company;
CREATE POLICY "employee_paid_select"
  ON public.employee_paid_for_company FOR SELECT
  USING (has_permission(auth.uid(), 'payroll.view'));

DROP POLICY IF EXISTS "employee_paid_write" ON public.employee_paid_for_company;
CREATE POLICY "employee_paid_write"
  ON public.employee_paid_for_company FOR ALL
  USING (has_permission(auth.uid(), 'payroll.edit'))
  WITH CHECK (has_permission(auth.uid(), 'payroll.edit'));

COMMENT ON TABLE public.employee_paid_for_company IS
  'Money an employee paid or lent for the company (paid_for_company) and what the company paid back (paid_back). Owed to the employee = the first minus the second.';
