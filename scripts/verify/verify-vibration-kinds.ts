/**
 * Checks the kinds of vibration the player picks (src/lib/input/vibration-kinds.ts): all of them on for everyone, saved
 * settings from before included; one turned off takes its own cues from the pads' motors and triggers, the DualSense's
 * and nothing else; and the settings rows that turn them.
 *   npx tsx scripts/verify/verify-vibration-kinds.ts
 */
import assert from 'node:assert/strict';
import type { CarTelemetry } from '../../src/types/f1';
import { touchVibrate, touchVibrationKinds, vibrationKinds } from '../../src/components/settings/defs';
import type { SettingsEnv } from '../../src/components/settings/env';
import { ALL_VIBRATION_KINDS, PHONE_VIBRATION_KINDS, VIBRATION_KINDS, type VibrationKind, type VibrationKinds } from '../../src/lib/input/vibration-kinds';
import { DEFAULT_DUALSENSE_SETTINGS, DEFAULT_PLAYER_SETTINGS, parsePlayerSettings, type PlayerSettings } from '../../src/lib/settings/player-settings';
import { DualSenseFeedback, type DualSenseFrame } from '../../src/lib/sim/dualsense-feedback';
import { createRumbleCues, GamepadHaptics, hapticMagnitudes, triggerCues, triggerMagnitudes, V4_BRAKE_PEAKS } from '../../src/lib/sim/gamepad-haptics';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const four = <T>(v: T) => [v, v, v, v];
/** 150 km/h in a straight line on asphalt with the aids off, nothing happening */
const cruise = (o: Record<string, unknown> = {}) =>
  ({
    speedKmh: 150,
    throttle: 0.5,
    brake: 0,
    gear: 4,
    rpm: 8000,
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
    ffbTorqueNorm: 0,
    liveTuner: { absLevel: 0, tcLevel: 0 },
    ...o,
  }) as unknown as CarTelemetry;
const only = (kind: VibrationKind): VibrationKinds => ({ brakes: false, traction: false, slides: false, ground: false, hits: false, [kind]: true });
const without = (kind: VibrationKind): VibrationKinds => ({ ...ALL_VIBRATION_KINDS, [kind]: false });
const NONE: VibrationKinds = { brakes: false, traction: false, slides: false, ground: false, hits: false };

/** Moments of each kind, with nothing of the others in them but the road's texture */
const MOMENTS: Record<VibrationKind, CarTelemetry[]> = {
  brakes: [
    cruise({ throttle: 0, brake: 0.8, wheelSlipRatios: [-0.45, -0.45, 0, 0] }),
    cruise({ throttle: 0, brake: 0.8, f12026: { absActive: true } }),
  ],
  traction: [cruise({ throttle: 1, wheelSlipRatios: [0, 0, 0.5, 0.5] }), cruise({ throttle: 1, f12026: { tcActive: true } })],
  slides: [cruise({ tireSlipRatio: [1.4, 1.4, 0.8, 0.8] }), cruise({ tireSlipRatio: [0.7, 0.7, 1.4, 1.4] }), cruise({ ffbTorqueNorm: 0.9 })],
  ground: [
    cruise({ onKerbLeft: true, wheelSurfaces: ['kerb', 'asphalt', 'kerb', 'asphalt'] }),
    cruise({ wheelSurfaces: four('grass') }),
    cruise({ suspensionVelocityMs: four(0.8) }),
  ],
  hits: [cruise({ lateralG: 20 })],
};
/** Everything a pad gets of a moment: both motors, both triggers */
const felt = (t: CarTelemetry, kinds?: VibrationKinds) => {
  const body = hapticMagnitudes(t, 0, undefined, undefined, kinds);
  const triggers = triggerMagnitudes(t, 0, { kinds });
  return [body.weak, body.strong, triggers.left, triggers.right];
};
const quiet = felt(cruise(), without('ground'));

