/**
 * The speed traps and street sprints of a free-roam map (src/lib/street-events/): crossing a line, timing a sprint,
 * following its route, what ends one, and the bests that are kept.
 *
 * Runs on a street plan of its own, so no circuit files are needed; the city's own events are checked too where its
 * files are:
 *   npx tsx scripts/verify/verify-free-roam-sprints.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { parseStreetEvents, placeOnRoute, type StreetEventsJson, type StreetGate } from "../../src/lib/street-events/data";
import { STANDING_S, StreetEventRules, TURN_BEGUN_M, nextTurn, type StreetEvent, type StreetReading } from "../../src/lib/street-events/rules";
import { STREET_BESTS_KEY, StreetBests } from "../../src/lib/street-events/bests";
import { announceBackOnRoad } from "../../src/lib/back-on-road";
import { StreetEventsRuntime } from "../../src/lib/street-events/runtime";
import { sprintLive, streetHud } from "../../src/lib/street-events/live";
import { streetMarkers } from "../../src/lib/street-markers";
import { setHudCueSink, type HudCue } from "../../src/lib/audio/hud-cues";
import { nearestStreet, parseStreets } from "../../src/lib/streets";
import { STORAGE_KEYS } from "../../src/components/settings/storage";
import { classifyKey } from "../../src/lib/account/save-model";
import type { RawTrackJson } from "../../src/lib/track-json";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

type Point = [number, number];
const gate = (x: number, z: number, dirX: number, dirZ: number, widthM = 12): StreetGate => ({ x, y: 0, z, dirX, dirZ, widthM });

// "Hook": 300 m east, right (south) 200 m, right (west) 200 m; "Straight": 500 m east, 100 m further south, at first in
// the same direction as Hook's last street is against
const json: StreetEventsJson = {
  version: 1,
  traps: [{ id: "trap", name: "Trap", ...gate(100, 0, 1, 0) }],
  sprints: [
    {
      id: "hook", name: "Hook", lengthM: 700,
      start: gate(0, 0, 1, 0), finish: gate(100, 200, -1, 0),
      turns: [[300, 90], [500, 90]], splits: [175, 350, 525],
      points: [0, 0, 0, 300, 0, 0, 300, 0, 200, 100, 0, 200],
    },
    {
      id: "straight", name: "Straight", lengthM: 500,
      start: gate(0, 300, 1, 0), finish: gate(500, 300, 1, 0),
      turns: [], splits: [125, 250, 375],
      points: [0, 0, 300, 500, 0, 300],
    },
  ],
};
const events = parseStreetEvents(json);
const hook = events.sprints[0];

/** A line `right` metres to the right of another, its corners meeting */
function beside(path: Point[], right: number): Point[] {
  if (right === 0) return path;
  const dir = path.slice(1).map((q, i): Point => {
    const l = Math.hypot(q[0] - path[i][0], q[1] - path[i][1]);
    return [(q[0] - path[i][0]) / l, (q[1] - path[i][1]) / l];
  });
  return path.map((p, i): Point => {
    const [ax, az] = dir[Math.max(i - 1, 0)];
    const [bx, bz] = dir[Math.min(i, dir.length - 1)];
    const k = right / (1 + ax * bx + az * bz);
    return [p[0] - (az + bz) * k, p[1] + (ax + bx) * k];
  });
}

