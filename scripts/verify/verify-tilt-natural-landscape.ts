/**
 * Tilt steering on a device whose natural way up is landscape (most large tablets). Held landscape its turn is 0, which
 * alone read it as portrait: the more upright the screen, the further a small turn steered (a 10° turn read 16.7° held
 * 60° up from flat, a phone 8.6°). It is read as a phone in landscape is (tilt-steer.ts screenTiltDeg with a wheel
 * hold, touch-input.ts currentWheelHold):
 * - held landscape it reads what a phone in landscape reads for the same hold and turn;
 * - a straight ahead saved before (in the old terms) is straight in the same place;
 * - phones either way up, and these tablets held portrait, read as they did.
 *
 *   npx tsx scripts/verify/verify-tilt-natural-landscape.ts
 */
import assert from 'node:assert/strict';
import { TiltTracker, screenTiltDeg, tiltSteerValue } from '../../src/lib/input/tilt-steer';
import { currentWheelHold } from '../../src/lib/input/touch-input';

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
const near = (a: number | null, b: number, tol: number, what: string) =>
  assert.ok(typeof a === 'number' && Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);

const RAD = Math.PI / 180;
/**
 * The sensor reading of a screen held `up` degrees from flat and turned `turn` degrees like a wheel (right side down
 * positive), on a device whose screen is `frame` from its sensors: world up in the screen's axes, then in the device's
 */
function held(up: number, turn: number, frame: 0 | 90 | 180 | 270): { beta: number; gamma: number } {
  const x = -Math.sin(up * RAD) * Math.sin(turn * RAD);
  const y = Math.sin(up * RAD) * Math.cos(turn * RAD);
  const z = Math.cos(up * RAD);
  const [dx, dy] = frame === 0 ? [x, y] : frame === 90 ? [y, -x] : frame === 180 ? [-x, -y] : [-y, x];
  return { beta: Math.asin(dy) / RAD, gamma: Math.atan2(-dx, z) / RAD };
}
const read = (up: number, turn: number, frame: 0 | 90 | 180 | 270, saved?: number | null) => {
  const r = held(up, turn, frame);
  return screenTiltDeg(r.beta, r.gamma, frame, saved === undefined ? undefined : { savedZeroDeg: saved });
};

check('a natural-landscape tablet held landscape reads what a phone in landscape reads, at any hold', () => {
  for (const up of [10, 30, 45, 60, 75, 85]) {
    for (const turn of [-30, -10, 0, 5, 10, 25]) {
      near(read(up, turn, 0, null), read(up, turn, 90) as number, 1e-6, `held ${up}°, turned ${turn}°`);
      near(read(up, turn, 180, null), read(up, turn, 270) as number, 1e-6, `the other way up, ${up}°, ${turn}°`);
    }
  }
  // What it read before, for the record: the same 10° turn, held 60° up
  near(read(60, 10, 0), 16.74, 0.01, 'by the angle alone');
  near(read(60, 10, 0, null), 8.65, 0.01, 'as a wheel');
});

check('a straight ahead saved before stays where it was, and steering still goes the right way from it', () => {
  for (const up of [20, 45, 60, 75]) {
    for (const off of [-12, -4, 3, 9]) {
      // What Recentre saved with the screen turned `off` degrees: the reading by the angle alone, as it still does
      const saved = read(up, off, 0) as number;
      near(read(up, off, 0, saved), saved, 1e-6, `held ${up}°, saved turned ${off}°`);
      assert.equal(tiltSteerValue(read(up, off, 0, saved), 30, { zeroDeg: saved }), 0);
      assert.ok((read(up, off + 8, 0, saved) as number) > saved + 2, 'right of it steers right');
      assert.ok((read(up, off - 8, 0, saved) as number) < saved - 2, 'left of it steers left');
    }
  }
});

check('the phone tracker takes the wheel hold, and its own straight ahead is in the same terms', () => {
  const tracker = new TiltTracker();
  const tuning = { rangeDeg: 30, linearity: 1, deadZoneDeg: 0, invert: false, savedZeroDeg: null };
  for (let i = 0; i < 6; i++) {
    const r = held(60, 0, 0);
    tracker.reading(r.beta, r.gamma, 0, i * 16, { savedZeroDeg: null });
  }
  for (let i = 6; i < 60; i++) {
    const r = held(60, 10, 0);
    tracker.reading(r.beta, r.gamma, 0, i * 16, { savedZeroDeg: null });
  }
  near(tracker.steer(tuning), 8.65 / 30, 0.001, 'a 10° turn');
});

const page = (type: string | undefined, innerWidth: number, innerHeight: number) => ({
  screen: { orientation: type === undefined ? undefined : { type } },
  innerWidth,
  innerHeight,
});
const withWindow = (win: unknown, fn: () => void) => {
  const g = globalThis as unknown as { window?: unknown };
  const before = g.window;
  g.window = win;
  try {
    fn();
  } finally {
    g.window = before;
  }
};

check('the wheel hold is only a wide picture on a screen at turn 0 or 180: phones and portrait are left alone', () => {
  withWindow(page('landscape-primary', 1280, 800), () => {
    assert.deepEqual(currentWheelHold(0, 3), { savedZeroDeg: 3 }, 'the tablet, landscape');
    assert.deepEqual(currentWheelHold(180, null), { savedZeroDeg: null }, 'the other way up');
    assert.equal(currentWheelHold(90, null), undefined, 'a phone in landscape');
    assert.equal(currentWheelHold(-90, null), undefined, 'the other landscape (iOS)');
  });
  withWindow(page('portrait-primary', 390, 844), () => assert.equal(currentWheelHold(0, null), undefined, 'a phone in portrait'));
  // A keyboard leaves a portrait phone's window wider than tall
  withWindow(page('portrait-primary', 390, 300), () => assert.equal(currentWheelHold(0, null), undefined, 'under a keyboard'));
  withWindow(page('portrait-primary', 800, 1280), () => assert.equal(currentWheelHold(90, null), undefined, 'the tablet in portrait'));
  withWindow(page('landscape-primary', 390, 844), () => assert.equal(currentWheelHold(0, null), undefined, 'a screen named wrongly'));
  withWindow(page(undefined, 1280, 800), () => assert.equal(currentWheelHold(0, null), undefined, 'no screen.orientation'));
  withWindow(undefined, () => assert.equal(currentWheelHold(0, null), undefined, 'no window'));
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
