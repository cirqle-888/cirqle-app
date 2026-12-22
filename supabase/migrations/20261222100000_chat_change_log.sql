-- ============================================================================
-- Chat: one ordered list of changes for the phone app (lib/chat/change-feed).
--
-- The phone used to ask, per chat, "what changed after this time?". A time can
-- miss a message: one saved slowly carries an earlier time than one the phone
-- already has. Here every change gets a place in a list, and a place is handed
-- out only when nothing earlier can still appear.
--
-- ORDER: by (transaction id, seq). Rows of transactions that may still be
-- running are held back (chat_feed reads below pg_snapshot_xmin), so nothing
-- can ever turn up behind a position already given out. A plain counter does
-- not promise that: 6 can be saved before 5.
--
-- kind 'message'  a message was written, edited, deleted, reacted to, read …
--                 (for a thread reply: the message it answers)
--      'chat'     the chat's own line in the list changed
--      'reset'    this person joined, left or cleared the chat: the copy on
--                 the phone starts again
-- employee_id     null = for every member; set = only for that person
--
-- Only the server reads it. Rows older than 30 days are removed daily by
-- /api/cron/cleanup-reports; a phone away longer starts again.
--
-- Safe to run twice. Undo: supabase/rollbacks/20261222100000_chat_change_log_down.sql
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.chat_changes (
  seq             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  xid             xid8 NOT NULL DEFAULT pg_current_xact_id(),
  conversation_id uuid NOT NULL,
  message_id      uuid,
  employee_id     uuid,
  kind            text NOT NULL CHECK (kind IN ('message', 'chat', 'reset')),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_changes_order_idx ON public.chat_changes (xid, seq);
CREATE INDEX IF NOT EXISTS chat_changes_created_idx ON public.chat_changes (created_at);

-- The newest transaction whose changes have been removed. One row.
CREATE TABLE IF NOT EXISTS public.chat_changes_state (
  only_row   boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  pruned_xid xid8 NOT NULL
);
INSERT INTO public.chat_changes_state (pruned_xid) VALUES ('0'::xid8) ON CONFLICT DO NOTHING;

ALTER TABLE public.chat_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_changes_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.chat_changes, public.chat_changes_state FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.chat_changes TO service_role;
GRANT SELECT, UPDATE ON public.chat_changes_state TO service_role;

-- ── Writing the list ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.chat_log_message() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE m public.messages;
BEGIN
  IF TG_OP = 'DELETE' THEN m := OLD; ELSE m := NEW; END IF;
  INSERT INTO public.chat_changes (conversation_id, message_id, kind)
  VALUES (m.conversation_id, COALESCE(m.parent_id, m.id), 'message');
  RETURN NULL;
END $$;

-- Reactions and files.
CREATE OR REPLACE FUNCTION public.chat_log_message_part() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE target uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN target := OLD.message_id; ELSE target := NEW.message_id; END IF;
  INSERT INTO public.chat_changes (conversation_id, message_id, kind)
  SELECT m.conversation_id, COALESCE(m.parent_id, m.id), 'message'
    FROM public.messages m WHERE m.id = target;
  RETURN NULL;
END $$;

-- Read, delivered and played marks: opening a chat writes up to 200 at once,
-- so one line per message, once per statement.
CREATE OR REPLACE FUNCTION public.chat_log_receipts() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.chat_changes (conversation_id, message_id, kind)
  SELECT DISTINCT m.conversation_id, COALESCE(m.parent_id, m.id), 'message'
    FROM added a JOIN public.messages m ON m.id = a.message_id;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.chat_log_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    INSERT INTO public.chat_changes (conversation_id, employee_id, kind) VALUES (OLD.conversation_id, OLD.employee_id, 'reset');
  ELSIF TG_OP = 'INSERT' THEN
    INSERT INTO public.chat_changes (conversation_id, employee_id, kind) VALUES (NEW.conversation_id, NEW.employee_id, 'reset');
  ELSIF NEW IS DISTINCT FROM OLD THEN
    INSERT INTO public.chat_changes (conversation_id, employee_id, kind) VALUES (NEW.conversation_id, NEW.employee_id, 'chat');
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.chat_log_preference() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE was timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NULL; END IF;
    was := OLD.cleared_at;
  END IF;
  INSERT INTO public.chat_changes (conversation_id, employee_id, kind)
  VALUES (NEW.conversation_id, NEW.employee_id, CASE WHEN NEW.cleared_at IS DISTINCT FROM was THEN 'reset' ELSE 'chat' END);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.chat_log_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD THEN
    INSERT INTO public.chat_changes (conversation_id, kind) VALUES (NEW.id, 'chat');
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_chat_log_message ON public.messages;
CREATE TRIGGER trg_chat_log_message AFTER INSERT OR UPDATE OR DELETE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_message();
DROP TRIGGER IF EXISTS trg_chat_log_reaction ON public.message_reactions;
CREATE TRIGGER trg_chat_log_reaction AFTER INSERT OR DELETE ON public.message_reactions
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_message_part();
DROP TRIGGER IF EXISTS trg_chat_log_attachment ON public.message_attachments;
CREATE TRIGGER trg_chat_log_attachment AFTER INSERT OR UPDATE OR DELETE ON public.message_attachments
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_message_part();
DROP TRIGGER IF EXISTS trg_chat_log_reads ON public.message_reads;
CREATE TRIGGER trg_chat_log_reads AFTER INSERT ON public.message_reads
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.chat_log_receipts();
DROP TRIGGER IF EXISTS trg_chat_log_deliveries ON public.message_deliveries;
CREATE TRIGGER trg_chat_log_deliveries AFTER INSERT ON public.message_deliveries
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.chat_log_receipts();
DROP TRIGGER IF EXISTS trg_chat_log_plays ON public.message_plays;
CREATE TRIGGER trg_chat_log_plays AFTER INSERT ON public.message_plays
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.chat_log_receipts();
DROP TRIGGER IF EXISTS trg_chat_log_member ON public.conversation_members;
CREATE TRIGGER trg_chat_log_member AFTER INSERT OR UPDATE OR DELETE ON public.conversation_members
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_member();
DROP TRIGGER IF EXISTS trg_chat_log_preference ON public.chat_conversation_preferences;
CREATE TRIGGER trg_chat_log_preference AFTER INSERT OR UPDATE ON public.chat_conversation_preferences
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_preference();
DROP TRIGGER IF EXISTS trg_chat_log_conversation ON public.conversations;
CREATE TRIGGER trg_chat_log_conversation AFTER UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.chat_log_conversation();

-- ── Reading it ──────────────────────────────────────────────────────────────

-- What changed for one person after a position ('<transaction>:<seq>').
-- No position, one too old, or one from another database: reset = true, with
-- the position to go on from. waiting = something is there already but held
-- back behind an unfinished write: ask again in a moment.
CREATE OR REPLACE FUNCTION public.chat_feed(p_employee uuid, p_after text, p_limit integer DEFAULT 200)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  snap   pg_snapshot := pg_current_snapshot();
  settled xid8 := pg_snapshot_xmin(snap);
  here   text := settled::text || ':0';
  a_xid  xid8;
  a_seq  bigint;
  found_rows jsonb;
  n      integer;
  waiting boolean;
  lim    integer := LEAST(GREATEST(COALESCE(p_limit, 200), 1), 500);
BEGIN
  IF p_after IS NULL OR p_after !~ '^[0-9]{1,19}:[0-9]{1,18}$' THEN
    RETURN jsonb_build_object('reset', true, 'more', false, 'waiting', false, 'cursor', here, 'rows', '[]'::jsonb);
  END IF;
  a_xid := split_part(p_after, ':', 1)::xid8;
  a_seq := split_part(p_after, ':', 2)::bigint;
  IF a_xid > pg_snapshot_xmax(snap)
     OR a_xid <= (SELECT s.pruned_xid FROM public.chat_changes_state s) THEN
    RETURN jsonb_build_object('reset', true, 'more', false, 'waiting', false, 'cursor', here, 'rows', '[]'::jsonb);
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('x', t.xid::text, 's', t.seq, 'c', t.conversation_id, 'm', t.message_id, 'k', t.kind)
                            ORDER BY t.xid, t.seq), '[]'::jsonb), count(*)
    INTO found_rows, n
    FROM (
      SELECT c.xid, c.seq, c.conversation_id, c.message_id, c.kind
        FROM public.chat_changes c
       WHERE (c.xid, c.seq) > (a_xid, a_seq)
         AND c.xid < settled
         AND (c.employee_id = p_employee
              OR (c.employee_id IS NULL AND EXISTS (
                    SELECT 1 FROM public.conversation_members m
                     WHERE m.conversation_id = c.conversation_id AND m.employee_id = p_employee)))
       ORDER BY c.xid, c.seq
       LIMIT lim
    ) t;

  SELECT EXISTS (
    SELECT 1 FROM public.chat_changes c
     WHERE c.xid >= settled AND (c.xid, c.seq) > (a_xid, a_seq)
       AND (c.employee_id = p_employee
            OR (c.employee_id IS NULL AND EXISTS (
                  SELECT 1 FROM public.conversation_members m
                   WHERE m.conversation_id = c.conversation_id AND m.employee_id = p_employee)))
  ) INTO waiting;

  -- Everything is read: go on from here, past other people's changes too. A
  -- position never moves back.
  IF n < lim THEN
    RETURN jsonb_build_object('reset', false, 'more', false, 'waiting', waiting, 'rows', found_rows,
      'cursor', CASE WHEN settled > a_xid THEN here
                     WHEN n > 0 THEN (found_rows -> -1 ->> 'x') || ':' || (found_rows -> -1 ->> 's')
                     ELSE p_after END);
  END IF;
  RETURN jsonb_build_object('reset', false, 'more', true, 'waiting', waiting, 'rows', found_rows,
    'cursor', (found_rows -> -1 ->> 'x') || ':' || (found_rows -> -1 ->> 's'));
END $$;

CREATE OR REPLACE FUNCTION public.chat_changes_prune(p_days integer DEFAULT 30)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE n integer; newest xid8;
BEGIN
  WITH gone AS (
    DELETE FROM public.chat_changes
     WHERE created_at < now() - make_interval(days => GREATEST(p_days, 7)) RETURNING xid
  )
  SELECT count(*), (SELECT g.xid FROM gone g ORDER BY g.xid DESC LIMIT 1) INTO n, newest FROM gone;
  IF newest IS NOT NULL THEN
    UPDATE public.chat_changes_state SET pruned_xid = newest WHERE pruned_xid < newest;
  END IF;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.chat_log_message(), public.chat_log_message_part(), public.chat_log_receipts(),
  public.chat_log_member(), public.chat_log_preference(), public.chat_log_conversation(),
  public.chat_feed(uuid, text, integer), public.chat_changes_prune(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.chat_feed(uuid, text, integer), public.chat_changes_prune(integer) TO service_role;

NOTIFY pgrst, 'reload schema';
