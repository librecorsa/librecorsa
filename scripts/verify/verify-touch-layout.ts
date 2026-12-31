/**
 * Headless checks of the touch controls' layout (src/lib/input/touch-layout.ts, issue #228): at 100 %, at the edges
 * and at the bottom every control lands where the overlay drew it before the size settings; from the smallest size to
 * the largest, at any distance from the edge and any height, on phones and tablets either way up (with a notch's safe
 * area too), nothing overlaps the other cluster, the Phone HUD's panels, the overlay's own buttons or tilt's readout;
 * a 13-inch and an 11-inch tablet get the full 150 % with every driving button an F1 car shows; the distance and
 * height run as far as they can and no further; and the three settings are saved, clamped and kept on the device.
 * The Phone HUD's track map (off by default) sits between the dash and the clock or gives way, and its dots move with
 * no render. The pit and car sheet the tyre panel opens keeps off every control and panel, the notices it moves never
 * land on a control, and there is none under the start lights. In headless Chromium (where there is one): a second
 * finger opens it and chooses while a thumb stays down on a pedal, it shuts, and the pit call fits the notice column.
 *
 *   node scripts/verify/run-verify.mjs touch-layout
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { phoneHudLayout } from '../../src/lib/settings/phone-hud';
import { NOTICE_BAND, NOTICE_MIN, noticesBesideSheet, openTouchMfd, touchMfdOffered } from '../../src/lib/input/touch-mfd';
import {
  TOUCH_CHROME,
  TOUCH_NOTE_MIN,
  TOUCH_PART_MARGIN,
  TOUCH_TARGET_MIN,
  clampTouchPart,
  fitTouchLayout,
  fitTouchLayouts,
  placeTouchParts,
  touchPartBoxes,
  touchPartFromFit,
  touchPartOf,
  touchButtonItems,
  touchButtonPart,
  touchStackKeepsTop,
  touchPartSide,
  type TouchClusters,
  type TouchPartsContext,
  phoneHudKeepOuts,
  touchButtonRows,
  touchButtonSlots,
  touchClusters,
  touchMetrics,
  touchStackCollides,
  type Box,
  type SafeInsets,
  type TouchCarButtons,
  type TouchFit,
  type TouchFitInput,
} from '../../src/lib/input/touch-layout';
import {
  TOUCH_WHEEL_LOCK_DEG,
  deltaAngleDeg,
  stepWheelAngleDeg,
  wheelAngleToSteer,
  wheelLockDeg,
} from '../../src/lib/input/touch-wheel';
import { touchPresetOf, withTouchPreset } from '../../src/lib/settings/touch-presets';
import {
  DEFAULT_TOUCH_SETTINGS,
  TOUCH_SIZE_MAX,
  TOUCH_SIZE_MIN,
  parsePlayerSettings,
  type TouchLayout,
} from '../../src/lib/settings/player-settings';
import {
  TOUCH_BUTTON_IDS,
  TOUCH_PART_IDS,
  TOUCH_PART_SCALE_MAX,
  TOUCH_PART_SCALE_MIN,
  parseTouchParts,
  touchOrientation,
  touchPartsMoved,
  withTouchLayoutParts,
  isTouchButtonId,
  type TouchLayoutParts,
  type TouchPartId,
} from '../../src/lib/settings/touch-parts';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

const NO_SAFE: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };
/** A notched phone on its side: the notch's side and the far side both kept clear, the home indicator under */
const NOTCH_SAFE: SafeInsets = { top: 0, right: 47, bottom: 21, left: 47 };
const F1: TouchCarButtons = { autoGearbox: false, hasErs: true, hasAero: true, headlights: true };
const PLAIN: TouchCarButtons = { autoGearbox: true, hasErs: false, hasAero: false, headlights: false };

interface Case {
  width: number;
  height: number;
  safe?: SafeInsets;
  layout: TouchLayout;
  tilt?: boolean;
  tiltNote?: boolean;
  car?: TouchCarButtons;
  hudScale?: number | null;
  size?: number;
  inset?: number;
  lift?: number;
}

function inputOf(c: Case): TouchFitInput {
  const safe = c.safe ?? NO_SAFE;
  const tilt = Boolean(c.tilt);
  const m = touchMetrics(c.width, c.height);
  const clusters = touchClusters(m, { layout: c.layout, tilt, tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, tilt) });
  const hudScale = c.hudScale === undefined ? 1 : c.hudScale;
  const keepOuts = [TOUCH_CHROME, ...(hudScale === null ? [] : phoneHudKeepOuts(c.width, c.height, safe, hudScale))];
  return { width: c.width, height: c.height, safe, clusters, keepOuts, size: c.size ?? 1, inset: c.inset ?? 0, lift: c.lift ?? 0 };
}
const fit = (c: Case) => fitTouchLayout(inputOf(c));

const round = (b: Box) => [b.x, b.y, b.w, b.h].map((v) => Math.round(v * 10) / 10).join(',');
const boxOf = (f: TouchFit, id: string, side?: string) => f.items.find((it) => it.id === id && (!side || it.side === side))?.box;
const overlaps = (a: Box, b: Box, gap = 0) =>
  a.x < b.x + b.w + gap - 1e-6 && b.x < a.x + a.w + gap - 1e-6 && a.y < b.y + b.h + gap - 1e-6 && b.y < a.y + a.h + gap - 1e-6;
const clearance = (a: Box, b: Box) => Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w), b.y - (a.y + a.h), a.y - (b.y + b.h));

// ---- Every size, distance and height: nothing overlaps

const SCREENS: { name: string; width: number; height: number; safe?: SafeInsets }[] = [
  { name: 'phone 844x390', width: 844, height: 390 },
  { name: 'notched phone 932x430', width: 932, height: 430, safe: NOTCH_SAFE },
  { name: 'small phone 667x375', width: 667, height: 375 },
  { name: 'portrait phone 390x844', width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 } },
  { name: 'small portrait phone 360x740', width: 360, height: 740 },
  { name: '13" tablet 1366x1024', width: 1366, height: 1024 },
  { name: '11" tablet 1180x820', width: 1180, height: 820, safe: { top: 24, right: 0, bottom: 20, left: 0 } },
  { name: 'portrait tablet 1024x1366', width: 1024, height: 1366 },
];
const SIZES = [TOUCH_SIZE_MIN, 0.85, 1, 1.2, 1.35, TOUCH_SIZE_MAX];
const SHARES = [0, 0.5, 1];

let placements = 0;
for (const screen of SCREENS) {
  const issues: string[] = [];
  for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
    for (const mode of ['plain', 'tilt', 'note'] as const) {
      for (const car of [F1, PLAIN]) {
        for (const hudScale of [1, 1.25, null]) {
          const base: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', car, hudScale };
          const input = inputOf(base);
          const at100 = fitTouchLayout(input);
          for (const size of SIZES) {
            for (const inset of SHARES) {
              for (const lift of SHARES) {
                const f = fitTouchLayout({ ...input, size, inset, lift });
                placements++;
                const tag = `${layout}/${mode}/${car === F1 ? 'f1' : 'plain'}/hud ${hudScale}/size ${size} inset ${inset} lift ${lift}`;
                const frameW = screen.width - input.safe.left - input.safe.right;
                const frameH = screen.height - input.safe.top - input.safe.bottom;
                const controls = f.items.filter((it) => it.side !== 'centre');
                const centre = f.items.find((it) => it.side === 'centre');
                for (const it of controls) {
                  const b = it.box;
                  if (b.x < 16 - 1e-6 || b.x + b.w > frameW - 16 + 1e-6 || b.y < 8 - 1e-6 || b.y + b.h > frameH - 16 + 1e-6) issues.push(`${tag}: ${it.id} off the screen`);
                  // Only what the 100 % layout already touched may touch at another size
                  for (const k of input.keepOuts) {
                    const was = at100.items.find((a) => a.id === it.id && a.side === it.side)!.box;
                    if (overlaps(b, k, 8) && !overlaps(was, k, 8)) issues.push(`${tag}: ${it.id} over a HUD panel ${round(k)}`);
                  }
                  // Tilt's readout keeps its 8 px, or on a screen where 100 % has the pedals closer, never less than that
                  if (centre) {
                    const was = at100.items.find((a) => a.id === it.id && a.side === it.side)!.box;
                    if (clearance(b, centre.box) < Math.min(8, clearance(was, centre.box)) - 1e-6) issues.push(`${tag}: ${it.id} over tilt's readout`);
                  }
                }
                for (const l of controls.filter((it) => it.side === 'left')) {
                  for (const r of controls.filter((it) => it.side === 'right')) {
                    const wasL = at100.items.find((a) => a.id === l.id && a.side === 'left')!.box;
                    const wasR = at100.items.find((a) => a.id === r.id && a.side === 'right')!.box;
                    if (clearance(l.box, r.box) < Math.min(12, clearance(wasL, wasR)) - 1e-6) issues.push(`${tag}: ${l.id} into ${r.id}`);
                  }
                }
                if (f.scale > size + 1e-9 && size >= 1) issues.push(`${tag}: drawn bigger than asked`);
                if (size <= 1 && f.scale !== size && !f.sizeCapped) issues.push(`${tag}: smaller size not kept`);
                // The note keeps its least width, or what the 100 % layout gave it on a screen too narrow for that
                if (mode === 'note' && f.noteMaxW.left < Math.min(TOUCH_NOTE_MIN, at100.noteMaxW.left)) issues.push(`${tag}: no room for the tilt note`);
                if (mode === 'tilt' && f.noteMaxW.centre < Math.min(TOUCH_NOTE_MIN, at100.noteMaxW.centre)) issues.push(`${tag}: no room for the tilt note between the pedals`);
              }
            }
          }
        }
      }
    }
  }
  check(`${screen.name}: nothing overlaps at any size, distance or height`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
console.log(`      (${placements} placements)`);

// ---- Small sizes keep what a finger and an eye need (docs/DESIGN.md)

{
  const issues: string[] = [];
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        const f = fit({ ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', size: TOUCH_SIZE_MIN });
        const m = touchMetrics(screen.width, screen.height);
        for (const it of f.items) {
          if ((it.id === 'buttons' || it.id === 'shiftUp' || it.id === 'shiftDown') && m.button * it.scale < 44 - 1e-6) issues.push(`${screen.name} ${layout}/${mode}: ${it.id} ${m.button * it.scale} px`);
          if (it.id === 'note' && it.scale < 1) issues.push(`${screen.name} ${layout}/${mode}: tilt note at ${it.scale}`);
          if (['steer', 'pedals', 'brake', 'throttle'].includes(it.id) && Math.min(it.box.w, it.box.h) < 44 - 1e-6) issues.push(`${screen.name} ${layout}/${mode}: ${it.id} ${round(it.box)}`);
        }
      }
    }
  }
  check('at 70 %: no control under 44 px, round buttons included; the tilt note at full size', issues.length === 0, issues.slice(0, 3).join(' | '));
}

// ---- What the sizes give

const screenNamed = (name: string) => SCREENS.find((sc) => sc.name.startsWith(name))!;
for (const screen of [screenNamed('13"'), screenNamed('11"')]) {
  const sizes = (['sliders', 'buttons'] as const).flatMap((layout) =>
    [false, true].map((tilt) => fit({ ...screen, layout, tilt, size: TOUCH_SIZE_MAX, inset: 1, lift: 1 })),
  );
  check(`${screen.name}: the full 150 % with every F1 button, moved fully in and up`, sizes.every((f) => f.scale === TOUCH_SIZE_MAX), sizes.map((f) => f.scale).join(','));
  const lifted = fit({ ...screen, layout: 'sliders', size: TOUCH_SIZE_MAX, lift: 1 });
  check(`${screen.name}: at 150 % the pedals still rise a third of the screen or more`, lifted.lift >= screen.height / 3, `${lifted.lift} px`);
}
{
  const phone = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX, car: PLAIN });
  check('phone, a car with one driving button: the full 150 %', phone.scale === TOUCH_SIZE_MAX, String(phone.scale));
  const f1 = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX });
  check('phone, an F1 car: as big as fits under race control\'s notices, said so', f1.sizeCapped && f1.scale > 1.2 && f1.scale < TOUCH_SIZE_MAX, String(f1.scale));
  const small = fit({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MIN });
  check('phone: 70 % is always 70 %', small.scale === TOUCH_SIZE_MIN && !small.sizeCapped);
  const portrait = fit({ width: 390, height: 844, layout: 'sliders', size: TOUCH_SIZE_MAX });
  check('portrait phone: no bigger than the width allows', portrait.sizeCapped && portrait.scale < 1.05, String(portrait.scale));
}

