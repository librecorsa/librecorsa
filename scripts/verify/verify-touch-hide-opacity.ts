/**
 * Headless checks of hiding the touch driving buttons and the touch controls' opacity (#414, touch-parts.ts and
 * player-settings.ts): only the round driving buttons can be hidden, never the steering, the pedals, the brake, the
 * throttle or the shift buttons; hidden buttons are kept per orientation apart from the placements, survive a save and
 * reload, count for Reset and go with it; a hidden button leaves its row as one not up does, so the rest close up; the
 * opacity is clamped to 20..100 % and kept.
 *
 *   node scripts/verify/run-verify.mjs touch-hide-opacity
 */
import {
  TOUCH_CHROME,
  fitTouchLayout,
  phoneHudKeepOuts,
  touchButtonItems,
  touchButtonSlots,
  touchClusters,
  touchMetrics,
  type TouchCarButtons,
} from '../../src/lib/input/touch-layout';
import {
  DEFAULT_PLAYER_SETTINGS,
  DEFAULT_TOUCH_SETTINGS,
  TOUCH_OPACITY_MIN,
  parsePlayerSettings,
} from '../../src/lib/settings/player-settings';
import {
  TOUCH_BUTTON_IDS,
  TOUCH_PART_IDS,
  isTouchButtonId,
  parseTouchParts,
  touchHiddenButtons,
  touchHideIdOf,
  touchPartsMoved,
  withTouchButtonHidden,
  withTouchHidden,
  withTouchLayoutParts,
  type TouchButtonId,
  type TouchParts,
} from '../../src/lib/settings/touch-parts';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- Never hidden: the controls the car cannot drive without

const NEVER = ['steer', 'pedals', 'brake', 'throttle', 'shiftUp', 'shiftDown', 'buttons'] as const;
check('only the driving buttons (and tilt\'s reverse / drive row) can be hidden', TOUCH_PART_IDS.every((id) => (touchHideIdOf(id) !== null) === (isTouchButtonId(id) || id === 'gearButtons')));
check('steering, pedals, brake, throttle, shift buttons and the row never can', NEVER.every((id) => touchHideIdOf(id) === null));
check('each driving button hides itself; tilt\'s left row hides reverse / drive', TOUCH_BUTTON_IDS.every((id) => touchHideIdOf(id) === id) && touchHideIdOf('gearButtons') === 'reverse');
const forged = parseTouchParts({ hidden: { landscape: [...NEVER, 'gearButtons', 'nonsense', 42, 'boost', 'boost', 'aero'], portrait: 'steer' } });
check('a save naming anything else keeps only the driving buttons', JSON.stringify(forged.hidden) === JSON.stringify({ landscape: ['aero', 'boost'] }), JSON.stringify(forged.hidden));
check('… and none at all drops the record', parseTouchParts({ hidden: { landscape: ['steer', 'pedals'] } }).hidden === undefined);
const forcedNever = withTouchHidden(undefined, 'landscape', ['steer', 'shiftUp', 'headlights'] as unknown as TouchButtonId[]);
check('setting a list with a non-button keeps only the buttons', JSON.stringify(forcedNever.hidden) === JSON.stringify({ landscape: ['headlights'] }));

// ---- Saved per orientation, apart from the placements

