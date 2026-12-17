-- 035: finance sync links — entries that arrive from Farooq's personal
-- finance app (umarulfarooqvv-fin/finance-app) through /api/finance-sync.
--
-- One row per finance-app entry. It records what the sync did with it:
--   created  a cash book entry (and a credit_ledger row) was written for it
--   linked   the cash book already had the same money (same type and
--            amount, near the date), so nothing new was written — the entry
--            is just pointed at
--   skipped  the finance entry was removed before anything was written
--
-- finance_id is the finance app's own transaction id, so a retry or a second
-- sync of the same entry finds this row and never writes twice.
--
-- Server code only: row level security is on with NO policy and the browser
-- roles are revoked. The API route reaches it with the service role after
-- checking FINANCE_SYNC_TOKEN.
--
-- Safe to run twice. Undo: 035_finance_sync_links_down.sql.

begin;

create table if not exists public.finance_sync_links (
  finance_id text primary key check (char_length(finance_id) between 1 and 200),
  kind text not null check (kind in ('paid_for_cirqle', 'cirqle_paid_for_me', 'credit_to_cirqle')),
  status text not null check (status in ('created', 'linked', 'skipped')),
  cashbook_entry_id uuid references public.cashbook_entries(id) on delete set null,
  credit_ledger_id uuid references public.credit_ledger(id) on delete set null,
  amount numeric not null,
  entry_date date not null,
  -- What the finance app sent last, for the audit trail and for edits.
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.finance_sync_links enable row level security;
revoke all on public.finance_sync_links from anon, authenticated;
grant all on public.finance_sync_links to service_role;

-- A cash book entry is claimed at most once PER KIND, so two finance rows of
-- the same amount cannot both link to it — while a cost he fronted and
-- Cirqle paying his card for it (two kinds, one expense) both can.
create unique index if not exists finance_sync_links_entry_kind_uidx
  on public.finance_sync_links(cashbook_entry_id, kind) where cashbook_entry_id is not null;
create index if not exists finance_sync_links_open_costs_idx
  on public.finance_sync_links(entry_date) where kind = 'paid_for_cirqle' and status = 'created';

commit;
