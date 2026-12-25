/**
 * Checks what a driver feels of the brake on V4 with ABS off: the warning before a wheel locks, the lock-up pulse, what a
 * pad without trigger motors gets instead, and what the address can change of them for a comparison
 * (src/lib/sim/gamepad-haptics.ts, src/lib/input/v4-brake-trial.ts), and TinyPedal's lock trace. The curve the game ships
 * is verify-v4-brake-map.ts's to check, the game's own physics verify-gamepad-rumble.ts's.
 *   npx tsx scripts/verify/verify-v4-brake-warning.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { CarTelemetry } from '../../src/types/f1';
import { tinyPedalWheelTelemetry } from '../../src/components/hud/styles/tinypedal-data';
import { brakeSetupOf, carBrakeCurve, DEFAULT_BRAKE_SETUP } from '../../src/lib/input/v4-brake-map';
import { V4_BRAKE_WINDOWS } from '../../src/lib/input/v4-brake-map-table';
import { V4_BRAKE_DEFAULTS, v4BrakeTrial } from '../../src/lib/input/v4-brake-trial';
import {
  brakeWarning,
  GamepadHaptics,
  hapticMagnitudes,
  rumbleKeepsFirstStrength,
  triggerCues,
  triggerMagnitudes,
  V4_BRAKE_PEAKS,
} from '../../src/lib/sim/gamepad-haptics';

const session = fs.readFileSync(path.resolve(__dirname, '../../src/lib/drive-session.ts'), 'utf8');

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≉ ${b}`);

/** Straight-line braking with ABS off: each wheel (FL, FR, RL, RR) at a share of its tyre's own peak, which is at 0.09 */
const braking = (share: number | readonly number[], o: Record<string, unknown> = {}) => {
  const x = typeof share === 'number' ? [share, share, share, share] : share;
  return {
    speedKmh: 150,
    throttle: 0,
    brake: 0.7,
    lateralG: 0,
    longitudinalG: -1.5,
    verticalG: 1,
    wheelSlipRatios: x.map((n) => -0.09 * n),
    wheelSlipAnglesDeg: [0, 0, 0, 0],
    tireSlipRatio: [...x],
    wheelLoadsN: [5000, 5000, 2500, 2500],
    onKerbLeft: false,
    onKerbRight: false,
    liveTuner: { absLevel: 0, tcLevel: 0 },
    ...o,
  } as unknown as CarTelemetry;
};
const V4 = { brakePeaks: V4_BRAKE_PEAKS };
const law = (x: number, from = 0.15) => from + (0.5 - from) * Math.sqrt((x - 0.45) / 0.55);

console.log('The warning');
check('nothing under 0.45 of the peak, 0.15 there, 0.33 at 0.6, 0.5 at the peak and past it', () => {
  assert.deepEqual([0, 0.2, 0.4499, NaN].map((x) => brakeWarning(x)), [0, 0, 0, 0]);
  near(brakeWarning(0.45), 0.15);
  near(brakeWarning(0.6), 0.3328, 1e-4);
  for (const x of [0.5, 0.7, 0.9]) near(brakeWarning(x), law(x));
  for (const x of [1, 1.05, 3]) near(brakeWarning(x), 0.5);
  let last = 0;
  for (let x = 0; x <= 1; x += 0.001) {
    assert.ok(brakeWarning(x) >= last, `it eases off at ${x}`);
    last = brakeWarning(x);
  }
});
check('it is the slip of the wheel nearest to locking and nothing else: no speed, pedal, load, wheel or car in it', () => {
  for (let i = 0; i < 4; i++) {
    const x = [0.2, 0.2, 0.2, 0.2];
    x[i] = 0.7;
    near(triggerCues(braking(x), V4).brakeLimit, law(0.7));
  }
  const cars = [{ speedKmh: 12 }, { speedKmh: 310 }, { brake: 0.08 }, { brake: 1 }, { wheelLoadsN: [900, 900, 9000, 9000] }, { throttle: 0.4 }, { longitudinalG: -4 }];
  for (const o of cars) near(triggerCues(braking(0.7, o), V4).brakeLimit, law(0.7));
  // (a tyre that peaks at twice the slip: the same share of its own peak is the same warning)
  near(triggerCues(braking(0.7, { wheelSlipRatios: [-0.126, -0.126, -0.126, -0.126] }), V4).brakeLimit, law(0.7));
});
check('only while braking and moving, and only with ABS off, or always when the player set the buzz to that', () => {
  assert.equal(triggerCues(braking(0.7, { brake: 0 }), V4).brakeLimit, 0);
  assert.equal(triggerCues(braking(0.7, { speedKmh: 1 }), V4).brakeLimit, 0);
  const abs = braking(0.7, { liveTuner: { absLevel: 3, tcLevel: 3 } });
  assert.equal(triggerCues(abs, V4).brakeLimit, 0);
  near(triggerCues(abs, { ...V4, triggerSlipAlwaysOn: true }).brakeLimit, law(0.7));
});
check('its strength where it starts can be set, up to the strength at the peak; 0 is none, and leaves the pulse', () => {
  near(brakeWarning(0.45, 0.3), 0.3);
  near(brakeWarning(0.7, 0.3), law(0.7, 0.3));
  near(brakeWarning(1, 0.3), 0.5);
  near(brakeWarning(0.45, 2), 0.5);
  assert.deepEqual([0, -1, NaN].map((from) => brakeWarning(1, from)), [0, 0, 0]);
  const off = { ...V4, brakeWarnFrom: 0 };
  assert.equal(triggerCues(braking(0.9), off).brakeLimit, 0);
  assert.ok(triggerCues(braking(1.2), off).locking && triggerMagnitudes(braking(1.2), 0, off).left > 0);
});