// ---- Distance from edge and height: as far as they go, and no further

{
  const hud = phoneHudLayout(568, 320, 1.5, true);
  check('at maximum size a short phone has room for two compact decisions above the shift buttons',
    hud.noticeWidth >= 248 * hud.noticeScale && hud.noticeTop + 62 * hud.noticeScale <= 124);
}

for (const screen of [screenNamed('phone 844'), screenNamed('13"'), screenNamed('11"')]) {
  const c: Case = { ...screen, layout: 'sliders', size: 1.2 };
  const full = fit({ ...c, inset: 1, lift: 1 });
  const input = inputOf(c);
  // One px further up, or in, runs a control into something
  const blocked = (dx: number, dy: number) => {
    const moved = full.items
      .filter((it) => it.side !== 'centre')
      .map((it) => ({ ...it, box: { ...it.box, x: it.box.x + (it.side === 'left' ? dx : -dx), y: it.box.y + dy } }));
    return moved.some(
      (it) =>
        it.box.y < 8 ||
        input.keepOuts.some((k) => overlaps(it.box, k, 8)) ||
        moved.some((o) => o.side !== it.side && overlaps(it.box, o.box, 12)),
    );
  };
  check(`${screen.name}: full height is the most the controls can rise`, full.lift === full.liftMax && full.liftMax > 0, `${full.lift}/${full.liftMax}`);
  check(`${screen.name}: full distance is the most they can move in at that height`, full.inset === full.insetMax && full.insetMax > 0, `${full.inset}/${full.insetMax}`);
  check(`${screen.name}: one px further in runs into something`, blocked(1, 0));
  check(`${screen.name}: one px higher (at the edges) runs into something`, (() => {
    const edge = fit({ ...c, lift: 1 });
    const moved = edge.items.filter((it) => it.side !== 'centre').map((it) => ({ ...it, box: { ...it.box, y: it.box.y - 1 } }));
    return moved.some((it) => it.box.y < 8 || input.keepOuts.some((k) => overlaps(it.box, k, 8)) || moved.some((o) => o.side !== it.side && overlaps(it.box, o.box, 12)));
  })());
  const halves = fit({ ...c, inset: 0.5, lift: 0.5 });
  check(`${screen.name}: half way is half the room`, Math.abs(halves.lift - full.liftMax / 2) <= 1, `${halves.lift} of ${full.liftMax}`);
  let monotonic = true;
  let prev = -1;
  for (let share = 0; share <= 1.0001; share += 0.05) {
    const l = fit({ ...c, lift: share }).lift;
    if (l < prev) monotonic = false;
    prev = l;
  }
  check(`${screen.name}: more height never lowers the controls`, monotonic);
}
{
  // A panel in the way: the controls stop under it rather than jump past it
  const c: Case = { width: 1366, height: 1024, layout: 'sliders', hudScale: null };
  const input = inputOf(c);
  const shelf: Box = { x: 900, y: 500, w: 466, h: 40 };
  const f = fitTouchLayout({ ...input, keepOuts: [...input.keepOuts, shelf], lift: 1 });
  const top = Math.min(...f.items.filter((it) => it.side === 'right').map((it) => it.box.y));
  check('a HUD panel above the pedals: they rise to just under it, not past it', top >= shelf.y + shelf.h + 8 && top <= shelf.y + shelf.h + 10, `top ${top}`);
  const under: Box = { x: 1100, y: 900, w: 200, h: 60 };
  const g = fitTouchLayout({ ...input, keepOuts: [...input.keepOuts, under], size: 1.5, lift: 1, inset: 1 });
  check('a panel the 100 % pedals already cover (a third-party layout) holds nothing back', g.scale === 1.5 && g.lift > 400);
}
{
  const f = fit({ width: 844, height: 390, layout: 'sliders', size: Number.NaN, inset: Number.NaN, lift: 7 });
  check('a bad size or share falls back or clamps', f.scale === 1 && f.inset === 0 && f.lift === f.liftMax);
}

// ---- Placed in the layout editor (touch-parts.ts, #292)

/** The context a placement is worked out in: the car's clusters, the widest the car could get, the safe frame */
function partsCtx(c: Case): { input: TouchFitInput; ctx: TouchPartsContext; f: TouchFit } {
  const input = inputOf(c);
  const tilt = Boolean(c.tilt);
  const m = touchMetrics(c.width, c.height);
  const widest: TouchClusters = touchClusters(m, {
    layout: c.layout,
    tilt,
    tiltNote: Boolean(c.tiltNote),
    slots: touchButtonSlots({ autoGearbox: (c.car ?? F1).autoGearbox, hasErs: true, hasAero: true, headlights: true }, tilt),
  });
  const f = fitTouchLayout(input);
  return { input, ctx: { clusters: input.clusters, widest, frame: f.frame }, f };
}
const partsUsed = (ctx: TouchPartsContext) =>
  TOUCH_PART_IDS.filter((id) => [...ctx.clusters.left.map((it) => touchPartOf(it.id, 'left')), ...ctx.clusters.right.map((it) => touchPartOf(it.id, 'right'))].includes(id));
/** Within a quarter of a pixel: a part is saved to a hundredth of a percent */
const near = (a: Box, b: Box) => Math.abs(a.x - b.x) < 0.25 && Math.abs(a.y - b.y) < 0.25 && Math.abs(a.w - b.w) < 0.25 && Math.abs(a.h - b.h) < 0.25;
const sameItems = (a: TouchFit, b: TouchFit) => a.items.length === b.items.length && a.items.every((it, i) => it.id === b.items[i].id && near(it.box, b.items[i].box) && Math.abs(it.scale - b.items[i].scale) < 1e-3);

