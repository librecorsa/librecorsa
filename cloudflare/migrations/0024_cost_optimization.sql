-- D1 cost-optimization summaries (cloudflare/api/awards.ts, stats.ts, board.ts):
--
-- 1. driver_og: the driver name_keys with a Physics V1 lap ((physics % 1000) IN (7, 17)), kept by WHEN-guarded
--    triggers on `laps`. Physics V1 boards are read-only, so V2/V3+ lap inserts/updates/deletes never fire these
--    triggers (0 write overhead), while /api/badges resolves OG status in O(names) PK probes instead of reading
--    every lap row of every driver on the page.
-- 2. usage_track_totals: cumulative laps driven per (track_id, vehicle), kept by triggers on `usage_daily` only when
--    `laps` changes. /api/stats/circuit reads 1 row (single car) or ~15 rows (all cars) instead of scanning every
--    day x mode x country row in `usage_daily`.

CREATE TABLE IF NOT EXISTS driver_og (
  name_key TEXT PRIMARY KEY
);

INSERT OR IGNORE INTO driver_og (name_key)
SELECT DISTINCT name_key
FROM laps
WHERE (physics % 1000) IN (7, 17);

CREATE TRIGGER IF NOT EXISTS driver_og_insert AFTER INSERT ON laps
WHEN (NEW.physics % 1000) IN (7, 17)
BEGIN
  INSERT OR IGNORE INTO driver_og (name_key) VALUES (NEW.name_key);
END;

CREATE TRIGGER IF NOT EXISTS driver_og_delete AFTER DELETE ON laps
WHEN (OLD.physics % 1000) IN (7, 17)
BEGIN
  DELETE FROM driver_og
  WHERE name_key = OLD.name_key
    AND NOT EXISTS (SELECT 1 FROM laps WHERE name_key = OLD.name_key AND (physics % 1000) IN (7, 17));
END;

CREATE TRIGGER IF NOT EXISTS driver_og_update AFTER UPDATE OF name_key, physics ON laps
WHEN (OLD.physics % 1000) IN (7, 17) OR (NEW.physics % 1000) IN (7, 17)
BEGIN
  DELETE FROM driver_og
  WHERE name_key = OLD.name_key
    AND NOT EXISTS (SELECT 1 FROM laps WHERE name_key = OLD.name_key AND (physics % 1000) IN (7, 17));
  INSERT OR IGNORE INTO driver_og (name_key)
  SELECT NEW.name_key WHERE (NEW.physics % 1000) IN (7, 17);
END;

CREATE TABLE IF NOT EXISTS usage_track_totals (
  track_id TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  laps INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (track_id, vehicle)
);

INSERT INTO usage_track_totals (track_id, vehicle, laps)
SELECT track_id, vehicle, SUM(laps)
FROM usage_daily
WHERE laps > 0
GROUP BY track_id, vehicle
ON CONFLICT (track_id, vehicle) DO UPDATE SET laps = excluded.laps;

CREATE TRIGGER IF NOT EXISTS usage_track_totals_insert AFTER INSERT ON usage_daily
WHEN NEW.laps > 0
BEGIN
  INSERT INTO usage_track_totals (track_id, vehicle, laps)
  VALUES (NEW.track_id, NEW.vehicle, NEW.laps)
  ON CONFLICT (track_id, vehicle) DO UPDATE SET laps = laps + excluded.laps;
END;

CREATE TRIGGER IF NOT EXISTS usage_track_totals_update AFTER UPDATE OF laps ON usage_daily
WHEN NEW.laps != OLD.laps
BEGIN
  INSERT INTO usage_track_totals (track_id, vehicle, laps)
  VALUES (NEW.track_id, NEW.vehicle, MAX(0, NEW.laps - OLD.laps))
  ON CONFLICT (track_id, vehicle) DO UPDATE SET laps = MAX(0, laps + (NEW.laps - OLD.laps));
END;

CREATE TRIGGER IF NOT EXISTS usage_track_totals_delete AFTER DELETE ON usage_daily
WHEN OLD.laps > 0
BEGIN
  UPDATE usage_track_totals
  SET laps = MAX(0, laps - OLD.laps)
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle;
END;
