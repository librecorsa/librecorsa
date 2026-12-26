/**
 * Checks the controller's brake on V4: its curve (src/lib/input/v4-brake-map.ts) and the trigger's warning before a wheel
 * locks. On the game's own physics the trigger must read to the last bit as it always has: its boards are live. Prints
 * each car's room between full braking and a locked wheel, and how far the finger lifts to free one.
 *   npx tsx scripts/verify/verify-v4-brake-map.ts
 * Whether the table is still of the physics it ships with is verify-v4-brake-table.ts's to say.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CarTelemetry } from '../../src/types/f1';
import { controllerFineTuning } from '../../src/components/settings/defs';
import type { SettingsEnv } from '../../src/components/settings/env';
import { padBrakePedal, PAD_BRAKE_GAMMA, type PadBrakeTuning, type PedalCurve } from '../../src/lib/input/pad-brake';
import { brakeSetupOf, CarBrakeCurve, carBrakeCurve, setupPedalScale } from '../../src/lib/input/v4-brake-map';
import { V4_BRAKE_WINDOWS } from '../../src/lib/input/v4-brake-map-table';
import { DEFAULT_PAD_TUNING, DEFAULT_PLAYER_SETTINGS, parsePlayerSettings, resetPadTuning, type PlayerSettings } from '../../src/lib/settings/player-settings';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { triggerCues, triggerMagnitudes, V4_BRAKE_PEAKS } from '../../src/lib/sim/gamepad-haptics';
import { DualSenseFeedback } from '../../src/lib/sim/dualsense-feedback';
import { dryRows, WINDOWS_FILE, type BrakeRow, type MeasuredFleet } from '../lib/v4-brake-windows';

const ROOT = path.resolve(__dirname, '../..');
const fleet = JSON.parse(fs.readFileSync(path.join(ROOT, WINDOWS_FILE), 'utf8')) as MeasuredFleet;
const session = fs.readFileSync(path.join(ROOT, 'src/lib/drive-session.ts'), 'utf8');

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);
const saved = (padTuning: Record<string, unknown>) => parsePlayerSettings({ padTuning }).padTuning;
/** Every position an 8-bit trigger has, and a finer sweep (a DualSense over WebHID, a stick) */
const TRIGGER = [...Array.from({ length: 256 }, (_, i) => i / 255), ...Array.from({ length: 4097 }, (_, i) => i / 4096)];

console.log("The game's own physics");
check('the trigger gives the pedal it always gave, to the last bit, for every saved curve', () => {
  // As drive-session.ts read it before there was a choice of curve
  const was = (x: number, brakeGamma: number) => Math.pow(x, brakeGamma);
  for (const g of [0.5, 0.75, 1, 1.35, 1.7999999, 1.8, 1.8000001, 1.85, 2.4, 3]) {
    const tuning = saved({ brakeGamma: g });
    for (const x of TRIGGER) assert.ok(Object.is(padBrakePedal(x, tuning, null), was(x, g)), `γ ${g} at ${x}`);
  }
  for (const tuning of [DEFAULT_PAD_TUNING, saved({}), parsePlayerSettings({}).padTuning]) {
    for (const x of TRIGGER) assert.ok(Object.is(padBrakePedal(x, tuning, null), was(x, 1.8)), `the default at ${x}`);
  }
});
check('the drive gives the brake a car curve only from a controller while V4 drives', () => {
  assert.match(session, /const v4BrakeCurve = isPad && v4Play !== null && v4Play\.failed === null\s*\? v4PadBrake\.of\([^;]*\)\s*: null;/);
  assert.match(session, /isPad \? padBrakePedal\(device\.brake, padTuning, v4BrakeCurve\) : device\.brake/);
  // v4Play is set only by the V4 start, which is asked for by the address
  assert.match(session, /v4Play: V4PlaySession \| null = null/);
});

