/**
 * Checks the player's lap list (`src/lib/sim/lap-analysis.ts`): real circuit sector splits, cross-car PB isolation,
 * invalid-lap handling and which laps the data logger sets side by side. The comparison itself (wrap, gap, corners,
 * insights, G) is verify-lap-logger.ts.
 * Run: npx tsx scripts/verify/verify-lap-analysis.ts
 */
import "../lib/needs-rise";
import assert from "node:assert/strict";
import {
  buildLapChoices,
  opponentFor,
  ownBestAgainst,
  resolveSectorSplits,
  sectorSplitsFromSamples,
  selectCarBestLap,
  type SessionLapEntry,
} from "../../src/lib/sim/lap-analysis";
import { LAP_SAMPLE_STRIDE, lapPhysicsVersion, type LapRecording } from "../../src/lib/sim/lap-types";
import { getActiveTrackData, TURN_METADATA } from "../../src/lib/track-data";
import type { VehicleModelId } from "../../src/types/f1";

let passed = 0;
function check(name: string, fn: () => void): void {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const TRACK_M = 4000;
const SPLITS: [number, number] = [1100, 2700];
/** A synthetic lap recording of a car and a time: the list cares about no more than that */
function makeLap(opts: {
  trackId?: string;
  vehicle?: VehicleModelId;
  recordedAt?: number;
  physicsVersion?: number;
  sectorTimesMs?: [number, number, number];
}): LapRecording {
  const trackId = opts.trackId ?? "test-circuit";
  const vehicle = opts.vehicle ?? "lc26";
  const sectorTimesMs = opts.sectorTimesMs ?? [20_000, 22_000, 18_000];
  const lapTimeMs = sectorTimesMs[0] + sectorTimesMs[1] + sectorTimesMs[2];

  const data: number[] = [];
  const count = 200;
  for (let i = 0; i < count; i++) {
    const frac = i / (count - 1);
    data.push(frac * (lapTimeMs / 1000), frac * TRACK_M, 0, 0, 0, 0, 0, 0, 1, 240, 1, 0, 0, 7);
  }
  assert.equal(data.length, count * LAP_SAMPLE_STRIDE);

  return {
    version: 1,
    trackId,
    vehicle,
    driverName: "Driver",
    driverCode: "DRV",
    lapTimeMs,
    sectorTimesMs,
    recordedAt: opts.recordedAt ?? 1000,
    sampleHz: 20,
    data,
    trackLengthM: TRACK_M,
    conditions:
      opts.physicsVersion !== undefined
        ? { assists: "pro", compound: "soft", surface: "dry", realism: "full", physicsVersion: opts.physicsVersion }
        : undefined,
  };
}

console.log("Sector splits");
check("real track samples yield actual non-third sector splits", () => {
  const track = getActiveTrackData();
  const timedLen = track.pointToPoint?.finishS ?? track.totalLengthM;
  const splits = sectorSplitsFromSamples(track.samples, timedLen);
  assert.ok(splits !== null, "bundled track has valid sector splits");
  assert.ok(splits[0] > 0 && splits[1] > splits[0] && splits[1] < timedLen);
  // Bundled rwanda_official_short ends S1 around 1379 m (~25.8 %), not a fixed third (~1780 m)
  assert.ok(Math.abs(splits[0] - timedLen / 3) > 150, `expected real split away from 1/3, got ${splits[0]} / ${timedLen}`);
  assert.ok(TURN_METADATA.length > 0, "bundled track exposes turn metadata");
});

check("resolveSectorSplits keeps valid custom splits and falls back to thirds for bad input", () => {
  const custom = resolveSectorSplits(TRACK_M, SPLITS);
  assert.deepEqual(custom.splitsM, SPLITS);
  assert.ok(Math.abs(custom.fractions[0] - 1100 / 4000) < 1e-9);
  assert.ok(Math.abs(custom.fractions[1] - 2700 / 4000) < 1e-9);

  const fallbackNull = resolveSectorSplits(TRACK_M, null);
  assert.ok(Math.abs(fallbackNull.fractions[0] - 1 / 3) < 1e-9);
  assert.ok(Math.abs(fallbackNull.fractions[1] - 2 / 3) < 1e-9);

  const fallbackReversed = resolveSectorSplits(TRACK_M, [3000, 1000]);
  assert.ok(Math.abs(fallbackReversed.fractions[0] - 1 / 3) < 1e-9);
});

console.log("Car-scoped personal best & invalid lap filtering");
check("selectCarBestLap never falls back to another car on the same circuit", () => {
  const f1Lap = makeLap({
    trackId: "spa",
    vehicle: "lc26",
    sectorTimesMs: [15_000, 15_000, 15_000],
    physicsVersion: lapPhysicsVersion("lc26", "spa"),
  });
  const gt3Old = makeLap({
    trackId: "spa",
    vehicle: "amg-gt3",
    sectorTimesMs: [25_000, 25_000, 25_000],
    physicsVersion: 1,
  });
  const gt3Cur = makeLap({
    trackId: "spa",
    vehicle: "amg-gt3",
    sectorTimesMs: [26_000, 26_000, 26_000],
    physicsVersion: lapPhysicsVersion("amg-gt3", "spa"),
  });

  // Liana has no saved best on Spa -> must return null, NOT the LC26's lap
  assert.equal(selectCarBestLap([f1Lap, gt3Old, gt3Cur], "spa", "liana"), null);
  // GT3 prefers current physics revision over an older faster revision
  assert.equal(selectCarBestLap([f1Lap, gt3Old, gt3Cur], "spa", "amg-gt3"), gt3Cur);
  // Falls back to legacy revision of the SAME car when no current-physics lap exists
  assert.equal(selectCarBestLap([f1Lap, gt3Old], "spa", "amg-gt3"), gt3Old);
});

check("buildLapChoices never promotes an invalid faster lap over a valid reference best", () => {
  const validPb = makeLap({ sectorTimesMs: [20_000, 22_000, 18_000], recordedAt: 1000 });
  const fasterInvalid = makeLap({ sectorTimesMs: [19_000, 21_000, 17_000], recordedAt: 2000 });
  const sessionLaps: SessionLapEntry[] = [{ recording: fasterInvalid, valid: false, lapNumber: 2 }];

  const built = buildLapChoices({ sessionLaps, allTimeBest: validPb, latestLap: fasterInvalid });
  assert.equal(built.choices.length, 2);
  const ref = built.choices.find((c) => c.id === built.defaultRefId);
  const cmp = built.choices.find((c) => c.id === built.defaultCmpId);
  assert.equal(ref?.recording.recordedAt, validPb.recordedAt, "valid PB stays reference");
  assert.equal(cmp?.recording.recordedAt, fasterInvalid.recordedAt, "invalid latest lap is still inspectable as comparison");
  assert.equal(cmp?.valid, false);
});

check("buildLapChoices with valid session laps picks the fastest valid lap as reference, ignoring faster invalid laps", () => {
  const slowValid = makeLap({ sectorTimesMs: [21_000, 22_000, 19_000], recordedAt: 1000 });
  const fastInvalid = makeLap({ sectorTimesMs: [18_000, 20_000, 17_000], recordedAt: 2000 });
  const sessionLaps: SessionLapEntry[] = [
    { recording: fastInvalid, valid: false, lapNumber: 2 },
    { recording: slowValid, valid: true, lapNumber: 1 },
  ];

  const built = buildLapChoices({ sessionLaps, allTimeBest: null, latestLap: fastInvalid });
  const ref = built.choices.find((c) => c.id === built.defaultRefId);
  const cmp = built.choices.find((c) => c.id === built.defaultCmpId);
  assert.equal(ref?.recording.recordedAt, slowValid.recordedAt);
  assert.equal(cmp?.recording.recordedAt, fastInvalid.recordedAt);
});

check("buildLapChoices deduplicates when all-time best and latest lap are the same recording", () => {
  const onlyLap = makeLap({ recordedAt: 5000 });
  const built = buildLapChoices({
    sessionLaps: [{ recording: onlyLap, valid: true, lapNumber: 1 }],
    allTimeBest: onlyLap,
    latestLap: onlyLap,
  });
  assert.equal(built.choices.length, 1);
  assert.equal(built.defaultRefId, built.defaultCmpId);
});

check("the data logger's list holds the saved bests of every car once, and picks the laps to set side by side", () => {
  const best = makeLap({ sectorTimesMs: [20_000, 22_000, 18_000], recordedAt: 1000, physicsVersion: lapPhysicsVersion("lc26", "test-circuit") });
  const latest = makeLap({ sectorTimesMs: [21_000, 22_000, 18_000], recordedAt: 2000, physicsVersion: lapPhysicsVersion("lc26", "test-circuit") });
  const otherCar = makeLap({ vehicle: "amg-gt3", sectorTimesMs: [15_000, 15_000, 15_000], recordedAt: 3000 });
  const built = buildLapChoices({ allTimeBest: best, latestLap: latest, savedBests: [best, otherCar] });
  assert.equal(built.choices.length, 3);
  // The newest lap against the best of the same car, not the faster lap of another one
  assert.equal(opponentFor(latest, built.choices), best);
  // The best itself against the player's next lap of the same car
  assert.equal(opponentFor(best, built.choices), latest);
  // With no other lap of the car, any other lap; with no other lap at all, none
  assert.equal(opponentFor(otherCar, built.choices), best);
  assert.equal(opponentFor(best, buildLapChoices({ allTimeBest: best }).choices), null);
  // Against a board lap: the player's best in that car, else their fastest in any
  assert.equal(ownBestAgainst("lc26", built.choices), best);
  assert.equal(ownBestAgainst("amg-gt3", built.choices), otherCar);
  assert.equal(ownBestAgainst("liana", built.choices), otherCar);
  assert.equal(ownBestAgainst("liana", []), null);
});

console.log(`\n${passed} checks passed`);
