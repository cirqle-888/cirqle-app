# Database steps still to run (updated 2026-12-25)

**2026-12-25: rows A–T are all applied on the app database** (see `APPLIED.md`), plus
`20261215100000_chat_send_as`, `20261225100000_visibility_rules` and
`20261226100000_employee_salary_day`. Still left: `20261227090000_cron_caller_sync` then `20261225120000_chat_social_publishing`
(both correct on main from 76d2ab3, 27 Dec; ready copies in project files
`audit-2026-12-25/pending/round-eight/`, files 1, 2, 3; file 3 turns on the per-minute publisher). Never run the 25 Dec copy in `database/`.
Keep the Step 1 check for new rows.

Everything the app's code already expects but that may not be in the live
databases yet. Each file is safe to run twice. Run them in the **Supabase SQL
editor**, one file at a time, pasting the **whole** file.

## 1. Cirqle app database (`lgqarkdmlyfpacyqhfha`)

### Step 1: see what is missing

Paste this and press Run. Every row that says `false` needs its file below.

```sql
select 'A  tasks.delete for CQID002' as item,
  exists (select 1 from public.designation_permissions dp
            join public.permissions p on p.id = dp.permission_id
            join public.employees e on e.designation_id = dp.designation_id
           where e.cqid = 'CQID002' and p.key = 'tasks.delete' and dp.allowed) as applied
union all
select 'B  offer intake retired',
  exists (select 1 from public.permissions where key = 'offer.prepare' and label = 'Manage offer product catalog')
union all
select 'C  client department',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'clients' and column_name = 'department_id')
union all
select 'I  chat auto-archive of finished work',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'chat_conversation_preferences' and column_name = 'auto_archived')
union all
select 'J  chat room picture',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'conversations' and column_name = 'picture_url')
union all
select 'K  chat receipt rules',
  to_regclass('public.chat_receipt_rules') is not null
union all
select 'L  prompt library rating',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'prompt_library' and column_name = 'rating')
union all
select 'M  messages work index',
  to_regclass('public.messages_work_id_idx') is not null
union all
select 'N  one client group per client',
  to_regclass('public.uq_conv_client_group') is not null
union all
select 'O  cash book bills',
  to_regclass('public.cashbook_entry_items') is not null
  and exists (select 1 from information_schema.columns
               where table_schema = 'public' and table_name = 'cashbook_entries' and column_name = 'bill_amount')
union all
select 'P  cash book department',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'cashbook_entries' and column_name = 'department_id')
union all
select 'Q  chat sync position',
  exists (select 1 from information_schema.columns
           where table_schema = 'public' and table_name = 'messages' and column_name = 'updated_at')
union all
select 'R  security hardening',
  not has_function_privilege('anon', 'public.next_cqid()', 'execute')
union all
select 'S  chat change log',
  to_regclass('public.chat_changes') is not null
union all
select 'T  staff write rules',
  exists (select 1 from pg_policies where schemaname = 'public' and policyname = 'clients_staff_insert');
```

### Step 2: run the file for each `false`

