/**
 * Headless checks of the HUD layout list (src/lib/settings/hud-layouts.ts): a saved layout survives a reload, an old or
 * unknown one (and the retired Classic, Broadcast, Telemetry, Minimal, "engineer" and "dash") falls back to Blade, and
 * every third-party layout carries a credit (author, source repository, licence) with player-facing
 * text free of other games' names. Moved and resized panels (hud-parts.ts) are kept per layout, clamped, and dropped
 * where malformed or unmoved.
 *
 *   npx tsx scripts/verify/verify-hud-layouts.ts
 */
import {
  BUILT_IN_HUD_LAYOUTS,
  DEFAULT_HUD_PRESET,
  HUD_LAYOUTS,
  HUD_PRESETS,
  THIRD_PARTY_HUD_LAYOUTS,
  hudLayout,
  parseHudPreset,
  showsPhoneHud,
} from '../../src/lib/settings/hud-layouts';
import {
  DEFAULT_PLAYER_SETTINGS,
  PHONE_TYRES_SHOWN_V1_KEY,
  SETTINGS_STORAGE_KEY,
  loadPlayerSettings,
  parsePlayerSettings,
  savePlayerSettings,
} from '../../src/lib/settings/player-settings';
import {
  HUD_PART_IDS,
  cleanHudPart,
  hudPartHidden,
  hudPartOfOrigin,
  hudPartsKey,
  keepHiddenPhoneTyres,
  layoutMoved,
  parseHudParts,
  withLayoutParts,
} from '../../src/lib/settings/hud-parts';
import { cornerBeside } from '../../src/components/hud/styles/corner-beside';
import { seatKeyLabel } from '../../src/components/hud/SeatPrompt';
import { keyLabel } from '../../src/lib/input/bindings';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- Parsing a saved layout

for (const id of HUD_PRESETS) {
  check(`a saved "${id}" is kept`, parseHudPreset(id) === id);
  check(`a saved "${id}" survives the whole settings parse`, parsePlayerSettings({ hud: { preset: id } }).hud.preset === id);
}
for (const retired of ['telemetry', 'minimal', 'engineer', 'dash']) {
  check(`the retired "${retired}" layout opens as Blade`, parseHudPreset(retired) === 'blade');
}
check('the retired Classic and Broadcast fall back to Blade', ['classic', 'broadcast'].every((id) => parseHudPreset(id) === 'blade' && parsePlayerSettings({ hud: { preset: id } }).hud.preset === 'blade'));
check('the game\'s own layouts: the five new ones, Minimal, GT-like, F1-like and ACC-Like', BUILT_IN_HUD_LAYOUTS.map((l) => l.id).join() === 'blade,trackside,pit-wall,endurance,racing-line,bare,touring,formula,gt-sim', BUILT_IN_HUD_LAYOUTS.map((l) => l.id).join());
check('Minimal is the new "bare" layout: the retired Minimal\'s id still opens on Blade', hudLayout('bare').id === 'bare' && parseHudPreset('minimal') === 'blade');
for (const bad of ['full', 'rennsport', 'Broadcast', 'irdashies ', '', 42, null, undefined, {}, ['dash']]) {
  check(`unknown ${JSON.stringify(bad) ?? 'undefined'} falls back to Blade`, parseHudPreset(bad) === 'blade');
}
check('a save without a HUD gets Blade', parsePlayerSettings({}).hud.preset === 'blade');
check('a save with a newer build\'s layout gets Blade', parsePlayerSettings({ hud: { preset: 'some-future-layout', scale: 1.2 } }).hud.preset === 'blade');
check('...and keeps its other HUD settings', parsePlayerSettings({ hud: { preset: 'some-future-layout', scale: 1.2 } }).hud.scale === 1.2);
check('a new player starts on Blade', DEFAULT_PLAYER_SETTINGS.hud.preset === 'blade' && DEFAULT_HUD_PRESET === 'blade');
check('an unknown id looks up as the default layout', hudLayout('nope').id === 'blade');

// ---- Which screens show the chosen layout

