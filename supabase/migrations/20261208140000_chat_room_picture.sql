-- A picture for a shared chat room (channel, group, department, client room).
-- Set by the people who can rename the room; stored in the public
-- company-branding bucket under room-pictures/<conversation id>/.
alter table public.conversations add column if not exists picture_url text;
