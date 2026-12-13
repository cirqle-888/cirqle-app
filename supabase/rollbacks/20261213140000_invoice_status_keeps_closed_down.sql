-- Rollback for 20261213140000_invoice_status_keeps_closed.
--
-- Puts back the previous definitions (from 20261022120000 and 20260717120000):
-- allocation changes can again move a cancelled / bad-debt invoice to
-- partial, paid or overdue. Statuses already stored are not touched.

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

    IF paid_ccy >= inv_total AND inv_total > 0 THEN
        new_status := 'paid';
    ELSIF paid_ccy > 0 THEN
        new_status := 'partial';
    ELSIF inv_due IS NOT NULL AND inv_due < current_date THEN
        new_status := 'overdue';
    ELSE
        IF inv_status IN ('draft', 'reviewed', 'cancelled', 'bad_debt') THEN
            new_status := inv_status;
        ELSE
            new_status := 'sent';
        END IF;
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