console.log('The setting');
check('"Car" by default; a save still at exactly 1.8 moves to it, any other value is kept as the player\'s own', () => {
  assert.deepEqual([DEFAULT_PAD_TUNING.brakeCurve, DEFAULT_PAD_TUNING.brakeGamma], ['car', 1.8]);
  assert.deepEqual([saved({ brakeGamma: 1.8 }).brakeCurve, saved({ throttleGamma: 1.5 }).brakeCurve], ['car', 'car']);
  for (const g of [0.5, 1, 1.75, 1.8000001, 1.85, 3]) {
    assert.deepEqual([saved({ brakeGamma: g }).brakeCurve, saved({ brakeGamma: g }).brakeGamma], ['custom', g], `γ ${g}`);
  }
  assert.equal(saved({ brakeGamma: 2, brakeCurve: 'sideways' }).brakeCurve, 'custom', 'an unknown choice is read as none');
});
check('a choice made is kept: a custom curve set to 1.8, and the custom value while "Car" is on', () => {
  const back = (padTuning: Partial<PlayerSettings['padTuning']>) =>
    parsePlayerSettings(JSON.parse(JSON.stringify({ ...DEFAULT_PLAYER_SETTINGS, padTuning: { ...DEFAULT_PAD_TUNING, ...padTuning } }))).padTuning;
  assert.deepEqual([back({ brakeCurve: 'custom' }).brakeCurve, back({ brakeCurve: 'custom' }).brakeGamma], ['custom', 1.8]);
  assert.deepEqual([back({ brakeGamma: 2.4 }).brakeCurve, back({ brakeGamma: 2.4 }).brakeGamma], ['car', 2.4]);
  assert.deepEqual(resetPadTuning({ ...DEFAULT_PAD_TUNING, brakeCurve: 'custom', brakeGamma: 2 }, ['brakeCurve', 'brakeGamma'], 'default').brakeCurve, 'car');
});
check('Settings shows the choice, and the slider only on "Custom"', () => {
  const env = (brakeCurve: PadBrakeTuning['brakeCurve'], v4Physics = false) =>
    ({ settings: { ...DEFAULT_PLAYER_SETTINGS, padTuning: { ...DEFAULT_PAD_TUNING, brakeCurve } }, v4Physics }) as unknown as SettingsEnv;
  const row = controllerFineTuning.find((r) => r.id === 'brakeCurve');
  const slider = controllerFineTuning.find((r) => r.id === 'brakeGamma');
  assert.ok(row && slider && row.kind === 'segmented');
  assert.deepEqual([row.read(env('car')), row.initial(env('custom'))], ['car', 'car']);
  assert.deepEqual([slider.hidden!(env('car')), slider.hidden!(env('custom'))], [true, false]);
  const hint = typeof row.hint === 'function' ? row.hint : () => undefined;
  assert.notEqual(hint(env('car', true)), hint(env('car', false)), 'the car\'s own curve is only promised on V4');
});

