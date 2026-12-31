/**
 * A pedal on a whole controller stick (#541, #545, #463): the throttle or the brake is how far the stick is pushed, in
 * any direction.
 * - The value: every direction, a pad whose diagonals stop at 0.7 / 0.7 and one that reaches 1 / 1, the round dead
 *   zone. A pedal on half an axis reads exactly as it did.
 * - The capture: a push binds its direction when let go (or held), a swirl binds the whole stick.
 * - One stick holds one whole-stick pedal and nothing else, and never one while it steers.
 * - Saves from before load unchanged; the words for the new source.
 * - The controller screen: the "Any direction" switch is there for a pedal on a stick, and only then.
 *
 *   npx tsx scripts/verify/verify-stick-any-direction.ts
 */
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ControllerButtonsCard } from '../../src/components/menu/steps/ControllerStep';
import { SettingsEnvProvider, type SettingsEnv } from '../../src/components/settings/env';
import { I18nProvider } from '../../src/i18n/I18nProvider';
import {
  anyDirectionSource,
  DEFAULT_PAD_BUTTONS,
  DEFAULT_PAD_PEDAL_SOURCES,
  matchPedalSet,
  PAD_PEDAL_SETS,
  pedalsMovedForStick,
  pedalsOffSteerStick,
  pedalsOnTriggers,
  pedalSourceText,
  pedalStickClicks,
  pressPedalText,
  rebindPadButton,
  rebindPadPedal,
  samePedalSource,
  syncPedalsForSteerStick,
  withPedalSet,
  type PadPedal,
  type PadPedalSource,
  type PadPedalSources,
} from '../../src/lib/input/bindings';
import {
  PAD_PUSH_HOLD_MS,
  padPedals,
  PadPedalCapture,
  padPedalValue,
  snapshotButtons,
  STICK_PEDAL_OUTER,
  type PadLike,
} from '../../src/lib/input/device-input';
import { rightStickBusy } from '../../src/lib/input/free-look';
import { shapeStick } from '../../src/lib/input/stick-shape';
import { DEFAULT_PAD_TUNING, DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${(err as Error).message}`);
  }
}
const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} ≉ ${b}`);

const RIGHT: PadPedalSource = { kind: 'stick', stick: 'right' };
const LEFT: PadPedalSource = { kind: 'stick', stick: 'left' };
const RT: PadPedalSource = { kind: 'button', button: 7 };
const LT: PadPedalSource = { kind: 'button', button: 6 };
const half = (axis: number, sign: -1 | 1): PadPedalSource => ({ kind: 'axis', axis, sign });
const RIGHT_UP = half(3, -1);
const RIGHT_DOWN = half(3, 1);
const LEFT_DOWN = half(1, 1);
const sources = (throttle: PadPedalSource, brake: PadPedalSource, clutch: PadPedalSource | null = null): PadPedalSources => ({ throttle, brake, clutch });

function pad(axes: number[] = [0, 0, 0, 0], pressed: number[] = []): PadLike {
  const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 }));
  return { id: 'Pad (STANDARD GAMEPAD)', mapping: 'standard', axes, buttons } as unknown as PadLike;
}

// ---- The value

check('a whole stick reads how far it is pushed, the same in all eight directions', () => {
  for (const [stick, x] of [['left', 0], ['right', 2]] as const) {
    for (const push of [0.3, 0.5, 0.8]) {
      for (let k = 0; k < 8; k++) {
        const a = (k * Math.PI) / 4;
        const axes = [0, 0, 0, 0];
        axes[x] = push * Math.cos(a);
        axes[x + 1] = push * Math.sin(a);
        near(padPedalValue(pad(axes), { kind: 'stick', stick }, 0.1), shapeStick(push, 0.1, STICK_PEDAL_OUTER, 1), `${stick} ${k * 45}° at ${push}`);
      }
    }
  }
});

check('full pedal at every end stop: a round gate (0.7 / 0.7) and a square one (1 / 1)', () => {
  for (const d of [0.7, 0.71, 1]) {
    for (const [x, y] of [[d, d], [-d, d], [d, -d], [-d, -d]]) near(padPedalValue(pad([0, 0, x, y]), RIGHT, 0.1), 1, `${x} / ${y}`);
  }
  for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) near(padPedalValue(pad([0, 0, x, y]), RIGHT, 0.1), 1, `${x} / ${y}`);
  near(padPedalValue(pad([1, 0, 0, 0]), RIGHT, 0.1), 0, 'the other stick is nothing to it');
});

