/**
 * Where the touch player's pit and car sheet (TouchMfd.tsx) goes, and where race control's notices go while it is open.
 * Pure: boxes in the HUD frame's own pixels. Checked by scripts/verify/verify-touch-layout.ts.
 */
import type { Box } from "./touch-layout";

/** The sheet: a 44 px header and three 44 px rows */
export const TOUCH_MFD_SIZE = { w: 136, h: 196 } as const;
/** How long after the last touch it closes by itself (ms) */
export const TOUCH_MFD_CLOSE_MS = 6000;
/** Kept between the sheet and everything it must not cover */
const GAP = 6;
/** Notices are not squeezed narrower than this: they look for room under the sheet instead */
export const NOTICE_MIN = 192;
/** As deep as the notices are expected to stack while the sheet is open: a pit call that narrow, in any language */
export const NOTICE_BAND = 100;

/**
 * Whether this player can have the sheet now: a touch player on the Phone HUD, driving, with something to choose. Not
 * under the start lights: the gantry and the launch line stay where they are, and the screen is the start's
 */
export const touchMfdOffered = (now: { phone: boolean; touch: boolean; live: boolean; hidden: boolean; watching: boolean; lights: boolean; choices: boolean }): boolean =>
  now.phone && now.touch && now.live && !now.hidden && !now.watching && !now.lights && now.choices;

const near = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * The free spot nearest the tyre panel: clear of every control and panel in `avoid` (and of the tyre panel itself, whose
 * second tap closes the sheet). Null where the screen has none
 */
export function placeTouchMfd(frame: { w: number; h: number }, tyres: Box, avoid: readonly Box[], size: { w: number; h: number } = TOUCH_MFD_SIZE): Box | null {
  const all = [tyres, ...avoid];
  // Beside the tyres or under them, level with anything in the way, or against an edge of the screen
  const xs = [tyres.x, tyres.x + tyres.w + GAP, 8, frame.w - size.w - 8];
  const ys = [tyres.y, tyres.y + tyres.h + GAP, 8, frame.h - size.h - 4];
  for (const b of all) {
    xs.push(b.x + b.w + GAP, b.x - size.w - GAP);
    ys.push(b.y + b.h + GAP, b.y - size.h - GAP);
  }
  let best: Box | null = null;
  let score = Infinity;
  for (const x of xs) {
    if (x < 8 || x + size.w > frame.w - 8) continue;
    for (const y of ys) {
      if (y < 8 || y + size.h > frame.h - 4) continue;
      const box = { x, y, w: size.w, h: size.h };
      // Half a pixel of give: measured boxes are fractions
      if (all.some((b) => near(box, b, GAP - 0.5))) continue;
      const away = Math.hypot(
        Math.max(0, tyres.x - (x + size.w), x - (tyres.x + tyres.w)),
        Math.max(0, tyres.y - (y + size.h), y - (tyres.y + tyres.h)),
      );
      // Nearest the tyres first, then nearest their height, then furthest left (the road is in the middle)
      const value = Math.round(away) * 1e7 + Math.abs(y - tyres.y) * 1e4 + x;
      if (value < score) {
        score = value;
        best = box;
      }
    }
  }
  return best;
}

/** The notice column's place: its middle (`x`), its width, and its top */
export interface NoticePlace {
  x: number;
  width: number;
  top: number;
}

/**
 * The notices with the sheet open: where they would cover it (`usual`), they move to the room beside it that is clear
 * of every control and panel in `around`, as near their own height as there is some. Null where there is none.
 * `height`: the notice line's (touch-layout.ts keeps the controls off it, at its usual place only)
 */
export function noticesBesideSheet(usual: NoticePlace, sheet: Box, around: readonly Box[], frameW: number, height = NOTICE_BAND): NoticePlace | null {
  const half = usual.width / 2;
  if (sheet.x >= usual.x + half || sheet.x + sheet.w <= usual.x - half || sheet.y + sheet.h <= usual.top) return usual;
  /** The widest free stretch from `top` down, the nearest the middle of two as wide */
  const at = (top: number, deep: number): NoticePlace | null => {
    const taken = [sheet, ...around].filter((b) => b.y < top + deep && b.y + b.h > top).sort((a, b) => a.x - b.x);
    let best: NoticePlace | null = null;
    let from = 8;
    for (const b of [...taken, { x: frameW - 8 + GAP, w: 0 }]) {
      const to = b.x - GAP;
      if (to - from >= NOTICE_MIN) {
        const width = Math.min(usual.width, to - from);
        const x = Math.min(to - width / 2, Math.max(from + width / 2, usual.x));
        if (!best || width > best.width || (width === best.width && Math.abs(x - usual.x) < Math.abs(best.x - usual.x))) best = { x, width, top };
      }
      from = Math.max(from, b.x + b.w + GAP);
    }
    return best;
  };
  // At their own height, then under whatever is in the way there (a tall lap clock at a large HUD size), then lower
  const under = [...around, sheet].map((b) => b.y + b.h + GAP).filter((top) => top > usual.top && top <= sheet.y + sheet.h + GAP);
  const tops = [usual.top, ...under.sort((a, b) => a - b)];
  // Room for the whole pit call; on a screen crowded by a large HUD, for the line alone
  for (const deep of [Math.max(NOTICE_BAND, height), height]) {
    for (const top of tops) {
      const place = at(top, deep);
      if (place) return place;
    }
  }
  return null;
}

/**
 * Where the sheet opens, and race control's notices while it is open. `line`: their usual place. Null where the screen
 * has no room for the sheet
 */
export function openTouchMfd(frame: { w: number; h: number }, tyres: Box, avoid: readonly Box[], line: Box): { box: Box; notices: NoticePlace } | null {
  const near = placeTouchMfd(frame, tyres, avoid);
  if (!near) return null;
  const usual = { x: line.x + line.w / 2, width: line.w, top: line.y };
  const moved = noticesBesideSheet(usual, near, [tyres, ...avoid], frame.w, line.h);
  if (moved) return { box: near, notices: moved };
  // Nowhere for the notices to go: the sheet keeps off their line instead. With no room for that either (controls at
  // their largest), it opens over the line for its few seconds
  const clear = placeTouchMfd(frame, tyres, [...avoid, line]);
  return { box: clear ?? near, notices: usual };
}
