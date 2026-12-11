-- Rollback for 20261211120000_cashbook_bills.sql. Drops bill detail only; the
-- cash-book entries themselves (and their amounts) are untouched.
BEGIN;
DROP TABLE IF EXISTS public.cashbook_entry_attachments;
DROP TABLE IF EXISTS public.cashbook_entry_items;
DROP INDEX IF EXISTS public.cashbook_entries_task_idx;
ALTER TABLE public.cashbook_entries
  DROP COLUMN IF EXISTS task_id, DROP COLUMN IF EXISTS bill_notes, DROP COLUMN IF EXISTS paid_via,
  DROP COLUMN IF EXISTS discount, DROP COLUMN IF EXISTS bill_amount, DROP COLUMN IF EXISTS vendor;
ALTER TABLE public.brands DROP COLUMN IF EXISTS short_code;
COMMIT;