/** Drives a line at a speed that may change along it, read every `frameS`, `right` metres to the right of the line */
function drive(middle: Point[], opts: { speed?: (m: number) => number; frameS?: number | (() => number); right?: number; startS?: number; on?: (r: StreetReading, m: number) => StreetReading | null; rules?: StreetEventRules; seen?: StreetEvent[] } = {}) {
  const seen: StreetEvent[] = opts.seen ?? [];
  const rules = opts.rules ?? new StreetEventRules(events, (e) => seen.push(e));
  const speed = opts.speed ?? (() => 20);
  const path = beside(middle, opts.right ?? 3);
  const at: number[] = [0];
  for (let i = 1; i < path.length; i++) at.push(at[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const place = (m: number): Point => {
    let i = 1;
    while (i < path.length - 1 && at[i] < m) i++;
    const l = at[i] - at[i - 1];
    const dx = (path[i][0] - path[i - 1][0]) / l, dz = (path[i][1] - path[i - 1][1]) / l;
    const d = m - at[i - 1];
    return [path[i - 1][0] + dx * d, path[i - 1][1] + dz * d];
  };
  let t = opts.startS ?? 5;
  let m = 0;
  // The way it goes is worked out in fine steps, whatever the frames read of it: the same drive at every frame rate
  const STEP = 0.0005;
  let nextRead = 0;
  let k = 0;
  const lengthM = at[at.length - 1];
  while (m < lengthM) {
    if (k * STEP >= nextRead - 1e-9) {
      const [x, z] = place(m);
      const r: StreetReading = { timeS: t + k * STEP, x, z, speedMs: Math.abs(speed(m)), carId: "lc26", placement: 1, autopilot: false };
      const told = opts.on ? opts.on(r, m) : r;
      if (told) rules.update(told);
      nextRead += typeof opts.frameS === "function" ? opts.frameS() : (opts.frameS ?? 1 / 60);
    }
    m += speed(m) * STEP;
    k++;
  }
  t += k * STEP;
  return { seen, rules, endS: t };
}
const kinds = (seen: StreetEvent[]) => seen.map((e) => (e.kind === "ended" ? `ended:${e.why}` : e.kind)).join(" ");
const finish = (seen: StreetEvent[]) => seen.find((e): e is Extract<StreetEvent, { kind: "finished" }> => e.kind === "finished");
const HOOK: Point[] = [[-50, 0], [300, 0], [300, 200], [40, 200]];

function rulesPart(): void {
  console.log("Speed traps");
  {
    const along = drive([[20, 0], [200, 0]], { speed: () => 30 });
    const e = along.seen[0];
    check("the speed over the line is read", kinds(along.seen) === "trap" && e.kind === "trap" && near(e.speedKmh, 108, 0.01), e?.kind === "trap" ? `${e.speedKmh.toFixed(3)} km/h` : "");
    check("... the other way too", kinds(drive([[200, 0], [20, 0]]).seen) === "trap");
    // 25 m/s, 0.4 m/s faster each metre: on the line it is 25 + 0.4 × 80
    const quick = drive([[20, 0], [200, 0]], { speed: (m) => 25 + 0.4 * m }).seen[0];
    const slow = drive([[20, 0], [200, 0]], { speed: (m) => 25 + 0.4 * m, frameS: 0.05 }).seen[0];
    const read = (x: StreetEvent) => (x.kind === "trap" ? x.speedKmh / 3.6 : NaN);
    check("a car speeding up is read at the line, at 60 and at 20 frames a second", near(read(quick), 57, 0.05) && near(read(slow), 57, 0.5), `${read(quick).toFixed(2)} and ${read(slow).toFixed(2)} m/s, 57 at the line`);
    check("anywhere across the street counts, two wheels on the kerb too", [-7, -5, 0, 5, 7].every((right) => kinds(drive([[20, 0], [200, 0]], { right }).seen) === "trap"));
    check("... the pavement beyond does not", kinds(drive([[20, 0], [200, 0]], { right: 9 }).seen) === "" && kinds(drive([[20, 0], [200, 0]], { right: -9 }).seen) === "");
    check("rolling over it at walking pace is not read", kinds(drive([[90, 0], [110, 0]], { speed: () => 3 }).seen) === "");
    check("a car put past it has not crossed it", kinds(drive([[20, 0], [160, 0]], { on: (r, m) => (m > 40 ? { ...r, x: r.x + 80 } : r) }).seen) === "");
  }

  console.log("A sprint");
  {
    const run = drive(HOOK);
    check("over the start, three splits and the finish", kinds(run.seen) === "started trap split split split finished", kinds(run.seen));
    const end = finish(run.seen);
    // Three metres right of the middle, each right turn is 6 m shorter: 688 m
    check("its time is the way at the car's speed", end !== undefined && near(end.timeS, 688 / 20, 0.001), `${end?.timeS.toFixed(4)} s, 688 m at 20 m/s`);
    check("its splits are at a quarter, a half and three quarters", end !== undefined && end.run.splits.length === 3 && [175, 344, 513].every((m, i) => near(end.run.splits[i], m / 20, 0.001)), end?.run.splits.map((s) => s.toFixed(3)).join(" "));
    check("nothing runs after it", run.rules.run === null);
    const wobble = (m: number) => 22 + 12 * Math.sin(m / 23);
    const times = [1 / 240, 1 / 60, 1 / 30, 1 / 20].map((frameS) => finish(drive(HOOK, { speed: wobble, frameS }).seen)?.timeS ?? NaN);
    check("... the same at 240, 60, 30 and 20 frames a second", Math.max(...times) - Math.min(...times) < 0.012, times.map((t) => t.toFixed(4)).join(" "));
    let n = 0;
    const uneven = finish(drive(HOOK, { speed: wobble, frameS: () => [0.008, 0.033, 0.016, 0.12, 0.004][n++ % 5] }).seen)?.timeS ?? NaN;
    check("... and with uneven frames", near(uneven, times[0], 0.03), uneven.toFixed(4));
    const late = finish(drive(HOOK, { startS: 86400 }).seen)?.timeS ?? NaN;
    check("... and a day into the session", near(late, end?.timeS ?? NaN, 1e-6), late.toFixed(6));
  }
  {
    // A pause: the clock stands, the frames go on
    const seen: StreetEvent[] = [];
    const rules = new StreetEventRules(events, (e) => seen.push(e));
    let held: StreetReading | null = null;
    drive(HOOK, { rules, seen, on: (r, m) => {
      if (m > 200 && !held) {
        held = r;
        for (let i = 0; i < 500; i++) rules.update(r);
      }
      return r;
    } });
    check("a pause costs it nothing", near(finish(seen)?.timeS ?? NaN, 34.4, 0.001), `${finish(seen)?.timeS.toFixed(4)} s`);
    // A replay watched meanwhile: no readings for 1.5 s of driving
    const gap = drive(HOOK, { on: (r, m) => (m > 200 && m < 230 ? null : r) });
    check("frames without a reading don't end it", near(finish(gap.seen)?.timeS ?? NaN, 34.4, 0.001), kinds(gap.seen));
  }
  check("the wrong way through the start does nothing", kinds(drive([[80, 0], [-50, 0]]).seen) === "");
  check("... nor past it on the pavement", kinds(drive([[-50, 0], [80, 0]], { right: 12 }).seen) === "");
  check("... nor the finish on its own", kinds(drive([[150, 200], [40, 200]]).seen) === "");
  {
    const again = drive([[-50, 0], [60, 0], [60, 12], [-20, 12], [-20, 0], [80, 0]], { right: 0 });
    check("crossing its start again starts it afresh", kinds(again.seen) === "started started", kinds(again.seen));
    const other = drive([[-50, 0], [60, 0], [60, 50], [-50, 50], [-50, 300], [80, 300]], { right: 0, speed: () => 40 });
    check("another sprint's start takes over", other.rules.run?.sprint.id === "straight");
  }

  console.log("Along the route");
  {
    const place = { m: 0, offM: 0 };
    check("a place beside the route", near(placeOnRoute(hook, 150, 4, 0, 700, place).m, 150, 1e-3) && near(place.offM, 4, 1e-3));
    // 20 m from the last street and 180 m from the first: looked for near the first, it is on the first
    check("only the part of the route asked for is looked at", near(placeOnRoute(hook, 200, 180, 100, 260, place).m, 200, 1e-3) && near(place.offM, 180, 1e-3));
    check("the next turn, until the car is in it", nextTurn(hook, 0) === 0 && nextTurn(hook, 299) === 0 && nextTurn(hook, 300 + TURN_BEGUN_M + 1) === 1 && nextTurn(hook, 600) === 2);
    const turns = new Set<number>();
    const seen: StreetEvent[] = [];
    const rules = new StreetEventRules(events, (e) => seen.push(e));
    let least = Infinity;
    let backwards = 0;
    drive(HOOK, { rules, seen, on: (r) => {
      if (rules.run) {
        turns.add(rules.run.turn);
        const left = hook.lengthM - rules.run.m;
        if (left > least + 0.01) backwards++;
        least = Math.min(least, left);
      }
      return r;
    } });
    check("the way left only shrinks, down to nothing", backwards === 0 && least < 1, `least ${least.toFixed(2)} m`);
    check("each turn in its order", [...turns].join() === "0,1,2", [...turns].join());
  }

  console.log("What ends it");
  {
    const jump = drive(HOOK, { on: (r, m) => (m > 200 ? { ...r, placement: 2 } : r) });
    check("the car put somewhere (its spawn's number)", kinds(jump.seen) === "started trap ended:moved", kinds(jump.seen));
    const hop = drive(HOOK, { on: (r, m) => (m > 200 ? { ...r, z: r.z + 8 } : r) });
    check("... or by its position alone", kinds(hop.seen).startsWith("started trap ended:moved"), kinds(hop.seen));
    const rewind = drive(HOOK, { on: (r, m) => (m > 200 ? { ...r, timeS: r.timeS - 30 } : r) });
    check("... or a clock that went back", kinds(rewind.seen) === "started trap ended:moved", kinds(rewind.seen));
    const swap = drive(HOOK, { on: (r, m) => (m > 200 ? { ...r, carId: "gt3" } : r) });
    check("another car", kinds(swap.seen) === "started trap ended:car", kinds(swap.seen));
    const lost = drive([[-50, 0], [500, 0]], { speed: () => 25 });
    const ended = lost.seen.find((e) => e.kind === "ended");
    check("straight on where the route turns off", kinds(lost.seen) === "started trap split ended:route" && ended?.kind === "ended" && ended.run.m >= 300 && ended.run.m <= 316, `${kinds(lost.seen)}, at ${ended?.kind === "ended" ? ended.run.m.toFixed(0) : "?"} m`);
    // 2 s off the route and back
    const strayed = drive([[-50, 0], [300, 0], [330, 0], [300, 0], [300, 200], [40, 200]], { right: 0 });
    check("a turn missed and found again does not", kinds(strayed.seen) === "started trap split split split finished", kinds(strayed.seen));
    // Round the block instead: from the first street straight to the last one
    const cut = drive([[-50, 0], [200, 0], [200, 200], [40, 200]], { right: 0 });
    check("a short cut to the finish is no run", finish(cut.seen) === undefined && kinds(cut.seen).endsWith("ended:route"), kinds(cut.seen));
    const stand = (forS: number) => {
      const seen: StreetEvent[] = [];
      const rules = new StreetEventRules(events, (e) => seen.push(e));
      let added = 0;
      drive(HOOK, { rules, seen, on: (r, m) => {
        if (m > 200 && added === 0) for (; added < forS; added += 0.05) rules.update({ ...r, timeS: r.timeS + added, speedMs: 0 });
        return { ...r, timeS: r.timeS + added };
      } });
      return seen;
    };
    check("standing still for long", kinds(stand(STANDING_S + 1)).startsWith("started trap ended:standing"), kinds(stand(STANDING_S + 1)));
    check("... not a moment's stop, which its time has in it", near(finish(stand(8))?.timeS ?? NaN, 42.4, 0.06), `${finish(stand(8))?.timeS.toFixed(2)} s`);
    check("a car that is only parked has nothing to end", kinds(drive([[20, 40], [60, 40]], { on: (r, m) => (m > 20 ? { ...r, placement: 2 } : r) }).seen) === "");
  }
  {
    const auto = finish(drive(HOOK, { on: (r, m) => ({ ...r, autopilot: m > 100 && m < 150 }) }).seen);
    check("a run the autopilot drove some of says so", auto?.run.autopilot === true && finish(drive(HOOK).seen)?.run.autopilot === false);
    const trap = drive([[20, 0], [200, 0]], { on: (r) => ({ ...r, autopilot: true }) }).seen[0];
    check("... and so does a speed trap", trap.kind === "trap" && trap.autopilot);
  }
  {
    const seen: StreetEvent[] = [];
    const rules = new StreetEventRules(events, (e) => seen.push(e));
    drive(HOOK, { rules, seen, on: (r, m) => (m > 200 && m < 210 ? { ...r, x: NaN } : r) });
    check("a reading that is not a number is passed over", kinds(seen).endsWith("finished"), kinds(seen));
  }
}

function bestsPart(): void {
  console.log("The bests");
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  const bests = new StreetBests(store);
  check("none at first", bests.trap("a", "lc26") === null && bests.sprint("s", "lc26", 700) === null);
  check("a first speed is kept", bests.offerTrap("a", "lc26", 143.27) && bests.trap("a", "lc26") === 143.3);
  check("... a slower or an equal one is not", !bests.offerTrap("a", "lc26", 120) && !bests.offerTrap("a", "lc26", 143.31) && bests.trap("a", "lc26") === 143.3);
  check("... and each car has its own", bests.trap("a", "gt3") === null && bests.offerTrap("a", "gt3", 90) && bests.trap("a", "lc26") === 143.3);
  check("a first run is kept with its splits", bests.offerSprint("s", "lc26", 700, { timeS: 35.12345, splits: [9, 18, 27.0004] }) && JSON.stringify(bests.sprint("s", "lc26", 700)) === JSON.stringify({ timeS: 35.123, splits: [9, 18, 27] }));
  check("... only a quicker one takes its place", !bests.offerSprint("s", "lc26", 700, { timeS: 35.1233, splits: [1, 2, 3] }) && bests.offerSprint("s", "lc26", 700, { timeS: 34.9, splits: [8, 17, 26] }) && bests.sprint("s", "lc26", 700)?.splits[0] === 8);
  check("a sprint whose route has changed starts again", bests.sprint("s", "lc26", 720) === null && bests.offerSprint("s", "lc26", 720, { timeS: 40, splits: [] }) && bests.sprint("s", "lc26", 700) === null);
  check("another page reads the same", new StreetBests(store).trap("a", "lc26") === 143.3);
  const text = data.get(STREET_BESTS_KEY) ?? "";
  check("one small versioned entry", data.size === 1 && JSON.parse(text).v === 1 && text.length < 200, `${text.length} characters`);
  data.set(STREET_BESTS_KEY, "{not json");
  check("text it cannot read is no best, and is written over", bests.trap("a", "lc26") === null && bests.offerTrap("a", "lc26", 50) && bests.trap("a", "lc26") === 50);
  data.set(STREET_BESTS_KEY, JSON.stringify({ v: 1, traps: { a: { lc26: "fast", gt3: 90 } }, sprints: { s: { lc26: [700], gt3: [700, 35, 9] } } }));
  check("an entry it cannot read leaves the others", bests.trap("a", "lc26") === null && bests.trap("a", "gt3") === 90 && bests.sprint("s", "lc26", 700) === null && bests.sprint("s", "gt3", 700)?.timeS === 35);
  const off = new StreetBests({ getItem: () => { throw new Error("off"); }, setItem: () => { throw new Error("full"); } });
  check("a browser without storage still drives", off.trap("a", "lc26") === null && off.offerTrap("a", "lc26", 50));
  check("the key is in the settings' list and the account's", STORAGE_KEYS.some((k) => k.key === STREET_BESTS_KEY) && classifyKey(STREET_BESTS_KEY) !== null, String(classifyKey(STREET_BESTS_KEY)));
}

function runtimePart(): void {
  console.log("One drive");
  const data = new Map<string, string>();
  const bests = new StreetBests({ getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) });
  const cues: HudCue[] = [];
  const stop = setHudCueSink((cue) => cues.push(cue));
  const runtime = new StreetEventsRuntime(events, bests);
  const marks = () => streetMarkers().map((m) => m.kind).join(" ");
  check("the map marks the traps and the starts", marks() === "trap sprint sprint", marks());

  let nowMs = 0;
  let clock = 0;
  const shown: string[] = [];
  let sets = 0;
  const unsubscribe = streetHud.subscribe(() => sets++);
  const sees = (what: string) => what !== shown[shown.length - 1] && shown.push(what);
  /** Hook driven at a speed; `carId` and `autopilot` as told; what the HUD showed, in turn */
  const go = (speedMs: number, autopilot = false, path = HOOK) => {
    shown.length = 0;
    cues.length = 0;
    const from = clock;
    let panel = { timeS: NaN, leftM: NaN, turnM: NaN, turnDeg: null as number | null };
    drive(path, { speed: () => speedMs, on: (r) => {
      clock = from + r.timeS;
      nowMs += 1000 / 60;
      runtime.update({ pose: { pos: [r.x, 0, r.z], vel: [r.speedMs, 0, 0] }, poseTimeS: clock, stats: { spawns: 1 } }, "lc26", autopilot, nowMs);
      const { sprint, notice } = streetHud.getState();
      if (sprint && r.x > 199 && r.x < 201 && r.z < 10) panel = { ...sprintLive };
      sees(notice ? `${notice.kind}${"newBest" in notice && notice.newBest ? "!" : ""}` : sprint ? "panel" : "");
      return null;
    } });
    return panel;
  };
  const panel = go(20);
  check("the HUD: the start, the trap on the way, the panel, the result", shown.join(" ").trim() === "started panel trap! panel finished!", shown.join(" "));
  check("the panel's numbers at 200 m", near(panel.timeS, 10, 0.06) && near(panel.leftM, 500, 1.1) && near(panel.turnM, 100, 1.1) && panel.turnDeg === 90, JSON.stringify(panel));
  check("its sounds: the start, a new best at the trap, a first best at the end", cues.join(" ") === "count_go sector_pb lap_pb", cues.join(" "));
  check("the bests are kept", bests.trap("trap", "lc26") === 72 && near(bests.sprint("hook", "lc26", 700)?.timeS ?? NaN, 34.4, 0.002), JSON.stringify([...data.values()]));
  check("the finish's mark goes with the run", marks() === "trap sprint sprint", marks());
  const setsBefore = sets;
  go(20);
  const { notice } = streetHud.getState();
  check("the same again is no new best, and says how far off it was", notice?.kind === "finished" && !notice.newBest && near(notice.timeS - (notice.bestS ?? NaN), 0, 0.002));
  check("the HUD is told only when something happens, not each frame", sets - setsBefore < 12, `${sets - setsBefore} times in a run of ${Math.round(34.4 * 60)} frames`);
  go(40);
  check("a quicker one is: each split ahead, a new best", cues.join(" ") === "count_go sector_pb sector_pb sector_pb sector_pb lap_pb", cues.join(" "));
  const kept = data.get(STREET_BESTS_KEY);
  go(60, true);
  const auto = streetHud.getState().notice;
  check("what the autopilot drives is shown and not kept", auto?.kind === "finished" && auto.autopilot && !auto.newBest && data.get(STREET_BESTS_KEY) === kept);
  go(20, false, [[-50, 0], [500, 0]]);
  check("a run that ends says so once, quietly", streetHud.getState().sprint === null && shown.join(" ").trim().endsWith("panel ended") && marks() === "trap sprint sprint", shown.join(" "));
  go(20, false, [[-50, 0], [60, 0]]);
  check("a run under way: its finish is on the map", streetHud.getState().sprint?.sprint.id === "hook" && marks() === "trap sprint sprint finish", marks());
  runtime.update(null, "lc26", false, nowMs + 60_000);
  check("a notice goes by itself, while a replay is watched too", streetHud.getState().notice === null && streetHud.getState().sprint !== null);
  announceBackOnRoad({ street: 0, s: 0, x: 60, y: 0, z: 1, dirX: 1, dirZ: 0, reason: "asked" });
  runtime.update({ pose: { pos: [60, 0, 1], vel: [0, 0, 0] }, poseTimeS: clock + 1 / 60, stats: { spawns: 1 } }, "lc26", false, nowMs + 60_016);
  const put = streetHud.getState();
  check("put back on the road a metre away, the run is over", put.sprint === null && put.notice?.kind === "ended" && put.notice.why === "moved", JSON.stringify(put.notice));
  runtime.dispose();
  check("nothing is left behind after the drive", streetHud.getState().sprint === null && streetMarkers().length === 0);
  unsubscribe();
  stop();
}

function cityPart(): void {
  const file = "public/tracks/carla_town13_slice/track_data.json";
  console.log("The city's events");
  const raw = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as RawTrackJson) : null;
  if (!raw?.streets || !raw.streetEvents) {
    console.log("skip  (the city's track_data.json, or its events, are not on this machine)");
    return;
  }
  const net = parseStreets(raw.streets);
  const city = parseStreetEvents(raw.streetEvents);
  const { traps, sprints } = city;
  check("about six of each, each with a name of its own", traps.length >= 5 && sprints.length >= 5 && new Set([...traps, ...sprints].map((e) => e.name)).size === traps.length + sprints.length && new Set([...traps, ...sprints].map((e) => e.id)).size === traps.length + sprints.length, `${traps.length} traps, ${sprints.length} sprints`);
  const gates = [...traps, ...sprints.flatMap((s) => [s.start, s.finish])];
  check("every line is in the middle of a street, across it, clear of its junctions", gates.every((g) => {
    const on = nearestStreet(net, g.x, g.z);
    return on !== null && on.distanceM < 0.2 && near(Math.abs(on.dirX * g.dirX + on.dirZ * g.dirZ), 1, 1e-3) && near(Math.hypot(g.dirX, g.dirZ), 1, 1e-3) && g.widthM === net.streets[on.street].widthM && Math.min(on.s, net.streets[on.street].lengthM - on.s) >= 25;
  }));
  check("every route is 400 to 1500 m", sprints.every((s) => s.lengthM >= 400 && s.lengthM <= 1500), sprints.map((s) => s.lengthM.toFixed(0)).join(" "));
  check("... from its start line to its finish line", sprints.every((s) => {
    const p = s.points, n = p.length;
    return Math.hypot(p[0] - s.start.x, p[2] - s.start.z) < 0.1 && Math.hypot(p[n - 3] - s.finish.x, p[n - 1] - s.finish.z) < 0.1;
  }));
  check("... along the streets, never far from one's middle", sprints.every((s) => {
    for (let i = 0; i < s.points.length; i += 3) if ((nearestStreet(net, s.points[i], s.points[i + 2])?.distanceM ?? 99) > 14) return false;
    return true;
  }));
  check("... with its turns and its three splits in order, inside it", sprints.every((s) => s.turns.length >= 1 && s.turns.every((t, i) => t.atM > (s.turns[i - 1]?.atM ?? 0) && t.atM < s.lengthM && Math.abs(t.deg) >= 25) && s.splits.length === 3 && s.splits.every((m, i) => m > (s.splits[i - 1] ?? 0) && m < s.lengthM)));
  // Each driven in its lane at 50 km/h, by the rules, from 40 m before its start to past its finish
  for (const sprint of sprints) {
    const seen: StreetEvent[] = [];
    const rules = new StreetEventRules(city, (e) => seen.push(e));
    const path: Point[] = [[sprint.start.x - sprint.start.dirX * 40, sprint.start.z - sprint.start.dirZ * 40]];
    for (let i = 0; i < sprint.points.length; i += 3) path.push([sprint.points[i], sprint.points[i + 2]]);
    path.push([sprint.finish.x + sprint.finish.dirX * 20, sprint.finish.z + sprint.finish.dirZ * 20]);
    drive(path, { rules, seen, right: 0, speed: () => 50 / 3.6 });
    const end = finish(seen);
    check(`${sprint.name} can be driven: started, three splits, finished, and nothing else`, kinds(seen) === "started split split split finished" && end !== undefined && near(end.timeS, sprint.lengthM / (50 / 3.6), 0.05), `${kinds(seen)}  ${end?.timeS.toFixed(1)} s at 50 km/h`);
  }
  // Each trap's street and each route's streets are its own
  const used = new Map<number, string>();
  let shared = "";
  const use = (x: number, z: number, id: string) => {
    const on = nearestStreet(net, x, z);
    if (!on || on.distanceM > 0.3) return;
    const by = used.get(on.street);
    if (by !== undefined && by !== id) shared += ` ${id}/${by}`;
    used.set(on.street, id);
  };
  for (const t of traps) use(t.x, t.z, t.id);
  for (const s of sprints) for (let i = 0; i < s.points.length; i += 3) use(s.points[i], s.points[i + 2], s.id);
  check("no two events are on the same stretch", shared === "", shared);
}

rulesPart();
bestsPart();
runtimePart();
cityPart();
console.log(failed === 0 ? "\nAll passed" : `\n${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