{
  // No part, or parts the controls up now do not use: today's layout, the very same object
  const issues: string[] = [];
  let n = 0;
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX]) {
          for (const share of SHARES) {
            const c: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', size, inset: share, lift: share };
            const { input, ctx } = partsCtx(c);
            const f = fitTouchLayout(input);
            n++;
            if (placeTouchParts(f, ctx, undefined) !== f || placeTouchParts(f, ctx, {}) !== f) issues.push(`${screen.name} ${layout}/${mode}: no parts moved something`);
            const other: TouchLayoutParts = mode === 'tilt' ? { steer: { x: 10, y: -10, scale: 1.4 }, pedals: { x: -10, y: -10, scale: 1.4 } } : { brake: { x: 10, y: -10, scale: 1.4 }, gearButtons: { x: 5, y: -5, scale: 1 } };
            if (placeTouchParts(f, ctx, other) !== f) issues.push(`${screen.name} ${layout}/${mode}: another arrangement's parts moved something`);
            // A part taken from the fit (the editor's first touch of a cluster) puts it back where it was
            const fromFit: TouchLayoutParts = {};
            for (const id of partsUsed(ctx)) fromFit[id] = touchPartFromFit(f, ctx, id) ?? undefined;
            const g = placeTouchParts(f, ctx, fromFit);
            if (!sameItems(f, g)) issues.push(`${screen.name} ${layout}/${mode} size ${size} share ${share}: a cluster jumped when first touched`);
          }
        }
      }
    }
  }
  check(`no parts: the layout exactly as before (${n} layouts); a first touch moves nothing`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
{
  // Anywhere, at any size: every cluster stays inside the safe frame (so out of the home indicator), at its widest row
  const issues: string[] = [];
  let n = 0;
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const mode of ['plain', 'tilt', 'note'] as const) {
        for (const car of [F1, PLAIN]) {
          const c: Case = { ...screen, layout, tilt: mode === 'tilt', tiltNote: mode === 'note', car };
          const { ctx, f } = partsCtx(c);
          const wide = partsCtx({ ...c, car: { ...car, hasErs: true, hasAero: true, headlights: true } });
          for (const id of partsUsed(ctx)) {
            for (const x of [-100, -37, 0, 41, 100]) {
              for (const y of [-100, -20, 0, 100]) {
                for (const scale of [TOUCH_PART_SCALE_MIN, 1, 1.5, TOUCH_PART_SCALE_MAX]) {
                  n++;
                  const parts: TouchLayoutParts = { [id]: { x, y, scale } };
                  const placed = placeTouchParts(f, ctx, parts);
                  // The same part with every button the car can show must fit too
                  const widePlaced = placeTouchParts(wide.f, { ...wide.ctx, clusters: ctx.widest }, parts);
                  for (const fitted of [placed, widePlaced]) {
                    for (const it of fitted.items) {
                      if (touchPartOf(it.id, it.side) !== id) continue;
                      const b = it.box;
                      const M = TOUCH_PART_MARGIN - 1e-6;
                      if (b.x < M || b.y < M || b.x + b.w > f.frame.W - M || b.y + b.h > f.frame.H - M) issues.push(`${screen.name} ${layout}/${mode} ${id} at ${x},${y} ×${scale}: ${it.id} ${round(b)} off the frame ${f.frame.W}x${f.frame.H}`);
                      if ((it.id === 'buttons' || it.id === 'shiftUp' || it.id === 'shiftDown') && touchMetrics(screen.width, screen.height).button * it.scale < 44 - 1e-6) issues.push(`${screen.name} ${id} ×${scale}: ${it.id} under 44 px`);
                      if (overlaps(b, TOUCH_CHROME)) issues.push(`${screen.name} ${layout}/${mode} ${id} at ${x},${y} ×${scale}: ${it.id} ${round(b)} over Pause / Camera`);
                      if (it.id === 'note' && it.scale < 1) issues.push(`${screen.name} ${id} ×${scale}: tilt note shrunk`);
                    }
                  }
                  const once = clampTouchPart(ctx, id, parts[id]!);
                  const twice = clampTouchPart(ctx, id, once);
                  if (JSON.stringify(once) !== JSON.stringify(twice)) issues.push(`${screen.name} ${id}: clamping twice moved it again`);
                }
              }
            }
          }
        }
      }
    }
  }
  check(`placed anywhere at any size (${n} placements): inside the safe frame, off Pause and Camera, buttons 44 px or more`, issues.length === 0, issues.slice(0, 3).join(' | '));
}
{
  const c: Case = { width: 844, height: 390, safe: NOTCH_SAFE, layout: 'sliders' };
  const { input, ctx, f } = partsCtx(c);
  const parts: TouchLayoutParts = { pedals: { x: -20, y: -25, scale: 1.3 } };
  const a = placeTouchParts(fitTouchLayout({ ...input, size: TOUCH_SIZE_MIN }), ctx, parts);
  const b = placeTouchParts(fitTouchLayout({ ...input, size: TOUCH_SIZE_MAX, inset: 1, lift: 1 }), ctx, parts);
  check('a placed cluster stays put whatever Size, Distance and Height say', round(boxOf(a, 'pedals')!) === round(boxOf(b, 'pedals')!), `${round(boxOf(a, 'pedals')!)} vs ${round(boxOf(b, 'pedals')!)}`);
  check('… while the clusters left where they were still follow them', round(boxOf(a, 'steer')!) !== round(boxOf(b, 'steer')!));
  const home = boxOf(placeTouchParts(f, ctx, { pedals: { x: 0, y: 0, scale: 1 } }), 'pedals')!;
  const moved = boxOf(placeTouchParts(f, ctx, parts), 'pedals')!;
  check('a part moves its bottom-right corner by a share of the safe frame', Math.abs(moved.x + moved.w - (home.x + home.w - 0.2 * f.frame.W)) < 0.01 && Math.abs(moved.y + moved.h - (home.y + home.h - 0.25 * f.frame.H)) < 0.01);
  check('… and grows from that corner', Math.abs(moved.w - 1.3 * home.w) < 0.01 && Math.abs(moved.h - 1.3 * home.h) < 0.01);
  // An automatic gearbox: the tilt note over the steering, as ever
  const autoNote = { ...c, tiltNote: true, car: { ...F1, autoGearbox: true } };
  const steer = placeTouchParts(fit(autoNote), partsCtx(autoNote).ctx, { steer: { x: 30, y: -40, scale: 0.8 } });
  const pad = boxOf(steer, 'steer')!;
  const note = boxOf(steer, 'note')!;
  check('the tilt note goes with the steering, over it', Math.abs(note.x - pad.x) < 0.01 && note.y + note.h < pad.y && pad.y - (note.y + note.h) < 12 && steer.noteMaxW.left > 0);
  // A manual one with Shift down over the steering (#396): beside it on its inner side, or over Shift down's row on a
  // narrow portrait phone
  const manualSteer = placeTouchParts(fit({ ...c, tiltNote: true }), partsCtx({ ...c, tiltNote: true }).ctx, { steer: { x: 30, y: -40, scale: 0.8 } });
  const mPad = boxOf(manualSteer, 'steer')!;
  const mNote = boxOf(manualSteer, 'note')!;
  check('… beside it on its inner side with Shift down over it', Math.abs(mNote.x - (mPad.x + mPad.w + 8)) < 0.01 && mNote.y > mPad.y && mNote.y + mNote.h < mPad.y + mPad.h && manualSteer.noteMaxW.left >= TOUCH_NOTE_MIN);
  const tall = { width: 390, height: 844, layout: 'sliders' as const, tiltNote: true };
  const tallFit = fit(tall);
  const tallNote = boxOf(tallFit, 'note')!;
  const tallDown = boxOf(tallFit, 'shiftDown')!;
  check('… and over Shift down\'s row on a narrow portrait phone', Math.abs(tallNote.x - boxOf(tallFit, 'steer')!.x) < 0.01 && tallDown.y - (tallNote.y + tallNote.h) >= 8 - 1e-6 && tallFit.noteMaxW.left >= TOUCH_NOTE_MIN, `${round(tallNote)} over ${round(tallDown)}`);
  const tilt = partsCtx({ ...c, tilt: true });
  const left = placeTouchParts(tilt.f, tilt.ctx, { gearButtons: { x: 10, y: 0, scale: 1 } });
  check('tilt: legacy gearButtons placement still moves shiftDown alone, brake stays', round(boxOf(left, 'brake', 'left')!) === round(boxOf(tilt.f, 'brake', 'left')!) && boxOf(left, 'shiftDown', 'left')!.x > boxOf(tilt.f, 'shiftDown', 'left')!.x + 50);
  // Where these placements drew before the shift buttons split between the thumbs (#396), and must still
  const legacyRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } });
  check('sliders: legacy buttons placement still moves shiftUp, shiftDown and the row together, as before', round(boxOf(legacyRight, 'shiftUp')!) === '536,125.7,48,48' && round(boxOf(legacyRight, 'shiftDown')!) === '480,125.7,48,48' && round(boxOf(legacyRight, 'buttons')!) === '256,125.7,216,48', `${round(boxOf(legacyRight, 'shiftUp')!)} ${round(boxOf(legacyRight, 'shiftDown')!)}`);
  const postSplitRight = placeTouchParts(f, ctx, { buttons: { x: -20, y: -15, scale: 1 } }, { legacyShifts: false });
  check('sliders: post-split buttons placement leaves shiftUp and shiftDown in place', round(boxOf(postSplitRight, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(postSplitRight, 'shiftDown')!) === round(boxOf(f, 'shiftDown')!) && round(boxOf(postSplitRight, 'buttons')!) === '256,125.7,216,48');
  const movedDown = placeTouchParts(f, ctx, { shiftDown: { x: -40, y: -10, scale: 1 } });
  check('sliders: shiftDown moves independently of shiftUp and driving buttons (#364)', round(boxOf(movedDown, 'shiftDown')!) === '330,144.1,48,48' && round(boxOf(movedDown, 'shiftUp')!) === round(boxOf(f, 'shiftUp')!) && round(boxOf(movedDown, 'buttons')!) === round(boxOf(f, 'buttons')!), round(boxOf(movedDown, 'shiftDown')!));
  const boxes = touchPartBoxes(placeTouchParts(f, ctx, parts));
  check('the editor frames each cluster: steering, pedals, shift up, shift down, driving buttons', Object.keys(boxes).sort().join(',') === 'buttons,pedals,shiftDown,shiftUp,steer' && round(boxes.pedals!) === round(moved));
  // A layout made with a one-button car keeps a six-button car's row on screen
  const plain = partsCtx({ ...c, car: PLAIN });
  const far = placeTouchParts(plain.f, plain.ctx, { buttons: { x: -100, y: 0, scale: 1 } });
  const row = boxOf(far, 'buttons')!;
  // An automatic gearbox's widest: reverse, Boost, Overtake, active aero and the headlamp
  const widestRow = touchMetrics(844, 390).button * 5 + 8 * 4;
  check('the driving buttons are kept on screen at the widest row the car could show', row.x + row.w - widestRow >= TOUCH_PART_MARGIN - 1e-6, `${row.x + row.w - widestRow}`);
}
{
  // Kept per orientation, saved on the device, clamped, malformed dropped
  check('a phone on its side and stood up keep their own placements', touchOrientation(844, 390) === 'landscape' && touchOrientation(390, 844) === 'portrait' && touchOrientation(1024, 1024) === 'landscape');
  const landscape: TouchLayoutParts = { pedals: { x: -12.346, y: -20, scale: 1.25 }, steer: { x: 0, y: 0, scale: 1 } };
  const parts = withTouchLayoutParts({}, 'landscape', landscape);
  check('placing in landscape leaves portrait as it comes', touchPartsMoved(parts, 'landscape') && !touchPartsMoved(parts, 'portrait') && touchPartsMoved(parts));
  const saved = parsePlayerSettings(JSON.parse(JSON.stringify({ touch: { mode: 'on', size: 1.2, parts } }))).touch;
  check('placements survive a save and reload, to a hundredth', saved.parts.landscape?.pedals?.x === -12.35 && saved.parts.landscape?.pedals?.scale === 1.25 && saved.size === 1.2);
  check('a part at its 100 % spot is kept (it holds the cluster there at any Size)', saved.parts.landscape?.steer?.scale === 1);
  const bad = parseTouchParts({ landscape: { pedals: { x: 500, y: -500, scale: 9 }, wheel: { x: 1, y: 1, scale: 1 }, steer: { x: 'a', y: 0, scale: 1 } }, sideways: { pedals: { x: 1, y: 1, scale: 1 } }, portrait: {} });
  check('out of range clamped; unknown, malformed and empty dropped', bad.landscape?.pedals?.x === 100 && bad.landscape?.pedals?.y === -100 && bad.landscape?.pedals?.scale === TOUCH_PART_SCALE_MAX && Object.keys(bad.landscape ?? {}).join() === 'pedals' && Object.keys(bad).join() === 'landscape');
  check('a save from before the editor has no placements', Object.keys(parsePlayerSettings({ touch: { mode: 'on', size: 1.3 } }).touch.parts).length === 0 && Object.keys(parsePlayerSettings({}).touch.parts).length === 0);
  check('reset: an orientation emptied is dropped', !('landscape' in withTouchLayoutParts(parts, 'landscape', {})) && !('split' in withTouchLayoutParts(parts, 'landscape', {})));
  const dual = withTouchLayoutParts({ landscape: { buttons: { x: -10, y: 0, scale: 1 } }, portrait: { buttons: { x: -10, y: 0, scale: 1 } } }, 'landscape', { buttons: { x: -12, y: 0, scale: 1 } });
  const dualSaved = parseTouchParts(JSON.parse(JSON.stringify(dual)));
  check('split marker is tracked per orientation so untouched legacy orientations keep their fallback', dualSaved.split?.landscape === true && !dualSaved.split?.portrait);
  check('every cluster has a part id', (['steer', 'note', 'pedals', 'brake', 'throttle', 'shiftUp', 'shiftDown'] as const).every((id) => touchPartOf(id, 'left') !== null) && touchPartOf('buttons', 'left') === ('gearButtons' satisfies TouchPartId) && touchPartOf('buttons', 'right') === 'buttons' && touchPartOf('centre', 'centre') === null);
}

// ---- A manual gearbox splits its shift buttons between the thumbs (discussion #396)

/** Manual cars with short rows: none at all, the headlamp alone, active aero alone */
const MANUAL_BARE: TouchCarButtons = { autoGearbox: false, hasErs: false, hasAero: false, headlights: false };
const MANUAL_CARS: [string, TouchCarButtons][] = [
  ['f1', F1],
  ['bare', MANUAL_BARE],
  ['lamps', { ...MANUAL_BARE, headlights: true }],
  ['aero', { ...MANUAL_BARE, hasAero: true }],
];
const SPLIT_SCREENS: { name: string; width: number; height: number; safe?: SafeInsets }[] = [
  ...SCREENS,
  { name: 'short phone 800x360', width: 800, height: 360 },
  { name: 'tablet 1024x768', width: 1024, height: 768 },
];
const r2 = (v: number) => Math.round(v * 100) / 100;
const box2 = (b: Box) => [b.x, b.y, b.w, b.h].map(r2).join(',');

