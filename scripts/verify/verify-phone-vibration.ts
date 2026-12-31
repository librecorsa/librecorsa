/**
 * Checks the phone's own vibration while its touch controls drive (src/lib/input/phone-vibration.ts) against a fake
 * `navigator.vibrate`: what each cue plays, that a call goes out a few times a second at most and never each frame, and
 * that it stops on a pause, a hidden tab and leaving the page.
 *   npx tsx scripts/verify/verify-phone-vibration.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CarTelemetry } from '../../src/types/f1';
import { PHONE_PATTERNS, PhoneVibration, samplePhoneVibration } from '../../src/lib/input/phone-vibration';
import { ALL_VIBRATION_KINDS, PHONE_VIBRATION_KINDS, VIBRATION_KINDS, type VibrationKinds } from '../../src/lib/input/vibration-kinds';
import { V4_BRAKE_PEAKS } from '../../src/lib/sim/gamepad-haptics';

const session = fs.readFileSync(path.resolve(__dirname, '../../src/lib/drive-session.ts'), 'utf8');

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const four = <T>(v: T) => [v, v, v, v];
const cruise = (o: Record<string, unknown> = {}) =>
  ({
    speedKmh: 150,
    throttle: 0.5,
    brake: 0,
    lateralG: 0,
    longitudinalG: 0,
    verticalG: 1,
    wheelSlipRatios: four(0),
    wheelSlipAnglesDeg: four(0),
    tireSlipRatio: four(0),
    wheelLoadsN: four(3000),
    suspensionVelocityMs: four(0),
    wheelSurfaces: four('asphalt'),
    surface: 'asphalt',
    onKerbLeft: false,
    onKerbRight: false,
    liveTuner: { absLevel: 0, tcLevel: 0 },
    ...o,
  }) as unknown as CarTelemetry;
const LOCKED = cruise({ throttle: 0, brake: 0.9, wheelSlipRatios: [-0.6, -0.6, -0.02, -0.02], tireSlipRatio: [4, 4, 0.2, 0.2] });
const ABS = cruise({ throttle: 0, brake: 0.9, wheelSlipRatios: four(-0.08), tireSlipRatio: four(0.9), liveTuner: { absLevel: 3, tcLevel: 3 }, f12026: { absActive: true } });
const SPIN = cruise({ throttle: 1, wheelSlipRatios: [0, 0, 0.4, 0.4] });
const KERB = cruise({ onKerbLeft: true, wheelSurfaces: ['kerb', 'asphalt', 'kerb', 'asphalt'] });
const GRASS = cruise({ wheelSurfaces: ['grass', 'asphalt', 'grass', 'asphalt'] });
const SLIDE = cruise({ tireSlipRatio: [0.7, 0.7, 1.4, 1.4] });
const HIT = cruise({ lateralG: 20 });

interface Call { atS: number; pattern: number | number[] }
/** A phone whose motor is played out: `calls`, and whether it is on at a time */
function phone(options: { throws?: boolean; missing?: boolean } = {}) {
  const calls: Call[] = [];
  const state = { atS: 0 };
  const vibrate = (pattern: number | number[]) => {
    calls.push({ atS: state.atS, pattern });
    if (options.throws) throw new Error('refused');
    return true;
  };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: options.missing ? {} : { vibrate } });
  const onAt = (s: number) => {
    const call = calls.findLast((c) => c.atS <= s + 1e-9);
    if (!call) return false;
    let left = (s - call.atS) * 1000;
    for (const [i, ms] of (Array.isArray(call.pattern) ? call.pattern : [call.pattern]).entries()) {
      if (left < ms - 1e-6) return i % 2 === 0;
      left -= ms;
    }
    return false;
  };
  return { calls, state, onAt };
}
const v4 = (kinds: VibrationKinds) => ({ kinds, brakePeaks: V4_BRAKE_PEAKS });
/** Runs `scene` (telemetry at a time) at `fps`; returns the phone */
function run(scene: (s: number) => CarTelemetry, seconds: number, kinds: VibrationKinds = ALL_VIBRATION_KINDS, fps = 60) {
  const p = phone();
  const v = new PhoneVibration();
  for (let i = 1; i <= Math.round(seconds * fps); i++) {
    p.state.atS = i / fps;
    v.update(scene(i / fps), 1 / fps, true, v4(kinds));
  }
  return { ...p, v };
}
const during = (from: number, to: number, t: CarTelemetry) => (s: number) => (s >= from && s < to ? t : cruise());
/** Stretches of buzz and of silence (ms) between two times, sampled each ms */
function stretches(onAt: (s: number) => boolean, from: number, to: number) {
  const on: number[] = [];
  const off: number[] = [];
  let was = onAt(from);
  let ms = 0;
  for (let s = from; s < to; s += 0.001) {
    const is = onAt(s);
    if (is !== was) {
      (was ? on : off).push(ms);
      was = is;
      ms = 0;
    }
    ms++;
  }
  (was ? on : off).push(ms);
  return { on, off };
}

