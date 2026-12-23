/**
 * Tilt steering through a tap (tilt-touch.ts). Chrome for Android stops the motion sensor from the moment a finger
 * lands until the page answers that touch, and counts a cancelled `touchstart` as answered at once. So while tilt
 * steers:
 * - a touch on the road (the canvas and its box) or on the touch controls is cancelled;
 * - a touch anywhere else (a HUD card, a board, a menu) is left alone: it may need its click or its scroll;
 * - a touch that cannot be cancelled is left alone;
 * - and nothing listens while tilt is not steering, so scrolling the menus never waits for the page.
 * Both tilts are wired to it: the touch controls' own, and the phone's for a controller.
 *
 *   npx tsx scripts/verify/verify-tilt-tap.ts
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TiltTouchGuard, touchMayBeCancelled } from '../../src/lib/input/tilt-touch';
import { resetTouchInput, touchInput } from '../../src/lib/input/touch-input';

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

/** An element as far as the guard reads one: whether it sits inside the touch controls */
const element = (insideTouchControls: boolean) =>
  ({
    closest: (selector: string) => (insideTouchControls && selector === '[data-touch-controls]' ? {} : null),
  }) as unknown as EventTarget;

const canvas = element(false);
const box = element(false);
const pedal = element(true);
const boardButton = element(false);

interface Added {
  type: string;
  fn: (e: TouchEvent) => void;
  capture: boolean;
  passive: boolean | undefined;
}

/** A window that keeps its listeners, matched on remove as a browser does: the same function and the same capture */
function fakeWindow() {
  const listeners: Added[] = [];
  const captureOf = (o: unknown) => (typeof o === 'boolean' ? o : Boolean((o as AddEventListenerOptions | undefined)?.capture));
  const win = {
    addEventListener(type: string, fn: unknown, o?: unknown) {
      listeners.push({ type, fn: fn as Added['fn'], capture: captureOf(o), passive: (o as AddEventListenerOptions | undefined)?.passive });
    },
    removeEventListener(type: string, fn: unknown, o?: unknown) {
      const i = listeners.findIndex((l) => l.type === type && l.fn === fn && l.capture === captureOf(o));
      if (i >= 0) listeners.splice(i, 1);
    },
  } as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;
  /** A finger landing on `target`: whether the page cancelled it */
  const touch = (target: EventTarget, cancelable = true) => {
    let cancelled = false;
    const e = { target, cancelable, preventDefault: () => void (cancelled = true) } as unknown as TouchEvent;
    for (const l of listeners) if (l.type === 'touchstart') l.fn(e);
    return cancelled;
  };
  return { win, listeners, touch };
}

check('a touch on the road or the touch controls may be cancelled, one anywhere else may not', () => {
  const surfaces = [canvas, box];
  assert.equal(touchMayBeCancelled(canvas, surfaces), true, 'the canvas');
  assert.equal(touchMayBeCancelled(box, surfaces), true, "the canvas's box");
  assert.equal(touchMayBeCancelled(pedal, surfaces), true, 'a pedal');
  assert.equal(touchMayBeCancelled(boardButton, surfaces), false, "a board's button");
  assert.equal(touchMayBeCancelled(null, surfaces), false, 'no target');
  assert.equal(touchMayBeCancelled({} as EventTarget, surfaces), false, 'a target that is no element');
});

check('while tilt steers, a tap on the road and on a control is cancelled by a listener that is not passive', () => {
  const { win, listeners, touch } = fakeWindow();
  const guard = new TiltTouchGuard(win, [canvas, box]);
  guard.set(true);
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].passive, false, 'a passive listener cannot cancel');
  assert.equal(touch(canvas), true, 'a tap on the road');
  assert.equal(touch(pedal), true, 'a tap on a pedal');
  assert.equal(touch(boardButton), false, "a board's button keeps its click");
  assert.equal(touch(canvas, false), false, 'a touch that cannot be cancelled');
});

check('nothing listens while tilt is not steering', () => {
  const { win, listeners, touch } = fakeWindow();
  const guard = new TiltTouchGuard(win, [canvas]);
  assert.equal(listeners.length, 0, 'before the first set');
  guard.set(false);
  assert.equal(listeners.length, 0);
  guard.set(true);
  guard.set(true);
  assert.equal(listeners.length, 1, 'set every frame, added once');
  guard.set(false);
  assert.equal(listeners.length, 0, 'taken off again');
  assert.equal(touch(canvas), false);
});

check('no window (a server render) is nothing to guard', () => {
  const guard = new TiltTouchGuard(null, []);
  guard.set(true);
  guard.set(false);
});

check("the overlay's reset clears its tilt-is-steering mark", () => {
  touchInput.tiltSteers = true;
  resetTouchInput();
  assert.equal(touchInput.tiltSteers, false);
});

// The wiring, read from the source: the drive loop and the overlay only run in a browser
const source = (path: string) => readFileSync(join(__dirname, '..', '..', path), 'utf8');

check('the overlay marks tilt as steering on a reading and clears the mark when it stops listening', () => {
  const overlay = source('src/components/hud/TouchControls.tsx');
  assert.match(overlay, /if \(deg === null\) return;\s+touchInput\.tiltSteers = true;/);
  assert.match(overlay, /removeEventListener\("deviceorientation", onOrientation\);\s+touchInput\.tiltSteers = false;/);
});

check("the drive guards both tilts, the touch controls' and the phone's for a controller, and lets go when it ends", () => {
  const drive = source('src/lib/drive-session.ts');
  assert.match(drive, /tiltTouch\.set\(driving && [^\n]*\(padTiltSteers \|\| touch\?\.tiltSteers === true\)\);/);
  assert.match(drive, /new TiltTouchGuard\(window, \[renderer\.domElement, container\]\)/);
  assert.match(drive, /tiltTouch\.set\(false\);/);
});

check('the touch buttons draw their pressed look themselves: a cancelled touch never sets :active', () => {
  const overlay = source('src/components/hud/TouchControls.tsx');
  for (const name of ['GhostButton', 'ChromeButton']) {
    const body = overlay.slice(overlay.indexOf(`const ${name}`));
    const button = body.slice(0, body.indexOf('</button>'));
    for (const look of button.match(/(?<= )active:[\w-]+/g) ?? [])
      assert.ok(button.includes(look.replace('active:', 'data-[pressed]:')), `${name}: ${look} has no pressed twin`);
    assert.match(button, /\{\.\.\.releasePressed\}/, name);
    assert.match(button, /showPressed\(e\.currentTarget\);/, name);
  }
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