{
  const issues: Record<'left' | 'inner' | 'throttle' | 'gap' | 'same' | 'hud', string[]> = { left: [], inner: [], throttle: [], gap: [], same: [], hud: [] };
  let n = 0;
  const e = 1e-6;
  for (const screen of SPLIT_SCREENS) {
    const m = touchMetrics(screen.width, screen.height);
    for (const layout of ['sliders', 'wheel'] as const) {
      for (const mode of ['plain', 'note'] as const) {
        for (const [carName, car] of MANUAL_CARS) {
          for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX]) {
            for (const share of [0, 1]) {
              const input = inputOf({ ...screen, layout, tiltNote: mode === 'note', car, size, inset: share, lift: share });
              const f = fitTouchLayout(input);
              n++;
              const tag = `${screen.name} ${layout}/${mode}/${carName} size ${size} share ${share}`;
              const s = f.scale;
              const steer = boxOf(f, 'steer', 'left')!;
              const down = boxOf(f, 'shiftDown', 'left');
              const up = boxOf(f, 'shiftUp', 'right');
              const pedals = boxOf(f, 'pedals', 'right')!;
              const row = boxOf(f, 'buttons', 'right');
              // Shift down over the steering at its inner end, a slider's no further in than a wheel's, for the left
              // thumb; none left on the right
              const reach = steer.x + Math.min(steer.w, s * m.wheelSize);
              const over = down ? down.w - s * m.button : 0;
              if (!down || boxOf(f, 'shiftDown', 'right') || down.y + down.h > steer.y || down.x < steer.x - e || Math.abs(down.x + down.w - over - reach) > e) {
                issues.left.push(`${tag}: shiftDown ${down ? round(down) : 'missing'} vs steering ${round(steer)}`);
              }
              // Shift up at the row's inner end, the end nearest the middle of the screen ...
              if (!up || (row && up.x > row.x + e)) issues.inner.push(`${tag}: shiftUp ${up ? round(up) : 'missing'} vs row ${row ? round(row) : '-'}`);
              // ... and never over the throttle, the pedal pair's outer half, however short the car's row
              const throttleX = pedals.x + pedals.w - s * m.pedalW;
              if (up && up.x + up.w > throttleX - e) issues.throttle.push(`${tag}: shiftUp ${round(up)} over the throttle from x ${throttleX.toFixed(1)}`);
              // ... nor over the brake's top edge, where a thumb braking fully rests: over either pedal only a whole
              // button clear of it (a narrow portrait phone's row line)
              if (up && up.x + up.w > pedals.x + e && up.x < pedals.x + pedals.w - e && pedals.y - (up.y + up.h) < s * (m.button + m.thumbGap) - e) {
                issues.throttle.push(`${tag}: shiftUp ${round(up)} over the pedals ${round(pedals)}, ${(pedals.y - up.y - up.h).toFixed(1)} px off`);
              }
              // A thumb's gap from the pedals up to the row, and from the steering up to Shift down
              for (const b of [up, row]) {
                if (b && pedals.y - (b.y + b.h) < m.thumbGap * s - e) issues.gap.push(`${tag}: ${round(b)} ${(pedals.y - b.y - b.h).toFixed(1)} px off the pedals`);
              }
              if (down && steer.y - (down.y + down.h) < m.thumbGap * s - e) issues.gap.push(`${tag}: shiftDown ${(steer.y - down.y - down.h).toFixed(1)} px off the steering`);
              // Nothing in a cluster on anything else in it, the tilt note included: a button gap apart at the least
              // (the gap between two driving buttons, at their smallest)
              const least = (m.buttonGap * TOUCH_TARGET_MIN) / m.button;
              for (const side of ['left', 'right'] as const) {
                const its = f.items.filter((it) => it.side === side);
                for (let i = 0; i < its.length; i++) {
                  for (let j = i + 1; j < its.length; j++) {
                    if (clearance(its[i].box, its[j].box) < least - e) issues.same.push(`${tag}: ${its[i].id} ${round(its[i].box)} on ${its[j].id} ${round(its[j].box)}`);
                  }
                }
              }
              // At 100 % and 150 % the fit keeps every control off the Phone HUD's panels and Pause / Camera
              if (size >= 1) {
                for (const it of f.items) for (const k of input.keepOuts) if (overlaps(it.box, k, 8)) issues.hud.push(`${tag}: ${it.id} ${round(it.box)} on ${round(k)}`);
              }
            }
          }
        }
      }
    }
  }
  console.log(`      (${n} manual layouts with the slider or the wheel)`);
  check('manual, slider or wheel: Shift down over the steering, at its inner end (a slider\'s no further in than a wheel\'s)', issues.left.length === 0, issues.left.slice(0, 3).join(' | '));
  check('manual, slider or wheel: Shift up at the inner end of the row', issues.inner.length === 0, issues.inner.slice(0, 3).join(' | '));
  check('manual, slider or wheel: Shift up never over the throttle or the brake, whatever the car\'s row', issues.throttle.length === 0, issues.throttle.slice(0, 3).join(' | '));
  check('manual, slider or wheel: a thumb\'s gap under the row and under Shift down', issues.gap.length === 0, issues.gap.slice(0, 3).join(' | '));
  check('manual, slider or wheel: nothing in a cluster on anything else in it (tilt note too)', issues.same.length === 0, issues.same.slice(0, 3).join(' | '));
  check('manual, slider or wheel, 100 % and 150 %: clear of the Phone HUD and Pause / Camera', issues.hud.length === 0, issues.hud.slice(0, 3).join(' | '));

  const phone = touchMetrics(844, 390);
  const tablet = touchMetrics(1024, 768);
  const f = fit({ width: 844, height: 390, layout: 'sliders' });
  const gapNow = boxOf(f, 'pedals')!.y - (boxOf(f, 'buttons')!.y + boxOf(f, 'buttons')!.h);
  check('the gap is 16 px on a phone and 20 on a tablet at 100 % (was 8 and 12)', phone.thumbGap === 16 && tablet.thumbGap === 20 && Math.abs(gapNow - 16) < e, `${gapNow} px`);
}
{
  // Everything else lays out exactly as before #396: the fit (at half distance and height) pinned to its old boxes
  const PINNED: [string, Case, string][] = [
    ['auto, slider, 150 %', { width: 844, height: 390, layout: 'sliders', car: { ...F1, autoGearbox: true }, size: 1.5 }, 'left:steer:60,282.48,362.08,91.52 right:pedals:520.88,208.12,263.12,165.88 right:buttons:395.04,128.04,388.96,68.64'],
    ['auto, wheel', { width: 844, height: 390, layout: 'wheel', car: { ...F1, autoGearbox: true } }, 'left:steer:116,209,128,128 right:pedals:544,221,184,116 right:buttons:456,165,272,48'],
    ['auto, slider, portrait', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'sliders', car: { ...F1, autoGearbox: true } }, 'left:steer:17,549,174,64 right:pedals:205,497,168,116 right:buttons:213,385,160,104'],
    ['tilt, manual', { width: 844, height: 390, layout: 'sliders', tilt: true }, 'left:brake:126,221,88,116 left:shiftDown:126,165,48,48 right:throttle:630,221,88,116 right:shiftUp:670,165,48,48 right:buttons:446,165,216,48 centre:centre:338,340,168,36'],
    ['tilt, auto, 150 %', { width: 844, height: 390, layout: 'wheel', tilt: true, car: { ...F1, autoGearbox: true }, size: 1.5 }, 'left:brake:107,208.12,125.84,165.88 left:buttons:107,128.04,68.64,68.64 right:throttle:611.16,208.12,125.84,165.88 right:buttons:428.12,128.04,308.88,68.64 centre:centre:338,340,168,36'],
    ['tilt, manual, portrait, 150 %', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'sliders', tilt: true, size: 1.5 }, 'left:brake:46,528.14,86.8,125.86 left:shiftDown:46,467.38,52.08,52.08 right:throttle:257.2,528.14,86.8,125.86 right:shiftUp:291.92,467.38,52.08,52.08 right:buttons:170.4,345.86,173.6,112.84 centre:centre:111,713,168,36'],
    ['tilt, manual, tablet', { width: 1366, height: 1024, layout: 'wheel', tilt: true }, 'left:brake:261,527,100,150 left:shiftDown:261,463,52,52 right:throttle:1005,527,100,150 right:shiftUp:1053,463,52,52 right:buttons:813,463,232,52 centre:centre:599,974,168,36'],
    ['buttons layout, manual, 150 %', { width: 844, height: 390, layout: 'buttons', size: 1.5 }, 'left:steer:84,257,264,108 right:pedals:496,221,264,144 right:shiftUp:688,137,72,72 right:shiftDown:604,137,72,72 right:buttons:268,137,324,72'],
    ['buttons layout, manual, tilt note', { width: 844, height: 390, layout: 'buttons', tiltNote: true }, 'left:steer:94,255,176,72 left:note:94,215,160,32 right:pedals:574,231,176,96 right:shiftUp:702,175,48,48 right:shiftDown:646,175,48,48 right:buttons:422,175,216,48'],
    ['buttons layout, manual, portrait', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'buttons' }, 'left:steer:35,559,136,72 right:pedals:219,535,136,96 right:shiftUp:307,479,48,48 right:shiftDown:251,479,48,48 right:buttons:195,367,160,104'],
    ['buttons layout, manual, tablet, 150 %', { width: 1366, height: 1024, layout: 'buttons', size: 1.5 }, 'left:steer:194,590,306,132 right:pedals:866,530,306,192 right:shiftUp:1094,434,78,78 right:shiftDown:1004,434,78,78 right:buttons:644,434,348,78'],
  ];
  const moved = PINNED.flatMap(([name, c, was]) => {
    const now = fit({ ...c, inset: 0.5, lift: 0.5 }).items.map((it) => `${it.side}:${it.id}:${box2(it.box)}`).join(' ');
    return now === was ? [] : [`${name}: ${now}`];
  });
  check(`auto, tilt and the buttons layout exactly as before (${PINNED.length} pinned layouts)`, moved.length === 0, moved.slice(0, 2).join(' | '));
  const homes = (['sliders', 'wheel', 'buttons'] as const).flatMap((layout) =>
    [false, true].flatMap((tilt) => [F1, PLAIN].map((car) => ({ layout, tilt, car, c: inputOf({ width: 844, height: 390, layout, tilt, car }).clusters }))),
  );
  check('only a manual gearbox with the slider or the wheel keeps old spots for saved parts', homes.every(({ layout, tilt, car, c }) => Boolean(c.partHomes) === (!tilt && !car.autoGearbox && layout !== 'buttons')));
}
{
  // A part placed in the layout editor stays exactly where the player put it: the boxes these drew before #396 (a
  // driving button placed on its own, #414, measured from its row's old corner, as the row is)
  type Was = Partial<Record<'shiftUp' | 'shiftDown' | 'buttons' | 'overtake' | 'aero', string>>;
  const SAVED: { name: string; c: Case; parts: TouchLayoutParts; legacy: boolean; was: Was }[] = [];
  const screens: [string, Case, Record<string, Was>][] = [
    ['notched 844x390 slider', { width: 844, height: 390, safe: NOTCH_SAFE, layout: 'sliders' }, {
      shiftDown: { shiftDown: '330,144.1,48,48' },
      shiftUp: { shiftUp: '577.85,92.8,62.4,62.4' },
      both: { shiftUp: '702,170.24,44,44', shiftDown: '602.7,161.44,52.8,52.8' },
      buttons: { buttons: '256,125.65,216,48' },
      legacy: { shiftUp: '536,125.65,48,48', shiftDown: '480,125.65,48,48', buttons: '256,125.65,216,48' },
      own: { overtake: '531.7,146.68,52.8,52.8', aero: '589,169.93,48,48' },
    }],
    ['portrait 390x844 wheel', { width: 390, height: 844, safe: { top: 47, right: 0, bottom: 34, left: 0 }, layout: 'wheel' }, {
      shiftDown: { shiftDown: '114,498.7,48,48' },
      shiftUp: { shiftUp: '262.85,408,62.4,62.4' },
      both: { shiftUp: '341.7,548.48,44,44', shiftDown: '253.5,539.68,52.8,52.8' },
      buttons: { buttons: '136,348.55,160,104' },
      legacy: { shiftUp: '248,460.55,48,48', shiftDown: '192,460.55,48,48', buttons: '136,348.55,160,104' },
      own: { overtake: '301.7,453.16,52.8,52.8', aero: '333.8,496.11,48,48' },
    }],
    ['tablet 1180x820 slider', { width: 1180, height: 820, safe: { top: 24, right: 0, bottom: 20, left: 0 }, layout: 'sliders' }, {
      shiftDown: { shiftDown: '580,468.4,52,52' },
      shiftUp: { shiftUp: '948.9,375.2,67.6,67.6' },
      both: { shiftUp: '1132,522.96,44,44', shiftDown: '1011.4,509.76,57.2,57.2' },
      buttons: { buttons: '576,429.6,232,52' },
      legacy: { shiftUp: '876,429.6,52,52', shiftDown: '816,429.6,52,52', buttons: '576,429.6,232,52' },
      own: { overtake: '927.8,478.72,57.2,57.2', aero: '1015.6,522.72,52,52' },
    }],
  ];
  const buttonsPart: TouchLayoutParts = { buttons: { x: -20, y: -15, scale: 1 } };
  for (const [name, c, was] of screens) {
    SAVED.push(
      { name: `${name}, Shift down`, c, parts: { shiftDown: { x: -40, y: -10, scale: 1 } }, legacy: false, was: was.shiftDown },
      { name: `${name}, Shift up`, c, parts: { shiftUp: { x: -12.5, y: -20, scale: 1.3 } }, legacy: false, was: was.shiftUp },
      { name: `${name}, both shifts`, c, parts: { shiftUp: { x: 3, y: -4, scale: 0.8 }, shiftDown: { x: -3, y: -4, scale: 1.1 } }, legacy: false, was: was.both },
      { name: `${name}, the row`, c, parts: buttonsPart, legacy: false, was: was.buttons },
      { name: `${name}, a save from before the shifts split`, c, parts: buttonsPart, legacy: true, was: was.legacy },
      // A pre-split save with tilt's left buttons placed too: they never moved a slider's Shift down
      { name: `${name}, a pre-split save with tilt's left buttons`, c, parts: { ...buttonsPart, gearButtons: { x: 10, y: -5, scale: 1.2 } }, legacy: true, was: was.legacy },
      { name: `${name}, Overtake and active aero on their own`, c, parts: { overtake: { x: -5, y: -8, scale: 1.1 }, aero: { x: 2, y: -3, scale: 1 } }, legacy: false, was: was.own },
    );
  }
  const moved: string[] = [];
  for (const sv of SAVED) {
    const { ctx, f } = partsCtx(sv.c);
    const g = placeTouchParts(f, ctx, sv.parts, { legacyShifts: sv.legacy });
    for (const [id, box] of Object.entries(sv.was)) {
      const now = boxOf(g, id);
      if (!now || box2(now) !== box) moved.push(`${sv.name}: ${id} ${now ? box2(now) : 'missing'}, was ${box}`);
    }
    // The editor's clamp measures from the same spot: the part it saves draws where the saved one did
    for (const id of ['shiftUp', 'shiftDown', 'buttons', 'overtake', 'aero'] as const) {
      const p = sv.parts[id];
      if (!p) continue;
      const resaved = placeTouchParts(f, ctx, { [id]: clampTouchPart(ctx, id, p) }, { legacyShifts: false });
      const saved = placeTouchParts(f, ctx, { [id]: p }, { legacyShifts: false });
      if (box2(boxOf(resaved, id)!) !== box2(boxOf(saved, id)!)) moved.push(`${sv.name}: ${id} clamped moves it to ${box2(boxOf(resaved, id)!)}`);
    }
  }
  check(`saved placements land exactly where they did (${SAVED.length} saves): only the default spots moved`, moved.length === 0, moved.slice(0, 3).join(' | '));
  const { ctx, f } = partsCtx({ width: 844, height: 390, layout: 'sliders' });
  const drawn = placeTouchParts(f, ctx, { shiftDown: { x: -40, y: -10, scale: 1 } });
  check('a placed Shift down is still drawn by the overlay (left of the default, found on its side)', drawn.items.filter((it) => it.id === 'shiftDown').length === 1 && drawn.items.find((it) => it.id === 'shiftDown')!.side === 'left');
  check('the editor grows a slider\'s Shift up and Shift down from their old corner, bottom right', touchPartSide(ctx.clusters, 'shiftDown') === 'right' && touchPartSide(ctx.clusters, 'shiftUp') === 'right' && touchPartSide(ctx.clusters, 'steer') === 'left');
}
{
  // What the gap costs at the most Size asks for, with every driving button an F1 car shows
  const at = (width: number, height: number, layout: TouchLayout) => fit({ width, height, layout, size: TOUCH_SIZE_MAX }).scale;
  const sizes = ([[800, 360], [390, 844], [1024, 768]] as const).map(([w, h]) => `${w}x${h} slider ${at(w, h, 'sliders')}, wheel ${at(w, h, 'wheel')}`);
  check('at 150 %: a tablet gets the full 150 %; a short phone still over 115 %', at(1024, 768, 'sliders') === TOUCH_SIZE_MAX && at(1024, 768, 'wheel') === TOUCH_SIZE_MAX && at(800, 360, 'sliders') >= 1.2 && at(800, 360, 'wheel') >= 1.15, sizes.join('; '));
}

