-- Undo 20261214100000_next_cqid_skips_used_ids: the plain counter, as before.
CREATE OR REPLACE FUNCTION public.next_cqid()
RETURNS text
LANGUAGE sql
AS $$
  SELECT 'CQID' || LPAD(nextval('cqid_seq')::text, 3, '0')
$$;
