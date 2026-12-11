-- The career board (cloudflare/api/career-board.ts): careers' scores per discipline, behind the ONLINE_CAREERS switch.
-- Nothing here touches the lap boards' tables; names are proven against `drivers` as the lap boards prove them.
--
-- career_board: one row per player per career. The player is `owner`: 'a:<account id>' for a driver key on a player
-- account, else 'k:<SHA-256 of the driver key>' (the same hash `drivers.key_hash` keeps), so a career synced to
-- another device of the same account, or sent again after a rename, stays one row. Never answered to anyone. The name
-- and code shown are the ones it was last sent under. `score` is the career's scoring version 2 seasons added up
-- (`seasons` of them); `old_seasons` were raced on version 1 and count for nothing. A row is replaced only when its
-- season count or score grew.
CREATE TABLE career_board (
  owner TEXT NOT NULL,
  career_id TEXT NOT NULL,
  discipline TEXT NOT NULL,
  name_key TEXT NOT NULL,
  driver_name TEXT NOT NULL,
  driver_code TEXT NOT NULL,
  score INTEGER NOT NULL,
  seasons INTEGER NOT NULL,
  old_seasons INTEGER NOT NULL DEFAULT 0,
  top_series TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner, career_id)
);
-- A discipline's board in its order (score, then who got there first): a page is a range, a place the count above
CREATE INDEX career_board_order ON career_board (discipline, score DESC, updated_at, career_id);
-- A driver's own careers ("me" on a board, the drill-down by name and id), and a name's rows when it changes hands
CREATE INDEX career_board_name ON career_board (name_key, discipline, score DESC);
-- A career's rows, whoever sent them (one normally; a copy under another owner after a key joined an account)
CREATE INDEX career_board_career ON career_board (career_id);

-- Each career's seasons and rounds for its drill-down (CareerBoardDetail as JSON: no rival lines, no driver key),
-- kept apart so the board's reads never carry it
CREATE TABLE career_board_detail (
  owner TEXT NOT NULL,
  career_id TEXT NOT NULL,
  detail TEXT NOT NULL,
  PRIMARY KEY (owner, career_id)
);

-- Careers on each discipline's board, kept by triggers so a board's size is one row read
CREATE TABLE career_board_counts (
  discipline TEXT PRIMARY KEY,
  careers INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER career_board_count_insert AFTER INSERT ON career_board
BEGIN
  INSERT INTO career_board_counts (discipline, careers) VALUES (NEW.discipline, 1)
  ON CONFLICT (discipline) DO UPDATE SET careers = careers + 1;
END;
CREATE TRIGGER career_board_count_delete AFTER DELETE ON career_board
BEGIN
  UPDATE career_board_counts SET careers = careers - 1 WHERE discipline = OLD.discipline;
END;
CREATE TRIGGER career_board_count_move AFTER UPDATE OF discipline ON career_board WHEN NEW.discipline != OLD.discipline
BEGIN
  UPDATE career_board_counts SET careers = careers - 1 WHERE discipline = OLD.discipline;
  INSERT INTO career_board_counts (discipline, careers) VALUES (NEW.discipline, 1)
  ON CONFLICT (discipline) DO UPDATE SET careers = careers + 1;
END;
-- A career's drill-down goes with its row
CREATE TRIGGER career_board_detail_delete AFTER DELETE ON career_board
BEGIN
  DELETE FROM career_board_detail WHERE owner = OLD.owner AND career_id = OLD.career_id;
END;

-- Careers sent per client per hour (the client address stored hashed), apart from the lap uploads' count
CREATE TABLE career_posts (
  client_hash TEXT NOT NULL,
  hour INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (client_hash, hour)
);