check('the dead zone is round', () => {
  near(padPedalValue(pad([0, 0, 0.07, 0.07]), RIGHT, 0.1), 0, 'inside the circle');
  assert.ok(padPedalValue(pad([0, 0, 0.09, 0.09]), RIGHT, 0.1) > 0, 'each axis under the dead zone, the push over it');
  near(padPedalValue(pad([0, 0, NaN, 0]), RIGHT, 0.1), 0, 'a broken reading');
  near(padPedalValue(pad([]), RIGHT, 0.1), 0, 'a pad with no axes');
});

check('a pedal on half an axis, or on a button, reads exactly as before', () => {
  // (the reading as it was before whole sticks)
  const old = (v: number, sign: number, dz: number) => Math.max(0, sign * shapeStick(v, dz, STICK_PEDAL_OUTER, 1));
  for (let axis = 0; axis < 4; axis++) {
    for (const sign of [-1, 1] as const) {
      for (const dz of [0, 0.1, 0.3]) {
        for (let v = -1; v <= 1; v += 0.05) {
          const axes = [0.6, -0.6, 0.6, -0.6];
          axes[axis] = v;
          assert.equal(padPedalValue(pad(axes), half(axis, sign), dz), old(v, sign, dz));
        }
      }
    }
  }
  assert.equal(padPedalValue(pad([0, 0, 0, 0], [7]), RT, 0.1), 1);
});

// ---- The capture

const AT_REST = [0, 0, 0, 0];
/** Run a capture over frames 16 ms apart; returns what it bound first and on which frame */
function capture(frames: PadLike[], start: PadLike = pad()): { source: PadPedalSource | null; frame: number } {
  const c = new PadPedalCapture();
  const baseline = snapshotButtons([start]);
  let prev = baseline;
  for (let i = 0; i < frames.length; i++) {
    const source = c.step(baseline, prev, [frames[i]], i * 16);
    prev = snapshotButtons([frames[i]]);
    if (source) return { source, frame: i };
  }
  return { source: null, frame: -1 };
}
/** One stick at these angles (degrees; 0 right, 90 down, as the axes go), pushed `push` far */
const stickFrames = (stick: 'left' | 'right', degrees: number[], push = 0.95): PadLike[] =>
  degrees.map((d) => {
    const axes = [...AT_REST];
    const x = stick === 'left' ? 0 : 2;
    axes[x] = push * Math.cos((d * Math.PI) / 180);
    axes[x + 1] = push * Math.sin((d * Math.PI) / 180);
    return pad(axes);
  });
const sweep = (from: number, to: number, step = 20): number[] =>
  Array.from({ length: Math.floor(Math.abs(to - from) / step) + 1 }, (_, i) => from + Math.sign(to - from) * step * i);
const UP = 270;

check('a push binds its direction when the stick is let go', () => {
  const pushed = stickFrames('right', [UP, UP, UP]);
  assert.equal(capture(pushed).source, null, 'not while it is still out');
  const got = capture([...pushed, pad()]);
  assert.deepEqual(got.source, RIGHT_UP);
  assert.equal(got.frame, 3, 'on the frame it came back');
  assert.deepEqual(capture([...stickFrames('left', [90]), pad()]).source, LEFT_DOWN, 'a one-frame tap');
  assert.deepEqual(capture([...stickFrames('left', [180]), pad()]).source, half(0, -1));
});

check('a push that wanders, or is corrected, is still a push', () => {
  const wobble = [UP, UP - 25, UP + 25, UP - 20, UP + 20, UP];
  assert.deepEqual(capture([...stickFrames('right', wobble), pad()]).source, RIGHT_UP, 'wobble');
  assert.deepEqual(capture([...stickFrames('right', sweep(UP - 50, UP + 50, 10)), pad()]).source?.kind, 'axis', 'rolled 100°');
  assert.equal(capture([...stickFrames('right', sweep(0, 180)), pad()]).source?.kind, 'axis', 'half a circle is not a swirl');
  const backAndForth = [...sweep(0, 120), ...sweep(120, 0), ...sweep(0, 120), ...sweep(120, 0)];
  assert.equal(capture([...stickFrames('right', backAndForth), pad()]).source?.kind, 'axis', 'turns both ways cancel');
  assert.deepEqual(capture([...stickFrames('right', [UP, UP]), pad(), ...stickFrames('right', [90])]).source, RIGHT_UP, 'up, then down');
  assert.equal(capture([...stickFrames('right', [UP, 90, UP, 90, UP]), pad()]).source?.kind, 'axis', 'flicked through the middle');
});

