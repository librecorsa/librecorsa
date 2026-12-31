-- The Circuit creator badge (cloudflare/api/awards.ts): given by hand to someone who made a circuit that is in the
-- game, the circuit's name in `note`. 0008's CHECK lists the badge types and SQLite can't alter a CHECK, so the table
-- is made again with the new type and its rows copied over, ids included, then indexed as before. Still one row per
-- driver and kind (driver_awards_once): a driver with two circuits has one row whose note names both.
--
-- Apply before the Worker that gives the badge is deployed. The Worker running now works with this table too.

CREATE TABLE driver_awards_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name_key TEXT NOT NULL,
  badge_type TEXT NOT NULL CHECK (badge_type IN ('weekly_gold', 'weekly_silver', 'weekly_bronze', 'track_record', 'og', 'bulb', 'circuit_creator')),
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
