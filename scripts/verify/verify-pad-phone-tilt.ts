/**
 * Phone tilt steering a controller (#399): a phone clamped in a telescopic controller (Razer Kishi, Backbone, GameSir)
 * steers with its own tilt sensor while the controller's pedals and buttons drive.
 * - The device reader: with the option off (no phone tilt asked for) a controller's frame is exactly what it was, the
 *   stick steering through the assist; on, with a reading, the tilt steers straight to the rack (as touch tilt does)
 *   and the stick steers nothing; with no reading yet (no sensor, no motion access) the stick still steers. The
 *   pedals (triggers or the right stick) and the buttons are the controller's either way. A wheel is never asked.
 * - The steering assist takes the tilt as it comes, whatever the stick does.
 * - The tracker steers exactly as the touch controls' own tilt listener does on the same readings (a copy of its
 *   steps below), in both landscapes, with the saved or the taken straight ahead; a new drive takes straight ahead
 *   again; it keeps steering while the browser sends nothing (a still device).
 * - The source (phone-tilt.ts) with a stand-in window: listens only while wanted, lets go when not, and on iOS asks
 *   for motion access on the next tap.
 * - The setting: off by default, kept on a device's save.
 *
 *   npx tsx scripts/verify/verify-pad-phone-tilt.ts
 */
import assert from 'node:assert/strict';
import {
  DEFAULT_WHEEL_SETTINGS,
  DeviceInputReader,
  type DeviceInputSettings,
  type PadLike,
} from '../../src/lib/input/device-input';
import { DEFAULT_PAD_BUTTONS, PAD_BRAKE_BUTTON, PAD_PEDAL_SETS, PAD_THROTTLE_BUTTON, type PadPedalSources } from '../../src/lib/input/bindings';
import { DEFAULT_PAD_TUNING, DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';
import {
  TILT_DEAD_ZONE_DEFAULT_DEG,
  TILT_LINEARITY_DEFAULT,
  TILT_ZERO_SAMPLES,
  TiltTracker,
  tiltSteerValue,
  type TiltTrackerTuning,
} from '../../src/lib/input/tilt-steer';
import { SteeringAssist, type SteeringAssistCarState } from '../../src/lib/sim/steering-assist';

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(
      () => {
        passed++;
        console.log(`PASS  ${name}`);
      },
      (err: unknown) => {
        failures.push(name);
        console.log(`FAIL  ${name}\n      ${(err as Error).message}`);
      },
    );
}
const near = (a: number | null | undefined, b: number, tol = 1e-9, what = '') =>
  assert.ok(typeof a === 'number' && Math.abs(a - b) <= tol, `${what} ${a} vs ${b} (±${tol})`);

// ---- A controller as the Gamepad API gives it

const KISHI_ID = 'Razer Kishi V3 (STANDARD GAMEPAD Vendor: 1532 Product: 0727)';
function pad(o: { stickX?: number; leftY?: number; rightY?: number; rt?: number; lt?: number; pressed?: number[]; mapping?: string; id?: string } = {}): PadLike {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  buttons[PAD_THROTTLE_BUTTON] = { pressed: (o.rt ?? 0) > 0.1, value: o.rt ?? 0 };
  buttons[PAD_BRAKE_BUTTON] = { pressed: (o.lt ?? 0) > 0.1, value: o.lt ?? 0 };
  for (const b of o.pressed ?? []) buttons[b] = { pressed: true, value: 1 };
  return { id: o.id ?? KISHI_ID, index: 0, mapping: o.mapping ?? 'standard', axes: [o.stickX ?? 0, o.leftY ?? 0, 0, o.rightY ?? 0], buttons };
}
const settings: DeviceInputSettings = { wheel: DEFAULT_WHEEL_SETTINGS, padButtons: DEFAULT_PAD_BUTTONS };
const stickPedals: DeviceInputSettings = {
  ...settings,
  padTuning: { pedalSources: { ...PAD_PEDAL_SETS.stick, clutch: null }, stickPedalDeadzone: 0.1 },
};
/** Two frames from fresh readers, the second pressing the button: the first frame's presses and the second's */
function read(p: PadLike, s: DeviceInputSettings = settings, phoneTilt?: () => number | undefined) {
  return new DeviceInputReader().read([p], s, 1 / 60, undefined, undefined, phoneTilt);
}
const plain = (f: ReturnType<typeof read>) => ({ ...f, pressed: [...f.pressed], held: [...(f.held ?? [])] });