check('a swirl binds the whole stick, either way round, on either stick', () => {
  for (const stick of ['left', 'right'] as const) {
    for (const to of [360, -360]) {
      const got = capture(stickFrames(stick, sweep(0, to)));
      assert.deepEqual(got.source, { kind: 'stick', stick }, `${stick} ${to}`);
      assert.ok(got.frame <= 12, `before the circle is done (frame ${got.frame})`);
    }
  }
  assert.deepEqual(capture(stickFrames('right', sweep(45, 405), 0.7)).source, RIGHT, 'a sloppy circle at 0.7');
  // A circle whose radius dips between the capture and release thresholds
  const dips = sweep(0, 360).map((d, i) => stickFrames('right', [d], i % 3 === 1 ? 0.45 : 0.9)[0]);
  assert.deepEqual(capture(dips).source, RIGHT, 'dipping');
});

check('a push held still binds without being let go; a slow swirl is still a swirl', () => {
  const held = stickFrames('right', Array(80).fill(UP));
  const got = capture(held);
  assert.deepEqual(got.source, RIGHT_UP);
  assert.ok(got.frame * 16 >= PAD_PUSH_HOLD_MS && got.frame * 16 < PAD_PUSH_HOLD_MS + 100, `after ${got.frame * 16} ms`);
  // 2 s a turn
  assert.deepEqual(capture(stickFrames('right', sweep(0, 360, 2.88))).source, RIGHT);
});

check('buttons bind at once; a stick held from before, or barely touched, binds nothing', () => {
  assert.deepEqual(capture([pad(AT_REST, [7])]).source, RT);
  const held = [0, 0.9, 0, 0];
  assert.equal(capture([pad(held), pad(held), pad()], pad(held)).source, null);
  assert.equal(capture([pad([0.2, -0.3, 0.1, 0.2]), pad()]).source, null);
});

check('a stick click while the stick is swirled is not a button for the pedal', () => {
  const frames = stickFrames('right', sweep(0, 360));
  frames[3] = pad([...frames[3].axes], [11]);
  assert.deepEqual(capture(frames).source, RIGHT);
});

check('after a source was reported the same stick waits to be let go (a refused one)', () => {
  const c = new PadPedalCapture();
  const baseline = snapshotButtons([pad()]);
  let prev = baseline;
  const got: PadPedalSource[] = [];
  const frames = [...stickFrames('right', sweep(0, 900)), pad(), ...stickFrames('right', [UP]), pad()];
  frames.forEach((f, i) => {
    const s = c.step(baseline, prev, [f], i * 16);
    prev = snapshotButtons([f]);
    if (s) got.push(s);
  });
  assert.deepEqual(got, [RIGHT, RIGHT_UP]);
});

check('a controller pulled out mid-push binds nothing', () => {
  const c = new PadPedalCapture();
  const baseline = snapshotButtons([pad()]);
  assert.equal(c.step(baseline, baseline, stickFrames('right', [UP]), 0), null);
  assert.equal(c.step(baseline, baseline, [], 16), null);
  assert.equal(c.step(baseline, baseline, [pad()], 32), null);
});

// ---- One stick, one whole-stick pedal

const bind = (from: PadPedalSources, pedal: PadPedal, source: PadPedalSource, steer: 'left' | 'right' | null = 'left') => {
  const r = rebindPadPedal(from, DEFAULT_PAD_BUTTONS, pedal, source, steer);
  assert.equal(r.kind, 'bound');
  if (r.kind !== 'bound') throw new Error('refused');
  return { ...r, moved: pedalsMovedForStick(from, r.pedalSources, pedal) };
};

