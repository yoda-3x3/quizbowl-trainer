-- Quick Play question difficulty (QB Reader 0-10). Each queued player
-- carries their band; two players pair only when their bands overlap,
-- and the match plays the overlap. Defaults are the old fixed 3-5.

ALTER TABLE quickplay_queue ADD COLUMN min_difficulty INTEGER NOT NULL DEFAULT 3;
ALTER TABLE quickplay_queue ADD COLUMN max_difficulty INTEGER NOT NULL DEFAULT 5;
ALTER TABLE quickplay_matches ADD COLUMN min_difficulty INTEGER NOT NULL DEFAULT 3;
ALTER TABLE quickplay_matches ADD COLUMN max_difficulty INTEGER NOT NULL DEFAULT 5;
