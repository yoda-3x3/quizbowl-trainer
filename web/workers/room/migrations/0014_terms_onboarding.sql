-- Terms of Service acceptance, signup birth year, onboarding tour, and the
-- Contact & feedback inbox. (0013 belongs to the chat branch.)

ALTER TABLE users ADD COLUMN tos_version TEXT;          -- TOS_VERSION last accepted, NULL if never
ALTER TABLE users ADD COLUMN tos_accepted_at INTEGER;   -- unix ms
ALTER TABLE users ADD COLUMN birth_year INTEGER;        -- asked at signup only; NULL for older accounts
ALTER TABLE users ADD COLUMN tour_done_at INTEGER;      -- unix ms the walkthrough was finished or skipped

CREATE TABLE contact_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,                 -- NULL when sent signed out
  kind TEXT NOT NULL,              -- 'bug' | 'idea' | 'safety' | 'other'
  body TEXT NOT NULL,
  reply_to TEXT,
  created_at INTEGER NOT NULL,     -- unix ms
  client_key TEXT,                 -- hashed client IP for rate limiting
  resolved_at INTEGER,
  resolved_by INTEGER
);
CREATE INDEX idx_contact_created ON contact_messages(created_at);