console.log('The curves');
check('every car, whatever its setup: nothing gives nothing, a full pull the whole pedal, and it never goes back', () => {
  let curves = 0;
  const cars = [...Object.keys(V4_BRAKE_WINDOWS), 'a-mod-of-its-own'];
  for (const id of cars) {
    for (const power of [-20, -13, -7, 0]) {
      for (const bias of [undefined, 0, ...Array.from({ length: 87 }, (_, i) => 45 + i / 2)]) {
        const curve = carBrakeCurve(id, brakeSetupOf(power, bias));
        assert.deepEqual([curve(0), curve(1)], [0, 1], `${id} ${power} ${bias}`);
        let last = 0;
        for (let i = 1; i <= 1020; i++) {
          const b = curve(i / 1020);
          assert.ok(b > last && b <= 1, `${id} ${power} % ${bias} %: ${last} then ${b} at ${i}/1020`);
          last = b;
        }
        curves++;
      }
    }
  }
  console.log(`        ${curves} curves`);
});
check('a car V4 has no pedals of keeps the standard curve; one that never locks a wheel gets a straight line', () => {
  for (const x of TRIGGER) assert.ok(Object.is(carBrakeCurve('a-mod-of-its-own')(x), Math.pow(x, PAD_BRAKE_GAMMA)));
  const never = Object.entries(V4_BRAKE_WINDOWS).filter(([, w]) => w.lock === null);
  for (const [id] of never) for (const x of TRIGGER) assert.equal(carBrakeCurve(id)(x), x);
  console.log(`        straight: ${never.map(([id]) => id).join(', ') || 'none'}`);
});
check('the car and its setup are all the curve is made from, and it is made again only when they change', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src/lib/input/v4-brake-map.ts'), 'utf8');
  assert.deepEqual([...source.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1]).sort(), ['./pad-brake', './v4-brake-map-table']);
  const call = /v4PadBrake\.of\(([^;]*)\)\s*: null;/.exec(session)?.[1];
  // (a mod's car with physics of its own is no model the table has: the standard curve)
  assert.equal(call, 'ownNow ? "" : vehicleNow, v4EffectiveChassis().brakePowerPct, physics.telemetry.liveTuner?.brakeBiasPct');
  const c = new CarBrakeCurve();
  const a = c.of('amg-gt3', 0, 64);
  assert.equal(c.of('amg-gt3', 0, 64), a);
  assert.notEqual(c.of('amg-gt3', 0, 62), a);
  assert.notEqual(c.of('lc26', 0, 62), c.of('amg-gt3', 0, 62));
});
/** On hold (`CARS_ON_HOLD`), so no player can choose it: printed here, not held to the bound. Out again with its hold */
const HELD = 'legends-car';
check('the setup rule: how far off the measured lock pedals it gets with the bias moved 10 points', () => {
  assert.ok(CARS_ON_HOLD.has(HELD), `${HELD} is no longer on hold: hold it to the bound`);
  const off: { e: number; car: string }[] = [];
  for (const car of fleet.cars) {
    const w = V4_BRAKE_WINDOWS[car.id]!;
    for (const at of dryRows(car).filter((r) => r.lock !== undefined)) {
      for (const moved of car.windows.filter((r) => r.water === 0 && r.bias !== 0 && r.kmh === at.kmh && r.lock !== undefined)) {
        off.push({ e: (at.lock! * setupPedalScale(w, { pressure: 1, bias: w.bias + moved.bias })) / moved.lock! - 1, car: `${car.id} at ${at.kmh}, ${moved.bias * 100}` });
      }
    }
    near(setupPedalScale(w, { pressure: 0.8, bias: null }), 1.25);
  }
  off.sort((a, b) => Math.abs(a.e) - Math.abs(b.e));
  const held = off.filter((r) => r.car.startsWith(`${HELD} `)).at(-1)!;
  console.log(`  HELD  worst ${(100 * held.e).toFixed(1)} % (${held.car}), 20 % allowed, not held to the bound`);
  const worst = off.filter((r) => !r.car.startsWith(`${HELD} `)).at(-1)!;
  console.log(`        ${off.length} rows: median ${(100 * Math.abs(off[off.length >> 1]!.e)).toFixed(1)} %, worst ${(100 * worst.e).toFixed(1)} % (${worst.car})`);
  assert.ok(Math.abs(off[off.length >> 1]!.e) < 0.05 && Math.abs(worst.e) < 0.2);
});

/** The trigger position a curve gives a pedal at */
function triggerAt(curve: PedalCurve, pedal: number): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 48; i++) {
    const m = (lo + hi) / 2;
    if (curve(m) < pedal) lo = m;
    else hi = m;
  }
  return (lo + hi) / 2;
}
/** Trigger steps (of 255) from 97 % of the best braking to a locked wheel; trigger travel (%) to lift to free it */
const band = (c: PedalCurve, r: BrakeRow) => 255 * (triggerAt(c, r.lock!) - triggerAt(c, r.from!));
const lift = (c: PedalCurve, r: BrakeRow) => 100 * (triggerAt(c, r.lock!) - triggerAt(c, r.free ?? 0));
const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1]!;
const standard: PedalCurve = (x) => Math.pow(x, PAD_BRAKE_GAMMA);

