/**
 * Checks the data logger's maths (`src/lib/sim/lap-trace.ts`, `lap-compare.ts`): a lap laid over its distance (the wrap
 * at the line, glitches, spins, a circuit measured a little differently), resampling, the gap at equal track position
 * ending at the difference of the lap times, the G worked out from the samples (against known values and against the
 * physics' own on a driven lap), where time is won or lost, and what is said about laps that don't compare.
 * Run: npx tsx scripts/verify/verify-lap-logger.ts
 */
import "../lib/needs-rise";
import assert from "node:assert/strict";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { compareLaps, gridIndex, insightsOf, lapNotices, sameBoard } from "../../src/lib/sim/lap-compare";
import { speedSpec } from "../../src/components/logger/specs";
import { LapRecorder, validateLapRecording } from "../../src/lib/sim/lap-recorder";
import { buildLapTrace, distanceAtTime, timeAtDistance, valueAtTime, type LapTrace } from "../../src/lib/sim/lap-trace";
import { LAP_SAMPLE_FIELDS, LAP_SAMPLE_STRIDE, lapPhysicsVersion, type LapRecording } from "../../src/lib/sim/lap-types";
import { getActiveTrackData } from "../../src/lib/track-data";
import type { TurnMetadata, VehicleModelId } from "../../src/types/f1";

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (got: number, want: number, within: number, what: string) =>
  assert.ok(Math.abs(got - want) <= within, `${what}: ${got} instead of ${want} (±${within})`);

const L = 4000;

interface Drive {
  lengthM?: number;
  /** Speed (m/s) at `s` metres and `t` seconds */
  speed: (s: number, t: number) => number;
  /** Where the car is after `s` metres */
  path?: (s: number) => { x: number; z: number };
  brake?: (s: number) => number;
  throttle?: (s: number) => number;
  hz?: number;
  /** Seconds each sample's time is off (a late frame) */
  jitter?: (i: number) => number;
  vehicle?: VehicleModelId;
  physicsVersion?: number | null;
  surface?: "dry" | "wet";
}

/** A lap as the recorder keeps one: samples at their rate, distances rounded, and one taken just past the line */
function drive(o: Drive): LapRecording {
  const lengthM = o.lengthM ?? L;
  const hz = o.hz ?? 20;
  const path = o.path ?? ((s: number) => ({ x: s, z: 0 }));
  const dt = 0.0005;
  const data: number[] = [];
  let s = 0;
  let t = 0;
  let i = 0;
  let lapS = 0;
  const sample = (at: number, dist: number) => {
    const p = path(dist);
    const wrapped = dist > lengthM ? dist - lengthM : dist;
    data.push(
      Math.round((at + (o.jitter?.(i) ?? 0)) * 1000) / 1000,
      Math.round(wrapped * 10) / 10,
      Math.round(p.x * 100) / 100,
      0,
      Math.round(p.z * 100) / 100,
      0,
      0,
      0,
      1,
      Math.round(o.speed(wrapped, at) * 36) / 10,
      o.throttle?.(wrapped) ?? 1,
      o.brake?.(wrapped) ?? 0,
      0,
      4,
    );
    i++;
  };
  sample(0, 0);
  for (let step = 1; lapS === 0; step++) {
    const v = o.speed(s, t);
    const next = s + v * dt;
    if (next >= lengthM) lapS = t + ((lengthM - s) / (next - s)) * dt;
    s = next;
    t = step * dt;
    if (step % Math.round(1 / hz / dt) === 0 && lapS === 0) sample(t, s);
  }
  // The closing sample, a tick past the line
  sample(lapS + 0.02, lengthM + o.speed(0, t) * 0.02);
  const lapTimeMs = Math.round(lapS * 1000);
  const third = Math.round(lapTimeMs / 3);
  return {
    version: 1,
    trackId: "test-circuit",
    vehicle: o.vehicle ?? "lc26",
    driverName: "Driver",
    driverCode: "DRV",
    lapTimeMs,
    sectorTimesMs: [third, third, lapTimeMs - 2 * third],
    recordedAt: 1000,
    sampleHz: hz,
    data,
    conditions:
      o.physicsVersion === null
        ? undefined
        : { assists: "pro", compound: "soft", surface: o.surface ?? "dry", realism: "full", physicsVersion: o.physicsVersion ?? lapPhysicsVersion(o.vehicle ?? "lc26", "test-circuit") },
  };
}

const traceOf = (rec: LapRecording, lengthM = L): LapTrace => {
  const t = buildLapTrace(rec, { lengthM });
  assert.ok(t, "the lap has a trace");
  return t;
};