check('the brake on a free stick leaves the throttle where it is', () => {
  const r = bind(DEFAULT_PAD_PEDAL_SOURCES, 'brake', RIGHT);
  assert.deepEqual(r.pedalSources, sources(RT, RIGHT));
  assert.deepEqual(r.moved, []);
});

check('a whole stick takes the other pedal off it: back to its trigger, and the screen says so', () => {
  const stickSet = withPedalSet(DEFAULT_PAD_PEDAL_SOURCES, 'stick');
  const shifts = rebindPadButton(DEFAULT_PAD_BUTTONS, 'shiftUp', 7);
  const r = rebindPadPedal(stickSet, shifts, 'brake', RIGHT, 'left');
  assert.equal(r.kind, 'bound');
  if (r.kind !== 'bound') return;
  assert.deepEqual(r.pedalSources, sources(RT, RIGHT));
  assert.equal(r.padButtons.shiftUp, null, 'RT is the throttle again: Gear up lets go of it');
  assert.deepEqual(pedalsMovedForStick(stickSet, r.pedalSources, 'brake'), ['throttle']);
  assert.deepEqual(bind(stickSet, 'throttle', RIGHT).pedalSources, sources(RIGHT, LT));
});

check('a half of a stick another pedal has whole: the other one takes what this one had', () => {
  const r = bind(sources(RT, RIGHT), 'throttle', RIGHT_UP);
  assert.deepEqual(r.pedalSources, sources(RIGHT_UP, RT));
  assert.deepEqual(r.moved, ['brake']);
  // The brake had a whole stick's worth of nowhere to go but its trigger
  assert.deepEqual(bind(sources(RIGHT_UP, RIGHT_DOWN), 'throttle', RIGHT).pedalSources, sources(RIGHT, LT));
});

check('the same source swaps, as before, with nothing to say', () => {
  const r = bind(sources(RT, RIGHT), 'throttle', RIGHT);
  assert.deepEqual(r.pedalSources, sources(RIGHT, RT));
  assert.deepEqual(r.moved, []);
  const two = bind(sources(LEFT, RIGHT), 'throttle', RIGHT, null);
  assert.deepEqual(two.pedalSources, sources(RIGHT, LEFT));
});

check('the clutch is refused a stick the throttle or brake is on, and loses one they take', () => {
  assert.deepEqual(rebindPadPedal(sources(RT, RIGHT), DEFAULT_PAD_BUTTONS, 'clutch', RIGHT_UP, 'left'), { kind: 'pedal', pedal: 'brake' });
  assert.deepEqual(rebindPadPedal(sources(RIGHT_UP, LT), DEFAULT_PAD_BUTTONS, 'clutch', RIGHT, 'left'), { kind: 'pedal', pedal: 'throttle' });
  const r = bind(sources(RT, LT, RIGHT), 'throttle', RIGHT_UP);
  assert.deepEqual(r.pedalSources, sources(RIGHT_UP, LT));
  assert.deepEqual(r.moved, ['clutch']);
  // The throttle goes back to the trigger the clutch had taken: the clutch comes off
  const onRt = bind(sources(RIGHT_UP, RIGHT_DOWN, RT), 'brake', RIGHT);
  assert.deepEqual(onRt.pedalSources, sources(RT, RIGHT));
  assert.deepEqual(onRt.moved, ['throttle', 'clutch']);
});

check('a ready-made set takes a clutch off a whole stick it uses', () => {
  assert.equal(withPedalSet(sources(RT, LT, RIGHT), 'stick').clutch, null);
  assert.deepEqual(withPedalSet(sources(RT, LT, RIGHT), 'triggers').clutch, RIGHT);
});

check('the screen\'s "Any direction" switch: the whole stick, and back to one way', () => {
  assert.deepEqual(anyDirectionSource('brake', RIGHT_DOWN, true), RIGHT);
  assert.deepEqual(anyDirectionSource('throttle', half(0, 1), true), LEFT);
  assert.deepEqual(anyDirectionSource('throttle', RIGHT, false), RIGHT_UP);
  assert.deepEqual(anyDirectionSource('brake', LEFT, false), LEFT_DOWN);
  assert.equal(anyDirectionSource('brake', LT, true), null);
  assert.equal(anyDirectionSource('clutch', null, true), null);
});

// ---- The steering stick

