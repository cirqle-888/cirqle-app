-- Hide the office team's "Seen" marks from chosen departments or people.
-- A row = this department / person does not see when admins or the office
-- team (Cirqle HQ → Office team) have seen, delivered or played a message.
-- Read and written only by the server (service role).
create table if not exists public.chat_receipt_rules (
  subject_type text not null check (subject_type in ('department', 'employee')),
  subject_id uuid not null,
  created_by uuid references public.employees(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (subject_type, subject_id)
);
alter table public.chat_receipt_rules enable row level security;
revoke all on public.chat_receipt_rules from anon, authenticated;