function shape(trace: LapTrace, rec: LapRecording, lengthM: number): void {
  assert.equal(trace.t[0], 0);
  assert.equal(trace.d[0], 0);
  assert.equal(trace.t[trace.t.length - 1], rec.lapTimeMs / 1000);
  assert.equal(trace.d[trace.d.length - 1], lengthM);
  for (let i = 1; i < trace.t.length; i++) {
    assert.ok(trace.t[i] > trace.t[i - 1], `time rises at ${i}`);
    assert.ok(trace.d[i] >= trace.d[i - 1] && trace.d[i] <= lengthM, `distance never falls at ${i}`);
  }
}

console.log("A lap over its distance");
const flat = drive({ speed: () => 60 });

check("runs from the line at 0 s to the length at the lap time", () => {
  const trace = traceOf(flat);
  shape(trace, flat, L);
  near(timeAtDistance(trace, L / 2), L / 2 / 60, 0.005, "half way");
  near(distanceAtTime(trace, 10), 600, 0.5, "after 10 s");
  assert.equal(timeAtDistance(trace, -5), 0);
  assert.equal(timeAtDistance(trace, L + 5), flat.lapTimeMs / 1000);
});

check("a first sample still before the line is at the line, not a lap ahead", () => {
  const data = flat.data.slice();
  data[1] = L - 3;
  const rec = { ...flat, data };
  const trace = traceOf(rec);
  shape(trace, rec, L);
  near(timeAtDistance(trace, 100), 100 / 60, 0.01, "at 100 m");
});

check("a projection glitch is not a jump along the lap", () => {
  const data = flat.data.slice();
  data[100 * LAP_SAMPLE_STRIDE + 1] += 900;
  const trace = traceOf({ ...flat, data });
  near(timeAtDistance(trace, 320), 320 / 60, 0.06, "past the glitch");
  near(timeAtDistance(trace, 1200), 20, 0.005, "where the glitch pointed");
});

check("a spin that stands still counts the distance when first reached", () => {
  // Stops at 1000 m for two seconds
  let stoppedAt = -1;
  const rec = drive({
    speed: (s, t) => {
      if (s < 1000) return 50;
      if (stoppedAt < 0) stoppedAt = t;
      return t < stoppedAt + 2 ? 0.001 : 50;
    },
  });
  const trace = traceOf(rec);
  shape(trace, rec, L);
  near(timeAtDistance(trace, 999), 19.98, 0.02, "before the stop");
  near(timeAtDistance(trace, 1050), 23, 0.1, "after it");
});

check("a circuit measured a little longer than the recording is stretched over, not left short", () => {
  const trace = traceOf(flat, L * 1.01);
  shape(trace, flat, L * 1.01);
  near(timeAtDistance(trace, L * 0.505), L / 2 / 60, 0.01, "half way");
});

check("a point-to-point run starts on the line and ends at the finish, with no wrap at the end of its road", () => {
  // 3 km of a 5 km loop at 50 m/s: the first sample just behind the line, the last just past the finish
  const data: number[] = [];
  for (let t = 0; t <= 60.05 + 1e-9; t += 0.05) {
    const s = t === 0 ? 4995 : 50 * t;
    data.push(Math.round(t * 1000) / 1000, Math.round(s * 10) / 10, Math.round(s * 100) / 100, 0, 0, 0, 0, 0, 1, 180, 1, 0, 0, 4);
  }
  const rec = { ...flat, lapTimeMs: 60_000, data };
  const trace = buildLapTrace(rec, { lengthM: 3000, loopLengthM: 5000, loop: false });
  assert.ok(trace, "the run has a trace");
  shape(trace, rec, 3000);
  near(timeAtDistance(trace, 1500), 30, 0.02, "half way");
  near(timeAtDistance(trace, 2990), 59.8, 0.02, "near the finish");
});

check("no samples, or no lap time, give no trace", () => {
  assert.equal(buildLapTrace({ ...flat, data: [] }, { lengthM: L }), null);
  assert.equal(buildLapTrace({ ...flat, lapTimeMs: 0 }, { lengthM: L }), null);
});

