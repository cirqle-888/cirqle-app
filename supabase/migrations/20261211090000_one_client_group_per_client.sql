-- One live client group per client.
--
-- Task, project, request and plan chats already allow one live room per item.
-- Client groups (type 'channel', category 'client') had no such rule, so the
-- same client could be given two groups from New chat → New channel → Client.
-- The app now opens the existing group instead; this index backs that up.
-- Archived (and deleted, which also sets archived_at) groups do not count.

CREATE UNIQUE INDEX IF NOT EXISTS uq_conv_client_group
  ON conversations (client_id)
  WHERE client_id IS NOT NULL
    AND type = 'channel'
    AND category = 'client'
    AND archived_at IS NULL;