check('a stick that steers takes no whole-stick pedal; phone tilt frees both', () => {
  assert.deepEqual(rebindPadPedal(DEFAULT_PAD_PEDAL_SOURCES, DEFAULT_PAD_BUTTONS, 'brake', LEFT, 'left'), { kind: 'steerStick', stick: 'left' });
  assert.deepEqual(rebindPadPedal(DEFAULT_PAD_PEDAL_SOURCES, DEFAULT_PAD_BUTTONS, 'throttle', RIGHT, 'right'), { kind: 'steerStick', stick: 'right' });
  const first = bind(DEFAULT_PAD_PEDAL_SOURCES, 'throttle', LEFT, null);
  assert.deepEqual(bind(first.pedalSources, 'brake', RIGHT, null).pedalSources, sources(LEFT, RIGHT));
});

check('moving the steering takes a whole-stick pedal to the other stick', () => {
  assert.deepEqual(pedalsOffSteerStick(sources(RT, RIGHT), 'right'), sources(RT, LEFT));
  assert.deepEqual(pedalsOffSteerStick(sources(RT, LEFT), 'left'), sources(RT, RIGHT));
  assert.deepEqual(pedalsOffSteerStick(sources(RT, LT, RIGHT), 'right'), sources(RT, LT, LEFT), 'a clutch too');
  const kept = sources(RT, RIGHT);
  assert.equal(pedalsOffSteerStick(kept, 'left'), kept);
  assert.equal(syncPedalsForSteerStick(sources(LEFT, RIGHT), 'left', { phoneTilt: true }).throttle, LEFT);
});

check('...and where the other stick is taken, to a trigger', () => {
  assert.deepEqual(pedalsOffSteerStick(sources(LEFT, RIGHT), 'left'), sources(RT, RIGHT));
  assert.deepEqual(pedalsOffSteerStick(sources(RIGHT_UP, LEFT), 'left'), sources(RIGHT_UP, LT));
  assert.deepEqual(pedalsOffSteerStick(sources(RIGHT, LEFT_DOWN), 'left'), sources(RIGHT, LT));
  assert.deepEqual(pedalsOffSteerStick(sources(RIGHT_UP, LT, LEFT), 'left'), sources(RIGHT_UP, LT, null));
  // Half pedals move as they did
  assert.deepEqual(pedalsOffSteerStick(sources(half(1, -1), half(3, -1)), 'left'), sources(RIGHT_DOWN, RIGHT_UP));
});

// ---- What else reads a source

check('stick clicks, look-around, ready-made sets and trigger effects know a whole stick', () => {
  assert.deepEqual(pedalStickClicks(sources(RT, RIGHT)), [11]);
  assert.deepEqual(pedalStickClicks(sources(LEFT, RIGHT)), [10, 11]);
  assert.equal(rightStickBusy(sources(RT, RIGHT)), true);
  assert.equal(rightStickBusy(sources(RT, LEFT)), false);
  assert.equal(matchPedalSet(sources(RT, RIGHT)), null);
  assert.equal(pedalsOnTriggers(sources(RT, RIGHT)), false);
  assert.equal(samePedalSource(RIGHT, { kind: 'stick', stick: 'right' }), true);
  assert.equal(samePedalSource(RIGHT, LEFT), false);
  assert.equal(samePedalSource(RIGHT, RIGHT_UP), false);
  assert.equal(samePedalSource(RIGHT_UP, RIGHT), false);
});

check('the game reads the pedals from it', () => {
  const p = padPedals(pad([0, 0, -0.7, 0.7], [7]), { pedalSources: sources(RT, RIGHT), stickPedalDeadzone: 0.1 });
  assert.deepEqual(p, { throttle: 1, brake: 1, clutch: 0 });
});

// ---- Saves

const load = (padTuning: Record<string, unknown>) => parsePlayerSettings(JSON.parse(JSON.stringify({ padTuning }))).padTuning;