console.log('The mix');
check('with no choice made, all kinds are on', () => {
  for (const t of Object.values(MOMENTS).flat()) assert.deepEqual(felt(t, ALL_VIBRATION_KINDS), felt(t));
  assert.deepEqual(quiet, [0, 0, 0, 0]);
});
check('each kind alone has its own moments, as strong as in the full mix, and is silent in the others’', () => {
  for (const kind of VIBRATION_KINDS) {
    for (const [of, moments] of Object.entries(MOMENTS)) {
      for (const t of moments) {
        const now = felt(t, only(kind));
        if (of !== kind) {
          // (the road's texture is there at any speed: the ground's)
          assert.deepEqual(now, felt(cruise(), only(kind)), `${kind} alone, ${of} moment`);
        } else {
          assert.ok(Math.max(...now) > 0.1, `${kind} is felt`);
          const all = felt(t, without('ground'));
          if (kind !== 'ground') assert.deepEqual(now, all, `${kind} is as strong as with the rest`);
          assert.deepEqual(felt(t, without(kind)), felt(cruise(), without(kind)), `${kind} off`);
        }
      }
    }
  }
});
check('fast corners: with only the brakes and traction on, a sliding car is silent, a lock-up in it is not', () => {
  const kinds = { ...NONE, brakes: true, traction: true };
  const corner = { lateralG: 3.5, tireSlipRatio: [1.3, 1.3, 1.3, 1.3], ffbTorqueNorm: 0.8, suspensionVelocityMs: four(0.4) };
  assert.ok(Math.max(...felt(cruise(corner))) > 0.3);
  assert.deepEqual(felt(cruise(corner), kinds), [0, 0, 0, 0]);
  assert.ok(felt(cruise({ ...corner, throttle: 0, brake: 0.6, wheelSlipRatios: [-0.4, 0, 0, 0] }), kinds)[1]! > 0.5);
});
check('on V4 the warning before a lock-up goes with the brakes, from the trigger and from the weak motor alike', () => {
  const near = cruise({ throttle: 0, brake: 0.7, wheelSlipRatios: four(-0.08), tireSlipRatio: four(0.8) });
  const v4 = { brakePeaks: V4_BRAKE_PEAKS };
  assert.ok(triggerCues(near, v4).brakeLimit > 0.3);
  assert.equal(triggerCues(near, { ...v4, kinds: without('brakes') }).brakeLimit, 0);
  assert.equal(triggerCues(near, { ...v4, kinds: only('brakes') }).brakeLimit, triggerCues(near, v4).brakeLimit);
  const weak = (kinds: VibrationKinds) => {
    let last = 0;
    const pad = { id: 'pad', vibrationActuator: { effects: ['dual-rumble'], playEffect: (_: string, p: { weakMagnitude: number }) => void (last = p.weakMagnitude) } };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => [pad] } });
    const h = new GamepadHaptics();
    for (let i = 0; i < 10; i++) h.update(near, 1 / 60, true, { ...v4, triggerRumble: true, warnWithoutTriggers: true, kinds });
    return last;
  };
  assert.ok(weak(only('brakes')) > 0.15);
  assert.equal(weak(NONE), 0);
});
check('the separate cues (for a DualSense) go with their kind too', () => {
  for (const kind of VIBRATION_KINDS) {
    for (const t of MOMENTS[kind]) {
      const cues = createRumbleCues();
      hapticMagnitudes(t, 0, undefined, cues, NONE);
      assert.deepEqual(cues, createRumbleCues(), `${kind}, all off`);
    }
  }
});

/** What pads get of a second of a moment, by whether each has trigger motors */
function padCalls(t: CarTelemetry, options: Parameters<GamepadHaptics['update']>[3]) {
  const calls: { weak: number; left: number; right: number }[][] = [[], []];
  const pads = [['dual-rumble', 'trigger-rumble'], ['dual-rumble']].map((effects, i) => ({
    id: `pad ${i}`,
    vibrationActuator: {
      effects,
      playEffect: (_: string, p: Record<string, number>) => void calls[i]!.push({ weak: p.weakMagnitude!, left: p.leftTrigger ?? 0, right: p.rightTrigger ?? 0 }),
    },
  }));
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { getGamepads: () => pads } });
  const h = new GamepadHaptics();
  for (let i = 0; i < 120; i++) h.update(t, 1 / 120, true, { triggerRumble: true, ...options });
  return calls;
}
/** On and off again: how many times the weak motor goes from under 0.1 to over 0.3 */
const pulses = (calls: { weak: number }[]) => calls.filter((c, i) => c.weak > 0.3 && (calls[i - 1]?.weak ?? 0) < 0.1).length;
check('ABS and TC in the grips: off unless asked for, then pulses where the triggers have no motors, of the kinds that are on', () => {
  const abs = MOMENTS.brakes[1]!;
  const tc = MOMENTS.traction[1]!;
  for (const t of [abs, tc]) {
    const [triggers, plain] = padCalls(t, {});
    assert.ok(triggers!.some((c) => c.left > 0.3 || c.right > 0.2), 'the triggers have it');
    assert.equal(pulses(plain!), 0, 'nothing in the grips, as before');
    const [triggersOn, plainOn] = padCalls(t, { aidsInGrips: true });
    assert.deepEqual(triggersOn, triggers, 'a pad with trigger motors is as it was');
    const n = pulses(plainOn!);
    assert.ok(n >= 11 && n <= 16, `${n} pulses in a second`);
    assert.equal(pulses(padCalls(t, { aidsInGrips: true, kinds: without(t === abs ? 'brakes' : 'traction') })[1]!), 0);
    assert.equal(pulses(padCalls(t, { aidsInGrips: true, triggerRumble: false })[0]!), n, 'the trigger rumble turned off');
  }
});

