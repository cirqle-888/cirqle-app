-- Undo 033. Every saved login, and the access history, is removed for good.
begin;
delete from public.designation_permissions
  where permission_id in (select id from public.permissions where key in
    ('clients.logins_view', 'clients.logins_manage', 'clients.logins_reveal'));
delete from public.permissions where key in
  ('clients.logins_view', 'clients.logins_manage', 'clients.logins_reveal');
drop table if exists public.client_login_events;
drop function if exists public.client_login_events_append_only();
drop table if exists public.client_logins;
commit;
