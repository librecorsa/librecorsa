/**
 * The boards' order kept per driver (cloudflare/migrations/0017_board_best.sql, board.ts `keptBoard`/`boardPlace`):
 * a board read from the kept order gives exactly the answer ranking the laps gives, through uploads, faster laps,
 * deletions, a lapsed name's laps going, renames and ties on time and on the moment a lap went up. Also the two
 * answers kept for everyone (shared-answers.ts): the drivers to date, and a week's race results, which a stored race
 * makes stale at once.
 *
 *   npx tsx scripts/verify/verify-board-best.ts
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { boardPlace, listLaps, type BoardDeps } from '../../cloudflare/api/board';
import { listRaceResults, storeRaceResult, WEEK_RESULTS_MS } from '../../cloudflare/api/results';
import { driversToDate, DRIVERS_TO_DATE_MS } from '../../cloudflare/api/stats';
import { ASSIST_PRESETS } from '../../src/lib/sim/lap-types';
import { SIM_REALISM_LEVELS } from '../../src/lib/sim/sim-realism';
import { VEHICLE_MODEL_IDS } from '../../src/types/f1';
import type { D1Database } from '../../cloudflare/api/types';
import { fakeD1, fakeR2 } from '../lib/fake-cloudflare';

let failures = 0;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail && !ok ? ` (${detail})` : ''}`);
}

const DIR = join(__dirname, '../../cloudflare/migrations');
const FILES = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
const sqlOf = (files: string[]) => files.map((f) => readFileSync(join(DIR, f), 'utf8')).join('\n');
const KEPT = '0017_board_best.sql';
const KEPT_REALISM = '0021_board_best_realism.sql';
const BEFORE = FILES.filter((f) => f < KEPT);
check('the kept order is migration 0017 and per-realism is 0021, after the others', FILES.includes(KEPT) && FILES.includes(KEPT_REALISM) && BEFORE.length === FILES.indexOf(KEPT));

// A small deterministic random (mulberry32): the same boards on every run
let seed = 0x5eed1234;
function rand(): number {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(list: readonly T[]): T => list[Math.floor(rand() * list.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const uuid = () => 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(rand() * 16).toString(16));

const TRACKS = ['rwanda_official', 'chang'];
const CARS = VEHICLE_MODEL_IDS.slice(0, 2);
const REVISIONS = [7, 1007];
const EVENTS = ['', '2026-W49'];
const ASSISTS = ASSIST_PRESETS.slice(0, 2);
const REALISM = SIM_REALISM_LEVELS;
const SURFACES = ['dry', 'wet'];
const NAMES = Array.from({ length: 36 }, (_, i) => `driver ${i}`);

type Board = [string, string, number, string];
const boards: Board[] = [];
for (const t of TRACKS) for (const v of CARS) for (const p of REVISIONS) for (const e of EVENTS) boards.push([t, v, p, e]);

const CLASS_WHERE = 'track_id = ? AND vehicle = ? AND physics = ? AND event = ? AND assists = ? AND realism = ? AND surface = ? AND name_key = ?';

/** The same writes, statement for statement, to every database */
class Twins {
  constructor(readonly dbs: DatabaseSync[]) {}
  run(sql: string, ...binds: (string | number | null)[]): void {
    for (const db of this.dbs) db.prepare(sql).run(...binds);
  }
  /** A batch, as D1 runs one: all or nothing */
  batch(statements: [string, (string | number | null)[]][]): void {
    for (const db of this.dbs) {
      db.exec('BEGIN');
      for (const [sql, binds] of statements) db.prepare(sql).run(...binds);
      db.exec('COMMIT');
    }
  }
}

/** A lap going up as board.ts `storeLap` writes it: the driver's slower lap of the class goes, this one goes in unless one as fast is left */
function upload(tw: Twins, nowMs: number): void {
  const [t, v, p, e] = pick(boards);
  const name = pick(NAMES);
  const cls = [t, v, p, e, pick(ASSISTS), pick(REALISM), pick(SURFACES), name];
  // Few distinct times and moments: ties on both, which the board's order settles by the row id
  const ms = 90_000 + 50 * int(0, 40);
  const createdAt = nowMs - int(0, 3);
  const id = uuid();
  tw.batch([
    [`DELETE FROM laps WHERE ${CLASS_WHERE} AND lap_time_ms > ?`, [...cls, ms]],
    [
      'INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, input, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) ' +
        `SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'medium', NULL, ?, ?, 'DRV', ?, 30000, 30000, 30000, ?, ? WHERE NOT EXISTS (SELECT 1 FROM laps WHERE ${CLASS_WHERE})`,
      [id, ...cls.slice(0, 7), name, name.toUpperCase(), ms, nowMs, createdAt, ...cls],
    ],
  ]);
}