console.log('The DualSense');
/** Half a second of a moment after half a second's cruise; every frame of it */
function dualSense(t: CarTelemetry, kinds: VibrationKinds | undefined, hdHaptics: boolean, settings: Partial<typeof DEFAULT_DUALSENSE_SETTINGS> = {}): DualSenseFrame[] {
  const f = new DualSenseFeedback();
  const input = { dtS: 1 / 60, driving: true, rumbleOn: true, settings: { ...DEFAULT_DUALSENSE_SETTINGS, engineHaptics: 0, ...settings }, triggerSlipAlwaysOn: false, driverColor: '#ff0000', hdHaptics, kinds };
  for (let i = 0; i < 30; i++) f.frame({ ...input, telemetry: cruise() });
  return Array.from({ length: 30 }, () => f.frame({ ...input, telemetry: t }));
}
/** The motors and the triggers' vibration (their resistance is no cue) */
const played = (frames: DualSenseFrame[]) =>
  frames.map(({ output: o, haptics: { kerbHz: _k, gain: _g, engineHz: _e, ...h }, kerbEdgeL, kerbEdgeR, shift }) => ({
    rumble: o.rumble,
    triggers: [o.leftTrigger, o.rightTrigger].map((e) => (e?.mode === 'vibration' ? e : null)),
    haptics: h,
    edges: [kerbEdgeL, kerbEdgeR],
    shift,
  }));
check('a kind that is off is gone from the grips, the HD haptics and the triggers; the others stay as they were', () => {
  for (const hd of [false, true]) {
    for (const kind of VIBRATION_KINDS) {
      for (const t of MOMENTS[kind]) {
        const off = played(dualSense(t, without(kind), hd));
        assert.deepEqual(off, played(dualSense(cruise(), without(kind), hd)), `${kind} off, HD ${hd}`);
        // (the HD haptics have no cue for the load in the steering)
        if (!(hd && t.ffbTorqueNorm)) assert.notDeepEqual(played(dualSense(t, undefined, hd)), played(dualSense(cruise(), undefined, hd)), `${kind} on, HD ${hd}`);
        assert.deepEqual(played(dualSense(t, ALL_VIBRATION_KINDS, hd)), played(dualSense(t, undefined, hd)));
      }
    }
  }
});
check('the triggers keep their resistance with every kind off', () => {
  const braking = dualSense(MOMENTS.brakes[0]!, NONE, false).at(-1)!;
  assert.equal(braking.output.leftTrigger?.mode, 'zones');
  assert.equal(braking.output.rightTrigger?.mode, 'zones');
});
check('ABS and TC pulse in its grips only when asked, and only while its triggers have no effects', () => {
  const run = (t: CarTelemetry, hd: boolean, adaptiveTriggers: boolean, aidsInGrips: boolean) => {
    const f = new DualSenseFeedback();
    return Array.from({ length: 60 }, () => {
      const { output, haptics: h } = f.frame({
        telemetry: t, dtS: 1 / 60, driving: true, rumbleOn: true, settings: { ...DEFAULT_DUALSENSE_SETTINGS, adaptiveTriggers },
        triggerSlipAlwaysOn: false, driverColor: '#ff0000', hdHaptics: hd, aidsInGrips,
      });
      return hd ? Math.max(h.lockL, h.spinL) : output.rumble!.high;
    });
  };
  for (const t of [MOMENTS.brakes[1]!, MOMENTS.traction[1]!]) {
    for (const hd of [false, true]) {
      assert.ok(Math.max(...run(t, hd, false, true)) > 0.4 && Math.min(...run(t, hd, false, true)) < 0.1);
      assert.ok(Math.max(...run(t, hd, true, true), ...run(t, hd, false, false)) < 0.1);
    }
  }
});
check('gear changes and the limiters have their own switch', () => {
  const buzz = (t: CarTelemetry, gearEffects: boolean, hd = false) =>
    dualSense(t, undefined, hd, { gearEffects }).some((f) => f.shift || f.output.rightTrigger?.mode === 'vibration');
  const shift = cruise({ gear: 5 });
  const revs = cruise({ rpm: 30000, throttle: 1 });
  const pit = cruise({ speedKmh: 60, throttle: 1, pit: { limiterOn: true } });
  for (const t of [shift, revs, pit]) assert.deepEqual([buzz(t, true), buzz(t, false)], [true, false]);
  assert.deepEqual([buzz(shift, true, true), buzz(shift, false, true)], [true, false]);
});

