/**
 * Checks the telemetry packet mapping and the impulse-trigger haptics without a browser:
 *   npx tsx scripts/verify/verify-telemetry-out.ts
 */
import assert from 'node:assert/strict';
import { Euler, Quaternion, Vector3 } from 'three';
import type { CarTelemetry } from '../../src/types/f1';
import {
  buildNeutralTelemetryPacket,
  buildTelemetryPacket,
  chassisAngles,
  TelemetryOutScheduler,
  type TelemetryOutPacket,
} from '../../src/lib/input/telemetry-out';
import { GamepadHaptics, triggerMagnitudes } from '../../src/lib/sim/gamepad-haptics';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import type { GroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { DEFAULT_SURFACE_TABLE } from '../../src/lib/sim/track-surfaces';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { createFlatTestTrack } from '../lib/flat-track';
import { VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { telemetryCarFigures } from '../../src/lib/input/telemetry-car';
import type { VehicleModelId } from '../../src/types/f1';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
/** Partial telemetry cast through unknown: only the fields a check reads are filled */
const tel = (o: Record<string, unknown>) => o as unknown as CarTelemetry;
/** JSON round trip: what a dashboard receives (also turns -0 into 0) */
const onWire = (p: TelemetryOutPacket): TelemetryOutPacket => JSON.parse(JSON.stringify(p)) as TelemetryOutPacket;

const extra = { car: 'f12026-car', track: 'rwanda_2026', maxRpm: 12000, limiterRpm: 13050, shiftRpm: 12350, gearCount: 8, yawRateRadS: 0.123456, pitchRad: -0.0421, rollRad: 0, nowMs: 12345.6 };

const full = tel({
  speedKmh: 287.44,
  rpm: 11873.6,
  gear: 7,
  throttle: 1.2,
  brake: 0,
  steering: -0.25,
  clutch: 1,
  lateralG: 2.3456,
  longitudinalG: -0.1234,
  verticalG: 2.8,
  chassisVerticalG: 1.23456,
  ersBatteryPercent: 63.27,
  manualOverrideActive: true,
  fuelKg: 84.567,
  activeAeroMode: 'X_MODE',
  tireTempsC: [98.44, 99.96, 101.2, 97],
  tirePressuresPsi: [23.456, 23.4, 21.1, 21],
  tireWearPct: [12.34, 12.5, 30, 31.9999],
  brakeTempsC: [612.04, 610, 300.5, 301],
  wheelSlipRatios: [0.0123456, 0.01, -0.0001, 0],
  suspensionTravelMm: [22.26, 22.34, 30.04, 30],
  wheelSurfaces: ['asphalt', 'kerb', 'runoff', 'grass'],
  lapCount: 3,
  currentLapTimeMs: 61234.7,
  lastLapTimeMs: 90111.2,
  bestLapTimeMs: null,
  race: { position: 4 },
  trackProgress: 0.4567891,
  onKerbLeft: false,
  onKerbRight: true,
  offTrack: false,
  ffbTorqueNorm: -0.123456,
  f12026: { CHANGED_DRS_OPEN: true, absActive: false, tcActive: true },
});

const expected: TelemetryOutPacket = {
  v: 1,
  car: 'f12026-car',
  track: 'rwanda_2026',
  t: 12346,
  speedKmh: 287.4,
  rpm: 11874,
  maxRpm: 12000,
  limiterRpm: 13050,
  shiftRpm: 12350,
  gearCount: 8,
  gear: 7,
  throttle: 1,
  brake: 0,
  steer: -0.25,
  clutch: 1,
  gLat: 2.346,
  gLon: -0.123,
  gVert: 1.235,
  yawRate: 0.123,
  pitch: -0.042,
  roll: 0,
  ersPct: 63.3,
  boost: true,
  drs: true,
  aeroMode: 'X_MODE',
  fuelKg: 84.6,
  tyreTempC: [98.4, 100, 101.2, 97],
  tyrePsi: [23.5, 23.4, 21.1, 21],
  tyreWearPct: [12.3, 12.5, 30, 32],
  brakeTempC: [612, 610, 300.5, 301],
  wheelSlip: [0.012, 0.01, 0, 0],
  suspTravelMm: [22.3, 22.3, 30, 30],
  surface: ['asphalt', 'kerb', 'runoff', 'grass'],
  lap: 3,
  lapTimeMs: 61235,
  lastLapMs: 90111,
  bestLapMs: 0,
  position: 4,
  trackPos: 0.457,
  kerb: true,
  offTrack: false,
  abs: false,
  tc: true,
  ffb: -0.123,
  oversteerPct: 0,
  understeerPct: 0,
};

console.log('Packet mapping');
check('pitch and roll from the car on the road: + nose up, + right side down, whichever way it heads', () => {
  const q = new Quaternion();
  const at = (yaw: number, pitchUp: number, rollRight: number) => {
    // (forward is +Z, up +Y, right -X: a positive turn about X takes the nose down, about Z the right side down)
    q.setFromEuler(new Euler(-pitchUp, yaw, rollRight, 'YXZ'));
    return chassisAngles(q, { pitchRad: 0, rollRad: 0 });
  };
  for (const yaw of [0, 1.2, Math.PI, -2.5]) {
    for (const [pitch, roll] of [[0, 0], [0.05, 0], [-0.08, 0], [0, 0.04], [0.06, -0.09]] as const) {
      const a = at(yaw, pitch, roll);
      near(a.pitchRad, pitch);
      near(a.rollRad, roll);
    }
  }
  // By the axes themselves: the nose above the tail, the right side below the left
  q.setFromEuler(new Euler(-0.05, 0.7, 0.03, 'YXZ'));
  assert.ok(new Vector3(0, 0, 1).applyQuaternion(q).y > 0 && new Vector3(-1, 0, 0).applyQuaternion(q).y < 0);
});
check('every field maps from CarTelemetry with its unit and rounding', () => {
  assert.deepEqual(onWire(buildTelemetryPacket(full, extra)), expected);
});
check('without the car figures in its extra, the limiter, shift point and gear count go out as 0', () => {
  const { limiterRpm: _l, shiftRpm: _s, gearCount: _g, ...bare } = extra;
  const p = onWire(buildTelemetryPacket(full, bare));
  assert.deepEqual([p.limiterRpm, p.shiftRpm, p.gearCount], [0, 0, 0]);
  assert.equal(p.maxRpm, 12000);
});
check('every vehicle model reports a limiter, a shift point at or under it and its forward gears', () => {
  for (const id of Object.keys(VEHICLE_MODELS) as VehicleModelId[]) {
    const f = telemetryCarFigures(id);
    assert.ok(f.limiterRpm > 0, `${id}: limiter ${f.limiterRpm}`);
    assert.ok(f.shiftRpm > 0 && f.shiftRpm <= f.limiterRpm, `${id}: shift ${f.shiftRpm} of ${f.limiterRpm}`);
    assert.ok(Number.isInteger(f.gearCount) && f.gearCount >= 1, `${id}: ${f.gearCount} gears`);
  }
});
check("a mod car's own physics file sets its limiter and gear count, and holds the shift point to that limiter", () => {
  const base = VEHICLE_MODELS['amg-gt3'].simProfile;
  assert.ok(base, 'the GT3 has a sim profile');
  const gearbox = { ...base.config.gearbox, ratios: [2.5, 1.9, 1.5, 1.2, 1.0], gears: { ...base.config.gearbox.gears, redline_rpm: 7000 } };
  const f = telemetryCarFigures('amg-gt3', { ...base, config: { ...base.config, gearbox } });
  assert.deepEqual(f, { limiterRpm: 7000, shiftRpm: 7000, gearCount: 5 });
});
check('the packet stays well under 2 KB on the wire', () => {
  const bytes = Buffer.byteLength(JSON.stringify(buildTelemetryPacket(full, extra)));
  console.log(`        packet size: ${bytes} bytes`);
  assert.ok(bytes < 2048, `${bytes} bytes`);
});
check('non-finite values and missing optional channels read as 0 / false / empty', () => {
  const sparse = tel({
    speedKmh: undefined,
    rpm: NaN,
    throttle: NaN,
    lateralG: Infinity,
    ffbTorqueNorm: NaN,
    wheelSlipRatios: [NaN, 0, 0, 0],
    lastLapTimeMs: null,
    bestLapTimeMs: null,
    lapCount: 1,
    trackProgress: 0.5,
  });
  const p = onWire(buildTelemetryPacket(sparse, extra));
  assert.equal(p.speedKmh, 0);
  assert.equal(p.rpm, 0);
  assert.equal(p.throttle, 0);
  assert.equal(p.gLat, 0);
  assert.equal(p.ffb, 0);
  assert.deepEqual(p.wheelSlip, [0, 0, 0, 0]);
  assert.deepEqual(p.tyrePsi, [0, 0, 0, 0]);
  assert.equal(p.position, 0);
  assert.equal(p.lastLapMs, 0);
  assert.equal(p.drs, false);
  assert.equal(p.abs, false);
  assert.equal(p.tc, false);
  assert.equal(p.aeroMode, '');
  assert.deepEqual(p.surface, ['', '', '', '']);
  assert.equal(p.trackPos, 0.5);
  assert.equal(p.gVert, 1, 'no measured heave reads as rest (1 g), not 0 g, which a rig would play as a drop');
  assert.equal(buildTelemetryPacket(tel({ chassisVerticalG: NaN, verticalG: 3 }), extra).gVert, 1);
  for (const v of Object.values(p)) {
    if (typeof v === 'number') assert.ok(Number.isFinite(v));
  }
});
check('normalised channels are clamped to their range', () => {
  const p = buildTelemetryPacket(tel({ throttle: 1.5, brake: -0.2, steering: -3, clutch: 2, trackProgress: 1.2, ffbTorqueNorm: 9 }), extra);
  assert.equal(p.throttle, 1);
  assert.equal(p.brake, 0);
  assert.equal(p.steer, -1);
  assert.equal(p.clutch, 1);
  assert.equal(p.trackPos, 1);
  assert.equal(p.ffb, 1);
});
check('rest packet: motion and haptic channels at rest, everything else as last sent', () => {
  // A live packet mid-corner with every motion channel non-zero (roll and the slip cues included)
  const cornering = tel({
    ...(full as unknown as Record<string, unknown>),
    f12026: { CHANGED_DRS_OPEN: true, absActive: true, tcActive: true },
    wheelSlipRatios: [0.05, 0.04, 0.2, 0.18],
    lateralG: 2.5,
    // The rears past their peak while the fronts hold: an oversteer cue on the live packet
    tireSlipRatio: [0.7, 0.7, 1.3, 1.3],
    wheelLoadsN: [4000, 4000, 4000, 4000],
  });
  const live = buildTelemetryPacket(cornering, { ...extra, rollRad: 0.031 });
  const liveWire = onWire(live);
  assert.notEqual(liveWire.roll, 0);
  assert.equal(liveWire.abs, true);
  assert.ok(liveWire.oversteerPct > 0, `oversteerPct ${liveWire.oversteerPct}`);
  const p = onWire(buildNeutralTelemetryPacket(live, 42000.4));
  assert.deepEqual(p, {
    ...liveWire,
    t: 42000,
    speedKmh: 0,
    rpm: 0,
    gLat: 0,
    gLon: 0,
    gVert: 1,
    yawRate: 0,
    pitch: 0,
    roll: 0,
    wheelSlip: [0, 0, 0, 0],
    kerb: false,
    abs: false,
    tc: false,
    ffb: 0,
    oversteerPct: 0,
    understeerPct: 0,
  });
  assert.deepEqual(onWire(live), liveWire, 'the live packet is left as it was');
});
check('fuel, gear and lap survive a pause while the motion channels are zero', () => {
  const p = onWire(buildNeutralTelemetryPacket(buildTelemetryPacket(full, extra), 50000));
  // What a dashboard shows keeps its live value: no 0 fuel, neutral gear or lap 0 on every pause
  assert.equal(p.fuelKg, 84.6);
  assert.equal(p.gear, 7);
  assert.equal(p.lap, 3);
  assert.equal(p.lapTimeMs, 61235);
  assert.equal(p.lastLapMs, 90111);
  assert.equal(p.position, 4);
  assert.deepEqual(p.tyreTempC, [98.4, 100, 101.2, 97]);
  assert.deepEqual(p.brakeTempC, [612, 610, 300.5, 301]);
  assert.equal(p.car, 'f12026-car');
  assert.equal(p.maxRpm, 12000);
  assert.equal(p.limiterRpm, 13050);
  assert.equal(p.shiftRpm, 12350);
  assert.equal(p.gearCount, 8);
  // What a motion rig or bass shaker plays is at rest
  assert.equal(p.speedKmh, 0);
  assert.equal(p.rpm, 0);
  assert.equal(p.gLat, 0);
  assert.equal(p.gLon, 0);
  assert.equal(p.gVert, 1, 'rest is 1 g, not 0 g, which a rig would play as a drop');
  assert.equal(p.yawRate, 0);
  assert.equal(p.pitch, 0);
  assert.equal(p.roll, 0);
  assert.deepEqual(p.wheelSlip, [0, 0, 0, 0]);
  assert.equal(p.ffb, 0);
  assert.equal(p.kerb, false);
  assert.equal(p.tc, false);
});
check('scheduler emits exactly one neutral packet on pause/non-driving transition and suppresses packets until driving resumes', () => {
  const s = new TelemetryOutScheduler(60);
  // Before driving ever starts: no packets, no spurious neutral
  assert.equal(s.step(0, true, false), 'none');
  assert.equal(s.step(16.7, true, false), 'none');
  // Driving starts: immediate live packet
  assert.equal(s.step(100, true, true), 'live');
  assert.equal(s.step(116.7, true, true), 'live');
  // Enter pause / menu / replay / spectating / grid hold: exactly one neutral, then none
  assert.equal(s.step(133.3, true, false), 'neutral');
  assert.equal(s.step(150, true, false), 'none');
  assert.equal(s.step(500, true, false), 'none');
  // Resume driving after pause: phase resets cleanly and emits immediately
  assert.equal(s.step(5000, true, true), 'live');
  assert.equal(s.step(5008, true, true), 'none');
  assert.equal(s.step(5016.7, true, true), 'live');
  // Disabling telemetryOut resets cleanly and emits nothing
  assert.equal(s.step(5033.3, false, true), 'none');
  assert.equal(s.step(5050, true, false), 'none');
});
check('scheduler sustains ~60 Hz on jittery 60 Hz displays (16.3..17.0 ms) and caps 120 Hz / 144 Hz at 60 Hz', () => {
  // 60 Hz with 16.3 ms .. 17.0 ms jitter (old strict >= 16.667 dropped half of frames to 30 Hz)
  const s60 = new TelemetryOutScheduler(60);
  const intervals = [16.3, 17.0, 16.4, 16.9, 16.35, 16.95, 16.5, 16.8];
  let now = 1000;
  let sent60 = 0;
  for (let i = 0; i < 120; i++) {
    if (s60.step(now, true, true) === 'live') sent60++;
    now += intervals[i % intervals.length];
  }
  assert.ok(sent60 >= 118 && sent60 <= 120, `expected ~120 packets over 2s at 60 Hz jitter, got ${sent60}`);

  // 120 Hz stream (8.333 ms per frame) over 1 second -> 60 packets
  const s120 = new TelemetryOutScheduler(60);
  let sent120 = 0;
  for (let i = 0; i < 120; i++) {
    if (s120.step(1000 + (i * 1000) / 120, true, true) === 'live') sent120++;
  }
  assert.ok(sent120 >= 59 && sent120 <= 61, `expected ~60 packets/s at 120 Hz, got ${sent120}`);

  // 144 Hz stream (6.944 ms per frame) over 1 second -> 60 packets
  const s144 = new TelemetryOutScheduler(60);
  let sent144 = 0;
  for (let i = 0; i < 144; i++) {
    if (s144.step(1000 + (i * 1000) / 144, true, true) === 'live') sent144++;
  }
  assert.ok(sent144 >= 59 && sent144 <= 61, `expected ~60 packets/s at 144 Hz, got ${sent144}`);

  // Long frame stall (500 ms) resets phase cleanly without burst-emitting on subsequent 144 Hz frames
  const sStall = new TelemetryOutScheduler(60);
  assert.equal(sStall.step(1000, true, true), 'live');
  assert.equal(sStall.step(1500, true, true), 'live');
  assert.equal(sStall.step(1506.94, true, true), 'none', 'must not burst after stall');
  assert.equal(sStall.step(1513.89, true, true), 'none', 'must not burst after stall');
  assert.equal(sStall.step(1520.83, true, true), 'live');
});

console.log('Chassis heave (gVert) from the physics');
const pad = createFlatTestTrack(20_000, 600);
const G = 9.81;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
/** Flat road with `bump(z)` (m) added: a smooth surface whose normal follows its slope */
const profileGround = (bump: (z: number) => number): GroundQuery => ({
  smooth: true,
  query(_x, z, probeY, out) {
    const h = bump(z);
    if (h > probeY) return false;
    const slope = (bump(z + 0.005) - bump(z - 0.005)) / 0.01;
    const ny = 1 / Math.hypot(1, slope);
    Object.assign(out, { height: h, nx: 0, ny, nz: -slope * ny, surface: 'road', grip: DEFAULT_SURFACE_TABLE.road.friction, props: DEFAULT_SURFACE_TABLE.road, source: 'profile' });
    return true;
  },
});
/** A raised-cosine hump `heightM` tall over `lengthM` of road from z0 */
const hump = (z0: number, lengthM: number, heightM: number) => (z: number) =>
  z <= z0 || z >= z0 + lengthM ? 0 : heightM * Math.sin((Math.PI * (z - z0)) / lengthM) ** 2;
type Sample = { z: number; gVert: number; verticalG: number; aeroG: number };
/**
 * Drives the car straight at `kmh` (0: parked on the brake) on 4 ms steps, the worker's tick, building a packet every
 * 1/60 s from step `phase` (0..3) on, as the page sends them
 */
function drive(make: () => F12026CarSim | F1Physics2026, kmh: number, seconds: number, phase = 0): Sample[] {
  const sim = make();
  sim.teleportToDistance(1000, kmh / 3.6);
  const out: Sample[] = [];
  for (let i = 0; i < seconds * 240; i++) {
    const t = sim.step(1 / 240, kmh > 0 ? { throttle: clamp01(0.3 + 0.5 * (kmh / 3.6 - sim.vxMs)), brake: 0, analogSteer: 0 } : { throttle: 0, brake: 0.5, analogSteer: 0 });
    if (i % 4 !== phase) continue;
    const aeroG = sim instanceof F12026CarSim ? 1 + t.downforceN / (sim.vehicle.totalMassKg * G) : NaN;
    out.push({ z: sim.worldPosition.z, gVert: buildTelemetryPacket(t, extra).gVert, verticalG: t.verticalG, aeroG });
  }
  return out;
}
const rigid = (ground?: GroundQuery) => () => {
  const sim = new F12026CarSim(pad);
  if (ground) sim.vehicle.setGround(ground);
  return sim;
};
const after = (s: Sample[], fromZ: number) => s.filter((x) => x.z > fromZ);
const span = (s: Sample[], k: keyof Sample) => s.reduce((m, x) => ({ lo: Math.min(m.lo, x[k]), hi: Math.max(m.hi, x[k]) }), { lo: Infinity, hi: -Infinity });
const mean = (s: Sample[], k: keyof Sample) => s.reduce((a, x) => a + x[k], 0) / s.length;
check('parked on flat ground: 1 g', () => {
  const s = drive(rigid(), 0, 2).slice(60);
  const r = span(s, 'gVert');
  console.log(`        gVert ${r.lo.toFixed(3)}..${r.hi.toFixed(3)}`);
  assert.ok(r.lo > 0.98 && r.hi < 1.02);
});
// The modelled road texture (`road-texture.ts`, waves up to 5 m long) rides under the tyres even on this flat pad:
// about ±0.05 g in gVert at any speed, at a frequency that grows with speed
check('250 km/h on flat ground: still 1 g, while verticalG keeps reading the aero load for the in-game consumers', () => {
  const s = drive(rigid(), 250, 4).slice(120);
  const r = span(s, 'gVert');
  const last = s[s.length - 1];
  console.log(`        gVert mean ${mean(s, 'gVert').toFixed(3)} (${r.lo.toFixed(3)}..${r.hi.toFixed(3)}), verticalG ${last.verticalG.toFixed(2)}`);
  near(mean(s, 'gVert'), 1, 0.01);
  assert.ok(r.lo > 0.9 && r.hi < 1.1);
  assert.ok(last.verticalG > 2, 'downforce well above the weight at 250 km/h');
  for (const x of s) near(x.verticalG, x.aeroG, 1e-9);
});
check('a 25 mm bump at 150 km/h spikes gVert in every 60 Hz sampling phase; verticalG does not see it', () => {
  const z0 = 1000 + 80;
  const runs = [0, 1, 2, 3].map((phase) => drive(rigid(profileGround(hump(z0, 0.6, 0.025))), 150, 3, phase));
  const peaks = runs.map((s) => {
    const before = s.filter((x) => x.z > z0 - 20 && x.z < z0 - 5);
    const over = s.filter((x) => x.z > z0 - 5 && x.z < z0 + 15);
    return { base: mean(before, 'gVert'), g: span(over, 'gVert'), aero: span(over, 'verticalG') };
  });
  console.log(`        before ${peaks.map((p) => p.base.toFixed(2)).join(' / ')} g, peak ${peaks.map((p) => p.g.hi.toFixed(2)).join(' / ')} g`);
  for (const p of peaks) {
    near(p.base, 1, 0.05);
    assert.ok(p.g.hi - p.base > 0.3, `spike ${p.g.hi} over ${p.base}`);
    assert.ok(p.aero.hi - p.aero.lo < 0.05, 'the aero load does not jump on a bump');
  }
});
check('over a crest gVert dips under 1 g, and the compressions either side push it over', () => {
  const z0 = 1000 + 100;
  const s = after(drive(rigid(profileGround(hump(z0, 30, 0.1))), 200, 3), z0 - 10).filter((x) => x.z < z0 + 40);
  const r = span(s, 'gVert');
  console.log(`        gVert ${r.lo.toFixed(2)}..${r.hi.toFixed(2)} g`);
  assert.ok(r.lo < 0.6 && r.hi > 1.3);
});
check('the classic engine reads 1 g parked and at 250 km/h too', () => {
  const classic = () => new F1Physics2026(pad);
  const parked = span(drive(classic, 0, 2).slice(60), 'gVert');
  const fast = drive(classic, 250, 4).slice(120);
  const r = span(fast, 'gVert');
  console.log(`        parked ${parked.lo.toFixed(3)}..${parked.hi.toFixed(3)}, 250 km/h mean ${mean(fast, 'gVert').toFixed(3)} (${r.lo.toFixed(3)}..${r.hi.toFixed(3)}), verticalG ${fast[fast.length - 1].verticalG.toFixed(2)}`);
  assert.ok(parked.lo > 0.98 && parked.hi < 1.02);
  near(mean(fast, 'gVert'), 1, 0.01);
  assert.ok(r.lo > 0.85 && r.hi < 1.15);
  assert.ok(fast[fast.length - 1].verticalG > 2);
});

console.log('Impulse triggers');
/** Hard braking into a lock-up: front wheels locked at −0.30, rear wheels rolling */
const braking = tel({
  speedKmh: 150,
  throttle: 0,
  brake: 0.8,
  steering: 0,
  wheelSlipRatios: [-0.3, -0.25, 0.05, 0.04],
  tireSlipRatio: [0.3, 0.25, 0.05, 0.04],
  wheelSurfaces: ['asphalt', 'asphalt', 'asphalt', 'asphalt'],
  onKerbLeft: false,
  onKerbRight: false,
});
check('ABS: left trigger pulses at 20 Hz, scaled by the lock-up', () => {
  near(triggerMagnitudes(braking, 0).left, 0.35 + 0.45 * (0.3 / 0.45)); // 0.65 on the pulse
  assert.equal(triggerMagnitudes(braking, 0.03).left, 0, 'off half of the 20 Hz cycle');
  assert.equal(triggerMagnitudes(braking, 0).right, 0, 'no throttle, no right trigger');
});
check('ABS: TC off, absActive from the f12026 channels also counts', () => {
  const abs = tel({ ...braking, speedKmh: 20, wheelSlipRatios: [-0.05, 0, 0, 0], f12026: { absActive: true, tcActive: false } });
  assert.ok(triggerMagnitudes(abs, 0).left >= 0.35, 'absActive drives the trigger even at low speed');
});
check('wheelspin: right trigger steady, scaled by rear slip', () => {
  const spin = tel({ speedKmh: 80, throttle: 0.8, brake: 0, wheelSlipRatios: [0.02, 0.02, 0.4, 0.35] });
  near(triggerMagnitudes(spin, 0).right, 0.25 + 0.45 * 0.8); // 0.61, no pulse without TC
  near(triggerMagnitudes(spin, 0.03).right, 0.25 + 0.45 * 0.8, 1e-6);
  assert.equal(triggerMagnitudes(spin, 0).left, 0, 'not braking');
});
check('traction control: right trigger pulses at 25 Hz', () => {
  const tc = tel({ speedKmh: 80, throttle: 0.8, brake: 0, wheelSlipRatios: [0, 0, 0.1, 0.1], f12026: { tcActive: true, absActive: false } });
  near(triggerMagnitudes(tc, 0.01).right, 0.25 + 0.45 * 0.2); // 0.34 on the pulse
  assert.equal(triggerMagnitudes(tc, 0.03).right, 0, 'off half of the 25 Hz cycle');
});
check('aids off: the trigger buzzes lightly as the tyres approach their grip, firming up toward the peak', () => {
  const live = (absLevel: number, tcLevel: number) => ({ absLevel, tcLevel }) as CarTelemetry['liveTuner'];
  const nearLimit = (nd: number, absLevel: number) =>
    tel({ speedKmh: 120, throttle: 0, brake: 0.6, wheelSlipRatios: [-0.02, -0.02, 0, 0], tireSlipRatio: [nd, nd, nd, nd], liveTuner: live(absLevel, 5) });
  assert.equal(triggerMagnitudes(nearLimit(0.2, 0), 0).left, 0, 'far from the grip: nothing');
  const light = triggerMagnitudes(nearLimit(0.5, 0), 0).left;
  const firm = triggerMagnitudes(nearLimit(0.85, 0), 0).left;
  assert.ok(light > 0 && firm > light && firm <= 0.4, `buzz ${light.toFixed(3)} → ${firm.toFixed(3)}`);
  assert.equal(triggerMagnitudes(nearLimit(0.85, 5), 0).left, 0, 'ABS on: the ABS pulse speaks for itself');
  const spinning = tel({ speedKmh: 90, throttle: 0.7, brake: 0, wheelSlipRatios: [0, 0, 0.06, 0.06], tireSlipRatio: [0.3, 0.3, 1.1, 1.1], liveTuner: live(5, 0) });
  const t2 = triggerMagnitudes(spinning, 0);
  assert.ok(t2.right > 0 && t2.left === 0, 'wheelspin with TC off buzzes the throttle trigger only');
});
check('with the option on, the triggers buzz at the grip limit even with ABS and TC on', () => {
  const aidsOn = { absLevel: 3, tcLevel: 3 } as CarTelemetry['liveTuner'];
  const limit = { speedKmh: 140, tireSlipRatio: [1.05, 1.05, 1.35, 1.35], wheelLoadsN: [3500, 3500, 4000, 4000], liveTuner: aidsOn };
  const braking = tel({ ...limit, brake: 0.7, throttle: 0, wheelSlipRatios: [-0.05, -0.05, 0, 0] });
  const spinning = tel({ ...limit, brake: 0, throttle: 0.7, wheelSlipRatios: [0, 0, 0.06, 0.06] });
  assert.ok(triggerMagnitudes(braking, 0.1, { triggerSlipAlwaysOn: true }).left > 0.1, 'brake trigger with the option');
  assert.ok(triggerMagnitudes(spinning, 0.1, { triggerSlipAlwaysOn: true }).right > 0.1, 'throttle trigger with the option');
  assert.equal(triggerMagnitudes(braking, 0.1, { triggerSlipAlwaysOn: false }).left, 0, 'the ABS speaks for itself');
  assert.equal(triggerMagnitudes(spinning, 0.1, { triggerSlipAlwaysOn: false }).right, 0, 'the TC speaks for itself');
});
check('idle: both triggers are 0', () => {
  assert.deepEqual(triggerMagnitudes(tel({ speedKmh: 0, throttle: 0, brake: 0, wheelSlipRatios: [0, 0, 0, 0] }), 1.234), { left: 0, right: 0 });
  assert.deepEqual(triggerMagnitudes(tel({ speedKmh: 120, throttle: 0.05, brake: 0.02, wheelSlipRatios: [0.05, 0.05, 0.05, 0.05] }), 0.5), { left: 0, right: 0 });
});

/** Replaces navigator.getGamepads for one block, then restores it */
function withPads(pads: unknown[], fn: () => void) {
  const g = globalThis as unknown as Record<string, unknown>;
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => pads } });
  try {
    fn();
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc);
    else delete g.navigator;
  }
}
type Call = { type: string; p: Record<string, number> };
const fakeActuator = (effects: string[] | undefined, calls: Call[]) => ({
  effects,
  playEffect: (type: string, p: Record<string, number>) => {
    calls.push({ type, p });
    return undefined;
  },
});

