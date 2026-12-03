-- ============================================================================
-- Who may see whose real name.
--
-- The app identifies people by CQID. An admin can decide, person by person,
-- whose real names someone may see instead: a row here means `viewer_id`
-- sees `visible_id`'s name wherever that person is shown. No row, no name —
-- the CQID stays, as it always has.
--
-- Read only through the service role (lib/names/visible-names.ts); the
-- browser never queries it.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.employee_name_visibility (
  viewer_id   uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  visible_id  uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES public.employees(id) ON DELETE SET NULL,
  PRIMARY KEY (viewer_id, visible_id)
);

CREATE INDEX IF NOT EXISTS employee_name_visibility_visible_idx
  ON public.employee_name_visibility (visible_id);

ALTER TABLE public.employee_name_visibility ENABLE ROW LEVEL SECURITY;
-- No policies: anon and authenticated see nothing; the service role bypasses RLS.