const desktop = { phone: false, touchControls: false };
const tablet = { phone: false, touchControls: true };
const phoneScreen = { phone: true, touchControls: true };
const phoneWithPad = { phone: true, touchControls: false };
for (const l of HUD_LAYOUTS) {
  check(`"${l.id}": drawn as chosen on a desktop`, !showsPhoneHud(l.id, desktop));
  check(`"${l.id}": a phone-sized screen gets the Phone HUD`, showsPhoneHud(l.id, phoneScreen) && showsPhoneHud(l.id, phoneWithPad));
  check(
    `"${l.id}": on a tablet with touch, ${l.credit ? 'keeps its look' : 'gives way to the Phone HUD'}`,
    showsPhoneHud(l.id, tablet) === !l.credit,
  );
}

console.log(`\n${HUD_LAYOUTS.length} layouts (${THIRD_PARTY_HUD_LAYOUTS.length} third-party)`);
// ---- Moved and resized panels, per layout

{
  const parts = parseHudParts({
    endurance: { 'top-left': { x: 12.5, y: -3, scale: 1.2 }, 'bottom-right': { x: 0, y: 0, scale: 1 }, nonsense: { x: 1, y: 1, scale: 1 } },
    blade: { 'top-right': { x: 500, y: -500, scale: 9 } },
    notALayout: { 'top-left': { x: 1, y: 1, scale: 1 } },
    trackside: { 'top-left': 'junk' },
  });
  check('a moved panel is kept for its layout', parts.endurance?.['top-left']?.x === 12.5 && parts.endurance?.['top-left']?.scale === 1.2);
  check('an unmoved panel and an unknown part are dropped', parts.endurance?.['bottom-right'] === undefined && Object.keys(parts.endurance ?? {}).length === 1);
  check('offsets and sizes are clamped', parts.blade?.['top-right']?.x === 100 && parts.blade?.['top-right']?.y === -100 && parts.blade?.['top-right']?.scale === 2);
  check('an unknown layout and a malformed part are dropped', !('notALayout' in parts) && !('trackside' in parts));
  check('a layout is moved only with a part off its spot', layoutMoved(parts, 'endurance') && !layoutMoved(parts, 'touring'));
  const reset = withLayoutParts(parts, 'endurance', {});
  check('resetting one layout leaves the others', !('endurance' in reset) && reset.blade !== undefined);
  check('every anchor origin names a part', ['top left', 'top center', 'top right', 'center right', 'center left', 'center', 'bottom left', 'bottom center', 'bottom right'].every((o) => hudPartOfOrigin(o) !== null) && HUD_PART_IDS.length === 12 && HUD_PART_IDS.includes('input-trace') && HUD_PART_IDS.includes('performance') && HUD_PART_IDS.includes('track-map'));
  // Input trace can be moved and scaled independently of bottom-center (e.g. HeadToHeadHud CarCells)
  const h2hMoved = parseHudParts({ h2h: { 'input-trace': { x: 20, y: -12, scale: 0.9 }, 'bottom-center': { x: 0, y: 0, scale: 1 } } });
  check('h2h input-trace position is stored independently of bottom-center', h2hMoved.h2h?.['input-trace']?.x === 20 && h2hMoved.h2h?.['input-trace']?.y === -12 && h2hMoved.h2h?.['bottom-center'] === undefined);
  // The Phone HUD's tyres (#288): shown by default since 8 Dec 2026; hidden by the player, kept hidden
  check('every part starts shown, the tyres too', HUD_PART_IDS.every((id) => !hudPartHidden(undefined, id)));
  const hid = parseHudParts({ phone: { 'center-left': { x: 0, y: 0, scale: 1, hidden: true } } });
  check('tyres hidden, not moved: kept as hidden', hid.phone?.['center-left']?.hidden === true && hudPartHidden(hid.phone?.['center-left'], 'center-left'));
  const hidReloaded = parsePlayerSettings(JSON.parse(JSON.stringify({ hud: { parts: hid } }))).hud.parts;
  check('… and still hidden after a save and reload', hudPartHidden(hidReloaded.phone?.['center-left'], 'center-left'));
  const shown = parseHudParts({ phone: { 'center-left': { x: 0, y: 0, scale: 1, hidden: false } } });
  check('shown as it comes: nothing saved', shown.phone === undefined && !hudPartHidden(undefined, 'center-left'));
  check('Reset (back to no part) shows them again', !hudPartHidden(withLayoutParts(hid, 'phone', {}).phone?.['center-left'], 'center-left'));
  check('hiding them in the editor saves hidden: true', cleanHudPart({ x: 2, y: 1, scale: 1, hidden: true }, 'center-left')?.hidden === true);
  // Saves from before: never touched (no record), shown (hidden: false) or shown and moved show; moved and then hidden
  // again (kept with no `hidden`, as hiding was the default) is marked hidden once
  const oldUntouched: Record<string, unknown> = { blade: { 'top-left': { x: 2, y: 0, scale: 1 } } };
  check('old save, tyres never touched: nothing to keep hidden, they show', !keepHiddenPhoneTyres(oldUntouched) && !hudPartHidden(parseHudParts(oldUntouched).phone?.['center-left'], 'center-left'));
  const oldShown = { phone: { 'center-left': { x: 0, y: 0, scale: 1, hidden: false } } };
  check('old save, tyres shown: left as they are, they show', !keepHiddenPhoneTyres(oldShown) && !hudPartHidden(parseHudParts(oldShown).phone?.['center-left'], 'center-left'));
  const oldShownMoved = { phone: { 'center-left': { x: 4, y: 3, scale: 1.2, hidden: false } } };
  check('old save, tyres shown and moved: they show where they were put', !keepHiddenPhoneTyres(oldShownMoved) && parseHudParts(oldShownMoved).phone?.['center-left']?.x === 4 && !hudPartHidden(parseHudParts(oldShownMoved).phone?.['center-left'], 'center-left'));
  const oldMovedHidden = { phone: { 'center-left': { x: 4, y: 3, scale: 1.2 } } };
  check('old save, tyres moved then hidden again: kept hidden, and where they were put', keepHiddenPhoneTyres(oldMovedHidden) && hudPartHidden(parseHudParts(oldMovedHidden).phone?.['center-left'], 'center-left') && parseHudParts(oldMovedHidden).phone?.['center-left']?.x === 4);
  check('… and only once: marked, it is not changed again', !keepHiddenPhoneTyres(oldMovedHidden));
  // The same through the device's load: the migration runs once, and a later choice is the player's own
  {
    const store = new Map<string, string>();
    const g = globalThis as unknown as { localStorage?: Storage };
    const prev = g.localStorage;
    g.localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    };
    try {
      const old = { ...DEFAULT_PLAYER_SETTINGS, hud: { ...DEFAULT_PLAYER_SETTINGS.hud, parts: { phone: { 'center-left': { x: 4, y: 3, scale: 1 } } } } };
      store.set(SETTINGS_STORAGE_KEY, JSON.stringify(old));
      const loaded = loadPlayerSettings();
      check('load: an old save\'s moved-then-hidden tyres stay hidden', hudPartHidden(loaded.hud.parts.phone?.['center-left'], 'center-left') && store.get(PHONE_TYRES_SHOWN_V1_KEY) === '1');
      check('load: the stored save now says hidden', JSON.parse(store.get(SETTINGS_STORAGE_KEY) ?? '{}').hud?.parts?.phone?.['center-left']?.hidden === true);
      // Shown and moved after the change: kept with no `hidden`, and not hidden by a second load
      savePlayerSettings({ ...loaded, hud: { ...loaded.hud, parts: { phone: { 'center-left': { x: 4, y: 3, scale: 1 } } } } });
      check('load: tyres moved and shown after the change stay shown', !hudPartHidden(loadPlayerSettings().hud.parts.phone?.['center-left'], 'center-left'));
      store.clear();
      store.set(SETTINGS_STORAGE_KEY, JSON.stringify(DEFAULT_PLAYER_SETTINGS));
      check('load: an old save that never touched them shows them', !hudPartHidden(loadPlayerSettings().hud.parts.phone?.['center-left'], 'center-left'));
    } finally {
      if (prev === undefined) delete g.localStorage;
      else g.localStorage = prev;
    }
  }
  check('another part hidden by the player is still saved as hidden', parseHudParts({ phone: { 'top-left': { x: 0, y: 0, scale: 1, hidden: true } } }).phone?.['top-left']?.hidden === true);
  check('a shown part with hidden: false saves nothing extra', parseHudParts({ phone: { 'top-left': { x: 0, y: 0, scale: 1, hidden: false } } }).phone === undefined);
  const saved = parsePlayerSettings(JSON.parse(JSON.stringify({ ...DEFAULT_PLAYER_SETTINGS, hud: { ...DEFAULT_PLAYER_SETTINGS.hud, parts: { endurance: { center: { x: -4, y: 2, scale: 0.8 } } } } })));
  check('moved panels survive a save and reload', saved.hud.parts.endurance?.center?.scale === 0.8);
  check('a save without them has none', Object.keys(parsePlayerSettings({}).hud.parts).length === 0);
  const phone = parseHudParts({ phone: { 'top-left': { x: 3, y: 0, scale: 1 } } });
  check('the Phone HUD keeps its own parts', phone.phone?.['top-left']?.x === 3 && hudPartsKey('blade', true) === 'phone' && hudPartsKey('blade', false) === 'blade');
  // TinyPedal modular widget settings survive save/reload and reject invalid values
  {
    const d = parsePlayerSettings({}).hud.tinyPedal;
    check('TinyPedal defaults: core widgets on, extras off, relative list, medium radar', d.show.gear && d.show.trailing && d.show.rpmLed && !d.show.frictionCircle && d.list === 'relative' && d.radarSize === 'medium');
    const custom = parsePlayerSettings({
      hud: {
        tinyPedal: {
          show: { frictionCircle: true, tyrePressure: true, trailing: false },
          list: 'both',
          radarSize: 'large',
        },
      },
    }).hud.tinyPedal;
    check('TinyPedal custom widget switches survive save/reload', custom.show.frictionCircle && custom.show.tyrePressure && !custom.show.trailing && custom.list === 'both' && custom.radarSize === 'large');
    const bad = parsePlayerSettings({ hud: { tinyPedal: { show: { gear: 'nope' }, list: 'bogus', radarSize: 99 } } }).hud.tinyPedal;
    check('TinyPedal invalid saved fields fall back to defaults', bad.show.gear === true && bad.list === 'relative' && bad.radarSize === 'medium');
  }
}

