-- ============================================================================
-- Social publishing straight from an approved chat design
-- ============================================================================
-- Additive and idempotent. NOT applied to the live database by this change:
-- run it in the Supabase SQL editor when the owner says so. Rollback:
-- supabase/rollback/20261225120000_chat_social_publishing_down.sql
--
-- ONE publishing model: every real delivery (one account + one placement) is
-- still a social_posts row, so the calendar, the publisher and reports keep
-- working. What is new:
--   social_publish_groups      one "publish this approved design" intent: the
--                              message, the approval version, the ordered
--                              attachments, the client, the plan item, who.
--                              Needed because one design can become several
--                              deliveries (IG feed + FB photo + IG Story), and
--                              the bubble, the queue and reports need to see
--                              them as one thing with individual outcomes.
--   social_posts (+columns)    group link, private media refs, approval version,
--                              timezone, a lease + stage machine for the
--                              dispatcher, provider ids saved as early as
--                              possible, per-destination idempotency key.
--   social_publish_presets     per-client defaults set once (accounts, zone…).
--   social_caption_cache       one generation per client+source+language+placement.
--   social_dispatch_heartbeat  one row, updated every run: last run, last ok,
--                              backlog age. Cheap health signal.
--
-- Deliveries made from chat leave social_posts.calendar_item_id NULL on
-- purpose: the manual posting queue reads ONE row per calendar item with
-- maybeSingle(). The plan link lives on the group instead (calendar_item_id),
-- and the queue reads groups to show the item as scheduled from chat.
-- ============================================================================

BEGIN;

