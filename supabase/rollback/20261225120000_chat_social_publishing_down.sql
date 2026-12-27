-- Rollback for 20261225120000_chat_social_publishing.sql
-- Run ONLY after the minute scheduler is off (supabase/optional/social_dispatch_minute.sql → unschedule).
-- Deliveries created from chat stay as social_posts rows; their extra columns are dropped.
-- Rows in the new states are moved to honest old ones first so the old CHECK can return.
BEGIN;
DROP TRIGGER IF EXISTS social_posts_follow_decision_tr ON public.messages;
DROP TRIGGER IF EXISTS social_posts_follow_message_delete_tr ON public.messages;
DROP FUNCTION IF EXISTS public.social_posts_follow_decision();
DROP FUNCTION IF EXISTS public.social_posts_follow_message_delete();
DROP FUNCTION IF EXISTS public.claim_due_social_posts(TIMESTAMPTZ, INT, TEXT, INT, INT);
DROP FUNCTION IF EXISTS public.social_dispatch_backlog(TIMESTAMPTZ);

UPDATE public.social_posts SET status = 'cancelled', publish_error = COALESCE(publish_error, 'Rolled back: needs review')
 WHERE status IN ('needs_review','manual_required');
ALTER TABLE public.social_posts DROP CONSTRAINT IF EXISTS social_posts_status_check;
ALTER TABLE public.social_posts ADD CONSTRAINT social_posts_status_check
  CHECK (status IN ('draft','awaiting_approval','changes_requested','approved','scheduled','publishing','published','failed','cancelled'));

DROP INDEX IF EXISTS public.social_posts_idempotency_uq;
DROP INDEX IF EXISTS public.social_posts_group_idx;
DROP INDEX IF EXISTS public.social_posts_source_msg_idx;
DROP INDEX IF EXISTS public.social_posts_lease_idx;
ALTER TABLE public.social_posts
  DROP COLUMN IF EXISTS group_id, DROP COLUMN IF EXISTS source_message_id, DROP COLUMN IF EXISTS source_approval_at,
  DROP COLUMN IF EXISTS media_refs, DROP COLUMN IF EXISTS timezone, DROP COLUMN IF EXISTS expires_on,
  DROP COLUMN IF EXISTS dispatch_stage, DROP COLUMN IF EXISTS provider_ids, DROP COLUMN IF EXISTS lease_owner,
  DROP COLUMN IF EXISTS lease_until, DROP COLUMN IF EXISTS version, DROP COLUMN IF EXISTS next_attempt_at,
  DROP COLUMN IF EXISTS check_attempts, DROP COLUMN IF EXISTS dispatch_started_at, DROP COLUMN IF EXISTS provider_confirmed_at,
  DROP COLUMN IF EXISTS needs_review_reason, DROP COLUMN IF EXISTS comment_status, DROP COLUMN IF EXISTS idempotency_key;

DROP TABLE IF EXISTS public.social_dispatch_heartbeat;
DROP TABLE IF EXISTS public.social_caption_cache;
DROP TABLE IF EXISTS public.social_publish_presets;
DROP TABLE IF EXISTS public.social_publish_groups;
COMMIT;
