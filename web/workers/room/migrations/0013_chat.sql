-- Chat: lobby, room, DM and friends (chatStore.ts, chatApi.ts, chatAdmin.ts).
--
-- Channels: 'lobby' | 'room:<CODE>' | 'dm:<minUserId>:<maxUserId>'.
-- Pair tables (dm_threads, friendships) store each pair once with
-- user_a < user_b. `suppressed = 1` marks a request the recipient never sees
-- (bot recipient, dm_policy 'nobody', a block, or a decline) while the
-- sender keeps seeing "Request sent". `shadow = 1` marks a DM sent across a
-- block: visible to its sender only.

ALTER TABLE users ADD COLUMN chat_muted_until INTEGER;
ALTER TABLE users ADD COLUMN dm_policy TEXT NOT NULL DEFAULT 'everyone';

CREATE TABLE chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  deleted_by INTEGER,
  hidden_at INTEGER,
  shadow INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_chat_messages_channel ON chat_messages(channel, id);
CREATE INDEX idx_chat_messages_user ON chat_messages(user_id, created_at);
CREATE INDEX idx_chat_messages_created ON chat_messages(created_at);

CREATE TABLE dm_threads (
  user_a INTEGER NOT NULL,
  user_b INTEGER NOT NULL,
  status TEXT NOT NULL,              -- 'request' | 'open'
  requested_by INTEGER NOT NULL,
  suppressed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX idx_dm_threads_b ON dm_threads(user_b);

CREATE TABLE friendships (
  user_a INTEGER NOT NULL,
  user_b INTEGER NOT NULL,
  status TEXT NOT NULL,              -- 'pending' | 'accepted'
  requested_by INTEGER NOT NULL,
  suppressed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  accepted_at INTEGER,
  PRIMARY KEY (user_a, user_b),
  CHECK (user_a < user_b)
);
CREATE INDEX idx_friendships_b ON friendships(user_b);

CREATE TABLE user_blocks (
  blocker_id INTEGER NOT NULL,
  blocked_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (blocker_id, blocked_id)
);
CREATE INDEX idx_user_blocks_blocked ON user_blocks(blocked_id);

CREATE TABLE chat_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  message_id INTEGER NOT NULL,
  reporter_id INTEGER NOT NULL,
  reason TEXT NOT NULL,              -- 'harassment' | 'spam' | 'inappropriate' | 'other'
  note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution TEXT,                   -- 'dismissed' | 'deleted' | 'muted'
  resolved_by INTEGER,
  UNIQUE (message_id, reporter_id)
);
CREATE INDEX idx_chat_reports_resolved ON chat_reports(resolved_at);

CREATE TABLE chat_reads (
  user_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  last_read_id INTEGER NOT NULL,
  PRIMARY KEY (user_id, channel)
);