// ---- The saved settings

check('a save from before keeps the default layout', JSON.stringify(parsePlayerSettings({ touch: { mode: 'on', layout: 'buttons' } }).touch) === JSON.stringify({ ...DEFAULT_TOUCH_SETTINGS, mode: 'on', layout: 'buttons' }));
{
  const p = parsePlayerSettings({ touch: { size: 1.3, inset: 0.4, lift: 0.75 } }).touch;
  check('size, distance and height survive a reload', p.size === 1.3 && p.inset === 0.4 && p.lift === 0.75);
  const q = parsePlayerSettings({ touch: { size: 9, inset: -1, lift: 'high' } }).touch;
  check('out of range or malformed: clamped or default', q.size === TOUCH_SIZE_MAX && q.inset === 0 && q.lift === 0);
}

// ---- Two rows of driving buttons: overtake and the headlamp over the rest, where that row fits

{
  const AUTO_F1: TouchCarButtons = { ...F1, autoGearbox: true };
  const ERS_LAMPS: TouchCarButtons = { autoGearbox: false, hasErs: true, hasAero: false, headlights: true };
  const LAMPS: TouchCarButtons = { autoGearbox: false, hasErs: false, hasAero: false, headlights: true };
  const land = touchMetrics(844, 390);
  const rows = (car: TouchCarButtons, tilt = false) => touchButtonRows(land, touchButtonSlots(car, tilt), true).join('+');
  check('stacked rows, bottom first: F1 2+2, automatic F1 3+2, tilt 2+2', rows(F1) === '2+2' && rows(AUTO_F1) === '3+2' && rows(F1, true) === '2+2' && rows(AUTO_F1, true) === '2+2', `${rows(F1)} ${rows(AUTO_F1)} ${rows(F1, true)} ${rows(AUTO_F1, true)}`);
  check('… boost alone under overtake and the headlamp; one or two buttons stay one row', rows(ERS_LAMPS) === '1+2' && rows(LAMPS) === '1' && rows(PLAIN) === '1', `${rows(ERS_LAMPS)} ${rows(LAMPS)} ${rows(PLAIN)}`);
  check('one row as before when not stacked: F1 4 over the pedals, 3+1 on a narrow phone stood up', touchButtonRows(land, touchButtonSlots(F1, false), false).join('+') === '4' && touchButtonRows(touchMetrics(390, 844), touchButtonSlots(F1, false), false).join('+') === '3+1');

  const pair = (c: Case) => {
    const input = inputOf(c);
    const m = touchMetrics(c.width, c.height);
    const stacked = touchClusters(m, { layout: c.layout, tilt: Boolean(c.tilt), tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, Boolean(c.tilt)), stack: true });
    const fits = fitTouchLayouts(input, stacked);
    return { input, stacked, fits: fits.stacked !== null, both: fits };
  };
  const stacks = (c: Case) => pair(c).fits;
  check('stacked on a phone on its side at 100 %, and on a phone stood up', stacks({ width: 844, height: 390, layout: 'sliders' }) && stacks({ width: 390, height: 844, layout: 'sliders' }));
  check('stacked on tablets at 150 %, moved fully in', stacks({ ...screenNamed('11"'), layout: 'sliders', size: TOUCH_SIZE_MAX, inset: 1 }) && stacks({ ...screenNamed('13"'), layout: 'sliders', size: TOUCH_SIZE_MAX, inset: 1 }));
  check('… but one row at full height: the pedals still rise as high as one row lets them', !stacks({ ...screenNamed('11"'), layout: 'sliders', size: TOUCH_SIZE_MAX, lift: 1 }));
  check('one row on a phone at 150 %, so stacking never shrinks the controls', !stacks({ width: 844, height: 390, layout: 'sliders', size: TOUCH_SIZE_MAX }));
  check('one row with a notch at 800x360, or a 125 % HUD: the top row would sit under the lap times', !stacks({ width: 800, height: 360, safe: NOTCH_SAFE, layout: 'sliders' }) && !stacks({ width: 800, height: 360, layout: 'sliders', hudScale: 1.25 }));

  // Wherever it stacks, the fit is the one row's: every other control where the one row has it, and the buttons clear
  // of everything the one row keeps clear of
  const issues: string[] = [];
  let oneRow = 0;
  let twoRows = 0;
  const screens: [number, number, SafeInsets][] = [[844, 390, NO_SAFE], [800, 360, NO_SAFE], [800, 360, NOTCH_SAFE], [932, 430, NOTCH_SAFE], [740, 360, NO_SAFE], [667, 375, NO_SAFE], [640, 360, NO_SAFE], [390, 844, NO_SAFE], [1180, 820, NO_SAFE], [1024, 768, NO_SAFE]];
  for (const [width, height, safe] of screens)
    for (const car of [F1, AUTO_F1, ERS_LAMPS])
      for (const layout of ['sliders', 'wheel', 'buttons'] as const)
        for (const tilt of [false, true])
          for (const hudScale of [1, 1.25])
            for (const [size, inset, lift] of [[1, 0, 0], [TOUCH_SIZE_MAX, 0, 0], [1.2, 1, 1], [TOUCH_SIZE_MIN, 0.5, 0.5]]) {
              const c: Case = { width, height, safe, car, layout, tilt, hudScale, size, inset, lift };
              const { input, both } = pair(c);
              if (!both.stacked) {
                oneRow++;
                continue;
              }
              twoRows++;
              const flat = both.flat;
              const two = both.stacked;
              const name = `${width}x${height} ${layout}${tilt ? '+tilt' : ''} hud ${hudScale} size ${size} in ${inset} up ${lift}`;
              if (round(flat.items[0].box) !== round(fitTouchLayout(input).items[0].box)) issues.push(`${name}: the one-row fit moved`);
              if (two.scale !== flat.scale || two.inset !== flat.inset || two.lift !== flat.lift) issues.push(`${name}: ${two.scale}/${two.inset}/${two.lift} vs ${flat.scale}/${flat.inset}/${flat.lift}`);
              for (const it of two.items) {
                if (it.side === 'centre') continue;
                const was = flat.items.find((o) => o.id === it.id && o.side === it.side)!;
                if (it.id !== 'buttons' || it.side === 'left') {
                  if (round(it.box) !== round(was.box)) issues.push(`${name}: ${it.side} ${it.id} moved`);
                } else if (Math.abs(it.box.x + it.box.w - (was.box.x + was.box.w)) > 0.01 || Math.abs(it.box.y + it.box.h - (was.box.y + was.box.h)) > 0.01) {
                  issues.push(`${name}: the buttons' corner moved`);
                }
                for (const k of input.keepOuts) if (overlaps(it.box, k, 8) && !overlaps(was.box, k, 8)) issues.push(`${name}: ${it.id} under a HUD panel`);
                for (const o of two.items) if (o.side !== it.side && o.side !== 'centre' && overlaps(it.box, o.box)) issues.push(`${name}: ${it.id} over ${o.id}`);
              }
            }
  check('stacked: the one row\'s size, distance and height, every other control in place, clear of all the one row clears', issues.length === 0, issues.slice(0, 3).join(' | '));
  check('… over cases that stack and cases that keep one row', twoRows > 100 && oneRow > 100, `${twoRows} stacked, ${oneRow} one row`);

  // The shift buttons stay where they were, over the pedals on the right
  const phone = pair({ width: 844, height: 390, layout: 'sliders' });
  const one = phone.both.flat;
  const two = phone.both.stacked!;
  check('stacked: Shift up and Shift down where the one row has them', round(boxOf(two, 'shiftUp')!) === round(boxOf(one, 'shiftUp')!) && round(boxOf(two, 'shiftDown')!) === round(boxOf(one, 'shiftDown')!));
  const b1 = boxOf(one, 'buttons')!;
  const b2 = boxOf(two, 'buttons')!;
  check('stacked: half as wide, a row taller, from the same corner', b2.w < b1.w / 2 + 8 && b2.h > b1.h + 40 && Math.abs(b2.x + b2.w - (b1.x + b1.w)) < 0.01 && Math.abs(b2.y + b2.h - (b1.y + b1.h)) < 0.01, `${round(b1)} → ${round(b2)}`);
}

// ---- Stacked buttons and the player's own placements

{
  const c: Case = { width: 844, height: 390, layout: 'sliders' };
  const m = touchMetrics(c.width, c.height);
  const slots = touchButtonSlots(F1, false);
  const flatClusters = touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots });
  const stackedClusters = touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots, stack: true });
  const both = fitTouchLayouts(inputOf(c), stackedClusters);
  const placedBoth = (parts: Parameters<typeof placeTouchParts>[2]) => {
    const flat = placeTouchParts(both.flat, { clusters: flatClusters, widest: flatClusters, frame: both.flat.frame }, parts, { legacyShifts: false });
    const stacked = placeTouchParts(both.stacked!, { clusters: stackedClusters, widest: stackedClusters, frame: both.flat.frame }, parts, { legacyShifts: false });
    return touchStackCollides(flat, stacked, inputOf(c).keepOuts);
  };
  check('placements: nothing placed, or Shift down moved far left, still stacks', both.stacked !== null && !placedBoth(undefined) && !placedBoth({ shiftDown: { x: -40, y: 0, scale: 1 } }));
  // Shift up moved from where it is drawn onto where overtake goes when stacked (in % of the frame, from the spot its
  // placements are measured from)
  const ctx: TouchPartsContext = { clusters: flatClusters, widest: flatClusters, frame: both.flat.frame };
  const up = boxOf(both.flat, 'shiftUp', 'right')!;
  const overtake = touchButtonItems(both.stacked!, stackedClusters, null).find((it) => it.id === 'overtake')!.box;
  const drawn = touchPartFromFit(both.flat, ctx, 'shiftUp')!;
  const ontoOvertake = {
    x: drawn.x + ((overtake.x + overtake.w - (up.x + up.w)) / both.flat.frame.W) * 100,
    y: drawn.y + ((overtake.y + overtake.h - (up.y + up.h)) / both.flat.frame.H) * 100,
    scale: 1,
  };
  check('placements: Shift up placed where the top row would go keeps one row', placedBoth({ shiftUp: ontoOvertake }));
}

// ---- Each driving button on its own (discussion #414): moved alone out of its row, the rest closing up