console.log('What it plays');
check('a locked wheel is one unbroken buzz for as long as it is locked, at 60 and at 20 frames a second', () => {
  for (const fps of [120, 60, 30, 20]) {
    const { onAt } = run(during(1, 3, LOCKED), 4, ALL_VIBRATION_KINDS, fps);
    const { on, off } = stretches(onAt, 1.1, 3);
    assert.deepEqual([on.length, off.length], [1, 0], `${fps} fps`);
    assert.ok(!onAt(0.9) && !onAt(3.35), 'and nothing before or after');
  }
});
check('ABS is short pulses, about a dozen a second, for as long as it works', () => {
  for (const fps of [120, 60, 30]) {
    const { onAt } = run(during(1, 3, ABS), 4, ALL_VIBRATION_KINDS, fps);
    const { on, off } = stretches(onAt, 1.1, 2.9);
    assert.ok(on.length >= 18 && on.length <= 24, `${on.length} pulses in 1.8 s at ${fps} fps`);
    assert.ok(Math.max(...on) <= 31 && Math.max(...off) <= 90, `on ${Math.max(...on)}, off ${Math.max(...off)} ms`);
  }
});
check('every cue has a pattern of its own, with no pulse too short for a phone’s motor', () => {
  const all = Object.values(PHONE_PATTERNS);
  assert.equal(new Set(all.map((p) => p.join())).size, all.length);
  for (const p of all) {
    p.forEach((ms, i) => assert.ok(i % 2 || ms >= 20, `${p}`));
    assert.ok(p.reduce((a, b) => a + b, 0) <= 420, 'one that nothing renews ends by itself within 0.4 s');
  }
});
check('each cue plays its own, and only with its kind on', () => {
  const scenes = { brakes: [[LOCKED, 'lock'], [ABS, 'abs']], traction: [[SPIN, 'spin']], slides: [[SLIDE, 'slide']], ground: [[KERB, 'kerb'], [GRASS, 'rough']] } as const;
  for (const [kind, list] of Object.entries(scenes)) {
    for (const [t, name] of list) {
      assert.deepEqual(run(() => t, 1).calls[0]!.pattern, PHONE_PATTERNS[name]);
      // (a locked wheel also slides, which is its own kind)
      const off = run(() => t, 1, { ...ALL_VIBRATION_KINDS, [kind]: false }).calls;
      assert.ok(off.every((c) => name === 'lock' && c.pattern === PHONE_PATTERNS.slide), `${name}, ${kind} off`);
    }
  }
  assert.ok((run(during(0.5, 0.6, HIT), 1).calls[0]!.pattern as number) >= 80);
  assert.equal(run(during(0.5, 0.6, HIT), 1, { ...ALL_VIBRATION_KINDS, hits: false }).calls.length, 0);
  assert.equal(run(() => cruise(), 2).calls.length, 0, 'nothing on a quiet road');
});
check('as it comes (ABS and lock-ups alone), corners, kerbs, wheelspin and hits leave the phone still', () => {
  for (const t of [SLIDE, KERB, GRASS, SPIN, HIT]) assert.equal(run(() => t, 2, PHONE_VIBRATION_KINDS).calls.length, 0);
  for (const t of [LOCKED, ABS]) assert.ok(run(() => t, 2, PHONE_VIBRATION_KINDS).calls.length > 0);
});
check('the most urgent plays: a lock-up over a kerb at once, a hit over a lock-up, which then goes on', () => {
  const both = cruise({ ...(LOCKED as object), onKerbLeft: true, wheelSurfaces: four('kerb') });
  const { calls } = run((s) => (s < 1 ? KERB : both), 2);
  const lock = calls.find((c) => c.pattern === PHONE_PATTERNS.lock)!;
  assert.ok(lock.atS >= 1 && lock.atS <= 1.11, `lock-up at ${lock.atS}`);
  assert.ok(calls.filter((c) => c.atS > lock.atS).every((c) => c.pattern === PHONE_PATTERNS.lock));
  const crash = run((s) => (s >= 1 && s < 1.05 ? cruise({ ...(LOCKED as object), lateralG: 20 }) : LOCKED), 2).calls;
  const at = crash.findIndex((c) => typeof c.pattern === 'number');
  assert.ok(Math.abs(crash[at]!.atS - 1) < 0.02, 'in the frame it comes');
  assert.equal(crash[at + 1]!.pattern, PHONE_PATTERNS.lock);
});