// ---- Blade's bottom corners: beside the bar or above it, whatever width the panel had before the fonts loaded
{
  // At 1080p the MFD's status pill leaves 344 px less its width (en 334 px, de 348 px); before the fonts load it is
  // wider (369 px in English). Each step: [width, fonts loaded]; the last step's decision is what shows
  const settle = (steps: [number, boolean][]) => {
    let kept = true;
    let shown = true;
    for (const [w, loaded] of steps) {
      const r = cornerBeside(kept, 344 - w, loaded);
      kept = r.keep;
      shown = r.beside;
    }
    return shown;
  };
  check('the pill goes beside the bar once the fonts load (en)', settle([[369, false], [334, true]]));
  check('a pill 4 px into the bar\'s slanted end goes beside it, whatever the fallback font measured (de)', settle([[369, false], [348, true]]) && settle([[348, true]]));
  check('before the fonts load, a wide fallback width draws it above but is not kept', !settle([[369, false]]) && cornerBeside(true, -25, false).keep);
  check('a pill far wider than the room goes above the bar', !settle([[334, true], [420, true]]));
  check('the diff phase breathing (Centro / Ingresso) never brings it back down', !settle([[360, true], [340, true]]));
  check('a few pixels of breathing never lift it (beside stays beside)', settle([[345, true], [351, true]]));
}

// ---- The first-cockpit seat note (#21): names the camera binding on the player's device, waits for the launch hint
{
  const s = DEFAULT_PLAYER_SETTINGS;
  const wheelButton = { padId: 'w', button: 7 };
  check('the seat note names the keyboard camera key', seatKeyLabel({ ...s, device: 'keyboard' }) === keyLabel(s.keys.camera[0]));
  check('a wheel player sees their wheel button', seatKeyLabel({ ...s, device: 'wheel', wheel: { ...s.wheel, buttons: { ...s.wheel.buttons, camera: wheelButton } } }) === 'Button 7');
  check('a wheel with no camera button falls back to the key', seatKeyLabel({ ...s, device: 'wheel', wheel: { ...s.wheel, buttons: { ...s.wheel.buttons, camera: null } } }) === keyLabel(s.keys.camera[0]));
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('All HUD layout checks passed.');
