/**
 * From Physics V4 a board takes only laps V4 drove. A lap under today's revision that doesn't say so (the old physics: an
 * old tab, a cached app, a changed client) is not sent by the game (`lapGoesOnBoards`) and is refused by the API with the
 * words that ask for a reload (cloudflare/api/lap-check.ts `checkLap`). Every lap V4 drove is marked (`v4LapMark`,
 * drive-session.ts) and goes up. A lap of an older revision is board.ts's to turn down, with the same words.
 *
 * Run: npx tsx src/lib/sim/v4-lap-off-boards-test.ts
 */
import { checkLap, OLDER_PHYSICS } from "../../../cloudflare/api/lap-check";
import type { CarId } from "../cars/car-registry";
import { recordTestDay, seasonTest, type CareerRun, type TestDayResult } from "../career/career-state";
import { lapGoesOnBoards, lapPhysicsVersion, type LapRecording } from "./lap-types";
import { V4_SIM_MODES, v4LapMark, v4PhysicsRequested } from "./v4-realism";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

const now = lapPhysicsVersion("ferrari-488-gte", "daytona");
const conditions = { assists: "semi_pro", realism: "full", surface: "dry", compound: "medium", physicsVersion: now };
const rec = (mark: object = {}, physicsVersion = now) => ({ version: 1, trackId: "daytona", vehicle: "ferrari-488-gte", lapTimeMs: 103_800, conditions: { ...conditions, physicsVersion, ...mark } });
const goes = (r: object) => lapGoesOnBoards(r as unknown as LapRecording);
/** The physics check's own answer: the minimal lap here is refused further on for what it lacks */
const olderPhysics = (r: object) => {
  const checked = checkLap(r);
  return !checked.ok && checked.error === OLDER_PHYSICS;
};

check("the game sends a V4 lap", goes(rec(v4LapMark(true))));
check("the API takes a V4 lap past the physics check", !olderPhysics(rec(v4LapMark(true))), JSON.stringify(checkLap(rec(v4LapMark(true)))));
check("the game does not send an unmarked lap of today's revision", !goes(rec()));
check("the API refuses one sent anyway, asking for a reload", olderPhysics(rec()) && /Reload the game/.test(OLDER_PHYSICS), JSON.stringify(checkLap(rec())));
check("an unmarked lap of an older revision is left to the older-physics answer", goes(rec({}, 9)) && !olderPhysics(rec({}, 9)));
check("a lap V4 did not drive gets no mark", !("sim" in v4LapMark(false)));

// Career's test day: a best the old physics timed is not set beside V4's (career-state.ts `recordTestDay`)
const oldDay = { trackId: "okayama", car: "lc26", laps: 4, bestMs: 90_000, targetMs: 91_000, cleanLaps: 3 };
const day = (tests: readonly object[], add: object) =>
  seasonTest(recordTestDay({ season: { tests } } as unknown as CareerRun, add as TestDayResult).season!, "okayama", "lc26" as CarId)!;
const firstV4 = day([oldDay], { trackId: "okayama", car: "lc26", laps: 1, bestMs: 93_000, targetMs: 91_000, cleanLaps: 1, v4: true });
check("the first V4 test lap starts the day's best and clean laps again", firstV4.bestMs === 93_000 && firstV4.cleanLaps === 1 && firstV4.laps === 5 && firstV4.v4 === true, JSON.stringify(firstV4));
const secondV4 = day([firstV4], { trackId: "okayama", car: "lc26", laps: 1, bestMs: 94_000, targetMs: 91_000, cleanLaps: 1, v4: true });
check("later V4 laps add to it as before", secondV4.bestMs === 93_000 && secondV4.cleanLaps === 2, JSON.stringify(secondV4));

// Every lap V4 drives is marked, however it runs, with the revision that drove it
for (const mode of V4_SIM_MODES) {
  const marked = rec(v4LapMark(v4PhysicsRequested(`?sim=${mode}&car=lc26`)));
  check(`?sim=${mode}: the lap is marked V4 with its revision, and goes up`, "sim" in marked.conditions && marked.conditions.sim === "v4" && "simRev" in marked.conditions && goes(marked));
}
// V4 is the physics on every page: no address makes a lap one of the old physics
for (const search of ["", "?car=lc26", "?sim=ts", "?sim=main", "?v4field=1"]) {
  const lap = rec(v4LapMark(v4PhysicsRequested(search)));
  check(`"${search}": the lap is marked V4 too`, "sim" in lap.conditions && lap.conditions.sim === "v4");
}

// The upload itself: an unmarked lap of today's revision (and a weekly challenge's) is never sent, nor kept to send again
void (async () => {
  let fetches = 0;
  const g = globalThis as unknown as { fetch: typeof fetch; localStorage?: Storage };
  const realFetch = g.fetch;
  g.fetch = (async () => {
    fetches++;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  const store = new Map<string, string>();
  g.localStorage ??= { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear(), key: () => null, length: 0 } as Storage;
  try {
    const { postLap } = await import("../net/board-queue");
    const lap = { ...rec(), driverName: "Test", driverCode: "TST", recordedAt: Date.now(), sampleHz: 10, sectorTimesMs: [34_600, 34_600, 34_600], data: [] } as unknown as LapRecording;
    const res = await postLap(lap, { name: "Test", code: "TST" }, "auto" as never);
    const res2 = await postLap(lap, { name: "Test", code: "TST" }, "auto" as never, { event: "2026-W51" });
    check("postLap sends no unmarked lap, to a board or a weekly challenge, and keeps none to retry", !res.ok && !res2.ok && fetches === 0 && [...store.keys()].every((k) => !/miss|queue/i.test(k)), `fetches ${fetches} keys ${[...store.keys()].join()}`);
  } finally {
    g.fetch = realFetch;
  }

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 off-boards checks passed.`);
  process.exit(failures ? 1 : 0);
})();
