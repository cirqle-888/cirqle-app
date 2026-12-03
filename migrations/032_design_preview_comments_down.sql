-- Rolls back 032_design_preview_comments.sql.
--
-- Every comment clients have left on design previews goes with the table.
-- Export design_preview_comments first if that record matters. The previews
-- themselves, their versions and the approve / request-changes decisions
-- (031_design_previews.sql) are not touched, and the preview links keep
-- working: the viewer simply stops offering comments.
begin;
drop table if exists public.design_preview_comments;
commit;