const placed: TouchParts = withTouchLayoutParts({}, 'landscape', { pedals: { x: -3, y: -4, scale: 1.2 }, aero: { x: -10, y: -20, scale: 1 } });
const hid = withTouchButtonHidden(withTouchButtonHidden(placed, 'landscape', 'boost', true), 'landscape', 'aero', true);
check('hiding leaves the placements alone', JSON.stringify(hid.landscape) === JSON.stringify(placed.landscape) && hid.split?.landscape === true);
check('hidden in landscape only', touchHiddenButtons(hid, 'landscape').has('boost') && touchHiddenButtons(hid, 'landscape').has('aero') && touchHiddenButtons(hid, 'portrait').size === 0);
check('kept in one order', JSON.stringify(hid.hidden?.landscape) === JSON.stringify(['aero', 'boost']));
const shownAgain = withTouchButtonHidden(hid, 'landscape', 'aero', false);
check('shown again: the others stay hidden', JSON.stringify(shownAgain.hidden?.landscape) === JSON.stringify(['boost']) && shownAgain.landscape?.aero !== undefined);
const allShown = withTouchButtonHidden(shownAgain, 'landscape', 'boost', false);
check('every one shown: no record left', allShown.hidden === undefined && allShown.landscape?.pedals !== undefined);
const reloaded = parseTouchParts(JSON.parse(JSON.stringify(withTouchButtonHidden(hid, 'portrait', 'headlights', true))));
check(
  'hidden buttons survive a save and reload, either way up',
  JSON.stringify(reloaded.hidden) === JSON.stringify({ landscape: ['aero', 'boost'], portrait: ['headlights'] }) && reloaded.landscape?.pedals?.scale === 1.2,
);
const viaSettings = parsePlayerSettings(JSON.parse(JSON.stringify({ ...DEFAULT_PLAYER_SETTINGS, touch: { ...DEFAULT_TOUCH_SETTINGS, parts: hid } })));
check('… through the player settings too', JSON.stringify(viaSettings.touch.parts.hidden) === JSON.stringify({ landscape: ['aero', 'boost'] }));
const onlyHidden = withTouchButtonHidden({}, 'portrait', 'overtake', true);
check('a hidden button alone is a change (Reset is offered)', touchPartsMoved(onlyHidden) && touchPartsMoved(onlyHidden, 'portrait') && !touchPartsMoved(onlyHidden, 'landscape'));
check('… and survives a reload with nothing placed', JSON.stringify(parseTouchParts(JSON.parse(JSON.stringify(onlyHidden))).hidden) === JSON.stringify({ portrait: ['overtake'] }));
check('putting the placements back leaves hidden buttons hidden', touchHiddenButtons(withTouchLayoutParts(hid, 'landscape', {}), 'landscape').has('boost'));
const resetAll = withTouchHidden(withTouchLayoutParts(hid, 'landscape', {}), 'landscape', []);
check('Reset all (placements and hidden) leaves nothing in that orientation', !touchPartsMoved(resetAll, 'landscape') && resetAll.hidden === undefined);
check('a save from before has none hidden', touchHiddenButtons(parseTouchParts({ landscape: { steer: { x: 1, y: 2, scale: 1 } } }), 'landscape').size === 0);

// ---- A hidden button leaves its row: the rest close up, as for a button that is not up

const F1: TouchCarButtons = { autoGearbox: false, hasErs: true, hasAero: true, headlights: true };
const AUTO: TouchCarButtons = { ...F1, autoGearbox: true };
for (const [name, width, height] of [['phone 844x390', 844, 390], ['small phone 667x375', 667, 375], ['tablet 1180x820', 1180, 820], ['portrait phone 390x844', 390, 844]] as const) {
  for (const car of [F1, AUTO]) {
    const m = touchMetrics(width, height);
    const slots = touchButtonSlots(car, false);
    const clusters = touchClusters(m, { layout: 'sliders', layoutPedals: 'sliders', tilt: false, tiltNote: false, slots });
    const safe = { top: 0, right: 0, bottom: 0, left: 0 };
    const fit = fitTouchLayout({ width, height, safe, clusters, keepOuts: [TOUCH_CHROME, ...phoneHudKeepOuts(width, height, safe, 1)], size: 1, inset: 0, lift: 0 });
    const all = new Set<TouchButtonId>(slots.rightIds);
    const full = touchButtonItems(fit, clusters, all);
    const first = slots.rightIds[0];
    const withoutFirst = touchButtonItems(fit, clusters, new Set([...all].filter((id) => id !== first)));
    const second = slots.rightIds[1];
    const at = (items: typeof full, id: TouchButtonId) => items.find((it) => it.id === id)?.box;
    const closed = at(withoutFirst, second) !== undefined && JSON.stringify(at(withoutFirst, second)) === JSON.stringify(at(full, first));
    check(`${name}, ${car.autoGearbox ? 'automatic' : 'manual'}: with ${first} hidden, ${second} takes its place`, closed && !withoutFirst.some((it) => it.id === first));
  }
}

// ---- Opacity

check('opacity starts at 100 %', DEFAULT_TOUCH_SETTINGS.opacity === 1 && parsePlayerSettings({}).touch.opacity === 1);
const opacityOf = (v: unknown) => parsePlayerSettings({ touch: { ...DEFAULT_TOUCH_SETTINGS, opacity: v } }).touch.opacity;
check('a saved opacity is kept', opacityOf(0.55) === 0.55);
check(`kept to ${TOUCH_OPACITY_MIN * 100}..100 %`, opacityOf(0) === TOUCH_OPACITY_MIN && opacityOf(-1) === TOUCH_OPACITY_MIN && opacityOf(3) === 1 && TOUCH_OPACITY_MIN === 0.2);
check('a malformed opacity is 100 %', opacityOf('half') === 1 && opacityOf(Number.NaN) === 1);
check('a save from before has 100 %', parsePlayerSettings({ touch: { size: 1.2 } }).touch.opacity === 1);
const opRoundTrip = parsePlayerSettings(JSON.parse(JSON.stringify({ ...DEFAULT_PLAYER_SETTINGS, touch: { ...DEFAULT_TOUCH_SETTINGS, opacity: 0.35 } })));
check('opacity survives a save and reload', opRoundTrip.touch.opacity === 0.35);

if (failures.length) {
  console.error(`\n${failures.length} touch hide / opacity check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll touch hide / opacity checks passed.');
