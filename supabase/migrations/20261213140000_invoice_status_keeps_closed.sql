-- ============================================================================
-- Cancelled and written-off invoices keep their status when money moves.
--
-- recompute_invoice_from_allocations runs on every allocation insert/update/
-- delete (and when the paying Cash Book entry's amount changes). Its status
-- ladder reached the "keep draft/reviewed/cancelled/bad_debt" branch only when
-- nothing was paid AND the due date was still ahead, so correcting a payment on
-- a bad-debt invoice turned it back into 'partial', and deleting the payment of
-- a cancelled invoice due last month made it 'overdue' — back in receivables.
-- increment_invoice_paid had the same gap.
--
-- Now: cancelled / bad_debt never change status here (paid amounts still
-- update); draft / reviewed with nothing paid stay as they are even past the
-- due date. Everything else is unchanged. Safe to re-run (CREATE OR REPLACE).
-- Rollback: supabase/rollbacks/20261213140000_invoice_status_keeps_closed_down.sql
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.recompute_invoice_from_allocations(p_invoice_id uuid)
RETURNS void
SECURITY DEFINER
LANGUAGE plpgsql
AS $$
DECLARE
    total_paid_inr numeric;   -- ₹ base (sum of allocated_amount)
    inv_total      numeric;   -- invoice currency
    inv_rate       numeric;   -- rate_to_inr stamped at invoice creation
    inv_status     text;
    inv_due        date;
    paid_ccy       numeric;   -- invoice currency
    new_status     text;
BEGIN
    IF p_invoice_id IS NULL THEN RETURN; END IF;

    SELECT total_amount, coalesce(nullif(exchange_rate, 0), 1), status, due_date
      INTO inv_total, inv_rate, inv_status, inv_due
      FROM invoices
     WHERE id = p_invoice_id;

    -- ▶ What the client actually paid in the invoice's currency where known;
    --   otherwise the ₹ converted at the invoice's book rate, as before.
    SELECT coalesce(sum(allocated_amount), 0),
           round(coalesce(sum(coalesce(allocated_amount_ccy, allocated_amount / inv_rate)), 0), 2)
      INTO total_paid_inr, paid_ccy
      FROM cashbook_invoice_allocations
     WHERE invoice_id = p_invoice_id
       AND deleted_at IS NULL;

    -- ▶ A cancelled or written-off invoice keeps its status whatever happens
    --   to its allocations; only the paid amounts follow the money.
    IF inv_status IN ('cancelled', 'bad_debt') THEN
        new_status := inv_status;
    ELSIF paid_ccy >= inv_total AND inv_total > 0 THEN
        new_status := 'paid';
    ELSIF paid_ccy > 0 THEN
        new_status := 'partial';
    -- ▶ An unsent invoice with nothing paid stays draft/reviewed even when its
    --   due date has passed (checked before the overdue branch now).
    ELSIF inv_status IN ('draft', 'reviewed') THEN
        new_status := inv_status;
    ELSIF inv_due IS NOT NULL AND inv_due < current_date THEN
        new_status := 'overdue';
    ELSE
        new_status := 'sent';
    END IF;

    UPDATE invoices
       SET paid_amount     = paid_ccy,        -- invoice currency
           paid_amount_inr = total_paid_inr,  -- ₹ that actually arrived
           status          = new_status
     WHERE id = p_invoice_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_invoice_paid(
  p_invoice_id uuid,
  p_delta      numeric,
  p_delta_inr  numeric
)
RETURNS TABLE (paid_amount numeric, paid_amount_inr numeric, status text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  UPDATE public.invoices i
     SET paid_amount     = round((COALESCE(i.paid_amount, 0)     + p_delta)::numeric, 2),
         paid_amount_inr = round((COALESCE(i.paid_amount_inr, 0) + p_delta_inr)::numeric, 2),
         status = CASE
                    WHEN i.status IN ('cancelled', 'bad_debt')
                      THEN i.status
                    WHEN round((COALESCE(i.paid_amount, 0) + p_delta)::numeric, 2) >= COALESCE(i.total_amount, 0)
                      THEN 'paid'
                    WHEN round((COALESCE(i.paid_amount, 0) + p_delta)::numeric, 2) > 0
                      THEN 'partial'
                    ELSE i.status
                  END,
         updated_at = now()
   WHERE i.id = p_invoice_id
  RETURNING i.paid_amount, i.paid_amount_inr, i.status;
END;
$$;

COMMIT;