{
  const AUTO_F1: TouchCarButtons = { ...F1, autoGearbox: true };
  const ids = (car: TouchCarButtons, tilt = false) => touchButtonSlots(car, tilt).rightIds.join(',');
  check(
    'the row\'s buttons from the side: aero, Boost, Overtake, reverse / drive, headlamp',
    ids(F1) === 'aero,boost,overtake,headlights' && ids(AUTO_F1) === 'aero,boost,overtake,reverse,headlights' && ids(AUTO_F1, true) === 'aero,boost,overtake,headlights' && ids(PLAIN) === 'reverse',
    `${ids(F1)} | ${ids(AUTO_F1)} | ${ids(AUTO_F1, true)} | ${ids(PLAIN)}`,
  );
  check('… each a part of its own', TOUCH_BUTTON_IDS.every((id) => (TOUCH_PART_IDS as readonly string[]).includes(id) && touchPartOf(id, 'right') === id));

  // A layout as the overlay lays it: stacked where that fits, with the player's parts
  const laid = (c: Case, parts?: TouchLayoutParts) => {
    const input = inputOf(c);
    const m = touchMetrics(c.width, c.height);
    const tilt = Boolean(c.tilt);
    const stacked = touchClusters(m, { layout: c.layout, tilt, tiltNote: Boolean(c.tiltNote), slots: touchButtonSlots(c.car ?? F1, tilt), stack: true });
    const fits = fitTouchLayouts(input, stacked);
    const frame = fits.flat.frame;
    const flatCtx: TouchPartsContext = { clusters: input.clusters, widest: input.clusters, frame };
    const flatShown = placeTouchParts(fits.flat, flatCtx, parts, { legacyShifts: false });
    const stackedCtx: TouchPartsContext = { clusters: stacked, widest: stacked, frame };
    const stackedShown = fits.stacked ? placeTouchParts(fits.stacked, stackedCtx, parts, { legacyShifts: false }) : null;
    const stack = Boolean(stackedShown && touchStackKeepsTop(stacked, parts) && !touchStackCollides(flatShown, stackedShown, input.keepOuts));
    return stack ? { ctx: stackedCtx, shown: stackedShown!, stack, flatShown, stackedShown } : { ctx: flatCtx, shown: flatShown, stack, flatShown, stackedShown };
  };
  const inRow = (l: ReturnType<typeof laid>, up: ReadonlySet<string> | null = null) =>
    touchButtonItems(l.shown, l.ctx.clusters, up as ReadonlySet<never> | null);
  const own = (l: ReturnType<typeof laid>, id: string) => l.shown.items.find((it) => it.id === id);

  // The editor's first touch of a button in its row: a part from where it is, which puts it back exactly there, stacked
  // or not, at any size (under the round buttons' least too), on either side, with tilt steering and an automatic
  const jumps: string[] = [];
  const seq: string[] = [];
  const apart: string[] = [];
  let n = 0;
  const screens: [number, number, SafeInsets][] = [[844, 390, NO_SAFE], [390, 844, NO_SAFE], [800, 360, NOTCH_SAFE], [1024, 768, NO_SAFE]];
  for (const [width, height, safe] of screens)
    for (const layout of ['sliders', 'buttons', 'wheel'] as const)
      for (const tilt of [false, true])
        for (const car of [F1, AUTO_F1])
          for (const size of [TOUCH_SIZE_MIN, 1, TOUCH_SIZE_MAX])
            for (const mirrored of [false, true]) {
              const c: Case = { width, height, safe, layout, tilt, car, size };
              const base: TouchLayoutParts = mirrored ? { buttons: { x: -70, y: -10, scale: size } } : {};
              const l = laid(c, base);
              const name = `${width}x${height} ${layout}${tilt ? '+tilt' : ''} ${car.autoGearbox ? 'auto' : 'manual'} size ${size}${mirrored ? ' mirrored' : ''}`;
              for (const it of inRow(l)) {
                n++;
                const part = touchButtonPart(l.ctx, it)!;
                const again = laid(c, { ...base, [it.id]: part });
                const at = own(again, it.id);
                if (!at || !near(at.box, it.box) || Math.abs(at.scale - it.scale) > 1e-3) jumps.push(`${name}: ${it.id} ${round(it.box)} → ${at ? round(at.box) : 'gone'}`);
                // Stacked or not, a button placed on its own is in the same place
                if (again.stackedShown) {
                  const a = again.flatShown.items.find((o) => o.id === it.id)!;
                  const b = again.stackedShown.items.find((o) => o.id === it.id)!;
                  if (round(a.box) !== round(b.box)) apart.push(`${name}: ${it.id} ${round(a.box)} one row, ${round(b.box)} stacked`);
                  const key = (f: TouchFit) => f.items.map((o) => `${o.side}:${o.id}`).join(',');
                  if (key(again.flatShown) !== key(again.stackedShown)) seq.push(`${name}: ${key(again.flatShown)} vs ${key(again.stackedShown)}`);
                }
              }
            }
  check(`a button taken out of its row stays where it was (${n} buttons)`, jumps.length === 0 && n > 500, jumps.slice(0, 3).join(' | '));
  check('… and in the same place stacked or in one row', apart.length === 0, apart.slice(0, 3).join(' | '));
  check('… with the controls in the same order either way (so the stacking check compares like with like)', seq.length === 0, seq.slice(0, 2).join(' | '));

  // The rest close up, as when a button is not up
  const phone: Case = { width: 844, height: 390, layout: 'sliders' };
  const m = touchMetrics(844, 390);
  const step = m.button + m.buttonGap;
  const plain = laid(phone);
  const row = boxOf(plain.shown, 'buttons', 'right')!;
  const cols = (l: ReturnType<typeof laid>, up: ReadonlySet<string> | null = null) =>
    inRow(l, up).map((it) => `${it.id}@${Math.round((row.x + row.w - it.box.x - it.box.w) / step)},${Math.round((row.y + row.h - it.box.y - it.box.h) / step)}`).join(' ');
  check('stacked, as before: aero and Boost under Overtake and the headlamp, from the right', plain.stack && cols(plain) === 'aero@0,0 boost@1,0 overtake@0,1 headlights@1,1', cols(plain));
  check('… Overtake not up: the headlamp closes up, as it always has', cols(plain, new Set(['aero', 'boost', 'headlights'])) === 'aero@0,0 boost@1,0 headlights@0,1', cols(plain, new Set(['aero', 'boost', 'headlights'])));
  const otAlone = laid(phone, { overtake: { x: -45, y: -40, scale: 1 } });
  check('… Overtake moved on its own: the same, and Overtake where it was put', otAlone.stack && cols(otAlone) === 'aero@0,0 boost@1,0 headlights@0,1' && own(otAlone, 'overtake')!.box.x < row.x - 200, cols(otAlone));
  const aeroAlone = laid(phone, { aero: { x: -45, y: -40, scale: 1 } });
  check('… active aero moved on its own: Boost takes its place', cols(aeroAlone) === 'boost@0,0 overtake@0,1 headlights@1,1', cols(aeroAlone));
  // A nudge: the button keeps its place in the row while it is still over it, so nothing slides under it, and the row
  // stays stacked
  const nudged = (id: string, dx: number) => {
    const it = inRow(plain).find((b) => b.id === id)!;
    const p = touchButtonPart(plain.ctx, it)!;
    return laid(phone, { [id]: { ...p, x: p.x + (dx / plain.shown.frame.W) * 100 } });
  };
  const aeroNudged = nudged('aero', -10);
  check('active aero nudged 10 px: Boost stays beside it, not under it', aeroNudged.stack && cols(aeroNudged) === 'boost@1,0 overtake@0,1 headlights@1,1' && Math.abs(own(aeroNudged, 'aero')!.box.x - (row.x + row.w - m.button - 10)) < 0.3, cols(aeroNudged));
  const otNudged = nudged('overtake', -10);
  check('Overtake nudged 10 px: still stacked, the headlamp where it was', otNudged.stack && cols(otNudged) === 'aero@0,0 boost@1,0 headlights@1,1', `${otNudged.stack ? 'stacked' : 'one row'} ${cols(otNudged)}`);
  const otUp = nudged('overtake', 0);
  check('… and put back exactly, the same as never moved', otUp.stack && cols(otUp) === 'aero@0,0 boost@1,0 headlights@1,1' && near(own(otUp, 'overtake')!.box, inRow(plain).find((b) => b.id === 'overtake')!.box));
  const bothTop = laid(phone, { overtake: { x: -45, y: -40, scale: 1 }, headlights: { x: -55, y: -40, scale: 1 } });
  check('both of the top row moved on their own: one row, nothing kept for them', !bothTop.stack && !touchStackKeepsTop(touchClusters(m, { layout: 'sliders', tilt: false, tiltNote: false, slots: touchButtonSlots(F1, false), stack: true }), { overtake: { x: 0, y: 0, scale: 1 }, headlights: { x: 0, y: 0, scale: 1 } }) && cols(bothTop) === 'aero@0,0 boost@1,0', cols(bothTop));
  const big = laid({ ...phone, size: TOUCH_SIZE_MAX });
  const bigRow = boxOf(big.shown, 'buttons', 'right')!;
  const bigStep = step * big.shown.items.find((it) => it.id === 'buttons' && it.side === 'right')!.scale;
  const bigCols = (l: ReturnType<typeof laid>) => inRow(l).map((it) => `${it.id}@${Math.round((bigRow.x + bigRow.w - it.box.x - it.box.w) / bigStep)}`).join(' ');
  check('one row (150 %): aero, Boost, Overtake, headlamp from the right; Overtake moved, the headlamp closes up', !big.stack && bigCols(big) === 'aero@0 boost@1 overtake@2 headlights@3' && bigCols(laid({ ...phone, size: TOUCH_SIZE_MAX }, { overtake: { x: -45, y: -40, scale: 1 } })) === 'aero@0 boost@1 headlights@2', bigCols(big));
  const auto = laid({ ...phone, car: AUTO_F1 });
  const autoRow = boxOf(auto.shown, 'buttons', 'right')!;
  const autoCols = (up: ReadonlySet<string> | null) => inRow(auto, up).map((it) => `${it.id}@${Math.round((autoRow.x + autoRow.w - it.box.x - it.box.w) / step)},${Math.round((autoRow.y + autoRow.h - it.box.y - it.box.h) / step)}`).join(' ');
  check('automatic: reverse / drive comes up last in the bottom row, moving no other button', autoCols(new Set(['aero', 'boost', 'overtake', 'headlights'])) === 'aero@0,0 boost@1,0 overtake@0,1 headlights@1,1' && autoCols(null) === 'aero@0,0 boost@1,0 reverse@2,0 overtake@0,1 headlights@1,1', autoCols(null));
  // Moved to the left half, the row fills from the left
  const left = laid(phone, { buttons: { x: -70, y: -10, scale: 1 } });
  const leftRow = boxOf(left.shown, 'buttons', 'right')!;
  const first = inRow(left).find((it) => it.id === 'aero')!;
  check('the row moved to the left half fills from its left edge', Math.abs(first.box.x - leftRow.x) < 0.01 && Math.abs(first.box.y + first.box.h - (leftRow.y + leftRow.h)) < 0.01, `${round(first.box)} in ${round(leftRow)}`);
  const framed = touchPartBoxes({ ...otAlone.shown, items: [...otAlone.shown.items, ...inRow(otAlone)] });
  check('the editor frames each button, and the row', TOUCH_BUTTON_IDS.filter((id) => id !== 'reverse').every((id) => framed[id]) && Boolean(framed.buttons));

  // A button placed anywhere, at any size: inside the safe frame, off Pause and Camera, never under 44 px
  const off: string[] = [];
  let placedN = 0;
  for (const screen of SCREENS)
    for (const layout of ['sliders', 'buttons'] as const)
      for (const tilt of [false, true]) {
        const c: Case = { ...screen, layout, tilt, car: AUTO_F1 };
        const l = laid(c);
        for (const id of TOUCH_BUTTON_IDS) {
          if (!l.ctx.clusters.right.some((it) => it.block?.rows.some((r) => r.includes(id)))) continue;
          for (const x of [-100, -37, 0, 41, 100])
            for (const y of [-100, -20, 0, 100])
              for (const scale of [TOUCH_PART_SCALE_MIN, 1, TOUCH_PART_SCALE_MAX]) {
                placedN++;
                const p = laid(c, { [id]: { x, y, scale } });
                const it = own(p, id);
                const f = p.shown.frame;
                const M = TOUCH_PART_MARGIN - 1e-6;
                if (!it) {
                  off.push(`${screen.name} ${id}: not placed`);
                  continue;
                }
                const b = it.box;
                if (b.x < M || b.y < M || b.x + b.w > f.W - M || b.y + b.h > f.H - M) off.push(`${screen.name} ${layout} ${id} at ${x},${y} ×${scale}: ${round(b)} off ${f.W}x${f.H}`);
                if (overlaps(b, TOUCH_CHROME)) off.push(`${screen.name} ${id} at ${x},${y}: over Pause / Camera`);
                if (b.w < 44 - 1e-6) off.push(`${screen.name} ${id} ×${scale}: ${b.w} px`);
                const once = clampTouchPart(p.ctx, id, { x, y, scale });
                if (JSON.stringify(once) !== JSON.stringify(clampTouchPart(p.ctx, id, once))) off.push(`${screen.name} ${id}: clamping twice moved it again`);
                if (!isTouchButtonId(it.id)) off.push(`${it.id}: not a button`);
              }
        }
      }
  check(`a button placed anywhere at any size (${placedN} placements): on screen, off Pause, 44 px or more`, off.length === 0 && placedN > 1000, off.slice(0, 3).join(' | '));
}