console.log('Room between full braking and a locked wheel (trigger steps of 255), and the lift that frees one (% of travel)');
check('wider on a dry road in every car, and about as wide as it was at 1 mm of water', () => {
  const all = { dry: [] as number[], lift: [] as number[], wet: [] as number[], wetLift: [] as number[] };
  const steps = { was: [] as number[], now: [] as number[], liftWas: [] as number[], liftNow: [] as number[] };
  console.log('        car                 dry: 1.8 > car   narrowest     lift: 1.8 > car   wet: 1.8 > car   lift');
  for (const car of fleet.cars) {
    const curve = carBrakeCurve(car.id);
    const dry = dryRows(car).filter((r) => r.lock !== undefined);
    const wet = car.windows.filter((r) => r.water > 0 && r.lock !== undefined);
    const pair = (rows: BrakeRow[], of: typeof band, pick: (v: number[]) => number) =>
      rows.length ? [standard, curve].map((c) => pick(rows.map((r) => of(c, r))).toFixed(1)).join(' > ') : 'no lock';
    const min = (v: number[]) => Math.min(...v);
    console.log(
      `        ${car.id.padEnd(19)} ${pair(dry, band, median).padEnd(16)} ${pair(dry, band, min).padEnd(13)} ${pair(dry, lift, median).padEnd(17)} ${pair(wet, band, median).padEnd(16)} ${pair(wet, lift, median)}`
    );
    all.dry.push(...dry.map((r) => band(curve, r) / band(standard, r)));
    all.lift.push(...dry.map((r) => lift(curve, r) / lift(standard, r)));
    all.wet.push(...wet.map((r) => band(curve, r) / band(standard, r)));
    steps.was.push(...dry.map((r) => band(standard, r)));
    steps.now.push(...dry.map((r) => band(curve, r)));
    steps.liftWas.push(...dry.map((r) => lift(standard, r)));
    steps.liftNow.push(...dry.map((r) => lift(curve, r)));
    all.wetLift.push(...wet.map((r) => lift(curve, r) / lift(standard, r)));
    for (const r of dry) assert.ok(band(curve, r) > 0.95 * band(standard, r), `${car.id} at ${r.kmh}: ${band(standard, r)} > ${band(curve, r)}`);
  }
  console.log(
    `        against 1.8, row by row: dry room ×${median(all.dry).toFixed(2)} (least ×${Math.min(...all.dry).toFixed(2)}), lift ×${median(all.lift).toFixed(2)}; ` +
      `wet room ×${median(all.wet).toFixed(2)} (least ×${Math.min(...all.wet).toFixed(2)}), lift ×${median(all.wetLift).toFixed(2)}`
  );
  const line = (v: number[], pick: (v: number[]) => number) => pick(v).toFixed(1);
  console.log(
    `        dry, ${steps.was.length} rows: median ${line(steps.was, median)} > ${line(steps.now, median)} steps, narrowest ${line(steps.was, (v) => Math.min(...v))} > ${line(steps.now, (v) => Math.min(...v))}; ` +
      `lift median ${line(steps.liftWas, median)} > ${line(steps.liftNow, median)} %, most ${line(steps.liftWas, (v) => Math.max(...v))} > ${line(steps.liftNow, (v) => Math.max(...v))} %`
  );
  assert.ok(median(all.dry) > 1.5, 'the point of it');
  assert.ok(median(all.wet) > 0.9 && Math.min(...all.wet) > 0.6, 'the wet is not paid for it');
  assert.ok(median(all.lift) < 1.5, 'a locked wheel is not much further off');
});