console.log('Haptics wiring');
check('trigger-capable pad gets one trigger-rumble with the body motors; others keep dual-rumble', () => {
  const trig: Call[] = [];
  const dual: Call[] = [];
  withPads([{ vibrationActuator: fakeActuator(['dual-rumble', 'trigger-rumble'], trig) }, { vibrationActuator: fakeActuator(['dual-rumble'], dual) }], () => {
    const h = new GamepadHaptics();
    h.update(braking, 0, true, { triggerRumble: true }); // timeS = 0: the ABS pulse is on
    assert.equal(trig.length, 1);
    assert.equal(trig[0].type, 'trigger-rumble');
    near(trig[0].p.leftTrigger, 0.65);
    assert.equal(trig[0].p.rightTrigger, 0);
    assert.ok(trig[0].p.strongMagnitude > 0, 'body motors still driven');
    assert.equal(dual.length, 1);
    assert.equal(dual[0].type, 'dual-rumble');
    assert.equal(dual[0].p.leftTrigger, undefined);
    h.stop();
    assert.equal(trig[trig.length - 1].type, 'trigger-rumble', 'stop zeroes the triggers on the trigger pad');
    assert.equal(trig[trig.length - 1].p.leftTrigger, 0);
    assert.equal(dual[dual.length - 1].type, 'dual-rumble');
    assert.equal(dual[dual.length - 1].p.strongMagnitude, 0);
  });
});
check('without the option the trigger pad gets the original dual-rumble call', () => {
  const trig: Call[] = [];
  withPads([{ vibrationActuator: fakeActuator(['dual-rumble', 'trigger-rumble'], trig) }], () => {
    new GamepadHaptics().update(braking, 0, true);
    assert.equal(trig.length, 1);
    assert.equal(trig[0].type, 'dual-rumble');
  });
});

console.log(`\n${passed} checks passed`);