/** A driver changes their name as board.ts `renameDriver` moves it: one lap per class (the faster), then the rows */
function rename(tw: Twins, probe: DatabaseSync): void {
  const from = pick(NAMES);
  const to = pick(NAMES);
  if (from === to) return;
  const pairs = probe
    .prepare(
      'SELECT f.id AS old_id, f.lap_time_ms AS old_ms, t.id AS new_id, t.lap_time_ms AS new_ms FROM laps f JOIN laps t ON t.track_id = f.track_id AND t.vehicle = f.vehicle AND t.physics = f.physics AND t.event = f.event AND t.assists = f.assists AND t.realism = f.realism AND t.surface = f.surface WHERE f.name_key = ? AND t.name_key = ?',
    )
    .all(from, to) as { old_id: string; old_ms: number; new_id: string; new_ms: number }[];
  for (const p of pairs) tw.run('DELETE FROM laps WHERE id = ?', p.new_ms <= p.old_ms ? p.old_id : p.new_id);
  tw.batch([['UPDATE laps SET name_key = ?, driver_name = ?, driver_code = COALESCE(?, driver_code) WHERE name_key = ?', [to, to, null, from]]]);
}

/** The kept rows against the laps ranked afresh */
function keptMatchesLaps(db: DatabaseSync): string | null {
  const ranked = db
    .prepare(
      'SELECT track_id, vehicle, physics, event, name_key, id AS lap_id, lap_time_ms, created_at FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY track_id, vehicle, physics, event, name_key ORDER BY lap_time_ms, created_at, id) AS rn FROM laps) WHERE rn = 1 ORDER BY 1, 2, 3, 4, 5',
    )
    .all();
  const kept = db.prepare('SELECT track_id, vehicle, physics, event, name_key, lap_id, lap_time_ms, created_at FROM board_best ORDER BY 1, 2, 3, 4, 5').all();
  if (JSON.stringify(ranked) !== JSON.stringify(kept)) return `board_best ${kept.length} rows, the laps rank ${ranked.length}`;
  const counts = db.prepare('SELECT track_id, vehicle, physics, event, COUNT(*) AS drivers FROM board_best GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4').all();
  const keptCounts = db.prepare('SELECT track_id, vehicle, physics, event, drivers FROM board_counts WHERE drivers != 0 ORDER BY 1, 2, 3, 4').all();
  if (JSON.stringify(counts) !== JSON.stringify(keptCounts)) return 'board_counts differ from the drivers on board_best';
  const negative = db.prepare('SELECT COUNT(*) AS n FROM board_counts WHERE drivers < 0').get() as { n: number };
  if (negative.n > 0) return 'a board count below zero';
  // Migration 0023: the laps stored on each board, kept through the uploads' delete-then-insert, renames and deletions
  const keepsLaps = (db.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('board_counts') WHERE name = 'laps'").get() as { n: number }).n > 0;
  if (keepsLaps) {
    const lapCounts = db.prepare('SELECT track_id, vehicle, physics, event, COUNT(*) AS laps FROM laps GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4').all();
    const keptLaps = db.prepare('SELECT track_id, vehicle, physics, event, laps FROM board_counts WHERE laps != 0 ORDER BY 1, 2, 3, 4').all();
    if (JSON.stringify(lapCounts) !== JSON.stringify(keptLaps)) return 'board_counts.laps differ from the laps stored on each board';
  }

  const rankedR = db
    .prepare(
      'SELECT track_id, vehicle, physics, event, realism, name_key, id AS lap_id, lap_time_ms, created_at FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY track_id, vehicle, physics, event, realism, name_key ORDER BY lap_time_ms, created_at, id) AS rn FROM laps) WHERE rn = 1 ORDER BY 1, 2, 3, 4, 5, 6',
    )
    .all();
  const keptR = db.prepare('SELECT track_id, vehicle, physics, event, realism, name_key, lap_id, lap_time_ms, created_at FROM board_best_realism ORDER BY 1, 2, 3, 4, 5, 6').all();
  if (JSON.stringify(rankedR) !== JSON.stringify(keptR)) return `board_best_realism ${keptR.length} rows, the laps rank ${rankedR.length}`;
  const countsR = db.prepare('SELECT track_id, vehicle, physics, event, realism, COUNT(*) AS drivers FROM board_best_realism GROUP BY 1, 2, 3, 4, 5 ORDER BY 1, 2, 3, 4, 5').all();
  const keptCountsR = db.prepare('SELECT track_id, vehicle, physics, event, realism, drivers FROM board_counts_realism WHERE drivers != 0 ORDER BY 1, 2, 3, 4, 5').all();
  if (JSON.stringify(countsR) !== JSON.stringify(keptCountsR)) return 'board_counts_realism differ from the drivers on board_best_realism';
  const negativeR = db.prepare('SELECT COUNT(*) AS n FROM board_counts_realism WHERE drivers < 0').get() as { n: number };
  return negativeR.n > 0 ? 'a per-realism board count below zero' : null;
}

/** A D1 over an existing node:sqlite database (fakeD1 makes its own) */
function d1Over(db: DatabaseSync): D1Database {
  type Bind = null | number | bigint | string;
  const rows = (sql: string, binds: unknown[]) => db.prepare(sql).all(...(binds as Bind[])) as Record<string, unknown>[];
  const statement = (sql: string, binds: unknown[]) => ({
    bind: (...values: unknown[]) => statement(sql, values),
    first: async <T>() => (rows(sql, binds)[0] as T | undefined) ?? null,
    all: async <T>() => ({ results: rows(sql, binds) as T[], success: true, meta: {} }),
    run: async () => ({ results: [], success: true, meta: { changes: Number(db.prepare(sql).run(...(binds as Bind[])).changes) } }),
    exec: () => ({ results: rows(sql, binds), success: true, meta: {} }),
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements) => statements.map((s) => (s as unknown as ReturnType<typeof statement>).exec()),
  } as D1Database;
}

const depsOf = (db: DatabaseSync): BoardDeps => ({ db: d1Over(db), ghosts: fakeR2(), eventRule: () => null, now: () => 0 });

async function read(deps: BoardDeps, board: Board, opts: { name?: string; limit?: number; offset?: number; near?: number; realism?: string }): Promise<string> {
  const q = new URLSearchParams({ track: board[0], vehicle: board[1], physics: String(board[2]), event: board[3] });
  if (opts.name !== undefined) q.set('name', opts.name);
  if (opts.limit !== undefined) q.set('limit', String(opts.limit));
  if (opts.offset !== undefined) q.set('offset', String(opts.offset));
  if (opts.near !== undefined) q.set('near', String(opts.near));
  if (opts.realism !== undefined) q.set('realism', opts.realism);
  const answer = await listLaps(deps, new URL(`https://x/api/laps?${q}`));
  return JSON.stringify(answer);
}

async function main(): Promise<void> {
  // Kept from the start (the migration on an empty board), and ranked from the laps as before (no migration)
  const kept = new DatabaseSync(':memory:');
  kept.exec(sqlOf(FILES));
  const plain = new DatabaseSync(':memory:');
  plain.exec(sqlOf(BEFORE));
  // Filled before the migration, then migrated: the migration's own fill
  const late = new DatabaseSync(':memory:');
  late.exec(sqlOf(BEFORE));
  const tw = new Twins([kept, plain, late]);
  const keptDeps = depsOf(kept);
  const plainDeps = depsOf(plain);
  const lateDeps = depsOf(late);

  const errors: unknown[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => void errors.push(args);

  let nowMs = 1_765_000_000_000;
  for (let i = 0; i < 400; i++) upload(tw, (nowMs += int(0, 2)));
  late.exec(readFileSync(join(DIR, KEPT), 'utf8'));
  late.exec(readFileSync(join(DIR, KEPT_REALISM), 'utf8'));
  check('the migration fills the kept order (0017 + 0021) from the laps as they stand', keptMatchesLaps(late) === null, keptMatchesLaps(late) ?? '');
  check('the kept order kept through 400 uploads matches the laps', keptMatchesLaps(kept) === null, keptMatchesLaps(kept) ?? '');

  let reads = 0;
  let mismatches = 0;
  let firstMismatch = '';
  let consistency: string | null = null;
  const compare = async (board: Board, opts: Parameters<typeof read>[2]) => {
    const want = await read(plainDeps, board, opts);
    for (const deps of [keptDeps, lateDeps]) {
      const got = await read(deps, board, opts);
      reads++;
      if (got !== want) {
        mismatches++;
        firstMismatch ||= `${JSON.stringify({ board, opts })}\n  kept:   ${got.slice(0, 400)}\n  ranked: ${want.slice(0, 400)}`;
      }
    }
  };
  let places = 0;
  let placeMismatches = 0;
  for (let round = 0; round < 60; round++) {
    // A mix of writes: new laps, a lap taken off by hand, a driver's laps going (a lapsed name), renames
    for (let i = 0; i < 25; i++) {
      const r = rand();
      if (r < 0.7) upload(tw, (nowMs += int(0, 2)));
      else if (r < 0.82) {
        const row = plain.prepare('SELECT id FROM laps ORDER BY random() LIMIT 1').get() as { id: string } | undefined;
        if (row) tw.run('DELETE FROM laps WHERE id = ?', row.id);
      } else if (r < 0.88) tw.run('DELETE FROM laps WHERE name_key = ?', pick(NAMES));
      else if (r < 0.97) rename(tw, plain);
      // The same name in other letters: the board shows it as now written, nothing moves
      else tw.run('UPDATE laps SET driver_name = ? WHERE name_key = ?', pick(NAMES).toUpperCase(), pick(NAMES));
    }
    consistency ||= keptMatchesLaps(kept) ?? keptMatchesLaps(late);
    for (let i = 0; i < 12; i++) {
      const board = pick(boards);
      const name = rand() < 0.75 ? pick(NAMES).toUpperCase() : rand() < 0.5 ? 'nobody here' : undefined;
      const realism = rand() < 0.35 ? undefined : pick([...SIM_REALISM_LEVELS, 'all']);
      await compare(board, { name, limit: int(1, 30), offset: rand() < 0.5 ? 0 : int(0, 40), near: rand() < 0.3 ? 0 : int(1, 5), realism });
    }
    await compare(pick(boards), {});
    for (let i = 0; i < 6; i++) {
      const board = pick(boards);
      const name = pick(NAMES);
      const ms = 90_000 + 50 * int(0, 40);
      const realism = rand() < 0.7 ? pick(SIM_REALISM_LEVELS) : undefined;
      const want = JSON.stringify(await boardPlace(plainDeps.db, board, name, ms, realism));
      places++;
      for (const deps of [keptDeps, lateDeps]) if (JSON.stringify(await boardPlace(deps.db, board, name, ms, realism)) !== want) placeMismatches++;
    }
  }
  check('the kept order matches the laps after every round of uploads, deletions and renames', consistency === null, consistency ?? '');
  check(`${reads} board reads from the kept order: the same answers as ranking the laps (pages, sizes, revisions, a driver's place and the places around)`, mismatches === 0, `${mismatches} differ; first: ${firstMismatch}`);
  check(`${places * 2} places after an upload: the same rank and size`, placeMismatches === 0, `${placeMismatches} differ`);
  const lapsLeft = (kept.prepare('SELECT COUNT(*) AS n FROM laps').get() as { n: number }).n;
  const ties = (kept.prepare('SELECT COUNT(*) AS n FROM (SELECT 1 FROM board_best GROUP BY track_id, vehicle, physics, event, lap_time_ms HAVING COUNT(*) > 1)').get() as { n: number }).n;
  check('the boards read had laps and ties on time to settle', lapsLeft > 100 && ties > 5, `${lapsLeft} laps, ${ties} tied times`);

  // Narrowed and all-cars boards still rank the laps: the same through either database
  const narrowed = new URL(`https://x/api/laps?track=${TRACKS[0]}&vehicle=${CARS[0]}&physics=7&assists=${ASSISTS[0]}&name=driver%201&near=2`);
  check('a board narrowed to a class reads the same with or without the kept order', JSON.stringify(await listLaps(keptDeps, narrowed)) === JSON.stringify(await listLaps(plainDeps, narrowed)));
  check('nothing was logged: no read fell back, and a database without the kept order falls back quietly', errors.length === 0, JSON.stringify(errors).slice(0, 300));
  console.error = realError;

  // The kept order is what the reads use: the order's index, no sort of the board
  const plan = (sql: string, ...binds: (string | number)[]) =>
    (kept.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...binds) as { detail: string }[]).map((r) => r.detail).join(' | ');
  const page = plan(
    "SELECT l.* FROM board_best b JOIN laps l ON l.id = b.lap_id WHERE b.track_id = ? AND b.vehicle = ? AND b.physics = ? AND b.event = ? ORDER BY b.lap_time_ms, b.created_at, b.lap_id LIMIT 20",
    't', 'v', 7, '',
  );
  check('a page walks the board\'s order in its index, unsorted', page.includes('board_best_order') && !page.includes('TEMP B-TREE'), page);
  const place = plan(
    "SELECT COUNT(*) FROM (SELECT lap_time_ms AS t, created_at AS c, lap_id AS i FROM board_best WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? AND name_key = ?) me JOIN board_best b ON b.track_id = ? AND b.vehicle = ? AND b.physics = ? AND b.event = ? AND b.lap_time_ms <= me.t AND (b.lap_time_ms, b.created_at, b.lap_id) < (me.t, me.c, me.i)",
    't', 'v', 7, '', 'n', 't', 'v', 7, '',
  );
  check('a driver\'s place reads the driver\'s row, then the places ahead in the order\'s index', /SEARCH me|SEARCH board_best USING (INDEX|PRIMARY KEY|COVERING INDEX) sqlite_autoindex/.test(place) && /SEARCH b USING COVERING INDEX board_best_order \(.*lap_time_ms<\?\)/.test(place), place);
  const pageRealism = plan(
    "SELECT l.* FROM board_best_realism b JOIN laps l ON l.id = b.lap_id WHERE b.track_id = ? AND b.vehicle = ? AND b.physics = ? AND b.event = ? AND b.realism = ? ORDER BY b.lap_time_ms, b.created_at, b.lap_id LIMIT 20",
    't', 'v', 7, '', 'full',
  );
  check('a per-realism page walks board_best_realism_order unsorted', pageRealism.includes('board_best_realism_order') && !pageRealism.includes('TEMP B-TREE'), pageRealism);
  const placeRealism = plan(
    "SELECT COUNT(*) FROM (SELECT lap_time_ms AS t, created_at AS c, lap_id AS i FROM board_best_realism WHERE track_id = ? AND vehicle = ? AND physics = ? AND event = ? AND realism = ? AND name_key = ?) me JOIN board_best_realism b ON b.track_id = ? AND b.vehicle = ? AND b.physics = ? AND b.event = ? AND b.realism = ? AND b.lap_time_ms <= me.t AND (b.lap_time_ms, b.created_at, b.lap_id) < (me.t, me.c, me.i)",
    't', 'v', 7, '', 'full', 'n', 't', 'v', 7, '', 'full',
  );
  check('a per-realism driver place uses board_best_realism_order covering index', /SEARCH me|SEARCH board_best_realism USING (INDEX|PRIMARY KEY|COVERING INDEX) sqlite_autoindex/.test(placeRealism) && /SEARCH b USING COVERING INDEX board_best_realism_order \(.*lap_time_ms<\?\)/.test(placeRealism), placeRealism);

  // Answers kept for everyone: the drivers to date, a week's race results
  const shared = fakeD1(sqlOf(FILES));
  const t0 = 1_765_000_000_000;
  const insertLap = (name: string) =>
    shared
      .prepare(
        "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, 'chang', ?, 7, '', 'pro', 'full', 'dry', 'medium', ?, ?, 'DRV', 90000, 30000, 30000, 30000, 0, 0)",
      )
      .bind(uuid(), CARS[0], name, name)
      .run();
  await insertLap('one');
  const first = await driversToDate(shared, t0);
  await insertLap('two');
  const kept1 = await driversToDate(shared, t0 + DRIVERS_TO_DATE_MS - 1);
  const later = await driversToDate(shared, t0 + DRIVERS_TO_DATE_MS + 1);
  check('the drivers to date are counted once and kept for everyone, then counted again', first === 1 && kept1 === 1 && later === 2, `${first}, ${kept1}, ${later}`);

  const week = '2026-W49';
  const url = new URL(`https://x/api/races/results?week=${week}`);
  const race = (id: string, finishedMs: number) => ({ id, week, kind: 'open' as const, trackId: 'chang', vehicle: CARS[0], laps: 5, finishedMs });
  await storeRaceResult(shared, race('race-a', t0), [], {});
  const a = (await listRaceResults(shared, url, t0)).body as { races: { id: string }[] };
  await shared.prepare("INSERT INTO races (id, week, kind, track_id, vehicle, laps, finished_ms) VALUES ('race-x', ?, 'open', 'chang', ?, 5, ?)").bind(week, CARS[0], t0 + 1).run();
  const kept2 = (await listRaceResults(shared, url, t0 + WEEK_RESULTS_MS - 1)).body as { races: { id: string }[] };
  await storeRaceResult(shared, race('race-b', t0 + 2), [], {});
  const b = (await listRaceResults(shared, url, t0 + 3)).body as { races: { id: string }[] };
  check(
    'a week\'s results are kept for everyone, and a stored race shows at once',
    a.races.length === 1 && kept2.races.length === 1 && b.races.length === 3 && b.races[0].id === 'race-b',
    `${a.races.length}, ${kept2.races.length}, ${b.races.map((r) => r.id)}`,
  );
  const bad = await listRaceResults(shared, new URL('https://x/api/races/results?week=x'), t0);
  check('a bad week is still refused', bad.status === 400);

  if (failures > 0) {
    console.log(`\n${failures} board-order check(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll board-order checks passed.');
}

void main();