console.log('The pulse');
/** The brake trigger over a second at 1 kHz: how often it comes on, its strength on and off */
const pulse = (t: CarTelemetry, options = V4) => {
  const v = Array.from({ length: 1000 }, (_, i) => triggerMagnitudes(t, i / 1000, options).left);
  const top = Math.max(...v);
  const low = Math.min(...v);
  const on = v.map((x) => x > (top + low) / 2);
  return { hz: top === low ? 0 : on.filter((x, i) => x && !on[(i + 999) % 1000]).length, top, low };
};
check('a lock-up is 12 Hz, stronger than the warning under it, with nothing between; ABS stays at 20 Hz', () => {
  const lock = pulse(braking([1.15, 0.9, 0.6, 0.6]));
  assert.deepEqual([lock.hz, lock.low], [12, 0]);
  assert.ok(lock.top > brakeWarning(1.1) + 0.05, `${lock.top}`);
  const deep = pulse(braking([1.15, 0.9, 0.6, 0.6], { wheelSlipRatios: [-0.9, -0.08, -0.05, -0.05] }));
  assert.ok(deep.top > lock.top && deep.top <= 0.8 + 1e-9, 'harder the deeper it locks');
  const on = { liveTuner: { absLevel: 3, tcLevel: 3 } };
  assert.equal(pulse(braking(0.95, { ...on, f12026: { absActive: true } })).hz, 20);
});
check('with ABS on the pulse is the ABS\'s alone: a wheel past its peak gives none while the ABS is not cutting', () => {
  const past = braking([1.4, 1.2, 0.6, 0.6], { liveTuner: { absLevel: 3, tcLevel: 3 } });
  assert.equal(triggerCues(past, V4).locking, false);
  assert.deepEqual(pulse(past), { hz: 0, top: 0, low: 0 });
});