console.log('The warning before a wheel locks');
/** Straight-line braking at 150 km/h with ABS off: each wheel at a share of its tyre's own peak */
const braking = (share: readonly number[], o: Record<string, unknown> = {}) => {
  return {
    speedKmh: 150,
    throttle: 0,
    brake: 0.7,
    steering: 0,
    rpm: 6000,
    gear: 5,
    lateralG: 0,
    longitudinalG: -1.5,
    wheelSlipRatios: share.map((n) => -0.09 * n),
    wheelSlipAnglesDeg: [0, 0, 0, 0],
    tireSlipRatio: [...share],
    wheelLoadsN: [5000, 5000, 2500, 2500],
    onKerbLeft: false,
    onKerbRight: false,
    liveTuner: { absLevel: 0, tcLevel: 0 },
    ...o,
  } as unknown as CarTelemetry;
};
check('on V4 it follows the one wheel nearest to locking, from 0.45 of its tyre\'s own peak, felt at once, to the peak', () => {
  const brakePeaks = V4_BRAKE_PEAKS;
  const buzz = (...share: number[]) => triggerCues(braking(share), { brakePeaks }).brakeLimit;
  assert.equal(buzz(0.44, 0.44, 0.4, 0.4), 0);
  near(buzz(0.75, 0.3, 0.3, 0.3), 0.15 + 0.35 * Math.sqrt(0.3 / 0.55));
  near(buzz(0.3, 0.3, 0.75, 0.3), 0.15 + 0.35 * Math.sqrt(0.3 / 0.55));
  near(buzz(1, 0.9, 0.8, 0.8), 0.5);
  const none = triggerCues(braking([0.9, 0.9, 0.9, 0.9], { liveTuner: { absLevel: 5, tcLevel: 5 } }), { brakePeaks });
  assert.equal(none.brakeLimit, 0, 'ABS on: it has nothing to warn of');
});
check('on V4 the lock-up pulse starts just past that peak, on the Xbox triggers and the DualSense', () => {
  const pads = { brakePeaks: V4_BRAKE_PEAKS };
  const past = braking([1.15, 0.9, 0.6, 0.6]);
  const under = braking([1.05, 0.9, 0.6, 0.6]);
  assert.ok(Math.min(...past.wheelSlipRatios) > -0.12, 'before the fixed slip would have said so');
  assert.deepEqual([triggerCues(past, pads).locking, triggerCues(under, pads).locking, triggerCues(past).locking], [true, false, false]);
  assert.ok(triggerMagnitudes(past, 0, pads).left > triggerMagnitudes(under, 0, pads).left, 'and stronger than the warning');
  const frame = (brakePeaks: readonly [number, number] | undefined) =>
    new DualSenseFeedback().frame({
      telemetry: past,
      dtS: 1 / 60,
      driving: true,
      rumbleOn: true,
      settings: DEFAULT_PLAYER_SETTINGS.dualSense,
      triggerSlipAlwaysOn: false,
      brakePeaks,
      driverColor: '#ffffff',
      hdHaptics: false,
    }).output.leftTrigger;
  assert.notDeepEqual(frame(pads.brakePeaks), frame(undefined));
});
check('cornering at the limit and a wheel in the air do not set it off', () => {
  const opts = { brakePeaks: V4_BRAKE_PEAKS };
  const cornering = braking([1, 1, 1, 1], { wheelSlipRatios: [0.001, 0.001, 0.001, 0.001], wheelSlipAnglesDeg: [7, 7, 7, 7] });
  assert.equal(triggerCues(cornering, opts).brakeLimit, 0);
  const lifted = braking([0.4, 2, 0.4, 0.4], { wheelLoadsN: [7000, 0, 4000, 4000] });
  assert.deepEqual([triggerCues(lifted, opts).brakeLimit, triggerCues(lifted, opts).locking], [0, false]);
});
check('without the peaks (the game\'s own physics) the cues are what they were', () => {
  // The brake cues as gamepad-haptics.ts worked them out before a car could bring its own peaks
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  for (let i = 0; i < 400; i++) {
    const share = [0, 1, 2, 3].map((w) => 1.6 * Math.abs(Math.sin(i * 0.37 + w)));
    const t = braking(share);
    const cues = triggerCues(t);
    const slip = (5000 * share[0]! + 5000 * share[1]! + 2500 * share[2]! + 2500 * share[3]!) / 15000 + 0.15;
    const buzz = slip > 0.5 ? (Math.pow(clamp01((slip - 0.5) / 0.5), 4) * 0.95 + 0.05) * 0.4 : 0;
    near(cues.brakeLimit, buzz, 1e-12);
    assert.equal(cues.locking, Math.min(...t.wheelSlipRatios) < -0.12);
    assert.deepEqual(triggerCues(t, { triggerSlipAlwaysOn: false, brakePeaks: undefined }), cues);
  }
  assert.match(session, /const brakePeaks = v4CarTel \? V4_BRAKE_PEAKS : undefined;/);
});

console.log(`\n${passed} checks passed`);
