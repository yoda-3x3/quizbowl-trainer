-- Indexes for the admin Analytics tab (workers/room/analytics.ts). Every
-- analytics query is a range scan on one of these timestamp columns, grouped
-- by UTC day. (0017 and 0018 belong to other branches.)

CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at);
CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);
CREATE INDEX IF NOT EXISTS idx_users_muted ON users(chat_muted_until);
CREATE INDEX IF NOT EXISTS idx_stat_attempts_at ON stat_attempts(at);
CREATE INDEX IF NOT EXISTS idx_quickplay_matches_created ON quickplay_matches(created_at);
CREATE INDEX IF NOT EXISTS idx_tournament_attempts_created ON tournament_attempts(created_at);
CREATE INDEX IF NOT EXISTS idx_live_rooms_created ON live_rooms(created_at);
CREATE INDEX IF NOT EXISTS idx_bracket_matches_finished ON bracket_matches(finished_at);
CREATE INDEX IF NOT EXISTS idx_chat_reports_created ON chat_reports(created_at);
CREATE INDEX IF NOT EXISTS idx_teams_created ON teams(created_at);