console.log('On the pads');
interface Sent {
  atS: number;
  type: string;
  left: number;
  right: number;
  weak: number;
  strong: number;
  ms: number;
  resets: number;
}
/** Drives fake pads through frames of 1/60 s; returns what each was sent */
function drive(
  pads: { id: string; effects?: string[]; reset?: boolean }[],
  frames: readonly CarTelemetry[],
  options: Parameters<GamepadHaptics['update']>[3],
  userAgent = 'test'
): Sent[][] {
  const sent: Sent[][] = pads.map(() => []);
  let now = 0;
  const list = pads.map((pad, k) => {
    let resets = 0;
    return {
      id: pad.id,
      vibrationActuator: {
        effects: pad.effects,
        reset: pad.reset === false ? undefined : () => void resets++,
        playEffect: (type: string, p: Record<string, number>) => {
          sent[k]!.push({ atS: now, type, left: p.leftTrigger ?? 0, right: p.rightTrigger ?? 0, weak: p.weakMagnitude!, strong: p.strongMagnitude!, ms: p.duration!, resets });
          resets = 0;
          return Promise.resolve('complete');
        },
      },
    };
  });
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => list, userAgent } });
  try {
    const haptics = new GamepadHaptics();
    for (const t of frames) {
      now += 1 / 60;
      haptics.update(t, 1 / 60, true, options);
    }
  } finally {
    if (desc) Object.defineProperty(globalThis, 'navigator', desc);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
  return sent;
}
const BOTH = ['trigger-rumble', 'dual-rumble'];
const DUAL = ['dual-rumble'];
/** As drive-session.ts asks with the trigger rumble on and the pedals on the triggers */
const ON = { ...V4, triggerRumble: true, warnWithoutTriggers: true };
const hold = (t: CarTelemetry, frames: number) => Array.from({ length: frames }, () => t);
/** The weak motor with nothing but the road under it at 150 km/h */
const ROAD = 0.02;
const layered = (a: number, b: number) => a + b - a * b;

