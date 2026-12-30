/**
 * The hot lap's target lap (src/lib/net/hot-lap-ladder.ts): the next place up on the board when the player has a lap
 * there, their own time in first place, their best on this device or the AI's lap without one; a lap a board won't
 * take beats no place; and a board page read either way (by name, or as anyone reads it) gives the same answer.
 *
 *   npx tsx scripts/verify/verify-hot-lap-ladder.ts
 */
import assert from "node:assert/strict";
import type { BoardPage } from "../../src/lib/net/board-client";
import { beatsTarget, coversPlaceAbove, hotLapTarget, ladderBoard, withPostedLap, type LadderBoard, type LadderInput } from "../../src/lib/net/hot-lap-ladder";
import { soloSessionOf } from "../../src/lib/session-name";
import type { LeaderboardEntry } from "../../src/lib/sim/lap-types";

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const names = ["Ana", "Ben", "Cem", "Dee", "Eli", "Fay"];
const times = [80_000, 81_000, 82_000, 82_000, 84_000, 85_000];

/** The ladder's view of a board of the six drivers above, with the player in `myPos` (1-based; 0: not on it) */
function board(myPos: number): LadderBoard {
  const rows = names.map((name, i) => ({ pos: i + 1, name: i + 1 === myPos ? "Player" : name, ms: times[i], mine: i + 1 === myPos }));
  return { rows, me: myPos ? { pos: myPos, ms: times[myPos - 1] } : null };
}

const input = (over: Partial<LadderInput>): LadderInput => ({ board: null, boardPaceMs: null, ownMs: null, aiMs: 90_000, ...over });

check("mid-board: the next place up", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(5) })), { kind: "place", pos: 4, name: "Dee", ms: 82_000, mineMs: 84_000 });
});

check("a tie above: the lower of the two places", () => {
  // Cem and Dee share a time: beating it takes both, and the panel names the nearer one
  assert.deepEqual(hotLapTarget(input({ board: board(6) })), { kind: "place", pos: 5, name: "Eli", ms: 84_000, mineMs: 85_000 });
  assert.equal(hotLapTarget(input({ board: board(5) }))?.kind, "place");
});

check("a tie with the player is not 'faster'", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(4) })), { kind: "place", pos: 2, name: "Ben", ms: 81_000, mineMs: 82_000 });
});

check("first place: their own time to beat", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(1) })), { kind: "first", ms: 80_000, mineMs: 80_000 });
});

check("first place keeps the faster of the board's lap and theirs", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(1), boardPaceMs: 79_500 })), { kind: "first", ms: 79_500, mineMs: 79_500 });
});

check("an unposted lap past a driver moves on to the next", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(5), boardPaceMs: 81_500 })), { kind: "place", pos: 2, name: "Ben", ms: 81_000, mineMs: 81_500 });
});

check("faster than the board but not first on it: their own time, no place claimed", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(3), boardPaceMs: 79_000 })), { kind: "best", ms: 79_000, mineMs: 79_000 });
});

check("no lap on the board: their best on this device", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(0), ownMs: 95_000 })), { kind: "best", ms: 95_000, mineMs: 95_000 });
});

check("no lap anywhere: the AI's", () => {
  assert.deepEqual(hotLapTarget(input({ board: board(0) })), { kind: "ai", ms: 90_000, mineMs: null });
  assert.deepEqual(hotLapTarget(input({})), { kind: "ai", ms: 90_000, mineMs: null });
});

check("offline: their best on this device", () => {
  assert.deepEqual(hotLapTarget(input({ ownMs: 83_000 })), { kind: "best", ms: 83_000, mineMs: 83_000 });
});

check("nothing to aim at: no target", () => {
  assert.equal(hotLapTarget(input({ aiMs: null })), null);
});

check("only a lap a board takes beats a place", () => {
  const place = hotLapTarget(input({ board: board(5) }))!;
  assert.equal(beatsTarget(place, { ms: 81_900, onBoards: true }), true);
  assert.equal(beatsTarget(place, { ms: 81_900, onBoards: false }), false);
  assert.equal(beatsTarget(place, { ms: 82_000, onBoards: true }), false, "equal is not beaten");
  assert.equal(beatsTarget(place, { ms: 82_100, onBoards: true }), false);
  const first = hotLapTarget(input({ board: board(1) }))!;
  assert.equal(beatsTarget(first, { ms: 79_000, onBoards: false }), false);
  // Their own best and the AI's lap stand on any valid lap (a mod car has no board)
  assert.equal(beatsTarget({ kind: "best", ms: 90_000, mineMs: 90_000 }, { ms: 89_999, onBoards: false }), true);
  assert.equal(beatsTarget({ kind: "ai", ms: 90_000, mineMs: null }, { ms: 89_999, onBoards: false }), true);
});

const entry = (name: string, ms: number): LeaderboardEntry => ({
  name,
  code: name.slice(0, 3).toUpperCase(),
  lapTimeMs: ms,
  sectorTimesMs: [ms / 3, ms / 3, ms / 3],
  vehicle: "lc26",
  trackId: "test_pad",
  recordedAt: 1_700_000_000_000,
  source: "remote",
});