console.log('Settings');
const saved = (v: unknown) => parsePlayerSettings(JSON.parse(JSON.stringify(v)));
check('a save from before has every kind on for a controller, and ABS and lock-ups on a phone', () => {
  for (const s of [DEFAULT_PLAYER_SETTINGS, saved({}), saved({ padTuning: { triggerRumble: false }, touch: { mode: 'on' }, dualSense: { revLeds: false } })]) {
    assert.deepEqual(s.padTuning.vibration, { brakes: true, traction: true, slides: true, ground: true, hits: true });
    assert.deepEqual([s.touch.vibrate, s.touch.vibration], [true, { brakes: true, traction: false, slides: false, ground: false, hits: false }]);
    assert.deepEqual([s.dualSense.gearEffects, s.padTuning.aidsInGrips], [true, false]);
  }
});
check('a choice is kept through a save and a reload; a broken one falls back kind by kind', () => {
  const s: PlayerSettings = {
    ...DEFAULT_PLAYER_SETTINGS,
    padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, vibration: only('brakes') },
    dualSense: { ...DEFAULT_PLAYER_SETTINGS.dualSense, gearEffects: false },
    touch: { ...DEFAULT_PLAYER_SETTINGS.touch, vibrate: false, vibration: ALL_VIBRATION_KINDS },
  };
  const back = saved(s);
  assert.deepEqual([back.padTuning.vibration, back.dualSense.gearEffects], [only('brakes'), false]);
  assert.deepEqual([back.touch.vibrate, back.touch.vibration], [false, ALL_VIBRATION_KINDS]);
  const broken = saved({ padTuning: { vibration: { slides: false, hits: 'no', other: false } }, touch: { vibration: 7, vibrate: 'yes' } });
  assert.deepEqual(broken.padTuning.vibration, without('slides'));
  assert.deepEqual([broken.touch.vibrate, broken.touch.vibration], [true, PHONE_VIBRATION_KINDS]);
});

/** A settings screen on this hardware: a finger for a touch screen, and the browser's `navigator.vibrate` */
function screen(touchScreen: boolean, vibrates: boolean, rumble = true) {
  const buzzes: unknown[] = [];
  const navigator = { getGamepads: () => [], ...(vibrates ? { vibrate: (p: unknown) => (buzzes.push(p), true) } : {}) };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigator });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { matchMedia: () => ({ matches: touchScreen }) } });
  const env = {
    settings: DEFAULT_PLAYER_SETTINGS,
    rumble,
    update: (f: (s: PlayerSettings) => PlayerSettings) => void (env.settings = f(env.settings)),
  };
  return { env: env as unknown as SettingsEnv, buzzes, now: () => env.settings };
}
check('the controller’s rows: one a kind, each turning only its own; off with the vibration', () => {
  const { env, now } = screen(false, false);
  assert.equal(vibrationKinds.length, VIBRATION_KINDS.length);
  vibrationKinds.forEach((row, i) => {
    assert.equal(row.off!(env), null);
    assert.equal(row.read(env), true);
    (row as { write(e: SettingsEnv, v: boolean): void }).write(env, false);
    assert.deepEqual(now().padTuning.vibration, Object.fromEntries(VIBRATION_KINDS.map((k, n) => [k, n > i])));
  });
  assert.deepEqual(now().touch, DEFAULT_PLAYER_SETTINGS.touch);
  for (const row of vibrationKinds) assert.equal(typeof row.off!(screen(false, false, false).env), 'string');
});
check('the phone’s rows: on an Android phone they turn it, felt as they go on; an iPhone’s says it can’t and stays off', () => {
  const android = screen(true, true);
  assert.deepEqual([touchVibrate.off!(android.env), touchVibrate.read(android.env)], [null, true]);
  assert.deepEqual(touchVibrationKinds.map((r) => [r.hidden!(android.env), r.read(android.env)]), VIBRATION_KINDS.map((k) => [false, k === 'brakes']));
  touchVibrate.write(android.env, false);
  assert.equal(android.now().touch.vibrate, false);
  assert.equal(android.buzzes.length, 0, 'nothing as it goes off');
  assert.ok(touchVibrationKinds.every((r) => r.hidden!(android.env)));
  touchVibrate.write(android.env, true);
  assert.equal(android.buzzes.length, 1);

  const iphone = screen(true, false);
  assert.equal(typeof touchVibrate.off!(iphone.env), 'string');
  assert.deepEqual([touchVibrate.read(iphone.env), touchVibrate.initial(iphone.env)], [false, false]);
  assert.ok(touchVibrationKinds.every((r) => r.hidden!(iphone.env)));
  // A computer's Chrome has the function and no motor
  const desktop = screen(false, true);
  assert.equal(typeof touchVibrate.off!(desktop.env), 'string');
  assert.ok(touchVibrationKinds.every((r) => r.hidden!(desktop.env)));
});

console.log(`\n${passed} checks passed`);
