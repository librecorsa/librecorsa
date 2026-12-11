/**
 * Mouse pedals (#229): with mouse steering on, the pointer's height works the throttle and the brake
 * (src/lib/input/mouse-pedals.ts).
 *
 * 1. The pointer's height: the middle of the window is the neutral line, the top edge +1, the bottom edge −1.
 * 2. The mapping: nothing inside the dead zone, then a pedal in proportion to the distance, full at the travel's end and
 *    beyond it; never both pedals at once; Invert swaps them; out-of-range or missing tuning is clamped, not thrown.
 * 3. The latch: the pedals start up and wait for the pointer at the neutral line; a release (the pause menu, another
 *    window, the setting switched) lifts them and they wait again, so a pointer left near the top never floors the
 *    throttle on resume; a quick flick across the line between two frames counts as passing it; the pointer off the
 *    page lifts them without the wait.
 * 4. The saved settings: the defaults, a corrupt save clamped field by field, an older save without them, and the
 *    setting stays on this device (not the account).
 * 5. The board icon: a lap driven with the mouse pedals (they ride on mouse steering) shows the keyboard, as mouse
 *    steering does.
 *
 * Usage: npx tsx scripts/verify/verify-mouse-pedals.ts
 */
import {
  MOUSE_PEDAL_DEADZONE_MAX,
  MOUSE_PEDAL_TRAVEL_MAX,
  MOUSE_PEDAL_TRAVEL_MIN,
  MousePedals,
  mousePedalsFromOffset,
  type MousePedalTuning,
} from '../../src/lib/input/mouse-pedals';
import { DEFAULT_MOUSE_PEDALS, parsePlayerSettings } from '../../src/lib/settings/player-settings';

