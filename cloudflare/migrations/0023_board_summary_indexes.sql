-- Indexes and a lap count on the kept board order (0017_board_best.sql, 0021_board_best_realism.sql) for the reads
-- that still ranked or counted `laps`: driver profiles (profile.ts), circuit totals (stats.ts), the Hall of Fame and
-- badges (awards.ts).
--
-- board_best_realism_driver: a driver's Full-realism open-board rows, for /api/drivers/profile.
-- board_counts_realism_event: the contested Full-realism open boards (event = '' AND realism = 'full' AND drivers >= N).
-- board_counts_event: the weekly boards with drivers on them (event > '' AND drivers > 0).
-- board_counts.laps: the laps stored on each board, kept by triggers, so /api/stats/circuit reads a circuit's stored
-- laps from board_counts instead of counting `laps`.

CREATE INDEX IF NOT EXISTS board_best_realism_driver
  ON board_best_realism (name_key, event, realism, track_id, vehicle, physics);

CREATE INDEX IF NOT EXISTS board_counts_realism_event
  ON board_counts_realism (event, realism, drivers, track_id, vehicle, physics);

CREATE INDEX IF NOT EXISTS board_counts_event
  ON board_counts (event, drivers, track_id, vehicle, physics);

ALTER TABLE board_counts ADD COLUMN laps INTEGER NOT NULL DEFAULT 0;

-- The laps on each board as they stand
INSERT INTO board_counts (track_id, vehicle, physics, event, drivers, laps)
SELECT track_id, vehicle, physics, event, 0, COUNT(*)
FROM laps
WHERE true
GROUP BY track_id, vehicle, physics, event
ON CONFLICT (track_id, vehicle, event, physics) DO UPDATE SET laps = excluded.laps;

-- One more for each lap stored on the board, one fewer for each that goes
CREATE TRIGGER IF NOT EXISTS board_counts_laps_insert AFTER INSERT ON laps
BEGIN
  INSERT INTO board_counts (track_id, vehicle, physics, event, drivers, laps)
  VALUES (NEW.track_id, NEW.vehicle, NEW.physics, NEW.event, 0, 1)
  ON CONFLICT (track_id, vehicle, event, physics) DO UPDATE SET laps = laps + 1;
END;

CREATE TRIGGER IF NOT EXISTS board_counts_laps_delete AFTER DELETE ON laps
BEGIN
  UPDATE board_counts SET laps = MAX(0, laps - 1)
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event;
END;

-- A lap moved to another board: one fewer where it was, one more where it is now
CREATE TRIGGER IF NOT EXISTS board_counts_laps_update AFTER UPDATE OF track_id, vehicle, physics, event ON laps
WHEN OLD.track_id != NEW.track_id OR OLD.vehicle != NEW.vehicle OR OLD.physics != NEW.physics OR OLD.event != NEW.event
BEGIN
  UPDATE board_counts SET laps = MAX(0, laps - 1)
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event;
  INSERT INTO board_counts (track_id, vehicle, physics, event, drivers, laps)
  VALUES (NEW.track_id, NEW.vehicle, NEW.physics, NEW.event, 0, 1)
  ON CONFLICT (track_id, vehicle, event, physics) DO UPDATE SET laps = laps + 1;
END;