-- ── 1. Groups ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.social_publish_groups (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id          UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  conversation_id    UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  message_id         UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  -- The approval this intent rests on: messages.metadata.decision.at.
  approval_at        TIMESTAMPTZ,
  approval_by        UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  attachment_ids     UUID[] NOT NULL DEFAULT '{}',
  calendar_item_id   UUID REFERENCES public.social_calendar_items(id) ON DELETE SET NULL,
  work_kind          TEXT CHECK (work_kind IN ('task','request')),
  work_id            UUID,
  timezone           TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  -- draft | awaiting_approval | scheduled | needs_review | cancelled | done
  status             TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','awaiting_approval','scheduled','needs_review','cancelled','done')),
  -- The reviewed copy as last saved (shared text, per-platform overrides).
  copy               JSONB NOT NULL DEFAULT '{}',
  -- The click that created it: a retried click finds this row.
  command_key        TEXT NOT NULL UNIQUE,
  -- A deliberate repost of something already published.
  repost_of          UUID REFERENCES public.social_publish_groups(id) ON DELETE SET NULL,
  created_by         UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  submitted_by       UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  confirmed_by       UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  confirmed_at       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS social_publish_groups_message_idx ON public.social_publish_groups (message_id);
CREATE INDEX IF NOT EXISTS social_publish_groups_item_idx ON public.social_publish_groups (calendar_item_id) WHERE calendar_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_publish_groups_client_idx ON public.social_publish_groups (client_id, created_at DESC);
-- At most one OPEN intent per approved message version. A second click reopens it.
CREATE UNIQUE INDEX IF NOT EXISTS social_publish_groups_open_uq
  ON public.social_publish_groups (message_id, approval_at)
  WHERE status IN ('draft','awaiting_approval','scheduled') AND repost_of IS NULL;

DROP TRIGGER IF EXISTS update_social_publish_groups_modtime ON public.social_publish_groups;
CREATE TRIGGER update_social_publish_groups_modtime
  BEFORE UPDATE ON public.social_publish_groups FOR EACH ROW EXECUTE FUNCTION update_updated_at();
ALTER TABLE public.social_publish_groups ENABLE ROW LEVEL SECURITY;  -- server-only (service role)

-- ── 2. Deliveries: social_posts gains what the dispatcher needs ─────────────
ALTER TABLE public.social_posts
  ADD COLUMN IF NOT EXISTS group_id              UUID REFERENCES public.social_publish_groups(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source_message_id     UUID,
  ADD COLUMN IF NOT EXISTS source_approval_at    TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS media_refs            JSONB,
  ADD COLUMN IF NOT EXISTS timezone              TEXT,
  ADD COLUMN IF NOT EXISTS expires_on            DATE,
  ADD COLUMN IF NOT EXISTS dispatch_stage        TEXT
    CHECK (dispatch_stage IS NULL OR dispatch_stage IN ('queued','container','submitting','checking','published')),
  ADD COLUMN IF NOT EXISTS provider_ids          JSONB,
  ADD COLUMN IF NOT EXISTS lease_owner           TEXT,
  ADD COLUMN IF NOT EXISTS lease_until           TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS version               INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS next_attempt_at       TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS check_attempts        INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS dispatch_started_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provider_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS needs_review_reason   TEXT,
  ADD COLUMN IF NOT EXISTS comment_status        TEXT,
  ADD COLUMN IF NOT EXISTS idempotency_key       TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS social_posts_idempotency_uq ON public.social_posts (idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_posts_group_idx ON public.social_posts (group_id) WHERE group_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_posts_source_msg_idx ON public.social_posts (source_message_id) WHERE source_message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_posts_lease_idx ON public.social_posts (lease_until) WHERE status = 'publishing';

-- Two honest new states: the design changed under a schedule, and a format
-- that has no API here and needs a person at the time. The whole list is
-- re-stated (Postgres cannot add a value to a CHECK), so every state the app
-- already writes stays in it: 'changes_requested' is what the feed planner
-- and the client's feed link save (20260814160000_feed_planner.sql).
ALTER TABLE public.social_posts DROP CONSTRAINT IF EXISTS social_posts_status_check;
ALTER TABLE public.social_posts ADD CONSTRAINT social_posts_status_check
  CHECK (status IN ('draft','awaiting_approval','changes_requested','approved','scheduled','publishing','published','failed','cancelled','needs_review','manual_required'));

-- ── 3. Per-client publishing defaults ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.social_publish_presets (
  client_id          UUID PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  ig_account_id      UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  fb_account_id      UUID REFERENCES public.social_accounts(id) ON DELETE SET NULL,
  default_placement  TEXT CHECK (default_placement IN ('feed','carousel','reel','story')),
  language           TEXT,
  timezone           TEXT,
  caption_tone       TEXT,
  cta                TEXT,
  -- 'approver' (an employee with social.approve confirms) or 'client' (client sign-off needed first)
  approval_policy    TEXT NOT NULL DEFAULT 'approver' CHECK (approval_policy IN ('approver','client')),
  ai_captions        BOOLEAN NOT NULL DEFAULT TRUE,
  publishing_paused  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by         UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
DROP TRIGGER IF EXISTS update_social_publish_presets_modtime ON public.social_publish_presets;
CREATE TRIGGER update_social_publish_presets_modtime
  BEFORE UPDATE ON public.social_publish_presets FOR EACH ROW EXECUTE FUNCTION update_updated_at();
ALTER TABLE public.social_publish_presets ENABLE ROW LEVEL SECURITY;

-- ── 4. Caption cache ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.social_caption_cache (
  cache_key   TEXT PRIMARY KEY,
  client_id   UUID REFERENCES public.clients(id) ON DELETE CASCADE,
  result      JSONB NOT NULL,
  created_by  UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_caption_cache_client_idx ON public.social_caption_cache (client_id, created_at DESC);
ALTER TABLE public.social_caption_cache ENABLE ROW LEVEL SECURITY;

-- ── 5. Scheduler heartbeat ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.social_dispatch_heartbeat (
  id              TEXT PRIMARY KEY DEFAULT 'social-dispatch',
  last_run_at     TIMESTAMPTZ,
  last_ok_at      TIMESTAMPTZ,
  last_error      TEXT,
  last_summary    JSONB,
  runs            BIGINT NOT NULL DEFAULT 0
);
ALTER TABLE public.social_dispatch_heartbeat ENABLE ROW LEVEL SECURITY;

-- ── 6. Claim due work atomically ────────────────────────────────────────────
-- Due scheduled rows, plus in-flight rows whose lease has expired (resume /
-- reconcile). A row being published inline by the old "Publish now" path has
-- lease_until NULL and is never taken. At most p_per_account per account per
-- run, so one slow Reel cannot hold back every other client.
CREATE OR REPLACE FUNCTION public.claim_due_social_posts(
  p_now TIMESTAMPTZ, p_limit INT, p_owner TEXT, p_lease_seconds INT, p_per_account INT
) RETURNS SETOF public.social_posts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT p.id, p.account_id, p.scheduled_at
      FROM public.social_posts p
     WHERE p.deleted_at IS NULL
       AND p.account_id IS NOT NULL
       AND COALESCE(p.next_attempt_at, '-infinity'::timestamptz) <= p_now
       AND (
         (p.status = 'scheduled' AND p.scheduled_at <= p_now AND p.external_media_id IS NULL)
         OR (p.status = 'publishing' AND p.lease_until IS NOT NULL AND p.lease_until < p_now)
       )
     ORDER BY p.scheduled_at NULLS FIRST
     LIMIT GREATEST(p_limit * 5, 50)
     FOR UPDATE SKIP LOCKED
  ), fair AS (
    SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY scheduled_at) AS rn, scheduled_at
      FROM due
  ), picked AS (
    SELECT id FROM fair WHERE rn <= p_per_account ORDER BY scheduled_at NULLS FIRST LIMIT p_limit
  )
  UPDATE public.social_posts s
     SET status = 'publishing',
         dispatch_stage = COALESCE(s.dispatch_stage, 'queued'),
         lease_owner = p_owner,
         lease_until = p_now + make_interval(secs => p_lease_seconds),
         version = s.version + 1
    FROM picked
   WHERE s.id = picked.id
  RETURNING s.*;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_due_social_posts(TIMESTAMPTZ, INT, TEXT, INT, INT) FROM PUBLIC, anon, authenticated;

-- Oldest due-but-waiting delivery, for the health indicator.
CREATE OR REPLACE FUNCTION public.social_dispatch_backlog(p_now TIMESTAMPTZ)
RETURNS TABLE (due_count BIGINT, oldest_due TIMESTAMPTZ)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT count(*), min(scheduled_at)
    FROM public.social_posts
   WHERE deleted_at IS NULL AND status = 'scheduled' AND scheduled_at <= p_now
$$;
REVOKE ALL ON FUNCTION public.social_dispatch_backlog(TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;

-- ── 7. A changed decision stops pending use of the old design ───────────────
-- Undo approval, Needs changes, or a new approval (a different decision.at)
-- moves every not-yet-submitted delivery made from the old approval to
-- needs_review. Reapproval never re-arms it: the times differ. Rows already
-- handed to Meta are left for the dispatcher to reconcile honestly.
-- Fires only when the decision itself changes, so ordinary message edits,
-- reactions and receipts cost nothing.
CREATE OR REPLACE FUNCTION public.social_posts_follow_decision()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_status TEXT := NEW.metadata -> 'decision' ->> 'status';
  v_at     TIMESTAMPTZ := NULLIF(NEW.metadata -> 'decision' ->> 'at', '')::timestamptz;
BEGIN
  UPDATE public.social_posts p
     SET status = 'needs_review',
         needs_review_reason = 'approval_changed',
         publish_error = 'The approval on this design changed. Review the design and confirm again.'
   WHERE p.source_message_id = NEW.id
     AND p.deleted_at IS NULL
     AND p.status IN ('draft','awaiting_approval','approved','scheduled','manual_required')
     AND (v_status IS DISTINCT FROM 'approved' OR v_at IS DISTINCT FROM p.source_approval_at);
  UPDATE public.social_publish_groups g
     SET status = 'needs_review'
   WHERE g.message_id = NEW.id
     AND g.status IN ('draft','awaiting_approval','scheduled')
     AND (v_status IS DISTINCT FROM 'approved' OR v_at IS DISTINCT FROM g.approval_at);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS social_posts_follow_decision_tr ON public.messages;
CREATE TRIGGER social_posts_follow_decision_tr
  AFTER UPDATE OF metadata ON public.messages
  FOR EACH ROW
  WHEN ((OLD.metadata -> 'decision') IS DISTINCT FROM (NEW.metadata -> 'decision'))
  EXECUTE FUNCTION public.social_posts_follow_decision();

-- A deleted message stops its pending deliveries too.
CREATE OR REPLACE FUNCTION public.social_posts_follow_message_delete()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.social_posts
     SET status = 'needs_review', needs_review_reason = 'source_removed',
         publish_error = 'The design message was deleted.'
   WHERE source_message_id = NEW.id AND deleted_at IS NULL
     AND status IN ('draft','awaiting_approval','approved','scheduled','manual_required');
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS social_posts_follow_message_delete_tr ON public.messages;
CREATE TRIGGER social_posts_follow_message_delete_tr
  AFTER UPDATE OF deleted_at ON public.messages
  FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
  EXECUTE FUNCTION public.social_posts_follow_message_delete();

COMMIT;
