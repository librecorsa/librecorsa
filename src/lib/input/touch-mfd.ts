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
/** Notices narrower than this are put under the sheet instead */
const NOTICE_MIN = 200;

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
 * The notices with the sheet open: where they would cover it (`usual`), they take the width left beside it, or the room
 * under it where that is too narrow to read
 */
export function noticesBesideSheet(usual: NoticePlace, sheet: Box): NoticePlace {
  const left = usual.x - usual.width / 2;
  const right = usual.x + usual.width / 2;
  if (sheet.x >= right || sheet.x + sheet.w <= left || sheet.y + sheet.h <= usual.top) return usual;
  const fromSheet = sheet.x + sheet.w / 2 < usual.x;
  const a = fromSheet ? sheet.x + sheet.w + GAP : left;
  const b = fromSheet ? right : sheet.x - GAP;
  if (b - a >= NOTICE_MIN) return { x: (a + b) / 2, width: b - a, top: usual.top };
  return { x: usual.x, width: usual.width, top: sheet.y + sheet.h + GAP };
}
