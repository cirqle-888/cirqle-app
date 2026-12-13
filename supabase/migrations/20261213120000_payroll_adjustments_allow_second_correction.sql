-- Allow more than one correction per employee per closed month.
--
-- The table was UNIQUE (employee_id, source_month, source_year, reason), so
-- once a correction for a month had been paid (settled), a later change to
-- the same month could never be recorded. The app now keeps at most one OPEN
-- row per month itself (recordAdjustments updates it in place) and counts
-- settled rows as already paid, so settled history can hold several rows.
--
-- Safe to re-run: drops the constraint only if it is still there.
BEGIN;

DO $$
DECLARE c text;
BEGIN
  SELECT con.conname INTO c
  FROM pg_constraint con
  WHERE con.conrelid = 'public.payroll_adjustments'::regclass
    AND con.contype = 'u'
    AND (
      SELECT array_agg(att.attname::text ORDER BY att.attname)
      FROM unnest(con.conkey) k
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k
    ) = ARRAY['employee_id', 'reason', 'source_month', 'source_year'];
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.payroll_adjustments DROP CONSTRAINT %I', c);
  END IF;
END $$;

-- Lookups by employee and source month (detect / record) stay fast.
CREATE INDEX IF NOT EXISTS payroll_adjustments_source_idx
  ON public.payroll_adjustments (employee_id, source_year, source_month, reason);

COMMIT;