check('a pad with trigger motors has it on the brake trigger, and one without on the weak motor at half strength', () => {
  const [xbox, plain] = drive([{ id: 'a', effects: BOTH }, { id: 'b', effects: DUAL }], hold(braking(0.95), 30), ON);
  for (const e of xbox!) {
    assert.equal(e.type, 'trigger-rumble');
    near(e.left, law(0.95));
  }
  // (the fronts' scrub, which is on this motor too from 0.85 of the peak, makes way for it)
  for (const e of plain!) {
    assert.equal(e.type, 'dual-rumble');
    near(e.weak, layered(0.5 * law(0.95), ROAD));
  }
  assert.ok(hapticMagnitudes(braking(0.95), 0).weak > ROAD, 'there was scrub to make way');
});
check('which of the two is read off what the pad says it can do, never its name', () => {
  const [named, unnamed, silent] = drive(
    [
      { id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', effects: DUAL },
      { id: 'something', effects: BOTH },
      { id: 'Xbox Wireless Controller', effects: undefined },
    ],
    hold(braking(0.8), 10),
    ON
  );
  assert.deepEqual([named![0]!.type, unnamed![0]!.type, silent![0]!.type], ['dual-rumble', 'trigger-rumble', 'dual-rumble']);
  near(named![0]!.weak, silent![0]!.weak);
  near(unnamed![0]!.left, law(0.8));
});
check('off the triggers (pedals on the right stick) it is on the weak motor; the trigger rumble turned off, on neither', () => {
  const pad = [{ id: 'a', effects: BOTH }];
  const [sticks] = drive(pad, hold(braking(0.8), 10), { ...ON, triggerRumble: false });
  assert.deepEqual([sticks![0]!.type, sticks![0]!.left], ['dual-rumble', 0]);
  near(sticks![0]!.weak, layered(0.5 * law(0.8), ROAD));
  const [off, offPlain] = drive([...pad, { id: 'b', effects: DUAL }], hold(braking(0.8), 10), { ...V4, triggerRumble: false, warnWithoutTriggers: false });
  for (const e of [...off!, ...offPlain!]) near(e.weak, ROAD);
  assert.match(session, /triggerRumble: padTuning\.triggerRumble && triggerPedals,\s*warnWithoutTriggers: padTuning\.triggerRumble,/);
});
check('with ABS on, or the warning at 0, the weak motor keeps its scrub', () => {
  const pad = [{ id: 'b', effects: DUAL }];
  const scrub = hapticMagnitudes(braking(0.95), 0).weak;
  for (const e of drive(pad, hold(braking(0.95, { liveTuner: { absLevel: 3, tcLevel: 3 } }), 10), ON)[0]!) near(e.weak, scrub);
  for (const e of drive(pad, hold(braking(0.95), 10), { ...ON, brakeWarnFrom: 0 })[0]!) near(e.weak, scrub);
});
check('its start goes out in the frame it comes, whenever the last update was; what follows keeps to the 60 ms', () => {
  for (const effects of [BOTH, DUAL]) {
    for (let wait = 1; wait <= 12; wait++) {
      const before = wait + 20;
      const frames = [...hold(braking(0.3), before), ...Array.from({ length: 30 }, (_, i) => braking(0.46 + 0.015 * i))];
      const [sent] = drive([{ id: 'a', effects }], frames, ON);
      const start = sent!.find((e) => (effects === BOTH ? e.left > 0 : e.weak > ROAD + 0.01))!;
      near(start.atS, (before + 1) / 60, 1e-9);
      const after = sent!.filter((e) => e.atS > start.atS);
      after.forEach((e, i) => assert.ok(e.atS - (i ? after[i - 1]!.atS : start.atS) > 0.0599, 'one start, then the gate'));
    }
  }
});
check('a warning held has no gaps in it, so it is not taken for a pulse', () => {
  for (const effects of [BOTH, DUAL]) {
    const [sent] = drive([{ id: 'a', effects }], hold(braking(0.7), 120), ON);
    assert.ok(sent!.length > 10);
    for (let i = 1; i < sent!.length; i++) assert.ok(sent![i]!.atS < sent![i - 1]!.atS + sent![i - 1]!.ms / 1000 - 0.005, `a gap at ${sent![i]!.atS}`);
  }
});
check('a lock-up reaches the trigger as 12 pulses a second', () => {
  const [sent] = drive([{ id: 'a', effects: BOTH }], hold(braking([1.3, 0.9, 0.6, 0.6]), 120), ON);
  const starts = sent!.filter((e, i) => e.left > 0 && (i === 0 || sent![i - 1]!.left === 0)).length;
  assert.ok(Math.abs(starts / 2 - 12) <= 0.5, `${starts} in 2 s`);
});

console.log('Chrome 148 to 159 on a Mac');
const MAC = (v: number) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v}.0.0.0 Safari/537.36`;
check('only those are taken to have the fault', () => {
  assert.deepEqual([147, 148, 153, 159, 160, 161, 200].map((v) => rumbleKeepsFirstStrength(MAC(v))), [false, true, true, true, false, false, false]);
  const others = [
    MAC(155).replace('Macintosh; Intel Mac OS X 10_15_7', 'Windows NT 10.0; Win64; x64'),
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:155.0) Gecko/20100101 Firefox/155.0',
    '',
    undefined,
  ];
  for (const ua of others) assert.equal(rumbleKeepsFirstStrength(ua), false, ua);
});
check('there each effect on V4 comes after a stop; anywhere else, and on the game\'s own physics, none does, and the strengths asked for are the same', () => {
  const frames = Array.from({ length: 90 }, (_, i) => braking(0.4 + 0.01 * i));
  const pads = [{ id: 'a', effects: BOTH }, { id: 'b', effects: DUAL }, { id: 'c', effects: BOTH, reset: false }];
  const strengths = (s: Sent[][]) => s.map((p) => p.map(({ resets: _, ...e }) => e));
  const faulty = drive(pads, frames, ON, MAC(159));
  const fixed = drive(pads, frames, ON, MAC(160));
  assert.deepEqual(faulty.map((p) => p.every((e) => e.resets === 1)), [true, true, false]);
  assert.ok([...fixed, faulty[2]!].flat().every((e) => e.resets === 0));
  assert.deepEqual(strengths(faulty), strengths(fixed));
  assert.ok(drive(pads, frames, { triggerRumble: true }, MAC(159)).flat().every((e) => e.resets === 0));
});

console.log('By the address');
check('neither asked for: the game\'s own; asked for, on any page (V4 is the physics on every one): what was asked', () => {
  for (const s of [null, undefined, '', '?sim=v4', '?sim=ts', '?sim=wasm-st&car=lc26']) assert.equal(v4BrakeTrial(s), V4_BRAKE_DEFAULTS);
  assert.deepEqual(['?v4brake=wide&v4warn=0.4', '?sim=ts&v4brake=even&v4warn=0'].map((s) => [v4BrakeTrial(s).name, v4BrakeTrial(s).warnFrom]), [['wide', 0.4], ['even', 0]]);
  assert.deepEqual([V4_BRAKE_DEFAULTS.curve, V4_BRAKE_DEFAULTS.warnFrom], [carBrakeCurve, 0.15]);
  assert.match(session, /const v4Brake = v4BrakeTrial\(v4Requested \? window\.location\.search : null\);/);
  assert.match(session, /const v4PadBrake = new CarBrakeCurve\(v4Brake\.curve\);/);
  assert.equal(session.match(/brakePeaks,\s*brakeWarnFrom: v4Brake\.warnFrom,/g)?.length, 2, 'the pad and the DualSense');
});
check('the curve and the warning are asked for apart; what makes no sense is the game\'s own', () => {
  const at = (s: string) => {
    const t = v4BrakeTrial(`?sim=v4&${s}`);
    return [t.name, t.warnFrom];
  };
  assert.deepEqual(at('v4brake=old'), ['old', 0.15]);
  assert.deepEqual(at('v4brake=even'), ['even', 0.15]);
  assert.deepEqual(at('v4brake=Wide&v4warn=0'), ['wide', 0]);
  assert.deepEqual(at('v4warn=0.25'), ['old', 0.25]);
  assert.deepEqual(at('v4warn=7'), ['old', 0.5]);
  for (const s of ['v4brake=steep', 'v4warn=', 'v4warn=much', 'v4warn=-1']) assert.deepEqual(at(s), ['old', 0.15], s);
  assert.equal(v4BrakeTrial('?sim=v4&v4brake=old').curve, carBrakeCurve);
});
const shapes = (['even', 'wide'] as const).map((name) => ({ name, curve: v4BrakeTrial(`?sim=v4&v4brake=${name}`).curve }));
check('even and wide: nothing gives nothing, a full pull the whole pedal, and they never go back, whatever the car and setup', () => {
  for (const { name, curve } of shapes) {
    for (const id of [...Object.keys(V4_BRAKE_WINDOWS), 'a-mod-of-its-own']) {
      for (const power of [-20, -10, 0]) {
        for (const bias of [undefined, 45, 52, 58, 64, 70, 88]) {
          const c = curve(id, brakeSetupOf(power, bias));
          assert.deepEqual([c(0), c(1)], [0, 1]);
          let last = 0;
          for (let i = 1; i <= 1020; i++) {
            const b = c(i / 1020);
            assert.ok(b > last && b <= 1, `${name} ${id} ${power} ${bias}: ${last} then ${b} at ${i}/1020`);
            last = b;
          }
        }
      }
    }
  }
});
check('even and wide on the LC26: past the knee, a tenth less brake is the same lift of the finger at any speed', () => {
  for (const { name, curve } of shapes) {
    const c = curve('lc26', DEFAULT_BRAKE_SETUP);
    const at = (pedal: number) => {
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 48; i++) {
        const m = (lo + hi) / 2;
        if (c(m) < pedal) lo = m;
        else hi = m;
      }
      return hi;
    };
    const knee = name === 'even' ? 0.42 : 0.3;
    near(c(knee), 0.93 * V4_BRAKE_WINDOWS.lc26!.from, 1e-9);
    near(c(knee / 2), c(knee) / 2, 1e-9);
    const lifts = [0.5, 0.6, 0.7, 0.8, 0.85].map((p) => at(p) - at(0.9 * p));
    for (const l of lifts) near(l, lifts[0]!, 1e-6);
  }
});

console.log("TinyPedal's lock trace");
check('on V4 it starts at the tyre\'s own peak; without V4\'s reading it is what it was', () => {
  const lock = (o: Record<string, unknown>) => tinyPedalWheelTelemetry(braking(1, o)).wheelLock;
  for (const slip of [0, 0.05, 0.08, 0.1, 0.3, 0.53, 1]) {
    for (const o of [{}, { brakeSlipOfPeak: NaN }]) near(lock({ wheelSlipRatios: [-slip, 0, 0, 0], ...o }), Math.max(0, Math.min(1, (slip - 0.08) / 0.45)), 1e-12);
  }
  // (ABS working: slip past 0.08 on a tyre that peaks at 0.12)
  assert.equal(lock({ wheelSlipRatios: [-0.115, -0.11, 0, 0], brakeSlipOfPeak: 0.96 }), 0);
  near(lock({ brakeSlipOfPeak: 3.5 }), 0.5);
  assert.equal(lock({ brakeSlipOfPeak: 11 }), 1);
  assert.equal(lock({ brakeSlipOfPeak: 11, brake: 0 }), 0);
});

console.log(`\n${passed} checks passed`);
