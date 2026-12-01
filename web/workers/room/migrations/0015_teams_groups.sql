-- Teams (school/club teams users pick at signup) and group chats.
-- Bot team assignments are seeded separately in 0016_bot_teams.sql.

-- status: 'approved' teams are listed in the picker; 'pending' ones are a
-- user's "my team isn't listed" request awaiting admin review; 'rejected'
-- ones are kept for the audit trail; merged requests point at the team
-- they were folded into.
CREATE TABLE teams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  city TEXT,
  region TEXT,
  status TEXT NOT NULL DEFAULT 'approved',
  requested_by INTEGER,
  merged_into INTEGER,
  created_at INTEGER NOT NULL,
  reviewed_by INTEGER,
  reviewed_at INTEGER
);
CREATE UNIQUE INDEX idx_teams_approved_name ON teams(name COLLATE NOCASE) WHERE status = 'approved';
CREATE INDEX idx_teams_status ON teams(status, created_at);

-- team_id: the approved team the user is on (NULL = no team).
-- team_request_id: a pending teams row this user asked for, if any.
ALTER TABLE users ADD COLUMN team_id INTEGER;
ALTER TABLE users ADD COLUMN team_request_id INTEGER;
CREATE INDEX idx_users_team ON users(team_id);

-- User-made group chats (max 12 members, friends only). Channel 'group:<id>'.
CREATE TABLE chat_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  owner_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE chat_group_members (
  group_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  added_by INTEGER,
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX idx_group_members_user ON chat_group_members(user_id);
