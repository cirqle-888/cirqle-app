-- ============================================================================
-- System status — what the admin's "System status" page reads.
--
-- Two things live outside the tables PostgREST serves: how much each storage
-- bucket holds (storage.objects), and how large the database and its tables
-- are (pg_catalog). Both are read here, in one function, so the page makes a
-- single call.
--
-- SECURITY DEFINER because storage.objects and pg_class are not readable by
-- the app's roles. It returns sizes and row counts only — never a file name,
-- a path, or any row of data. Execution is granted to service_role alone, so
-- it can only be reached through a server action, which checks for an admin
-- first. anon and authenticated are refused outright.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.system_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage
AS $$
  SELECT jsonb_build_object(
    'measuredAt', now(),
    'databaseBytes', pg_database_size(current_database()),
    'buckets', COALESCE((
      SELECT jsonb_agg(b ORDER BY b->>'bucket')
      FROM (
        SELECT jsonb_build_object(
                 'bucket', buckets.id,
                 'public', buckets.public,
                 'fileSizeLimit', buckets.file_size_limit,
                 'files', count(objects.id),
                 'bytes', COALESCE(sum((objects.metadata->>'size')::bigint), 0)
               ) AS b
        FROM storage.buckets
        LEFT JOIN storage.objects ON objects.bucket_id = buckets.id
        GROUP BY buckets.id, buckets.public, buckets.file_size_limit
      ) AS per_bucket
    ), '[]'::jsonb),
    -- Row counts are the planner's estimate, not an exact count: an exact one
    -- means reading every table in full, which is not worth it for a status
    -- page. The page labels them as estimates.
    'tables', COALESCE((
      SELECT jsonb_agg(t ORDER BY (t->>'bytes')::bigint DESC)
      FROM (
        SELECT jsonb_build_object(
                 'table', c.relname,
                 'rows', GREATEST(c.reltuples, 0)::bigint,
                 'bytes', pg_total_relation_size(c.oid)::bigint
               ) AS t
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY pg_total_relation_size(c.oid) DESC
        LIMIT 25
      ) AS biggest
    ), '[]'::jsonb)
  );
$$;

REVOKE ALL ON FUNCTION public.system_status() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.system_status() TO service_role;