// ---- On-screen steering wheel math and presets (discussion #330)

{
  check('wheelLockDeg scales inversely with sensitivity and clamps', wheelLockDeg(1) === TOUCH_WHEEL_LOCK_DEG && wheelLockDeg(2) === TOUCH_WHEEL_LOCK_DEG / 2 && wheelLockDeg(0.5) === TOUCH_WHEEL_LOCK_DEG * 2 && wheelLockDeg(99) === TOUCH_WHEEL_LOCK_DEG / 2);
  // Crossing the ±π branch cut (175° → −175° is +10° clockwise, not −350°)
  const dWrap = deltaAngleDeg((175 * Math.PI) / 180, (-175 * Math.PI) / 180);
  check('deltaAngleDeg wraps smoothly across ±π', Math.abs(dWrap - 10) < 1e-6, `${dWrap.toFixed(4)}°`);
  const stepped = stepWheelAngleDeg(120, 0, (45 * Math.PI) / 180, 135);
  check('stepWheelAngleDeg clamps at ±maxLockDeg', stepped === 135 && wheelAngleToSteer(stepped, 135) === 1);
  const back = stepWheelAngleDeg(-100, 0, (-60 * Math.PI) / 180, 135);
  check('stepWheelAngleDeg clamps symmetrically left', back === -135 && wheelAngleToSteer(back, 135) === -1);
  const wheelPreset = withTouchPreset(DEFAULT_TOUCH_SETTINGS, 'wheel');
  check('wheel preset selects wheel layout with tilt off and round-trips through parsePlayerSettings', touchPresetOf(wheelPreset) === 'wheel' && !wheelPreset.tiltSteer && parsePlayerSettings({ touch: wheelPreset }).touch.layout === 'wheel');
  const phoneWheel = fit({ width: 844, height: 390, layout: 'wheel' });
  const wb = boxOf(phoneWheel, 'steer')!;
  check('wheel layout renders a square wheel bottom-left without overlap', wb.w === wb.h && wb.w === 128 && wb.x === 16, round(wb));
}

// ---- The Phone HUD's track map

/** A phone held sideways as the HUD sees it: the frame left by a notch and the home indicator */
const SIDEWAYS = [
  { name: '844x390 with a notch', w: 750, h: 390, safeH: 369 },
  { name: '740x360', w: 740, h: 360, safeH: 360 },
  { name: '915x412', w: 915, h: 412, safeH: 412 },
];
{
  const issues: string[] = [];
  for (const s of SIDEWAYS) {
    const hud = phoneHudLayout(s.w, s.h, 1, true, s.safeH);
    if (!hud.map) {
      issues.push(`${s.name}: no map at 100 %`);
      continue;
    }
    const map: Box = { x: s.w / 2 + hud.map.offset, y: hud.dashTop, w: hud.map.width * hud.k, h: 58 * hud.k };
    const [position, tyres, dash, clock] = phoneHudKeepOuts(s.w, s.safeH, NO_SAFE, 1);
    const on = [position, tyres, dash, clock].filter((panel) => overlaps(map, panel));
    if (on.length || map.w < 96 || map.y + map.h > hud.noticeTop) issues.push(`${s.name}: ${round(map)} on ${on.map(round).join(' ')}, notices from ${hud.noticeTop}`);
  }
  check('track map: between the dash and the lap clock, over no panel, above the notices', issues.length === 0, issues.join(' | '));
  check(
    'track map: gives way where 96 px are not free (150 % on the smaller phones) and in portrait',
    !phoneHudLayout(750, 390, 1.5, true, 369).map && !phoneHudLayout(740, 360, 1.5, true).map && !phoneHudLayout(390, 844, 1, true, 763).map,
  );
  check('track map: off until the player turns it on', parsePlayerSettings({}).hud.phoneMap === false && parsePlayerSettings({ hud: { phoneMap: true } }).hud.phoneMap === true);
}

// ---- The pit and car sheet: where it goes

{
  const issues: string[] = [];
  let placed = 0;
  let none = 0;
  const calls: string[] = [];
  let lower = 0;
  let covered = 0;
  for (const screen of SCREENS) {
    for (const layout of ['sliders', 'wheel', 'buttons'] as const) {
      for (const tilt of [false, true]) {
        for (const car of [F1, PLAIN]) {
          for (const hudScale of [1, 1.5]) {
            for (const [size, inset, lift] of [[1, 0, 0], [TOUCH_SIZE_MAX, 0, 0], [1, 1, 0.5]]) {
              const c: Case = { ...screen, layout, tilt, car, hudScale, size, inset, lift };
              const input = inputOf(c);
              const frame = { w: screen.width - (screen.safe?.left ?? 0) - (screen.safe?.right ?? 0), h: screen.height - (screen.safe?.top ?? 0) - (screen.safe?.bottom ?? 0) };
              const controls = [TOUCH_CHROME, ...fitTouchLayout(input).items.map((it) => it.box)];
              const [position, tyres, dash, clock, line] = phoneHudKeepOuts(screen.width, screen.height, screen.safe ?? NO_SAFE, hudScale);
              const at = `${screen.name} ${layout}${tilt ? ' tilt' : ''} hud ${hudScale} controls ${size}/${inset}/${lift}`;
              const opened = openTouchMfd(frame, tyres, [position, dash, clock, ...controls], line);
              if (!opened) {
                none++;
                if (size === 1 && inset === 0) issues.push(`${at}: nowhere to go`);
                continue;
              }
              placed++;
              const { box, notices } = opened;
              const on = [tyres, position, dash, clock, ...controls].filter((o) => overlaps(box, o));
              if (on.length || box.x < 0 || box.y < 0 || box.x + box.w > frame.w || box.y + box.h > frame.h) issues.push(`${at}: ${round(box)} on ${on.map(round).join(' ')}`);
              // Where race control's line goes while the sheet is open there
              // Moved notices at the default settings have room for the whole pit call, not the line alone
              const roomy = notices.width < line.w && hudScale === 1 && size === 1 && inset === 0;
              const call: Box = { x: notices.x - notices.width / 2, y: notices.top, w: notices.width, h: roomy ? Math.max(line.h, NOTICE_BAND) : line.h };
              if (notices.top > line.y) lower++;
              const hit = controls.filter((o) => overlaps(call, o));
              if (hit.length || call.x < -0.5 || call.x + call.w > frame.w + 0.5 || call.y + call.h > frame.h) calls.push(`${at}: notices ${round(call)} on ${hit.map(round).join(' ')}`);
              if (overlaps(call, box)) {
                covered++;
                if (size === 1 && inset === 0) calls.push(`${at}: notices ${round(call)} under the sheet ${round(box)}`);
              }
            }
          }
        }
      }
    }
  }
  check(`sheet: over no control, panel or the tyres (${placed} placements, ${none} with no room), always room at the default controls`, issues.length === 0 && placed > 400, issues.slice(0, 3).join(' | '));
  check(`sheet: the notices are never moved onto a control, and at the default controls never under it (${lower} go under, ${covered} are covered)`, calls.length === 0, `${calls.length}: ${calls.slice(0, 3).join(' | ')}`);
  // A sheet across the middle of the notice line: beside it, under it where neither side is wide enough
  const sheet: Box = { x: 156, y: 64, w: 136, h: 196 };
  const beside = noticesBesideSheet({ x: 375, width: 402, top: 76 }, sheet, [], 750)!;
  check('sheet: the notices it would cover move beside it', beside.x - beside.width / 2 >= sheet.x + sheet.w && beside.top === 76 && beside.width >= 200, `${beside.x} ${beside.width}`);
  check('sheet: notices clear of it stay', noticesBesideSheet({ x: 457, width: 328, top: 76 }, { x: 153, y: 112, w: 136, h: 196 }, [], 750)?.x === 457);
  const under = noticesBesideSheet({ x: 200, width: 300, top: 76 }, { x: 130, y: 64, w: 136, h: 196 }, [], 400)!;
  check('sheet: with too little width either side, the notices go under it', under.top >= 64 + 196 && under.width === 300, `${under.top} ${under.width}`);
  const now = { phone: true, touch: true, live: true, hidden: false, watching: false, lights: false, choices: true };
  check(
    'sheet: a touch player driving has it, none under the start lights (the tyre panel is no button then)',
    touchMfdOffered(now) && !touchMfdOffered({ ...now, lights: true }) && !touchMfdOffered({ ...now, touch: false }) && !touchMfdOffered({ ...now, live: false }) && !touchMfdOffered({ ...now, choices: false }),
  );
}

/** Chromium for the checks that need a real page: Playwright's own, else a system one */
function headlessChrome(): string | null {
  if (process.env.LC_VERIFY_CHROME) return existsSync(process.env.LC_VERIFY_CHROME) ? process.env.LC_VERIFY_CHROME : null;
  for (const cache of [join(homedir(), 'Library/Caches/ms-playwright'), join(homedir(), '.cache/ms-playwright')]) {
    if (!existsSync(cache)) continue;
    for (const build of readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of ['chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium', 'chrome-linux64/chrome', 'chrome-linux/chrome']) {
        if (existsSync(join(cache, build, rel))) return join(cache, build, rel);
      }
    }
  }
  return ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => existsSync(p)) ?? null;
}

