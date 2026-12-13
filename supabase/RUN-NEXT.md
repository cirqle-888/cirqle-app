# Database steps still to run (updated 2026-12-13)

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
           where table_schema = 'public' and table_name = 'cashbook_entries' and column_name = 'department_id');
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
| Q | `20261213100000_drop_legacy_for_all_money_policies.sql` | Drops the old open "FOR ALL" policies on invoices, payments, payroll, cashbook and client pricing (audit 2026-12-13). Not in Step 1: run it once the audit PR is live | Staff without billing/payroll rights can still change money rows from the browser |
| R | `20261213110000_replace_task_contributions.sql` | Saves a task's contributions and tools in one step, so a failed save no longer wipes them | The app falls back to the old two-step save (a failed insert can still wipe a task's contributions) |
| S | `20261213120000_payroll_adjustments_allow_second_correction.sql` | A payslip can be corrected more than once | A second correction is refused |
| T | `20261213140000_invoice_status_keeps_closed.sql` | Cancelled and bad-debt invoices keep their status when money is allocated | A payment can revive a cancelled invoice |
| U | `20261213170000_tick_due_workspace_reminders.sql` | Workspace reminders actually fire | Workspace reminders never fire |
| V | `20261213170001_chat_unread_roots_only.sql` | Unread counts ignore thread replies | Thread replies inflate unread counts |

Rows Q–V come from the audit fixes PR. Run them in order **after** that PR is deployed; each has a matching undo file in `supabase/rollbacks/`.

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
