-- Per-realism board order kept per driver (cloudflare/api/board.ts `keptBoard`/`boardPlace`): open boards default to
-- `full` realism and give `standard` and `casual` their own separate leaderboards. Keeping the order per realism lets
-- default open-board reads and casual/standard board reads walk an index without ranking every lap on the board.
--
-- board_best_realism: one row per driver per (circuit, car, revision, event, realism): their first lap in the board's
-- order (time, then earlier created_at, then row id).
-- board_counts_realism: the distinct drivers on each (circuit, car, revision, event, realism) board.
-- laps_board_realism_driver: covering index for Full-realism driver profiles (profile.ts) and per-realism counts.

CREATE TABLE board_best_realism (
  track_id TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  physics INTEGER NOT NULL,
  event TEXT NOT NULL,
  realism TEXT NOT NULL,
  name_key TEXT NOT NULL,
  lap_id TEXT NOT NULL,
  lap_time_ms REAL NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (track_id, vehicle, physics, event, realism, name_key)
);
-- The per-realism board's order: a page is a range of it, a driver's place the count before their row
CREATE INDEX board_best_realism_order ON board_best_realism (track_id, vehicle, physics, event, realism, lap_time_ms, created_at, lap_id);

CREATE TABLE board_counts_realism (
  track_id TEXT NOT NULL,
  vehicle TEXT NOT NULL,
  physics INTEGER NOT NULL,
  event TEXT NOT NULL,
  realism TEXT NOT NULL,
  drivers INTEGER NOT NULL,
  PRIMARY KEY (track_id, vehicle, event, realism, physics)
);

CREATE INDEX laps_board_realism_driver ON laps (track_id, vehicle, physics, event, realism, name_key, lap_time_ms, created_at, id);

-- The per-realism boards as they stand
INSERT INTO board_best_realism (track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at)
SELECT track_id, vehicle, physics, event, realism, name_key, id, lap_time_ms, created_at
FROM (
  SELECT *, ROW_NUMBER() OVER (PARTITION BY track_id, vehicle, physics, event, realism, name_key ORDER BY lap_time_ms, created_at, id) AS rn
  FROM laps
)
WHERE rn = 1;

INSERT INTO board_counts_realism (track_id, vehicle, physics, event, realism, drivers)
SELECT track_id, vehicle, physics, event, realism, COUNT(*) FROM board_best_realism GROUP BY track_id, vehicle, physics, event, realism;

-- A new lap goes in when it comes before the driver's row in that realism's board order
CREATE TRIGGER board_best_realism_insert AFTER INSERT ON laps
BEGIN
  INSERT INTO board_best_realism (track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at)
  VALUES (NEW.track_id, NEW.vehicle, NEW.physics, NEW.event, NEW.realism, NEW.name_key, NEW.id, NEW.lap_time_ms, NEW.created_at)
  ON CONFLICT (track_id, vehicle, physics, event, realism, name_key) DO UPDATE
    SET lap_id = excluded.lap_id, lap_time_ms = excluded.lap_time_ms, created_at = excluded.created_at
    WHERE (excluded.lap_time_ms, excluded.created_at, excluded.lap_id) < (board_best_realism.lap_time_ms, board_best_realism.created_at, board_best_realism.lap_id);
END;

-- The driver's row going: their next lap of that realism on the board takes its place, or they leave that board
CREATE TRIGGER board_best_realism_delete AFTER DELETE ON laps
BEGIN
  DELETE FROM board_best_realism
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event
    AND realism = OLD.realism AND name_key = OLD.name_key AND lap_id = OLD.id;
  INSERT INTO board_best_realism (track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at)
  SELECT * FROM (
    SELECT track_id, vehicle, physics, event, realism, name_key, id, lap_time_ms, created_at FROM laps
    WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event
      AND realism = OLD.realism AND name_key = OLD.name_key
    ORDER BY lap_time_ms, created_at, id
    LIMIT 1
  ) WHERE true
  ON CONFLICT (track_id, vehicle, physics, event, realism, name_key) DO NOTHING;
END;

-- A lap moved to another driver (a rename), board or realism: gone from where it was, in where it is now
CREATE TRIGGER board_best_realism_update AFTER UPDATE OF id, track_id, vehicle, physics, event, realism, name_key, lap_time_ms, created_at ON laps
BEGIN
  DELETE FROM board_best_realism
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event
    AND realism = OLD.realism AND name_key = OLD.name_key AND lap_id = OLD.id;
  INSERT INTO board_best_realism (track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at)
  SELECT * FROM (
    SELECT track_id, vehicle, physics, event, realism, name_key, id, lap_time_ms, created_at FROM laps
    WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event
      AND realism = OLD.realism AND name_key = OLD.name_key
    ORDER BY lap_time_ms, created_at, id
    LIMIT 1
  ) WHERE true
  ON CONFLICT (track_id, vehicle, physics, event, realism, name_key) DO NOTHING;
  INSERT INTO board_best_realism (track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at)
  VALUES (NEW.track_id, NEW.vehicle, NEW.physics, NEW.event, NEW.realism, NEW.name_key, NEW.id, NEW.lap_time_ms, NEW.created_at)
  ON CONFLICT (track_id, vehicle, physics, event, realism, name_key) DO UPDATE
    SET lap_id = excluded.lap_id, lap_time_ms = excluded.lap_time_ms, created_at = excluded.created_at
    WHERE (excluded.lap_time_ms, excluded.created_at, excluded.lap_id) < (board_best_realism.lap_time_ms, board_best_realism.created_at, board_best_realism.lap_id);
END;

-- The drivers on each per-realism board: one more for each driver that comes onto it, one fewer for each that leaves
CREATE TRIGGER board_counts_realism_add AFTER INSERT ON board_best_realism
BEGIN
  INSERT INTO board_counts_realism (track_id, vehicle, physics, event, realism, drivers)
  VALUES (NEW.track_id, NEW.vehicle, NEW.physics, NEW.event, NEW.realism, 1)
  ON CONFLICT (track_id, vehicle, event, realism, physics) DO UPDATE SET drivers = drivers + 1;
END;

CREATE TRIGGER board_counts_realism_drop AFTER DELETE ON board_best_realism
BEGIN
  UPDATE board_counts_realism SET drivers = drivers - 1
  WHERE track_id = OLD.track_id AND vehicle = OLD.vehicle AND physics = OLD.physics AND event = OLD.event AND realism = OLD.realism;
END;