console.log('The calls');
check('never one a frame: about three a second in a steady cue, ten and a few hits in the wildest second', () => {
  for (const t of [LOCKED, ABS, SPIN, KERB, GRASS, SLIDE]) {
    const n = run(() => t, 10).calls.length;
    assert.ok(n <= 32, `${n} in 10 s`);
  }
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const list = [LOCKED, ABS, SPIN, KERB, GRASS, SLIDE, HIT, cruise()];
  const { calls } = run(() => list[Math.floor(random() * list.length)]!, 20);
  for (const c of calls) assert.ok(calls.filter((o) => o.atS >= c.atS && o.atS < c.atS + 1).length <= 14);
  const soft = calls.filter((c) => typeof c.pattern !== 'number' || c.pattern === 0);
  soft.slice(1).forEach((c, i) => assert.ok(c.atS - soft[i]!.atS >= 0.0999, `${c.atS - soft[i]!.atS} s apart`));
});
check('a cue that drops for a frame or two neither stops nor restarts its pattern', () => {
  const flicker = (s: number) => (Math.round(s * 60) % 5 === 0 ? cruise() : ABS);
  assert.ok(run(flicker, 10).calls.every((c) => c.pattern === PHONE_PATTERNS.abs));
  assert.ok(run(flicker, 10).calls.length <= 35);
});
check('it ends soon after its cue: within a quarter of a second of the wheel turning again', () => {
  for (let i = 0; i < 40; i++) {
    const end = 2 + i / 60;
    const { onAt } = run(during(1, end, LOCKED), 4);
    assert.ok(stretches(onAt, end + 0.2, 4).on.length === 0, `released at ${end}`);
  }
});

console.log('Stopping');
check('a pause, or the vibration turned off, stops it at once and once; it starts again with the drive', () => {
  const p = phone();
  const v = new PhoneVibration();
  const step = (on: boolean) => {
    p.state.atS += 1 / 60;
    v.update(LOCKED, 1 / 60, on, v4(ALL_VIBRATION_KINDS));
  };
  for (let i = 0; i < 10; i++) step(true);
  assert.equal(p.calls.length, 1);
  for (let i = 0; i < 60; i++) step(false);
  assert.deepEqual(p.calls.map((c) => c.pattern), [PHONE_PATTERNS.lock, 0]);
  step(true);
  assert.equal(p.calls.length, 3);
  v.stop();
  v.stop();
  assert.deepEqual(p.calls.slice(2).map((c) => c.pattern), [PHONE_PATTERNS.lock, 0]);
});
check('nothing is sent, not even a stop, by a phone that never vibrated', () => {
  const p = phone();
  const v = new PhoneVibration();
  v.stop();
  for (let i = 0; i < 60; i++) v.update(cruise(), 1 / 60, i % 2 === 0, v4(ALL_VIBRATION_KINDS));
  assert.equal(p.calls.length, 0);
});
check('no `navigator.vibrate` (an iPhone), or one that refuses, breaks nothing and is not asked each frame', () => {
  phone({ missing: true });
  const v = new PhoneVibration();
  for (let i = 0; i < 60; i++) v.update(LOCKED, 1 / 60, true, v4(ALL_VIBRATION_KINDS));
  v.stop();
  samplePhoneVibration('brakes');
  const refusing = phone({ throws: true });
  const w = new PhoneVibration();
  for (let i = 0; i < 60; i++) w.update(LOCKED, 1 / 60, true, v4(ALL_VIBRATION_KINDS));
  assert.ok(refusing.calls.length <= 4);
});
check('each kind has a sample for its switch in Settings', () => {
  for (const kind of VIBRATION_KINDS) {
    const p = phone();
    samplePhoneVibration(kind);
    assert.equal(p.calls.length, 1);
  }
});
check('the drive runs it only while the player’s touch controls drive, and stops it with the pads and on leaving the page', () => {
  assert.match(session, /phoneFeels = settingsNow\.touch\.vibrate && touchInput\.active && driving && !leadIn\.active && !physics\.aiAutopilot;/);
  assert.match(session, /silenceFeedback = \(\) => \{\s*haptics\.stop\(\);\s*phoneVibration\.stop\(\);/);
  const body = (name: string) => new RegExp(`const ${name} = \\(\\) => \\{[\\s\\S]*?\\n    \\};`).exec(session)![0];
  assert.match(body('onPageHide'), /phoneVibration\.stop\(\)/);
  assert.match(body('onVisibilityChange'), /if \(!document\.hidden\) \{[\s\S]*?return;\s*\}\s*phoneVibration\.stop\(\)/);
  assert.equal(session.split('phoneVibration.stop()').length - 1, 4, 'and as the session ends');
});

console.log(`\n${passed} checks passed`);