check("a named read: the top, the places round the player, their place from `me`", () => {
  const page: BoardPage = {
    entries: [entry("Ana", 80_000), entry("Ben", 81_000)],
    offset: 0,
    total: 90,
    me: { rank: 41, pos: 41, entry: entry("The  Player", 90_000), aboveMs: 89_000 },
    near: { pos: 39, entries: [entry("Far", 88_000), entry("Near", 89_000), entry("the player", 90_000)] },
    physics: [],
  };
  const read = ladderBoard(page, "the player");
  assert.deepEqual(read.me, { pos: 41, ms: 90_000 });
  assert.deepEqual(hotLapTarget(input({ board: read })), { kind: "place", pos: 40, name: "Near", ms: 89_000, mineMs: 90_000 });
});

check("an unnamed read finds the player by their name", () => {
  const page: BoardPage = { entries: [entry("Ana", 80_000), entry("PLAYER", 81_000)], offset: 0, total: 2, me: null, near: null, physics: [] };
  const read = ladderBoard(page, "player");
  assert.deepEqual(read.me, { pos: 2, ms: 81_000 });
  assert.deepEqual(hotLapTarget(input({ board: read })), { kind: "place", pos: 1, name: "Ana", ms: 80_000, mineMs: 81_000 });
  assert.equal(ladderBoard(page, "nobody").me, null);
  assert.equal(ladderBoard(page, "").me, null, "an empty name is nobody's row");
});

check("a posted lap moves the player up before the board is read again", () => {
  const read = board(6);
  const after = withPostedLap(read, 4, 81_900);
  assert.deepEqual(after.me, { pos: 4, ms: 81_900 });
  assert.deepEqual(hotLapTarget(input({ board: after })), { kind: "place", pos: 2, name: "Ben", ms: 81_000, mineMs: 81_900 });
  // A slower answer (the board holds a faster one already) changes nothing
  assert.equal(withPostedLap(board(3), 9, 99_000).me?.pos, 3);
  // The first lap posted gives a place where there was none
  assert.deepEqual(withPostedLap(board(0), 7, 85_500).me, { pos: 7, ms: 85_500 });
});

check("whether the rows read reach the place above", () => {
  const read = board(5);
  assert.equal(coversPlaceAbove(read, 1), true);
  assert.equal(coversPlaceAbove(read, 4), true, "row 3 was read");
  assert.equal(coversPlaceAbove(read, 7), true, "row 6 was read");
  assert.equal(coversPlaceAbove(read, 8), false, "nothing read round place 7");
});

check("no place is named across rows that were not read", () => {
  // The board as the lap board reads it: the top seven, then the places round the player's (P48 to P52)
  const row = (pos: number, mine = false) => ({ pos, name: mine ? "Player" : `D${pos}`, ms: 80_000 + pos * 100, mine });
  const read: LadderBoard = { rows: [...[1, 2, 3, 4, 5, 6, 7].map((p) => row(p)), row(48), row(49), row(50, true), row(51), row(52)], me: { pos: 50, ms: 85_000 } };
  assert.deepEqual(hotLapTarget(input({ board: read })), { kind: "place", pos: 49, name: "D49", ms: 84_900, mineMs: 85_000 });
  // A lap not posted, still behind P48: that place is the next one
  assert.equal(hotLapTarget(input({ board: read, boardPaceMs: 84_850 }))?.ms, 84_800);
  // Quicker than every row round the player's: P7 is not the next place, so the lap itself is the one to beat
  assert.deepEqual(hotLapTarget(input({ board: read, boardPaceMs: 84_000 })), { kind: "best", ms: 84_000, mineMs: 84_000 });
  // Just posted, the old rows still held
  assert.deepEqual(hotLapTarget(input({ board: withPostedLap(read, 40, 84_000) })), { kind: "best", ms: 84_000, mineMs: 84_000 });
  // Up among the top seven, all of them read: a place again
  assert.equal(hotLapTarget(input({ board: withPostedLap(read, 6, 80_550) }))?.ms, 80_500);
  // Posted right under the last row of the top read
  assert.equal(hotLapTarget(input({ board: withPostedLap(read, 8, 80_750) }))?.ms, 80_700);
});

check("only a solo circuit drive is a hot lap", () => {
  const of = (over: Partial<Parameters<typeof soloSessionOf>[0]>) => soloSessionOf({ freeRoam: false, testDay: false, room: false, pointToPoint: false, ...over });
  assert.equal(of({}), "hotLap");
  assert.equal(of({ pointToPoint: true }), "hillClimb");
  assert.equal(of({ room: true }), "practice");
  assert.equal(of({ room: true, pointToPoint: true }), "practice");
  assert.equal(of({ testDay: true }), "testDay");
  assert.equal(of({ freeRoam: true, room: true }), "freeRoam");
});

console.log(`${passed} checks passed`);