check('saves from before load unchanged', () => {
  for (const pedalSources of [
    DEFAULT_PAD_PEDAL_SOURCES,
    { ...PAD_PEDAL_SETS.stick, clutch: null },
    sources(RIGHT_UP, LT, { kind: 'button', button: 4 }),
    sources(RT, LEFT_DOWN),
  ]) {
    assert.deepEqual(load({ pedalSources }).pedalSources, pedalSources);
  }
  assert.deepEqual(parsePlayerSettings({}).padTuning.pedalSources, DEFAULT_PAD_PEDAL_SOURCES);
  assert.deepEqual(DEFAULT_PLAYER_SETTINGS.padTuning.pedalSources, DEFAULT_PAD_PEDAL_SOURCES);
});

check('a whole stick survives a save and a reload', () => {
  assert.deepEqual(load({ pedalSources: sources(RT, RIGHT) }).pedalSources, sources(RT, RIGHT));
  assert.deepEqual(load({ steerStick: 'right', pedalSources: sources(LEFT, LT) }).pedalSources, sources(LEFT, LT));
  const tilt = { ...DEFAULT_PAD_TUNING, phoneTilt: true, pedalSources: sources(LEFT, RIGHT) };
  assert.deepEqual(load(tilt).pedalSources, sources(LEFT, RIGHT));
});

check('an unknown or broken source falls back; a save that clashes is put right', () => {
  assert.deepEqual(load({ pedalSources: { throttle: { kind: 'touchpad' }, brake: { kind: 'stick', stick: 'middle' } } }).pedalSources, DEFAULT_PAD_PEDAL_SOURCES);
  assert.deepEqual(load({ pedalSources: sources(RT, LEFT) }).pedalSources, sources(RT, RIGHT), 'off the stick that steers');
  assert.deepEqual(load({ steerStick: 'right', pedalSources: sources(RT, RIGHT) }).pedalSources, sources(RT, LEFT));
  assert.deepEqual(load({ pedalSources: sources(RIGHT, RIGHT) }).pedalSources, sources(RIGHT, LT));
  assert.deepEqual(load({ pedalSources: sources(RIGHT, RIGHT_DOWN) }).pedalSources, sources(RIGHT, LT));
  assert.deepEqual(load({ pedalSources: sources(RT, RIGHT, RIGHT_UP) }).pedalSources, sources(RT, RIGHT));
});

// ---- Words

check('the words for a whole stick', () => {
  assert.equal(pedalSourceText(RIGHT), 'right stick, any direction');
  assert.equal(pedalSourceText(LEFT), 'left stick, any direction');
  assert.equal(pressPedalText(RIGHT), 'Push the right stick any way');
  assert.equal(pressPedalText(LEFT), 'Push the left stick any way');
  assert.equal(pedalSourceText(RIGHT_UP), 'right stick up');
});

// ---- The controller screen

const screen = (pedalSources: PadPedalSources, phoneTilt = false): string => {
  const env = {
    settings: { ...DEFAULT_PLAYER_SETTINGS, padTuning: { ...DEFAULT_PAD_TUNING, pedalSources, phoneTilt } },
    update: () => {},
  } as unknown as SettingsEnv;
  const card = React.createElement(SettingsEnvProvider, { value: env, children: React.createElement(ControllerButtonsCard) });
  return renderToStaticMarkup(React.createElement(I18nProvider, null, card));
};
const switches = (html: string) => (html.match(/role="switch" aria-checked="(true|false)"/g) ?? []).map((m) => m.endsWith('"true"'));

check('the screen offers "Any direction" under a pedal that is on a stick', () => {
  assert.deepEqual(switches(screen(DEFAULT_PAD_PEDAL_SOURCES)), [], 'none with the pedals on the triggers');
  assert.deepEqual(switches(screen(withPedalSet(DEFAULT_PAD_PEDAL_SOURCES, 'stick'))), [false, false]);
  const html = screen(sources(RT, RIGHT));
  assert.deepEqual(switches(html), [true]);
  assert.match(html, /Brake: any direction/);
  assert.match(html, /Right stick, any direction/);
  assert.deepEqual(switches(screen(sources(LEFT, RIGHT), true)), [true, true], 'both sticks with phone tilt');
  assert.deepEqual(switches(screen(sources(RT, LEFT_DOWN))), [], 'not on the stick that steers');
});

check('a clutch beside a stick pedal is told why its switch is off', () => {
  const html = screen(sources(RIGHT_UP, LT, RIGHT_DOWN));
  assert.match(html, /Clutch: any direction/);
  assert.match(html, /That input is assigned to throttle/);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
