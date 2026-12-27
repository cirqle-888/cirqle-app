-- ============================================================================
-- The app hands the database what it needs to call the app.
--
-- The database wakes the app once a minute (pg_cron + pg_net:
-- supabase/optional/pg_cron_minute_tick.sql for chat reminders and scheduled
-- messages, supabase/optional/social_dispatch_minute.sql for scheduled social
-- posts). For that it keeps two values in Vault: the app's address
-- (cirqle_app_url) and the bearer token the app expects on /api/cron/*
-- (cirqle_cron_secret).
--
-- Both had to be pasted in by hand, and the token cannot be copied from where
-- it lives: the host stores it write-only. A run of the optional file with its
-- placeholders still in it leaves Vault holding the placeholders, and the
-- minute job then fails on every run without anyone seeing it.
--
-- With this function the app, the one place that knows both values, writes
-- them itself: once a day, from its own daily run on the live site
-- (src/lib/cron/caller-sync.ts, called by /api/cron/tick). Nothing is pasted,
-- and a changed token follows by itself the next day.
--
-- What it can do: set these two named Vault entries. It never returns either
-- value, and it refuses anything that looks like a placeholder.
-- Who can call it: service_role only (the app's server side).
--
-- Additive: one function, no table, no row changed until the app calls it.
-- Rollback: supabase/rollback/20261227090000_cron_caller_sync_down.sql
-- ============================================================================

CREATE OR REPLACE FUNCTION public.sync_cron_caller(p_app_url TEXT, p_secret TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id UUID;
  v_now TEXT;
  v_url_changed BOOLEAN := FALSE;
  v_token_changed BOOLEAN := FALSE;
BEGIN
  -- An address the minute job can call: https, a host name, no path.
  IF p_app_url IS NULL OR p_app_url !~ '^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$' THEN
    RAISE EXCEPTION 'sync_cron_caller: the app address must be an https origin with no path' USING ERRCODE = '22023';
  END IF;
  -- A token, not a placeholder: long enough, no spaces, no angle brackets.
  IF p_secret IS NULL OR length(p_secret) < 16 OR p_secret ~ '[[:space:]<>]' THEN
    RAISE EXCEPTION 'sync_cron_caller: the token is missing, too short or a placeholder' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_id FROM vault.secrets WHERE name = 'cirqle_app_url';
  IF v_id IS NULL THEN
    PERFORM vault.create_secret(p_app_url, 'cirqle_app_url', 'Where the Cirqle app is served');
    v_url_changed := TRUE;
  ELSE
    SELECT decrypted_secret INTO v_now FROM vault.decrypted_secrets WHERE id = v_id;
    IF v_now IS DISTINCT FROM p_app_url THEN
      PERFORM vault.update_secret(v_id, p_app_url);
      v_url_changed := TRUE;
    END IF;
  END IF;

  v_id := NULL;
  SELECT id INTO v_id FROM vault.secrets WHERE name = 'cirqle_cron_secret';
  IF v_id IS NULL THEN
    PERFORM vault.create_secret(p_secret, 'cirqle_cron_secret', 'Bearer token the app expects on /api/cron/*');
    v_token_changed := TRUE;
  ELSE
    SELECT decrypted_secret INTO v_now FROM vault.decrypted_secrets WHERE id = v_id;
    IF v_now IS DISTINCT FROM p_secret THEN
      PERFORM vault.update_secret(v_id, p_secret);
      v_token_changed := TRUE;
    END IF;
  END IF;

  -- Whether anything changed, and nothing else: neither value is given back.
  RETURN jsonb_build_object('app_url_changed', v_url_changed, 'token_changed', v_token_changed);
END;
$$;

-- New functions in public are open to every signed-in user by default.
REVOKE ALL ON FUNCTION public.sync_cron_caller(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sync_cron_caller(TEXT, TEXT) TO service_role;

COMMENT ON FUNCTION public.sync_cron_caller(TEXT, TEXT) IS
  'Called by the app on its daily run: keeps the address and token the minute jobs use (Vault) in step with the app. service_role only; returns only whether something changed.';