/** A speed that dips at 800 m and 2200 m, braking into each and back on the throttle out of it */
const corners = (o: { apex1?: number; brake1?: number; throttle1?: number; base?: number } = {}) => {
  const base = o.base ?? 75;
  const dip = (s: number, at: number, min: number, brakeAt: number) => {
    if (s < brakeAt || s > at + 220) return base;
    if (s <= at) return base + (min - base) * ((s - brakeAt) / (at - brakeAt));
    return min + (base - min) * ((s - at) / 220);
  };
  const b1 = o.brake1 ?? 700;
  return drive({
    speed: (s) => Math.min(dip(s, 800, o.apex1 ?? 30, b1), dip(s, 2200, 40, 2080)),
    brake: (s) => ((s >= b1 && s < 795) || (s >= 2080 && s < 2195) ? 0.8 : 0),
    throttle: (s) => ((s >= b1 - 5 && s < (o.throttle1 ?? 830)) || (s >= 2075 && s < 2230) ? 0 : 1),
  });
};

console.log("Two laps");
const turn = (number: number, sApprox: number): TurnMetadata => ({ number, name: `Turn ${number}`, complexName: `Turn ${number}`, sApprox, sector: 1, direction: "right", elevationM: 0, bankingDeg: 0, apexSpeedKmh: 100, gear: 2, description: "" });
const TURNS = [turn(2, 2200), turn(1, 800)];
const OPTS = { lengthM: L, turns: TURNS, sectorSplitsM: [1300, 2700] as [number, number] };
const side = (rec: LapRecording) => ({ trace: traceOf(rec), sectorTimesMs: rec.sectorTimesMs });

check("the gap is 0 on the line and ends at the difference of the lap times", () => {
  const slow = corners({ apex1: 26, brake1: 675, base: 74 });
  const fast = corners();
  const c = compareLaps(side(slow), side(fast), OPTS);
  assert.equal(c.gap![0], 0);
  near(c.gap![c.gap!.length - 1], (slow.lapTimeMs - fast.lapTimeMs) / 1000, 1e-9, "gap at the line");
  assert.equal(c.s[0], 0);
  assert.equal(c.s[c.s.length - 1], L);
});

check("the gap is taken at the same place on the track", () => {
  const fast = drive({ speed: () => 60 });
  const slow = drive({ speed: () => 60 * 0.98 });
  const c = compareLaps(side(slow), side(fast), OPTS);
  for (const s of [200, 1500, 3100]) near(c.gap![gridIndex(c.s, s)], s / 58.8 - s / 60, 0.006, `gap at ${s} m`);
});

check("the same motion recorded at another rate, or a little late, resamples the same", () => {
  const speed = (s: number) => 55 + 15 * Math.sin((s / L) * Math.PI * 6);
  const a = compareLaps(side(drive({ speed })), side(drive({ speed, hz: 10, jitter: (i) => (i % 2 ? 0.004 : -0.004) })), OPTS);
  let worstGap = 0;
  let worstKmh = 0;
  for (let i = 0; i < a.s.length; i++) {
    worstGap = Math.max(worstGap, Math.abs(a.gap![i]));
    worstKmh = Math.max(worstKmh, Math.abs(a.a!.speedKmh[i] - a.b!.speedKmh[i]));
  }
  assert.ok(worstGap < 0.02, `gap ${worstGap} s`);
  assert.ok(worstKmh < 1.5, `speed ${worstKmh} km/h`);
});

check("the corner stretches cover the lap and their changes add up to the whole gap", () => {
  const slow = corners({ apex1: 24, brake1: 670, throttle1: 870 });
  const fast = corners();
  const c = compareLaps(side(slow), side(fast), OPTS);
  assert.deepEqual(c.corners.map((r) => r.segment.turn?.number ?? null), [null, 1, 2]);
  assert.equal(c.corners[0].segment.from, 0);
  assert.equal(c.corners[c.corners.length - 1].segment.to, L);
  for (let i = 1; i < c.corners.length; i++) assert.equal(c.corners[i].segment.from, c.corners[i - 1].segment.to);
  const sum = c.corners.reduce((t, r) => t + r.gapChange!, 0);
  near(sum, (slow.lapTimeMs - fast.lapTimeMs) / 1000, 1e-6, "sum of the corners");
  assert.equal(c.sectors.length, 3);
  assert.equal(c.sectors[2].to, L);
});

check("the lap's own braking, slowest speed and throttle points are found", () => {
  const c = compareLaps(side(corners()), null, OPTS);
  const one = c.corners[1].a!;
  near(one.brakeAtM!, 700, 3, "braking point");
  near(one.minKmh, 108, 1, "slowest");
  near(one.throttleAtM!, 830, 4, "full throttle");
  assert.equal(c.gap, null);
  assert.equal(c.corners[1].gapChange, null);
  assert.equal(c.corners[1].b, null);
});

