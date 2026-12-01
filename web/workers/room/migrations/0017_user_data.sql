-- Personal data synced to the account (Learn tools: answer notes, question
-- folders, flashcard schedule, weekly plan, tournament prep) and earned
-- achievements. See workers/room/userData.ts.
--
-- user_data is a generic per-user key/value store, one row per item. `kind`
-- names the tool (an allowlist in userData.ts, with a per-kind size cap);
-- `value` is a JSON document; `updated_at` is the client's edit time and
-- drives last-write-wins between devices. Private to the owner: no endpoint
-- ever returns another user's rows.
CREATE TABLE user_data (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, key)
);

-- One row per earned achievement. Achievements are derived from server-side
-- stats by the same rule for every account (achievements.ts); this table only
-- remembers when each one was first seen earned, so the date stays stable.
CREATE TABLE achievements (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id TEXT NOT NULL,
  unlocked_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, achievement_id)
);
