/**
 * A V4 lap is a whole lap and goes to the boards; the same lap without the mark does not
 * (npx tsx src/lib/net/v4-lap-guard-test.ts):
 *
 *  1. A lap timed by V4's lap clock (v4-lap-clock.ts) and recorded as the page records it (LapRecorder, conditions
 *     `sim: "v4"`) is a whole lap: its time, three sectors, valid, its samples
 *  2. The mark and the revision are kept: `lapConditionsNow`, `parseLapConditions`, `validateLapRecording`; its board
 *     class is its revision's own, so its best, ghost and account copy are kept like any lap's
 *  3. `lapGoesOnBoards` says yes to it (and no to the same lap without the mark)
 *  4. `submitLap` and `postLap`, the only ways a lap goes up, turn the unmarked one down before asking the network
 *     anything (fetch is never called) and keep no miss for it
 */
import { LapRecorder, validateLapRecording } from "@/lib/sim/lap-recorder";
import { V4LapClock } from "@/lib/sim/v4-lap-clock";
import { lapBoardClass, lapConditionsNow, lapGoesOnBoards, parseLapConditions, type LapRecording } from "@/lib/sim/lap-types";
import type { CarTelemetry } from "@/types/f1";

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

// (no network and no storage here: any call to either is caught)
let fetches = 0;
globalThis.fetch = (async () => {
  fetches++;
  throw new Error("no network in this test");
}) as typeof fetch;
const store = new Map<string, string>();
let storeWrites = 0;
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => {
    storeWrites++;
    store.set(k, v);
  },
  removeItem: (k: string) => void store.delete(k),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
  clear: () => store.clear(),
};

async function main(): Promise<void> {
  // 1. Two laps of a 3,000 m circuit at 50 m/s (60 s a lap), a frame each 1/60 s, recorded as drive-session records V4's
  const L = 3000;
  const clock = new V4LapClock({ lapLengthM: L, sectorStartsM: [1000, 2000] });
  const recorder = new LapRecorder({ trackLengthM: L, turns: [], trackId: "rwanda_official", vehicle: "amg-gt3", driverName: "Test", driverCode: "TST" });
  const tel = { speedKmh: 180, throttle: 1, brake: 0, steering: 0, gear: 5, offTrack: false, runId: 0 } as unknown as CarTelemetry;
  const conditions = {
    ...lapConditionsNow({ assists: "pro", compound: "soft", lineWaterMm: 0, realism: "full", vehicle: "amg-gt3", trackId: "rwanda_official", sim: "v4", simRev: 7 }),
    autopilot: false,
  } as Parameters<LapRecorder["update"]>[0]["conditions"];
  const laps: LapRecording[] = [];
  const valid: boolean[] = [];
  for (let i = 0; i <= 60 * 135; i++) {
    const t = i / 60;
    const s = (2800 + 50 * t) % L;
    clock.update(t, s);
    // (the V4 HUD's mirror of the clock, as the bridge copies it into the drawn car's telemetry)
    Object.assign(tel, {
      lapCount: clock.lapCount,
      currentLapTimeMs: clock.currentLapTimeMs,
      lastLapTimeMs: clock.lastLapTimeMs,
      sectorTimesMs: clock.sectorTimesMs,
      lapInvalid: clock.lapInvalid,
      lastLapValid: clock.lastLapValid,
      trackDistanceM: s,
    });
    const done = recorder.update({ telemetry: tel, position: { x: s, y: 0, z: 0 }, quaternion: { x: 0, y: 0, z: 0, w: 1 }, conditions });
    if (done) {
      laps.push(done.recording);
      valid.push(done.summary.valid);
    }
  }
  const lap = laps[0];
  check("1. V4 laps recorded: two 60 s laps", laps.length === 2 && laps.every((r) => Math.abs(r.lapTimeMs - 60_000) <= 1), laps.map((r) => r.lapTimeMs).join());
  check(
    "1. sectors of 20 s each, valid, samples from the line on",
    lap !== undefined && lap.sectorTimesMs.every((x) => Math.abs(x - 20_000) <= 1) && valid.every(Boolean) && lap.data[0] < 0.1 && lap.data[1] < 5,
    lap ? `${lap.sectorTimesMs} ${valid} first sample t ${lap.data[0]} s ${lap.data[1]} m` : "none"
  );

  // 2. The mark kept
  check("2. lapConditionsNow keeps sim: v4", lap?.conditions?.sim === "v4");
  check("2. parseLapConditions keeps it, and nothing else reads as V4", parseLapConditions({ ...lap!.conditions })?.sim === "v4" && parseLapConditions({ ...lap!.conditions, sim: "v5" })?.sim === undefined);
  const checked = validateLapRecording(JSON.parse(JSON.stringify(lap)));
  check("2. validateLapRecording keeps it (a saved or exported lap read back)", checked?.conditions?.sim === "v4");
  check("2. the revision is kept too, and only on a V4 lap", checked?.conditions?.simRev === 7 && parseLapConditions({ ...lap!.conditions, sim: undefined })?.simRev === undefined && parseLapConditions({ ...lap!.conditions, simRev: -1 })?.simRev === undefined);
  const board = lapBoardClass(lap!.conditions!);
  const { sim: _sim, simRev: _rev, ...unmarked } = lap!.conditions!;
  check("2. its board class is its revision's own", board === `p${lap!.conditions!.physicsVersion}-pro-full-dry` && board === lapBoardClass(unmarked), board);

  // 3. lapGoesOnBoards
  check("3. lapGoesOnBoards: yes to a V4 lap, no to the same lap without the mark", lapGoesOnBoards(lap!) && !lapGoesOnBoards({ ...lap!, conditions: unmarked }));

  // 4. submitLap and postLap
  const { submitLap, OLDER_PHYSICS_LAP } = await import("./leaderboard");
  const { postLap } = await import("./board-queue");
  const writesBefore = storeWrites;
  const old = { ...lap!, conditions: unmarked };
  const sent = await submitLap(old);
  check("4. submitLap turns the unmarked lap down", sent.ok === false && sent.error === OLDER_PHYSICS_LAP, JSON.stringify(sent));
  const posted = await postLap(old, { name: "Test", code: "TST" }, "auto");
  check("4. postLap turns it down too", posted.ok === false && posted.error === OLDER_PHYSICS_LAP, JSON.stringify(posted));
  check("4. the network never asked, no miss kept", fetches === 0 && storeWrites === writesBefore, `${fetches} fetches, ${storeWrites - writesBefore} writes`);

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 lap guard checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