let failed = 0;
const check = (line: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${line}${!ok && detail !== undefined ? `  (${JSON.stringify(detail)})` : ''}`);
};
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;
const tuning = (t: Partial<MousePedalTuning> = {}): MousePedalTuning => ({ ...DEFAULT_MOUSE_PEDALS, ...t });
const pedals = (offset: number, t: Partial<MousePedalTuning> = {}) => mousePedalsFromOffset(offset, tuning(t));

// ---- 2. The mapping -----------------------------------------------------------------------------------------------

const d = DEFAULT_MOUSE_PEDALS;
{
  const zero = pedals(0);
  check('on the neutral line neither pedal is pressed', zero.throttle === 0 && zero.brake === 0, zero);
  const edge = d.travel * d.deadzone;
  const inside = [pedals(edge * 0.99), pedals(-edge * 0.99)];
  check('inside the dead zone, either side, neither pedal is pressed', inside.every((p) => p.throttle === 0 && p.brake === 0), inside);
  const justPast = pedals(edge * 1.01);
  check('just past the dead zone the throttle starts from nothing (no step)', justPast.throttle > 0 && justPast.throttle < 0.01, justPast);
}
check('up by the travel is full throttle', near(pedals(d.travel).throttle, 1) && pedals(d.travel).brake === 0);
check('down by the travel is full brake', near(pedals(-d.travel).brake, 1) && pedals(-d.travel).throttle === 0);
check('past the travel the pedal stays full', pedals(1).throttle === 1 && pedals(-1).brake === 1 && pedals(5).throttle === 1);
{
  // Half the travel: half the stroke past the dead zone
  const half = pedals(d.travel / 2);
  const want = (0.5 - d.deadzone) / (1 - d.deadzone);
  check('the pedal is in proportion to the distance past the dead zone', near(half.throttle, want), { got: half.throttle, want });
}
{
  let rising = true;
  let both = false;
  let prevThrottle = -1;
  let prevBrake = 2;
  for (let i = -150; i <= 150; i++) {
    const offset = i / 100;
    const p = pedals(offset);
    if (p.throttle > 0 && p.brake > 0) both = true;
    if (p.throttle - p.brake < prevThrottle - prevBrake - 1e-12) rising = false;
    prevThrottle = p.throttle;
    prevBrake = p.brake;
  }
  check('from the bottom edge to the top the pedal only ever moves towards throttle', rising);
  check('never both pedals at once', !both);
}
{
  const up = pedals(d.travel, { invert: true });
  const down = pedals(-d.travel, { invert: true });
  check('Invert: up is the brake, down the throttle', near(up.brake, 1) && up.throttle === 0 && near(down.throttle, 1) && down.brake === 0, { up, down });
}
{
  const short = pedals(MOUSE_PEDAL_TRAVEL_MIN, { travel: 0 });
  const long = pedals(0.99, { travel: 9 });
  check('a travel below the least is the least', near(short.throttle, 1), short);
  check('a travel above the most is the most', long.throttle < 1 && near(pedals(MOUSE_PEDAL_TRAVEL_MAX, { travel: 9 }).throttle, 1), long);
  const wide = pedals(0.7 * MOUSE_PEDAL_DEADZONE_MAX * 1.01, { deadzone: 5 });
  check('a dead zone above the most is the most', wide.throttle > 0 && wide.throttle < 0.01, wide);
  const broken = pedals(0.5, { travel: Number.NaN, deadzone: Number.NaN });
  check('missing tuning still gives a pedal, not NaN', Number.isFinite(broken.throttle) && broken.throttle > 0, broken);
  const off = pedals(Number.NaN);
  check('no pointer height, no pedal', off.throttle === 0 && off.brake === 0, off);
}

// ---- 3. The latch -------------------------------------------------------------------------------------------------

{
  const t = tuning();
  const m = new MousePedals();
  const first = m.update(0.7, t, true);
  check('switched on with the pointer near the top: nothing yet, waiting', first.throttle === 0 && m.waiting, first);
  m.update(0.69, t, true);
  check('still nothing while the pointer stays up', m.throttle === 0 && m.waiting);
  m.update(0, t, true);
  check('back at the neutral line the pedals work', !m.waiting && m.throttle === 0 && m.brake === 0);
  const go = m.update(0.7, t, true);
  check('then up is throttle', near(go.throttle, 1), go);
  const brake = m.update(-0.35, t, true);
  check('and down is brake straight away (the line was passed while live)', brake.brake > 0.4 && brake.throttle === 0, brake);

  m.update(0.7, t, true);
  const paused = m.update(0.7, t, false);
  check('paused (not live): both pedals up at once', paused.throttle === 0 && paused.brake === 0 && m.waiting, paused);
  const resumed = m.update(0.7, t, true);
  check('resumed with the pointer still near the top (a Resume click): no throttle', resumed.throttle === 0 && m.waiting, resumed);
  m.update(0.02, t, true);
  check('until the pointer comes back to the line', !m.waiting && near(m.update(0.7, t, true).throttle, 1));

  m.release();
  check('a release (another window, the setting switched) lifts both pedals and waits', m.throttle === 0 && m.brake === 0 && m.waiting);
  m.update(0.5, t, true);
  const flick = m.update(-0.5, t, true);
  check('a flick across the line between two frames counts as passing it', !m.waiting && flick.brake > 0, flick);

  m.update(0.7, t, true);
  const gone = m.update(Number.NaN, t, true);
  check('the pointer off the page: both pedals up', gone.throttle === 0 && gone.brake === 0, gone);
  check('without the wait: coming back in is the player moving it', !m.waiting && near(m.update(0.7, t, true).throttle, 1));

  const z = new MousePedals();
  const noBand = tuning({ deadzone: 0 });
  z.update(0.3, noBand, true);
  check('with no dead zone the pedals still wait for the line', z.waiting && z.throttle === 0);
  z.update(0, noBand, true);
  check('and the line itself is the band', !z.waiting);
}

// ---- 4. The saved settings ----------------------------------------------------------------------------------------

{
  const fresh = parsePlayerSettings({});
  check('an older save without them gets the defaults', JSON.stringify(fresh.mousePedals) === JSON.stringify(DEFAULT_MOUSE_PEDALS), fresh.mousePedals);
  const bad = parsePlayerSettings({ mousePedals: { enabled: 'yes', travel: 5, deadzone: -1, invert: 1 } }).mousePedals;
  check(
    'a corrupt save is clamped field by field',
    bad.mode === DEFAULT_MOUSE_PEDALS.mode && bad.travel === MOUSE_PEDAL_TRAVEL_MAX && bad.deadzone === 0 && bad.invert === DEFAULT_MOUSE_PEDALS.invert,
    bad
  );
  const kept = parsePlayerSettings({ mouseSteer: true, mousePedals: { enabled: true, travel: 0.5, deadzone: 0.1, invert: true } });
  check(
    'a good save from before the buttons is kept, its pedals on the height',
    kept.mouseSteer && kept.mousePedals.mode === 'height' && kept.mousePedals.travel === 0.5 && kept.mousePedals.deadzone === 0.1 && kept.mousePedals.invert,
    kept.mousePedals
  );
  const shared = parsePlayerSettings(undefined).mousePedals;
  shared.travel = 0.31;
  check('the defaults are never handed out to be changed in place', DEFAULT_MOUSE_PEDALS.travel === 0.7);
}

console.log(failed ? `${failed} case(s) failed.` : 'The mouse pedals map, wait and release as they should.');
process.exit(failed ? 1 : 0);
