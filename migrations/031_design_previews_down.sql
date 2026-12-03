-- Rolls back 031_design_previews.sql.
--
-- Every design preview link stops working, and the record of what clients
-- approved goes with the tables. Export design_preview_feedback first if that
-- record matters.
--
-- The uploaded files stay in the private `design-previews` bucket: a bucket
-- with files in it cannot be dropped from SQL. Empty and delete it in the
-- Supabase dashboard (Storage) if the files are not wanted.
begin;
drop table if exists public.design_preview_feedback;
drop table if exists public.design_preview_versions;
drop table if exists public.design_previews;
commit;