check("insights name the corner that cost the time and what was different there", () => {
  const c = compareLaps(side(corners({ apex1: 24, brake1: 670, throttle1: 870 })), side(corners()), OPTS);
  const [top] = insightsOf(c.corners);
  assert.equal(top.segment.turn?.number, 1);
  assert.ok(top.gapChange > 0.2, `lost ${top.gapChange} s`);
  near(top.brakeM!, -30, 4, "brakes earlier");
  near(top.apexKmh!, -21.6, 1.5, "slower at the apex");
  near(top.throttleM!, 40, 5, "on the throttle later");
});

check("identical laps have no gap and nothing to say", () => {
  const lap = corners();
  const c = compareLaps(side(lap), side(lap), OPTS);
  assert.ok(c.gap!.every((g) => g === 0));
  assert.deepEqual(insightsOf(c.corners), []);
});

check("one lap, or none, compares nothing and breaks nothing", () => {
  const none = compareLaps(null, null, OPTS);
  assert.equal(none.gap, null);
  assert.deepEqual(none.corners, []);
});

console.log("G from the samples");
const R = 100;
/** A circle of 100 m: rising angle turns right seen from above (x east, z south) */
const circle = (dir: 1 | -1) => (s: number) => ({ x: R * Math.cos(s / R), z: dir * R * Math.sin(s / R) });

check("a steady 30 m/s round 100 m is 0.92 g sideways, positive to the right, and none along", () => {
  for (const dir of [1, -1] as const) {
    const trace = traceOf(drive({ lengthM: 2 * Math.PI * R, speed: () => 30, path: circle(dir) }), 2 * Math.PI * R);
    for (let t = 2; t < trace.timeS - 2; t += 1) {
      near(valueAtTime(trace, trace.latG, t), dir * (30 * 30) / R / 9.80665, 0.02, `lateral at ${t} s`);
      near(valueAtTime(trace, trace.longG, t), 0, 0.02, `along at ${t} s`);
    }
  }
});

check("braking from 80 to 30 m/s in 3 s is 1.70 g back, and a straight has none sideways", () => {
  const trace = traceOf(drive({ speed: (_s, t) => (t < 5 ? 80 : t < 8 ? 80 - ((t - 5) * 50) / 3 : 30) }));
  near(valueAtTime(trace, trace.longG, 6.5), -50 / 3 / 9.80665, 0.03, "braking");
  near(valueAtTime(trace, trace.longG, 2), 0, 0.02, "before");
  for (let t = 1; t < trace.timeS - 1; t += 0.5) near(valueAtTime(trace, trace.latG, t), 0, 0.02, `sideways at ${t} s`);
});

check("on a driven lap the G stays close to the physics' own, with the same signs", () => {
  const track = getActiveTrackData();
  const car = new F1Physics2026(track);
  car.aiAutopilot = true;
  const recorder = new LapRecorder({ trackLengthM: track.totalLengthM, turns: [], trackId: track.id ?? "rwanda_official_short", vehicle: "lc26", driverName: "Test", driverCode: "TST" });
  let lap: LapRecording | null = null;
  let laps = 0;
  let felt: { t: number; lat: number; long: number }[] = [];
  for (let frame = 0; frame < 60 * 600 && !lap; frame++) {
    car.step(1 / 60, {});
    const tel = car.telemetry;
    felt.push({ t: tel.currentLapTimeMs / 1000, lat: tel.lateralG, long: tel.longitudinalG });
    const done = recorder.update({ telemetry: tel, position: car.worldPosition, quaternion: car.worldQuaternion });
    if (done) {
      // The second lap is a flying one
      if (++laps === 2) lap = done.recording;
      else felt = [];
    }
  }
  assert.ok(lap, "a flying lap");
  const trace = traceOf(lap, track.totalLengthM);
  shape(trace, lap, track.totalLengthM);
  let n = 0;
  let latSq = 0;
  let longSq = 0;
  let cross = 0;
  let mine = 0;
  let theirs = 0;
  for (const f of felt) {
    if (f.t < 0.5 || f.t > trace.timeS - 0.5) continue;
    const lat = valueAtTime(trace, trace.latG, f.t);
    latSq += (lat - f.lat) ** 2;
    longSq += (valueAtTime(trace, trace.longG, f.t) - f.long) ** 2;
    cross += lat * f.lat;
    mine += lat * lat;
    theirs += f.lat * f.lat;
    n++;
  }
  const latRms = Math.sqrt(latSq / n);
  const longRms = Math.sqrt(longSq / n);
  console.log(`      ${(lap.lapTimeMs / 1000).toFixed(3)} s lap: G off the physics' by ${latRms.toFixed(3)} sideways, ${longRms.toFixed(3)} along (rms)`);
  assert.ok(latRms < 0.2, `lateral ${latRms}`);
  assert.ok(longRms < 0.25, `longitudinal ${longRms}`);
  assert.ok(cross / Math.sqrt(mine * theirs) > 0.98, "same sign, same shape");
});

