-- ============================================================================
-- Employee credit, the other way round: money an employee GAVE the company
-- ============================================================================
-- credit_ledger already records money the company gave an employee (Credit
-- Given) and how it came back. Nothing recorded the reverse: an employee who
-- pays a company bill from their own pocket, or lends the company cash, and is
-- owed it until the company pays it back. This table holds only that.
--
--   paid_for_company  the employee paid or lent this much; the company owes it
--   paid_back         the company paid some or all of it back
--
-- Owed to the employee = paid_for_company minus paid_back, per person.
--
-- A record of who owes whom, nothing more: it moves no Cash Book money and is
-- not an expense. The bill itself still goes in the Cash Book once (that is
-- what puts it in P&L).
--
-- A separate table on purpose: credit_ledger is read by profit sharing, the
-- dashboard and the Cash Book, which take its rows as money owed TO the
-- company. The reverse in the same table would be miscounted there.
--
-- Additive, and safe to run twice. Adds one empty table; changes no row.
-- Server-only, like the other recent tables: RLS on, no browser grants. The app
-- reads and writes it with the service role after its own permission checks.
-- Undo: supabase/rollbacks/20270102150000_employee_paid_for_company_down.sql
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.employee_paid_for_company (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  employee_id UUID NOT NULL REFERENCES public.employees(id) ON DELETE RESTRICT,
  entry_type  TEXT NOT NULL CHECK (entry_type IN ('paid_for_company', 'paid_back')),
  amount      NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  entry_date  DATE NOT NULL DEFAULT current_date,
  notes       TEXT,
  created_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_employee_paid_for_company_employee
  ON public.employee_paid_for_company (employee_id, entry_date);

ALTER TABLE public.employee_paid_for_company ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.employee_paid_for_company FROM anon, authenticated;

COMMENT ON TABLE public.employee_paid_for_company IS
  'Money an employee paid or lent for the company (paid_for_company) and what the company paid back (paid_back). Owed to the employee = the first minus the second. Server-only.';

NOTIFY pgrst, 'reload schema';

COMMIT;
