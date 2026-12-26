/**
 * Mobile instruments and the area the touch layout leaves for them. Dimensions are in CSS pixels inside the safe
 * frame. Keep live messages out of the layout calculation so a call never moves the controls under a driver's thumbs.
 */
export function phoneHudLayout(width: number, height: number, scale: number, touch: boolean, safeHeight = height, menu = false) {
  const w = Math.min(width, height * 2.4);
  const columns = w < 520;
  const inset = 16;
  const tablet = w > 640 && height > 512;
  // On narrow screens, keep the entire row of three touch buttons clear even when tilt isn't in use yet.
  const fit = columns
    ? Math.min((w - 2 * inset - 8) / (132 + 156), touch ? (w - 2 * inset - 148 - 8) / 150 : Infinity)
    : (w - 2 * inset - 16) / (2 * 150 + 156);
  // In landscape, two compact calls (29 px each and a 4 px gap) must fit between the dash and
  // the default accessory row. The wider call needs 252 px between the two instrument columns.
  const accessoryRow = 16 + 116 + 16 + 48;
  const callFit = touch && !columns && !tablet
    ? Math.max(0.75, Math.min((safeHeight - accessoryRow - 18 - 4) / (58 + 62), (w - 2 * (inset + 8)) / (300 + 252)))
    : Infinity;
  const k = Math.max(0.7, Math.min(fit, callFit, scale * (tablet ? 1.18 : 1)));
  // Under the touch pause and camera buttons, or under the menu button of a touch screen without them
  const leftTop = touch || menu ? 64 : 12;
  // What the menu button alone moved them down: a box the player has placed is measured from where it was without it
  const menuStep = menu && !touch ? leftTop - 12 : 0;
  // Leave the area over a steering wheel clear for downshifts. A narrow view needs two rows on the left.
  const sideBySide = !columns && w >= 2 * (inset + 132 * k * 2 + 5 + 8) + 210;
  const wheelAndShift = 16 + 128 + 16 + 48 + 8;
  const leftScale = sideBySide || columns || !touch ? k : Math.min(k, Math.max(0.8, (safeHeight - wheelAndShift - leftTop - 5) / 84));
  const tyreTop = sideBySide ? leftTop : leftTop + 42 * leftScale + 5;
  const tyreLeft = sideBySide ? inset + 132 * leftScale + 5 : inset;
  const dashTop = columns ? 12 + 76 * k + 6 : 12;
  const dashBottom = dashTop + 58 * k;
  const noticeTop = Math.round(columns ? Math.max(tyreTop + 42 * k, dashBottom) + 7 : dashBottom + 6);
  // Grow messages with the HUD up to the point where a two-line call would cover the apex.
  const noticeScale = Math.min(scale, callFit, columns ? 1.1 : (height < 480 ? 1.15 : 1.4));
  const noticeHeight = (columns ? 84 : tablet ? 54 : 44) * noticeScale;
  const margin = Math.max(tyreLeft + 132 * leftScale, inset + 150 * k) + 8;
  const noticeWidth = columns ? w - 24 : Math.min(w - 2 * margin, 480 * noticeScale);
  // The track map's place: between the dash (156 wide, centred) and the lap clock (150 wide), where 96 px are free.
  // `offset` is from the middle of the screen; `width` is before the HUD's size, as the box is scaled with the rest
  const mapRoom = columns ? 0 : w / 2 - (78 * k + 6) - (inset + 150 * k + 6);
  const mapShown = Math.min(PHONE_MAP_WIDTH.max * k, mapRoom);
  const map = mapRoom >= PHONE_MAP_WIDTH.min ? { offset: 78 * k + 6 + (mapRoom - mapShown) / 2, width: mapShown / k } : null;
  return { columns, inset, k, leftTop, menuStep, leftScale, tyreLeft, tyreTop, dashTop, noticeTop, noticeScale, noticeWidth, noticeHeight, map };
}

/** The Phone HUD's track map: as wide as this at most, and not drawn in less room than `min` (px on screen) */
export const PHONE_MAP_WIDTH = { min: 96, max: 170 } as const;

export type PhoneHudLayout = ReturnType<typeof phoneHudLayout>;