console.log("What doesn't compare");
check("laps of one car and version say nothing; other cars, versions, weather and layouts are said", () => {
  const lap = corners();
  const at = (patch: Partial<Drive>) => drive({ speed: () => 60, ...patch });
  const notices = (a: LapRecording, b: LapRecording, extra: { aligned?: boolean; invalid?: boolean } = {}) =>
    lapNotices({ rec: a, ...extra }, { rec: b }).map((n) => ("side" in n ? `${n.kind}:${n.side}` : n.kind));
  assert.deepEqual(notices(lap, at({})), []);
  assert.deepEqual(notices(lap, at({ vehicle: "amg-gt3" })), ["cars"]);
  const old = lapPhysicsVersion("lc26", "test-circuit") - 1;
  // One old lap: naming it says all that "different versions" would
  assert.deepEqual(notices(at({ physicsVersion: old }), at({})), ["old:a"]);
  assert.deepEqual(notices(at({ physicsVersion: old }), at({ physicsVersion: old - 1 })), ["versions", "old:a", "old:b"]);
  assert.deepEqual(notices(at({ physicsVersion: old }), at({ physicsVersion: old })), ["old:both"]);
  assert.deepEqual(notices(at({ physicsVersion: null }), at({})), ["unknown:a"]);
  assert.deepEqual(notices(at({ surface: "wet" }), at({})), ["surface"]);
  assert.deepEqual(notices(at({}), at({}), { aligned: true, invalid: true }), ["layout:a", "invalid:a"]);
  // Two cars on today's physics are on the same boards: their times compare
  assert.equal(sameBoard(at({}), at({ vehicle: "amg-gt3" })), true);
  assert.deepEqual(lapNotices({ rec: at({}) }, null), []);
});

check("a lap file with numbers no car drives is refused, so no chart is drawn of it", () => {
  const good = drive({ speed: () => 60 });
  const put = (field: (typeof LAP_SAMPLE_FIELDS)[number], v: number) => {
    const data = [...good.data];
    data[10 * LAP_SAMPLE_STRIDE + LAP_SAMPLE_FIELDS.indexOf(field)] = v;
    return validateLapRecording({ ...good, data });
  };
  assert.ok(validateLapRecording(good), "the lap itself is taken");
  for (const v of [1e30, -1e30, 1e6]) assert.equal(put("speedKmh", v), null, `${v} km/h`);
  assert.equal(put("gear", 1e30), null, "gear 1e30");
  // Reverse, and the fastest a file may say, are drawn
  assert.ok(put("gear", -1));
  const fast = put("speedKmh", 2000);
  assert.ok(fast);
  assert.ok(speedSpec(compareLaps(side(fast), null, OPTS), "kmh").ticks.length <= 25);
});

check("a car parked for minutes, or samples stamped on top of each other, are worked out at once", () => {
  const parked = drive({ speed: () => 60 });
  const at = 20 * LAP_SAMPLE_STRIDE;
  const row = parked.data.slice(at, at + LAP_SAMPLE_STRIDE);
  for (const dt of [0.05, 0.000001]) {
    const still = Array.from({ length: 17_000 }, (_, i) => row.map((v, f) => (f === 0 ? v + i * dt : LAP_SAMPLE_FIELDS[f] === "speedKmh" ? 0 : v))).flat();
    const rest = parked.data.slice(at + LAP_SAMPLE_STRIDE).map((v, i) => (i % LAP_SAMPLE_STRIDE === 0 ? v + 17_000 * dt : v));
    const rec = { ...parked, lapTimeMs: parked.lapTimeMs + 17_000 * dt * 1000, data: [...parked.data.slice(0, at), ...still, ...rest] };
    const t0 = performance.now();
    const trace = traceOf(rec);
    const ms = performance.now() - t0;
    assert.ok(trace.latG.every(Number.isFinite) && trace.longG.every(Number.isFinite));
    // (it took one to three seconds with the windows left open; a tenth of that on a busy machine)
    assert.ok(ms < 600, `${Math.round(ms)} ms`);
  }
});

console.log(`\n${passed} checks passed`);
