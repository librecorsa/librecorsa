/**
 * The one lap a hot lap is driven at, and whether a lap just driven beat it. Pure (the board as it was read, the
 * player's own times and the AI's lap in, a target out), so scripts/verify/verify-hot-lap-ladder.ts can hold it.
 *
 * With a lap on the circuit's board for the car driven, the target is the next place up: the slowest other driver still
 * faster than the player's best, where the rows read reach down to it. First place has their own time to beat. Without a lap there, or without a board, it is
 * their own best on this device, and with no lap anywhere the AI's lap.
 */
import { driverNameKey, type BoardPage } from "./board-client";

/** One place of a board; `mine` marks the player's own row */
export interface LadderRow {
  pos: number;
  name: string;
  ms: number;
  mine: boolean;
}

/** A board as the ladder reads it */
export interface LadderBoard {
  rows: LadderRow[];
  /** The player's place and lap; null: none on this board (or not found in what was read) */
  me: { pos: number; ms: number } | null;
}

/** The lap to beat (`ms`) and the player's best it is measured from (`mineMs`; none without a lap) */
export type HotLapTarget = { ms: number; mineMs: number | null } & ({ kind: "place"; pos: number; name: string } | { kind: "first" } | { kind: "best" } | { kind: "ai" });

export interface LadderInput {
  board: LadderBoard | null;
  /** The best of the player's laps a board would take (`lapGoesOnBoards`) */
  boardPaceMs: number | null;
  /** The player's best lap, whether a board would take it or not */
  ownMs: number | null;
  /** The AI's lap in this car here; null: none to go by */
  aiMs: number | null;
}

const fastest = (...times: (number | null)[]): number | null => times.reduce<number | null>((best, ms) => (ms !== null && (best === null || ms < best) ? ms : best), null);

export function hotLapTarget({ board, boardPaceMs, ownMs, aiMs }: LadderInput): HotLapTarget | null {
  if (board?.me) {
    // A lap not posted yet still counts: nobody is asked to beat a time they have already beaten
    const pace = fastest(board.me.ms, boardPaceMs)!;
    let next: LadderRow | null = null;
    for (const row of board.rows) {
      if (row.mine || row.ms >= pace) continue;
      // Of the rows still faster, the slowest; of two on the same time, the lower place
      if (!next || row.ms > next.ms || (row.ms === next.ms && row.pos > next.pos)) next = row;
    }
    // Places not read may lie under it (the top of the board is read whole, and only the few rows round the player's): a
    // lap quicker than all of those is measured against itself until the board is read again
    const under = next === null ? 0 : next.pos + 1;
    if (next && (board.me.pos === under || board.rows.some((r) => r.pos === under))) return { kind: "place", pos: next.pos, name: next.name, ms: next.ms, mineMs: pace };
    return { kind: board.me.pos === 1 ? "first" : "best", ms: pace, mineMs: pace };
  }
  if (ownMs !== null) return { kind: "best", ms: ownMs, mineMs: ownMs };
  return aiMs !== null ? { kind: "ai", ms: aiMs, mineMs: null } : null;
}

/**
 * Whether a lap beat `target`. A board's place is beaten only by a lap a board takes; a time of the player's own, or the
 * AI's, by any valid lap. Equal is not beaten
 */
export function beatsTarget(target: HotLapTarget, lap: { ms: number; onBoards: boolean }): boolean {
  if (lap.ms >= target.ms) return false;
  return lap.onBoards || (target.kind !== "place" && target.kind !== "first");
}

/**
 * A board page as the ladder reads it: its rows and the ones round the player's, each place once. The player's row is
 * `page.me` when it was asked for by name, else the row under their name (`myKey`, driverNameKey)
 */
export function ladderBoard(page: BoardPage, myKey: string): LadderBoard {
  const rows = new Map<number, LadderRow>();
  const add = (pos: number, name: string, ms: number) => rows.set(pos, { pos, name, ms, mine: myKey !== "" && driverNameKey(name) === myKey });
  page.entries.forEach((e, i) => add(page.offset + i + 1, e.name, e.lapTimeMs));
  page.near?.entries.forEach((e, i) => add(page.near!.pos + i, e.name, e.lapTimeMs));
  const found = [...rows.values()].find((r) => r.mine);
  const me = page.me ? { pos: page.me.pos, ms: page.me.entry.lapTimeMs } : found ? { pos: found.pos, ms: found.ms } : null;
  return { rows: [...rows.values()].sort((a, b) => a.pos - b.pos), me };
}

/** A lap just posted placed the player at `rank` with `ms`: the board as it stands until it is read again */
export function withPostedLap(board: LadderBoard, rank: number, ms: number): LadderBoard {
  if (board.me && board.me.ms <= ms) return board;
  return { rows: board.rows, me: { pos: rank, ms } };
}

/** Whether `board` holds enough to name the place above `rank`: a row from that place up, or nothing above at all */
export function coversPlaceAbove(board: LadderBoard, rank: number): boolean {
  return rank <= 1 || board.rows.some((r) => r.pos === rank - 1 || (r.mine && r.pos === rank));
}