| Row | File in `supabase/migrations/` | What it does | Until it runs |
|---|---|---|---|
| A | `20261101120000_tasks_delete_for_cqid002_designation.sql` | Lets CQID002's role move tasks to Trash | That role has no Delete button |
| B | `20261004120000_retire_offer_intake.sql` | Renames `offer.prepare`, takes AI Capture back from Flyer Designer | Flyer Designer still sees AI Capture |
| C | `20261011120000_client_department.sql` | Optional department override on a client | The override stays hidden |
| I | `20261208120000_chat_auto_archive_closed_work.sql` | A finished task's or request's work chat is archived for each member, and comes back when someone writes or the work reopens | Finished work chats stay in everyone's list |
| J | `20261208140000_chat_room_picture.sql` | A picture on a group chat | Room pictures do not work |
| K | `20261209090000_chat_receipt_rules.sql` | Hides the office team's "Seen" marks from chosen departments or people | These rules do not work |
| L | `20261209150000_prompt_library_rating.sql` | A star rating on saved prompts | Prompt ratings do not work |
| M | `20261210100000_messages_work_index.sql` | Index for chat files linked to a task (Contributions suggestions) | Those suggestions are slower |
| N | `20261211090000_one_client_group_per_client.sql` | One live client group per client. If it fails with a duplicate error, archive the extra group first | The database does not stop a second group (the app already opens the existing one) |
| O | `20261211120000_cashbook_bills.sql` | Cash book bills: line items, bill photos, vendor, discount, linked task | The bill fields are hidden in the cash book, with no message |
| P | `20261212100000_cashbook_department.sql` | A department on each cash book entry (books split from 1 Dec 2026) | No department picker and no department split, with no message |
| Q | `20261220100000_chat_sync_position.sql` | Each chat remembers where it synced up to, so catching up asks only for what changed (native apps, phase 2). Undo: `supabase/rollbacks/20261220100000_chat_sync_position_down.sql` | Catching up reads the newest page again, as before; edits to older messages are not caught up |
| R | `20261221100000_security_hardening.sql` | Pins search_path on database functions, closes internal ones to signed-out visitors, drops 4 duplicate indexes. Undo file in `supabase/rollbacks/` | Nothing visible |
| S | `20261222100000_chat_change_log.sql` | One ordered list of chat changes, so the phone app never misses a message. Undo file in `supabase/rollbacks/` | The phone app keeps only the open chat up to date |
| T | `20261222110000_staff_write_rules.sql` | Changing clients, quotations, services and money allocations with a staff login needs the matching permission. Undo file in `supabase/rollbacks/` | Any signed-in staff login can change them directly in the database |


"Success. No rows returned" means it worked. Then run Step 1 again: the row
should now say `true`. Add a line to `supabase/APPLIED.md` for each one.

Already applied, so no longer listed: D `20261111120000_month_draft_reuses_reviewed`,
E (the client packages files), F `20261128220000_feature_visits`, G
`20261130100000_client_setup` and H `20261206090000_lock_down_definer_functions`
(see `APPLIED.md`).

Not in this list on purpose: `20261121120000_recommended_designations.sql` was
withdrawn and never run (see `APPLIED.md`, 2026-11-21).

## 2. Website database (cirqle.work portfolio)

Stops the failing `work_collections` requests on every portfolio page and
turns on brand account pictures and covers. Both files only add columns, so
they are safe to run even if they were run before.

1. `Website New & Old/cirqle-website-v3/supabase/add-brand-avatar.sql`
2. `Website New & Old/cirqle-website-v3/supabase/add-brand-covers.sql`

## 3. Offer Studio database

Nothing to do. Migration 0007 (`clients.shown`) is in: the live app already
runs code from migrations 0015–0017, which came after it.

## 3. Privacy clean-up: staff names inside old WhatsApp requests (added 2026-11-27)

Not a schema change. Some requests the WhatsApp listener filed **before** the
staff-numbers list existed start with a line like
`From WhatsApp · group · sent by <WhatsApp display name>`, and where the sender
was one of our own people that display name is their real name. The app now
shows CQIDs only, but this text is stored data, so the code cannot remove it.
New requests are not affected: messages from staff numbers are no longer filed.

### Step 1: see which rows would change

Read the list before doing anything. It should contain our own people only —
a client contact who happens to share a first name must **not** be in it.

```sql
select r.ref_no,
       substring(r.description from 'sent by ([^\n]+)') as sender_in_text,
       e.cqid as would_become
  from public.task_requests r
  join public.employees e
    on lower(substring(r.description from 'sent by ([^\n]+)'))
       like '%' || lower(split_part(trim(e.name), ' ', 1)) || '%'
 where r.description like 'From WhatsApp%sent by %'
   and length(split_part(trim(e.name), ' ', 1)) >= 4
 order by r.ref_no;
```

### Step 2: only if every row above is one of ours

```sql
update public.task_requests r
   set description = regexp_replace(r.description, 'sent by [^\n]+', 'sent by ' || e.cqid)
  from public.employees e
 where r.description like 'From WhatsApp%sent by %'
   and length(split_part(trim(e.name), ' ', 1)) >= 4
   and lower(substring(r.description from 'sent by ([^\n]+)'))
       like '%' || lower(split_part(trim(e.name), ' ', 1)) || '%';
```

If Step 1 lists a client contact, do not run Step 2 as written — edit those
few requests by hand in the app instead (open the request, edit the brief).
