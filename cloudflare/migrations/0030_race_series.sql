-- Race A, B and C (src/lib/net/race-series.ts): which of the three a race was, the qualifying board its grid was drawn
-- from, the championship points of its finishers, and for a car that didn't finish why and when it left. NULL on every
-- race stored before. Read by cloudflare/api/championship.ts, results.ts and index.ts.
--
-- Apply before the Worker that runs these races is deployed. The Worker running now works with these tables too.

ALTER TABLE races ADD COLUMN series TEXT;
ALTER TABLE races ADD COLUMN combo TEXT;
CREATE INDEX races_combo ON races (combo, finished_ms) WHERE combo IS NOT NULL;

ALTER TABLE race_cars ADD COLUMN points INTEGER;
-- 'quit' (the player left), 'lost' (the connection went), 'removed' (race control), 'running' (still out at the close)
ALTER TABLE race_cars ADD COLUMN left_reason TEXT;
-- Race time when it left (s)
ALTER TABLE race_cars ADD COLUMN left_s REAL;
-- Its qualifying time when the grid was made (ms)
ALTER TABLE race_cars ADD COLUMN quali_ms REAL;

-- The championship's medals (cup_gold, cup_silver, cup_bronze: `event_id` the week, `physics` 'cup'), given by the
-- Worker's hourly cron. SQLite can't alter a CHECK, so the table is made again as in 0029, its rows and ids kept.
CREATE TABLE driver_awards_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_key TEXT NOT NULL,
  badge_type TEXT NOT NULL CHECK (badge_type IN ('weekly_gold', 'weekly_silver', 'weekly_bronze', 'track_record', 'og', 'bulb', 'circuit_creator', 'cup_gold', 'cup_silver', 'cup_bronze')),
  event_id TEXT NOT NULL DEFAULT '',
  physics TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  awarded_at INTEGER NOT NULL,
  awarded_by TEXT NOT NULL DEFAULT 'admin',
  driver_name TEXT NOT NULL DEFAULT '',
  track_id TEXT NOT NULL DEFAULT '',
  vehicle TEXT NOT NULL DEFAULT '',
  lap_time_ms REAL
);

INSERT INTO driver_awards_new (id, name_key, badge_type, event_id, physics, note, awarded_at, awarded_by, driver_name, track_id, vehicle, lap_time_ms)
SELECT id, name_key, badge_type, event_id, physics, note, awarded_at, awarded_by, driver_name, track_id, vehicle, lap_time_ms FROM driver_awards;

DROP TABLE driver_awards;
ALTER TABLE driver_awards_new RENAME TO driver_awards;

CREATE UNIQUE INDEX driver_awards_once ON driver_awards (name_key, badge_type, event_id, physics);
CREATE UNIQUE INDEX driver_awards_podium ON driver_awards (event_id, physics, badge_type) WHERE awarded_by = 'auto';
CREATE INDEX driver_awards_driver ON driver_awards (name_key);
CREATE INDEX driver_awards_event ON driver_awards (event_id, physics, badge_type);
