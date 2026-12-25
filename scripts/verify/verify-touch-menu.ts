/**
 * Headless checks of the menu button a touch screen gets while no touch driving controls are up
 * (src/components/hud/TouchMenuButton.tsx): a small named icon button in a top corner, never in the middle of the view,
 * that fades only while a controller, a wheel or the keys drive a moving car, and the room each layout leaves for it.
 *
 *   npx tsx scripts/verify/verify-touch-menu.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TOUCH_MENU_FADE_MS, TOUCH_MENU_ROOM, TouchMenuButton, touchMenuMayFade } from '../../src/components/hud/TouchMenuButton';
import { simTelemetryLayout } from '../../src/components/hud/sim-telemetry-painter';
import { anchor, hudPartMoved, setActiveHudParts } from '../../src/components/hud/styles/hud-style-parts';
import { phoneHudLayout } from '../../src/lib/settings/phone-hud';
import type { CarTelemetry } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- When it may fade

const car = (drivingInput: CarTelemetry['drivingInput'], speedKmh: number, aiAutopilot = false) => ({ drivingInput, speedKmh, aiAutopilot });
for (const input of ['controller', 'wheel', 'keyboard'] as const) {
  check(`fades: ${input} driving`, touchMenuMayFade(car(input, 120)) && touchMenuMayFade(car(input, -20)));
  check(`stays: ${input}, the car standing`, !touchMenuMayFade(car(input, 0)) && !touchMenuMayFade(car(input, 4.9)));
}
check('stays: a finger drives (a touch-only player keeps it)', !touchMenuMayFade(car('touch', 120)));
check('stays: nothing drives yet, or the pad unplugged', !touchMenuMayFade(car(undefined, 120)));
check('stays: the autopilot drives', !touchMenuMayFade(car('wheel', 120, true)));
check('about 4 seconds of driving', TOUCH_MENU_FADE_MS === 4000, `${TOUCH_MENU_FADE_MS} ms`);

// ---- The button itself

for (const corner of ['left', 'right'] as const) {
  const html = renderToStaticMarkup(React.createElement(TouchMenuButton, { label: 'Menu', corner, mayFade: true, onPress: () => {} }));
  check(`${corner}: named, an icon with no words`, html.includes('aria-label="Menu"') && !/>[^<]*[A-Za-z][^<]*</.test(html));
  check(`${corner}: 44 px to the touch`, /<button[^>]*class="[^"]*\bsize-11\b/.test(html));
  check(`${corner}: in that top corner of the safe frame`, new RegExp(`class="absolute top-3 [^"]*\\b${corner}-4\\b`).test(html) && !/left-1\/2|translate/.test(html.slice(0, html.indexOf('<button'))));
  check(`${corner}: up when first drawn; the performance overlay keeps off it`, html.includes('data-hud-avoid') && !html.includes('data-faded'));
}

// ---- The room for it

const css = readFileSync('src/app/globals.css', 'utf8');
check(
  'the corner group under it starts below the button',
  TOUCH_MENU_ROOM >= 44 && css.includes(`[data-hud-menu-room] [data-hud-top-right]:not([style*="translate("]) {\n  margin-top: ${TOUCH_MENU_ROOM}px;\n}`),
);

const styles = 'src/components/hud/styles';
// (the Phone HUD has the button on its left, in the touch pause button's place)
const layouts = readdirSync(styles).filter((f) => /Hud\.tsx$/.test(f) && f !== 'PhoneHud.tsx');
let groups = 0;
const unmarked: string[] = [];
for (const file of layouts) {
  const source = readFileSync(`${styles}/${file}`, 'utf8');
  for (const at of source.matchAll(/anchor\(\w+, "top right"\)|\.\.\.atTopRight\b|\.\.\.topRight\b/g)) {
    if (/const \w+ = $/.test(source.slice(0, at.index))) continue;
    groups++;
    if (!source.slice(source.lastIndexOf('<div', at.index), at.index).includes('data-hud-top-right')) unmarked.push(`${file}:${source.slice(0, at.index).split('\n').length}`);
  }
}
check('every layout marks its top-right group', groups >= 15 && unmarked.length === 0, unmarked.join(', ') || `${groups} groups`);

for (const [w, h] of [[844, 390], [390, 844], [667, 375]]) {
  const plain = phoneHudLayout(w, h, 1, false);
  const room = phoneHudLayout(w, h, 1, false, h, true);
  check(`Phone HUD ${w}x${h}: the place and tyres start under the button`, plain.leftTop === 12 && room.leftTop >= 12 + 44 && room.tyreTop >= 12 + 44, `${plain.leftTop} → ${room.leftTop}`);
}

// A part the player has moved keeps its saved place: it is told by the translate `anchor` gives it, which the CSS rule
// above passes over, and the Phone HUD takes the button's step back off it
check('unmoved: no translate, takes the step', !String(anchor(1, 'top right').transform).includes('translate(') && !hudPartMoved('top right'));
setActiveHudParts({ 'top-right': { x: 0, y: 3, scale: 1 }, 'top-left': { x: 0, y: 0, scale: 1.2 } });
check('moved: translated, keeps its place', String(anchor(1, 'top right').transform).includes('translate(') && hudPartMoved('top right'));
check('only resized: not moved', !hudPartMoved('top left'));
setActiveHudParts(undefined);
check('the Phone HUD knows the step it took', phoneHudLayout(844, 390, 1, false, 390, true).menuStep === 52 && phoneHudLayout(844, 390, 1, false).menuStep === 0 && phoneHudLayout(844, 390, 1, true, 390, true).menuStep === 0);
const phoneSource = readFileSync(`${styles}/PhoneHud.tsx`, 'utf8');
check('... and takes it off both boxes of the left side when moved', phoneSource.includes('top: topOf(leftTop, "top left")') && phoneSource.includes('top: topOf(tyreTop, "center left")'));

for (const w of [800, 1180, 1536]) {
  const plain = simTelemetryLayout(w, 820, true);
  const room = simTelemetryLayout(w, 820, true, TOUCH_MENU_ROOM);
  // The button: 16 px in from the right edge, 44 px wide
  check(`Telemetry ${w} px: the tyre plate ends left of the button`, room.tyreGrid.x + room.tyreGrid.w <= w - 16 - 44 && plain.tyreGrid.x === room.tyreGrid.x + TOUCH_MENU_ROOM && room.car.x === plain.car.x);
}

// ---- Where the HUD draws it

const hud = readFileSync('src/components/F1TelemetryHud.tsx', 'utf8');
const drawn = hud.indexOf('<TouchMenuButton');
const column = hud.indexOf('ref={callsRef}');
const panels = hud.indexOf('{hudHidden ? null : (\n      <>');
check('drawn once, outside the top-centre notice column', hud.split('<TouchMenuButton').length === 2 && hud.slice(column, drawn).includes('</div>\n      </div>') && drawn > column);
check('... and with the HUD hidden too', panels > 0 && drawn < panels);
check('... whenever a touch screen has no touch controls', /const menuShown = coarsePointer && !touch && !editMode;/.test(hud) && /\{menuShown && !\(phone && hudMode === "results"\)\s*\? live\(/.test(hud));
check('... except behind a phone\'s results card, which would leave half of it showing', hud.includes('!(phone && hudMode === "results")'));

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nAll touch menu checks passed.');
