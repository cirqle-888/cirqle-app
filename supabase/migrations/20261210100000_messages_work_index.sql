-- Chat files linked to a piece of work (messages.metadata.work, written by
-- lib/chat/work-link) are looked up by the work's id when the Contributions
-- page suggests who designed and who planned a task. Only linked messages are
-- indexed, so the index stays small.
create index if not exists messages_work_id_idx
  on public.messages ((metadata -> 'work' ->> 'id'))
  where metadata ? 'work';