/** The sheet itself with a pedal beside it, on a touch screen: two fingers, the taps the player would make */
async function sheetInABrowser(exe: string): Promise<void> {
  const root = join(__dirname, '../..');
  const { build } = await import('esbuild');
  const { chromium } = await import('playwright-core');
  const bundle = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { I18nProvider } from "@/i18n/I18nProvider";
        import { TouchMfdSheet, useTouchMfd } from "@/components/hud/TouchMfd";
        import { usePress } from "@/components/hud/press";
        const line = { width: 402, top: 76, height: 44 };
        window.__asked = [];
        window.__pedal = [];
        const note = (e) => window.__pedal.push(e.type);
        const start = {
          pit: { strategy: { nextCompound: "medium", boxRequested: false, repairDamage: true }, compounds: ["soft", "medium", "hard"], damage: 0 },
          liveTuner: { brakeBiasPct: 56.5, tcLevel: 4, absLevel: 3, absAllowed: true, hasErs: false, motorDeployKw: null, motorDeployStepsKw: [], regenKw: null, regenStepsKw: [], hasTcSlipAngle: false, hasCockpitDiff: false },
        };
        function Page() {
          const frame = React.useRef(null);
          const [t, setT] = React.useState(start);
          const [offered, setOffered] = React.useState(true);
          const mfd = useTouchMfd(frame, offered, line);
          window.__offer = setOffered;
          const tyrePress = usePress(mfd.toggle);
          const ask = (part, patch) => {
            window.__asked.push(patch);
            setT((was) => ({ ...was, [part]: part === "pit" ? { ...was.pit, strategy: { ...was.pit.strategy, ...patch } } : { ...was.liveTuner, ...patch } }));
          };
          return (
            <div ref={frame} style={{ position: "fixed", inset: 0 }}>
              <div style={{ position: "absolute", left: 16, top: 111, width: 132, height: 42 }}>
                <button data-tyre-tap="" style={{ position: "absolute", inset: 0 }} {...tyrePress} />
              </div>
              <div data-touch-controls="" style={{ position: "fixed", inset: 0, pointerEvents: "none" }}>
                <div id="pedal" style={{ position: "absolute", right: 16, bottom: 20, width: 88, height: 120, pointerEvents: "auto", touchAction: "none" }}
                  onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); note(e); }} onPointerMove={note} onPointerUp={note} onPointerCancel={note} onLostPointerCapture={note} />
              </div>
              <TouchMfdSheet mfd={mfd} t={t} onPit={(p) => ask("pit", p)} onTune={(p) => ask("liveTuner", p)} />
            </div>
          );
        }
        createRoot(document.getElementById("root")).render(<I18nProvider><Page /></I18nProvider>);
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    write: false,
    outfile: 'sheet.js',
    tsconfig: join(root, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    logLevel: 'error',
  });
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 750, height: 369 }, hasTouch: true, isMobile: true })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install();
    await page.setContent('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><div id="root"></div>');
    await page.addStyleTag({ content: `button{border:0;padding:0;margin:0}${bundle.outputFiles.find((f) => f.path.endsWith('.css'))!.text}` });
    await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.text });
    await page.waitForSelector('[data-tyre-tap]');
    const cdp = await page.context().newCDPSession(page);
    type Point = { x: number; y: number; id: number };
    const fingers = async (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: Point[]) => {
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
      await page.waitForTimeout(60);
    };
    const middle = async (selector: string) => {
      const b = (await page.locator(selector).boundingBox())!;
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    /** One finger down and up */
    const tap = async (at: string | { x: number; y: number }) => {
      await fingers('touchStart', [{ ...(typeof at === 'string' ? await middle(at) : at), id: 1 }]);
      await fingers('touchEnd', []);
    };
    const open = async () => (await page.locator('[data-touch-mfd]').count()) === 1;
    const asked = () => page.evaluate(() => JSON.stringify((window as unknown as { __asked: object[] }).__asked.splice(0)));
    const heard = () => page.evaluate(() => (window as unknown as { __pedal: string[] }).__pedal.splice(0));
    const button = (name: string) => `[data-touch-mfd] button:has-text("${name}")`;
    const labelled = (name: string) => `[data-touch-mfd] button[aria-label="${name}"]`;

    // A thumb on the pedal, and more fingers beside it (this browser lifts them only all together)
    const down: Point[] = [{ x: 690, y: 290, id: 1 }];
    const alsoPress = async (selector: string) => {
      down.push({ ...(await middle(selector)), id: down.length + 1 });
      await fingers('touchStart', down);
    };
    await fingers('touchStart', down);
    await alsoPress('[data-tyre-tap]');
    check('sheet: a second finger on the tyre panel opens it, the other thumb on a pedal', await open());
    const small = await page.$$eval('[data-touch-mfd] button', (all) => all.map((b) => b.getBoundingClientRect()).filter((r) => r.width < 43.5 || r.height < 43.5).length);
    check('sheet: every button 44 px or more', small === 0, `${small} smaller`);
    await alsoPress(button('Box this lap'));
    const boxed = await asked();
    check('sheet: its press calls the box, with no click to wait for', boxed === '[{"boxRequested":true}]' && (await page.locator(button('Boxing')).count()) === 1, boxed);
    down[0] = { ...down[0], y: down[0].y - 20 };
    await fingers('touchMove', down);
    const pedal = await heard();
    check('sheet: the thumb kept its pedal: no cancel, no lost capture, and it still moves', pedal[0] === 'pointerdown' && pedal.at(-1) === 'pointermove' && !pedal.some((e) => /cancel|lost|up/.test(e)), pedal.join(' '));
    await fingers('touchEnd', []);

    await tap(labelled('Next tyres +'));
    await tap(button('Repair'));
    const pitted = await asked();
    check('sheet: tyres and repair reach the strategy', pitted === '[{"nextCompound":"hard"},{"repairDamage":false}]', pitted);
    await tap(button('Car'));
    await tap(labelled('Brake bias +'));
    await tap(labelled('Traction control −'));
    await tap(labelled('ABS +'));
    const tuned = await asked();
    check('sheet: brake bias, TC and ABS reach the car', tuned === '[{"brakeBiasPct":57},{"tcLevel":3},{"absLevel":4}]', tuned);
    await tap('[data-tyre-tap]');
    check('sheet: a second tap on the tyre panel shuts it', !(await open()));
    await tap('[data-tyre-tap]');
    await tap({ x: 400, y: 340 });
    check('sheet: a tap on the road shuts it', !(await open()));
    await tap('[data-tyre-tap]');
    await tap({ x: 690, y: 290 });
    check('sheet: a press on a driving control leaves it open', await open());
    await page.clock.fastForward(5500);
    const stays = await open();
    await page.clock.fastForward(1000);
    await page.waitForTimeout(30);
    check('sheet: 6 s after the last touch it shuts by itself', stays && !(await open()));
    await tap('[data-tyre-tap]');
    const offer = (v: boolean) => page.evaluate((to) => (window as unknown as { __offer: (v: boolean) => void }).__offer(to), v);
    await offer(false);
    await page.waitForTimeout(30);
    check('sheet: it goes when it is no longer offered (the start lights, a pause, a replay)', !(await open()));
    await tap('[data-tyre-tap]');
    await offer(true);
    await page.waitForTimeout(30);
    check('sheet: a tap while it is not offered opens none, then or later', !(await open()));
    check('sheet: no page errors', errors.length === 0, errors.join(' | '));
  } finally {
    await browser.close();
  }
}

/** Every phase of the pit call, in the narrowest notice column a phone gives it, in the longest languages */
async function pitCallInABrowser(exe: string): Promise<void> {
  const root = join(__dirname, '../..');
  const { build } = await import('esbuild');
  const { chromium } = await import('playwright-core');
  const { default: postcss } = await import('postcss');
  const { default: tailwind } = await import('@tailwindcss/postcss');
  const globals = join(root, 'src/app/globals.css');
  const styles = await postcss([tailwind({ base: root })]).process(readFileSync(globals, 'utf8'), { from: globals });
  /** The narrowest columns: 258 px beside the tyre panel at 844x390, and the least one beside an open sheet */
  const columns = [258, NOTICE_MIN];
  const bundle = await build({
    stdin: {
      contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { I18nProvider } from "@/i18n/I18nProvider";
        import { PitStopOverlay } from "@/components/hud/PitStopOverlay";
        const pit = { limitKmh: 80, overLimit: false, limiterOn: true, boxIndex: 11, toBoxM: 120, entryM: 250, entrySide: "right",
          serviceTotalS: 12.4, serviceLeftS: 3.1, repairS: 2, stopsRequired: 2, stopsMade: 0, damage: 0.2,
          strategy: { nextCompound: "intermediate", boxRequested: true, repairDamage: true } };
        const calls = [["approach"], ["approach", { entryM: null, entrySide: null }], ["lane"], ["lane", { toBoxM: -5 }], ["box"], ["servicing"], ["released"], ["track", { limiterOn: false }]];
        createRoot(document.getElementById("root")).render(
          <I18nProvider>
            {[${columns}].flatMap((width) => calls.map(([phase, over], i) => (
              <div key={width + "-" + i} data-width={width} className="call flex flex-col items-center" style={{ width }}>
                <PitStopOverlay compact telemetry={{ speedKmh: 79, race: { phase: "racing", lap: 9, totalLaps: 10 }, pit: { ...pit, ...over, phase } }} />
              </div>
            )))}
          </I18nProvider>,
        );
      `,
      resolveDir: root,
      loader: 'tsx',
    },
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    write: false,
    outfile: 'call.js',
    tsconfig: join(root, 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    logLevel: 'error',
  });
  const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
  try {
    for (const locale of ['en-US', 'de-DE', 'es-ES', 'fr-FR', 'ja-JP']) {
      const page = await (await browser.newContext({ viewport: { width: 750, height: 800 }, locale })).newPage();
      await page.setContent('<!doctype html><meta charset="utf-8"><body style="margin:0"><div id="root" style="padding:20px 200px"></div>');
      await page.addStyleTag({ content: styles.css });
      await page.addScriptTag({ content: bundle.outputFiles.find((f) => f.path.endsWith('.js'))!.text });
      await page.waitForSelector('.call [role]');
      await page.waitForTimeout(300);
      const out = await page.$$eval('.call', (all) =>
        all.flatMap((col, i) => {
          const edge = col.getBoundingClientRect();
          return [...col.querySelectorAll('*')]
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return r.width > 1 && (r.left < edge.left - 0.5 || r.right > edge.right + 0.5);
            })
            .map((el) => `${(col as HTMLElement).dataset.width}/${i}: ${el.textContent?.slice(0, 30)} ${Math.round(el.getBoundingClientRect().width)}`);
        }),
      );
      check(`pit call: every phase fits a ${columns.join(' and a ')} px column (${locale})`, out.length === 0, out.slice(0, 3).join(' | '));
      // The first two calls are the approach, with the lane's side and without: what shows while the sheet can be open
      const deep = await page.$$eval(`.call[data-width="${NOTICE_MIN}"]`, (all) => all.slice(0, 2).map((col) => Math.round(col.getBoundingClientRect().height)));
      check(`pit call: the approach beside an open sheet stays inside the band kept for it (${locale})`, deep.length === 2 && deep.every((h) => h <= NOTICE_BAND), `${deep.join(' and ')} px of ${NOTICE_BAND}`);
      await page.context().close();
    }
  } finally {
    await browser.close();
  }
}

/** The map as the Phone HUD draws it, and its dots moved without a render */
async function mapDrawn(): Promise<void> {
  // The layouts reach a CSS module that only a bundler loads; under tsx it only has to resolve to something
  const req = createRequire(join(__dirname, 'verify-touch-layout.ts'));
  (req as unknown as { extensions: Record<string, (m: { exports: unknown }) => void> }).extensions['.css'] = (m) => {
    m.exports = { default: {} };
  };
  const React = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { I18nProvider } = await import('../../src/i18n/I18nProvider');
  const { PhoneHud } = await import('../../src/components/hud/styles/PhoneHud');
  const { movePhoneMapDots } = await import('../../src/components/hud/styles/PhoneMap');
  const points = Array.from({ length: 40 }, (_, i) => [500 + 500 * Math.cos((i / 40) * 2 * Math.PI), 250 + 250 * Math.sin((i / 40) * 2 * Math.PI)] as [number, number]);
  const map = { w: 1000, h: 500, points, path: 'M0 0Z', sectorPaths: ['', '', ''] as [string, string, string], lengthM: 4000, unitsPerM: 1, originX: 0, originZ: 0 };
  const car = (trackProgress: number, peers: { peerId: string; trackDistanceM: number; teamColorHex: string }[] = []) =>
    ({ speedKmh: 200, rpm: 9000, gear: 5, tireTempsC: [90, 90, 90, 90], tireWearPct: [1, 1, 1, 1], trackProgress, currentLapTimeMs: 1000, lastLapTimeMs: null, bestLapTimeMs: null, lapCount: 1, ersBatteryPercent: 50, mgukPowerKw: 0, peers }) as never;
  const draw = (phoneMap: boolean, scale = 1) =>
    renderToStaticMarkup(
      React.createElement(I18nProvider, null, React.createElement(PhoneHud as never, { t: car(0), deltaS: null, map, revRange: [8000, 9000], touch: true, phoneMap, phoneLayout: phoneHudLayout(750, 390, scale, true, 369) } as never)),
    );
  check('track map: drawn when on and there is room, never a keep-out for the controls', /data-phone-map="" data-touch-ignore=""/.test(draw(true)) && !draw(false).includes('data-phone-map') && !draw(true, 1.5).includes('data-phone-map'));
  let writes = 0;
  const dot = (key: string) => {
    const attrs: Record<string, string> = { 'data-car': key };
    return { attrs, getAttribute: (n: string) => attrs[n] ?? null, setAttribute: (n: string, v: string) => { attrs[n] = v; writes++; } };
  };
  const rival = { peerId: 'p1', trackDistanceM: 2000, teamColorHex: '#fff' };
  const dots = [dot('p1'), dot('')];
  const moved = movePhoneMapDots(dots, map, car(0, [rival]));
  const first = dots.map((d) => d.attrs.transform);
  movePhoneMapDots(dots, map, car(0, [rival]));
  const still = writes === 2;
  movePhoneMapDots(dots, map, car(0.25, [rival]));
  check('track map: each dot where its car is, written only when it moves', moved && first[0] === 'translate(0 250)' && first[1] === 'translate(1000 250)' && still && dots[1].attrs.transform === 'translate(500 500)' && writes === 3, `${first.join(' ')} ${dots[1].attrs.transform} ${writes}`);
  check('track map: a car come or gone is drawn again', !movePhoneMapDots(dots, map, car(0.25)) && !movePhoneMapDots(dots, map, car(0.25, [{ ...rival, peerId: 'p2' }])));
}

void (async () => {
  await mapDrawn();
  const exe = headlessChrome();
  if (exe) {
    await sheetInABrowser(exe);
    await pitCallInABrowser(exe);
  } else console.log('SKIP  sheet and pit call: no Chromium here');
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll touch layout checks passed.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
