-- ============================================================================
-- Chat: send a message on someone's behalf.
--
-- A person (the owner) may let a colleague (the delegate) send chat messages
-- as them. Everyone else in the chat sees an ordinary message from the owner.
-- Only the owner and the delegate can see who really sent it.
--
-- chat_send_as_grants   who may send as whom. The owner gives it and takes it
--                       back; no row, no sending.
-- message_send_as       one row per message sent this way: the real sender.
--                       Kept OUT of `messages` on purpose: every member of a
--                       chat can read its message rows (and receives them
--                       live), so a column there would show the real sender
--                       to all. Here, row security shows a row to the owner
--                       and the delegate only.
--
-- Both tables are written only by the service role (the chat's server
-- actions), which checks the grant on every send.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.chat_send_as_grants (
  owner_id     uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  delegate_id  uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, delegate_id),
  CONSTRAINT chat_send_as_not_self CHECK (owner_id <> delegate_id)
);
CREATE INDEX IF NOT EXISTS idx_chat_send_as_grants_delegate ON public.chat_send_as_grants (delegate_id);

ALTER TABLE public.chat_send_as_grants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS chat_send_as_grants_select ON public.chat_send_as_grants;
CREATE POLICY chat_send_as_grants_select ON public.chat_send_as_grants
  FOR SELECT TO authenticated
  USING (owner_id = public.current_employee_id() OR delegate_id = public.current_employee_id());

REVOKE ALL ON public.chat_send_as_grants FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.chat_send_as_grants FROM authenticated;
GRANT SELECT ON public.chat_send_as_grants TO authenticated;

-- No foreign key to messages: the row is written just BEFORE its message, so
-- a message sent this way never exists, even for a moment, without its mark.
CREATE TABLE IF NOT EXISTS public.message_send_as (
  message_id   uuid PRIMARY KEY,
  owner_id     uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  delegate_id  uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_message_send_as_owner ON public.message_send_as (owner_id);
CREATE INDEX IF NOT EXISTS idx_message_send_as_delegate ON public.message_send_as (delegate_id);

ALTER TABLE public.message_send_as ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS message_send_as_select ON public.message_send_as;
CREATE POLICY message_send_as_select ON public.message_send_as
  FOR SELECT TO authenticated
  USING (owner_id = public.current_employee_id() OR delegate_id = public.current_employee_id());

REVOKE ALL ON public.message_send_as FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.message_send_as FROM authenticated;
GRANT SELECT ON public.message_send_as TO authenticated;
