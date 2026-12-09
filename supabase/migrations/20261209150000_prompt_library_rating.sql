-- Prompt Studio: "Was the result good?" Yes (1) / No (-1) on a History row.
alter table public.prompt_library
  add column if not exists rating smallint
  check (rating is null or rating in (1, -1));
