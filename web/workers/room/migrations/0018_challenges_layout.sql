-- Friend challenges (challenges.ts) and per-account card layout (layout.ts).
--
-- A challenge is a fixed set of tossups one friend played and sent to
-- another. `tossups` is the JSON snapshot both sides play, so the set never
-- changes underneath either of them. Each side's per-tossup outcome lands in
-- challenge_results once (numbers only, never answer text). `*_hidden` lets
-- each side clear a challenge from their own list without touching the
-- other's.

CREATE TABLE challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_user INTEGER NOT NULL,
  to_user INTEGER NOT NULL,
  n INTEGER NOT NULL,
  tossups TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  from_hidden INTEGER NOT NULL DEFAULT 0,
  to_hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_challenges_from ON challenges(from_user, created_at);
CREATE INDEX idx_challenges_to ON challenges(to_user, created_at);

CREATE TABLE challenge_results (
  challenge_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  results TEXT NOT NULL,
  total INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  PRIMARY KEY (challenge_id, user_id)
);

-- Card order and hidden cards per surface ('home' = Practice home,
-- 'profile' = your own profile). `layout` is JSON {"order": [], "hidden": []}.
CREATE TABLE user_layout (
  user_id INTEGER NOT NULL,
  surface TEXT NOT NULL,
  layout TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, surface)
);