async function main() {
  console.log('Device reader');
  await check('off: a controller frame is unchanged, the stick steering through the assist', () => {
    const p = pad({ stickX: 0.4, rt: 0.7, lt: 0.2 });
    const before = read(p);
    const off = read(p, settings, undefined);
    assert.deepEqual(plain(off), plain(before));
    assert.equal(off.source, 'controller');
    near(off.padSteer, 0.4);
    assert.equal(off.analogSteer, undefined);
  });
  await check('on, with a reading: the tilt steers straight to the rack and the stick steers nothing', () => {
    const on = read(pad({ stickX: 0.4 }), settings, () => 0.3);
    assert.equal(on.source, 'controller');
    near(on.analogSteer, 0.3);
    assert.equal(on.padSteer, undefined, 'the stick is ignored');
    assert.equal(on.gyroSteer, undefined);
  });
  await check('on, with no reading yet (no sensor, no motion access): the stick still steers', () => {
    const p = pad({ stickX: -0.6, rt: 0.5 });
    assert.deepEqual(plain(read(p, settings, () => undefined)), plain(read(p)));
  });
  await check('on: the triggers are still the throttle and brake, the buttons still the controller’s', () => {
    const p = pad({ stickX: 0.4, rt: 0.8, lt: 0.35, pressed: [DEFAULT_PAD_BUTTONS.shiftUp!, DEFAULT_PAD_BUTTONS.pause!] });
    const off = read(p);
    const on = read(p, settings, () => -0.5);
    near(on.throttle, off.throttle);
    near(on.brake, off.brake);
    assert.ok(on.throttle > 0.7 && on.brake > 0.3, `${on.throttle} ${on.brake}`);
    assert.deepEqual([...on.pressed].sort(), [...off.pressed].sort());
    assert.ok(on.pressed.has('shiftUp') && on.pressed.has('pause'));
    assert.equal(on.boostHeld, off.boostHeld);
  });
  await check('on: pedals on the right stick are still read from it', () => {
    const p = pad({ stickX: 0.2, rightY: -0.9 });
    const off = read(p, stickPedals);
    const on = read(p, stickPedals, () => 0.1);
    near(on.throttle, off.throttle);
    assert.ok(on.throttle > 0.8, `${on.throttle}`);
    near(on.analogSteer, 0.1);
  });
  await check('on: split-stick pedals (throttle right stick, brake left stick) survive save/load and drive independently', () => {
    const split: PadPedalSources = {
      throttle: { kind: 'axis', axis: 3, sign: -1 },
      brake: { kind: 'axis', axis: 1, sign: 1 },
      clutch: null,
    };
    for (const steerStick of ['left', 'right'] as const) {
      const loaded = parsePlayerSettings(
        JSON.parse(
          JSON.stringify({
            ...DEFAULT_PLAYER_SETTINGS,
            padTuning: { ...DEFAULT_PAD_TUNING, phoneTilt: true, steerStick, pedalSources: split },
          }),
        ),
      );
      assert.deepEqual(loaded.padTuning.pedalSources, split, `round trip with steerStick=${steerStick}`);
      const frame = read(
        pad({ stickX: -0.5, leftY: 0.9, rightY: -0.8 }),
        { wheel: loaded.wheel, padButtons: loaded.padButtons, padTuning: loaded.padTuning },
        () => 0.35,
      );
      near(frame.analogSteer, 0.35);
      assert.equal(frame.padSteer, undefined);
      assert.ok(frame.throttle > 0.7 && frame.brake > 0.8, `throttle=${frame.throttle} brake=${frame.brake}`);
    }
  });
  await check('a wheel, or a device without the standard layout, is never asked for phone tilt', () => {
    let asked = 0;
    const ask = () => (asked++, 0.5);
    const legacy = read(pad({ stickX: 0.3, mapping: '', id: 'Generic USB Joystick' }), settings, ask);
    assert.equal(legacy.source, 'legacy');
    near(legacy.analogSteer, 0.3, 1e-9, 'the device’s own axis');
    const bound: DeviceInputSettings = {
      ...settings,
      wheel: { ...DEFAULT_WHEEL_SETTINGS, steer: { padId: 'Wheel', axis: 0, center: 0, left: -1, right: 1 } as never },
    };
    const wheel = new DeviceInputReader().read([pad({ id: 'Wheel', mapping: '' })], bound, 1 / 60, undefined, undefined, ask);
    assert.equal(wheel.source, 'wheel');
    assert.equal(asked, 0);
  });

  console.log('Steering assist');
  const car: SteeringAssistCarState = {
    vxMs: 40,
    vyMs: 0,
    yawRateRadS: 0,
    cgToFrontAxleM: 1.6,
    cgToRearAxleM: 1.8,
    wheelbaseM: 3.4,
    maxSteerAngleRad: 0.3,
    frontPeakSlipRad: 0.1,
    brake: 0,
    maxLateralAccel: 30,
  };
  await check('the tilt reaches the rack as it is, whatever the stick does; off, the stick goes through the assist', () => {
    const assist = new SteeringAssist();
    for (const stick of [0, 0.9, -0.9]) {
      const f = read(pad({ stickX: stick }), settings, () => 0.25);
      const out = assist.steer({ analogSteer: f.analogSteer, padSteer: f.padSteer, kbSteer: 0, steerLeft: 0, steerRight: 0, brake: 0 }, true, () => car, 1 / 60);
      near(out, 0.25, 1e-12, `stick ${stick}`);
    }
    const viaAssist = new SteeringAssist();
    const off = read(pad({ stickX: 0.9 }));
    const first = viaAssist.steer({ analogSteer: off.analogSteer, padSteer: off.padSteer, kbSteer: 0, steerLeft: 0, steerRight: 0, brake: 0 }, true, () => car, 1 / 60);
    assert.ok(first > 0 && first < 0.9, `the stick is ramped by the assist (${first})`);
  });

  console.log('Tracker');
  /** Beta and gamma of a landscape phone (screen turned `frame`) rolled `rollDeg` right side down, leaning back `lean` */
  const landscape = (frame: 90 | 270, rollDeg: number, leanDeg = 55): [number, number] =>
    frame === 90 ? [rollDeg, -leanDeg] : [-rollDeg, leanDeg];
  const tuning = (o: Partial<TiltTrackerTuning> = {}): TiltTrackerTuning => ({
    rangeDeg: 30,
    linearity: TILT_LINEARITY_DEFAULT,
    deadZoneDeg: TILT_DEAD_ZONE_DEFAULT_DEG,
    invert: false,
    savedZeroDeg: null,
    ...o,
  });
  await check('the way the phone is turned steers the same way in both landscapes', () => {
    for (const frame of [90, 270] as const) {
      const tracker = new TiltTracker();
      let now = 0;
      for (let i = 0; i < TILT_ZERO_SAMPLES; i++) tracker.reading(...landscape(frame, 0), frame, (now += 16));
      for (let i = 0; i < 30; i++) tracker.reading(...landscape(frame, 15), frame, (now += 16));
      const right = tracker.steer(tuning())!;
      assert.ok(right > 0.3, `right side down steers right at ${frame} (${right})`);
      for (let i = 0; i < 30; i++) tracker.reading(...landscape(frame, -15), frame, (now += 16));
      near(tracker.steer(tuning()), -right, 1e-6, `and left the same amount at ${frame}`);
    }
  });
  await check('straight ahead: the first readings’ average, the saved one when there is one', () => {
    const tracker = new TiltTracker();
    assert.equal(tracker.steer(tuning()), null, 'nothing before a reading');
    let now = 0;
    for (const roll of [6, 8, 7, 7]) tracker.reading(...landscape(90, roll), 90, (now += 16));
    near(tracker.steer(tuning()), 0, 1e-12, 'held as at the start: straight');
    for (let i = 0; i < 30; i++) tracker.reading(...landscape(90, 7 + 12), 90, (now += 16));
    near(tracker.steer(tuning()), tiltSteerValue(19, 30, { zeroDeg: 7, linearity: TILT_LINEARITY_DEFAULT }), 1e-3);
    near(tracker.steer(tuning({ savedZeroDeg: 0 })), tiltSteerValue(19, 30, { zeroDeg: 0, linearity: TILT_LINEARITY_DEFAULT }), 1e-3, 'saved');
  });
  await check('a new drive takes straight ahead again, from how the phone is held as it starts', () => {
    const tracker = new TiltTracker();
    let now = 0;
    for (let i = 0; i < 10; i++) tracker.reading(...landscape(90, 0), 90, (now += 16));
    for (let i = 0; i < 30; i++) tracker.reading(...landscape(90, 10), 90, (now += 16));
    assert.ok(tracker.steer(tuning())! > 0.1);
    tracker.restart();
    near(tracker.steer(tuning()), 0, 1e-12, 'straight at once, before another reading');
    for (const roll of [11, 10, 10, 11]) tracker.reading(...landscape(90, roll), 90, (now += 16));
    assert.ok(Math.abs(tracker.steer(tuning())!) < 0.01, `${tracker.steer(tuning())}`);
    assert.ok(tracker.steer(tuning({ savedZeroDeg: 0 }))! > 0.1, 'a saved straight ahead stays');
  });
  await check('a still phone (no readings for a while) keeps steering with its last tilt', () => {
    const tracker = new TiltTracker();
    let now = 0;
    for (let i = 0; i < 10; i++) tracker.reading(...landscape(270, 0), 270, (now += 16));
    for (let i = 0; i < 30; i++) tracker.reading(...landscape(270, -12), 270, (now += 16));
    const held = tracker.steer(tuning());
    assert.ok(held !== null && held < -0.1);
    assert.equal(tracker.steer(tuning()), held);
    assert.ok(tracker.heard());
    tracker.forget();
    assert.equal(tracker.steer(tuning()), null);
    assert.ok(!tracker.heard());
  });

  console.log('Source (a stand-in window)');
  await check('listens only while wanted, steers from the readings, and lets go when switched off', async () => {
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    let permissionAsked = 0;
    class FakeDeviceOrientationEvent {
      static requestPermission = async () => (permissionAsked++, 'granted' as const);
    }
    const g = globalThis as Record<string, unknown>;
    g.DeviceOrientationEvent = FakeDeviceOrientationEvent;
    g.window = {
      DeviceOrientationEvent: FakeDeviceOrientationEvent,
      screen: { orientation: { angle: 90 } },
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => listeners.get(type)?.delete(fn),
      matchMedia: () => ({ matches: true }),
    };
    // The readings come a frame apart, as a phone sends them (the source reads the time from performance.now)
    let clockMs = 0;
    const realNow = performance.now.bind(performance);
    Object.defineProperty(performance, 'now', { value: () => clockMs, configurable: true, writable: true });
    const fire = (type: string, ev: unknown = {}) => {
      clockMs += 16;
      [...(listeners.get(type) ?? [])].forEach((fn) => fn(ev));
    };
    const count = (type: string) => listeners.get(type)?.size ?? 0;
    const { phoneTilt } = await import('../../src/lib/input/phone-tilt');
    const t = tuning();
    assert.equal(phoneTilt.steer(t), null);
    phoneTilt.setWanted(false);
    assert.equal(count('deviceorientation'), 0, 'off: no listener');
    phoneTilt.setWanted(true);
    phoneTilt.setWanted(true);
    assert.equal(count('deviceorientation'), 1, 'on: one listener, however often it is asked');
    assert.equal(count('pointerup'), 1, 'iOS: waits for a tap to ask for motion access');
    assert.equal(phoneTilt.steer(t), null, 'no reading yet: the stick steers');
    fire('pointerup');
    await Promise.resolve();
    assert.equal(permissionAsked, 1, 'asked on the tap');
    assert.equal(count('pointerup'), 0);
    for (let i = 0; i < 6; i++) fire('deviceorientation', { alpha: 0, beta: 0, gamma: -50 });
    near(phoneTilt.steer(t), 0, 1e-12);
    for (let i = 0; i < 40; i++) fire('deviceorientation', { alpha: 0, beta: 20, gamma: -50 });
    assert.ok(phoneTilt.steer(t)! > 0.5, `tilted right: ${phoneTilt.steer(t)}`);
    phoneTilt.restart();
    near(phoneTilt.steer(t), 0, 1e-12, 'a new drive starts straight');
    phoneTilt.setWanted(false);
    assert.equal(count('deviceorientation'), 0, 'switched off: let go');
    assert.equal(phoneTilt.steer(t), null);
    phoneTilt.setWanted(true);
    assert.equal(phoneTilt.steer(t), null, 'on again: waits for a fresh reading');
    assert.equal(count('pointerup'), 0, 'asked once per page');
    phoneTilt.setWanted(false);
    Object.defineProperty(performance, 'now', { value: realNow, configurable: true, writable: true });
  });

  if (failures.length) {
    console.log(`\n${failures.length} phone tilt check(s) failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`\n${passed} phone tilt checks passed`);
}

void main();
