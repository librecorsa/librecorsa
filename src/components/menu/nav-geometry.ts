/**
 * Which control a direction leads to, from boxes on screen alone. Pure (no DOM), so scripts/verify/verify-menu-nav.ts
 * can check it; useFocusNav.ts feeds it what is on the screen.
 *
 * The order, for a press from `from`:
 * 1. What overlaps its row (left / right) or column (up / down) inside its own group, the nearest first.
 * 2. Outwards group by group: the nearest group (or lone control) that way. A group not in line with the control
 *    counts as further away, and one that does not even reach into its row / column is not taken.
 * 3. Up / down only: the next row of its own group (then of the groups round it), nearest column first.
 * Nothing left: the focus stays. Positions are those on screen, so a right-to-left page needs nothing of its own.
 */

export type NavDir = "up" | "down" | "left" | "right";

export interface NavBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface NavItem<T> {
  ref: T;
  box: NavBox;
  /** The groups round it (`data-nav-zone`), outermost first; compared by identity */
  zones: readonly unknown[];
  /** The row of the page it sits in (`data-setting-row`): from above or below, the row is what the eye sees */
  row?: { key: unknown; box: NavBox };
}

export const OPPOSITE: Record<NavDir, NavDir> = { up: "down", down: "up", left: "right", right: "left" };

/** How much further away (px) a group counts when none of it is in line with the control */
const OFF_LINE_PENALTY = 160;
/** Gaps this close (px) are one row (or column): the nearer across it wins */
const SAME_ROW = 12;
/** Boxes must share more than this (px) to be in line */
const TOUCH = 4;

const vertical = (dir: NavDir) => dir === "up" || dir === "down";
const width = (b: NavBox) => b.right - b.left;
const height = (b: NavBox) => b.bottom - b.top;

const contains = (a: NavBox, b: NavBox) => b.left >= a.left && b.right <= a.right && b.top >= a.top && b.bottom <= a.bottom;

/** `to` lies in that direction by its near edge (half of the smaller box may overlap), not merely by its centre */
export function isAhead(from: NavBox, to: NavBox, dir: NavDir): boolean {
  const along =
    dir === "down"
      ? to.top + to.bottom - (from.top + from.bottom)
      : dir === "up"
        ? from.top + from.bottom - (to.top + to.bottom)
        : dir === "right"
          ? to.left + to.right - (from.left + from.right)
          : from.left + from.right - (to.left + to.right);
  if (along <= 4) return false;
  // One inside the other has no near edge to compare
  if (contains(from, to) || contains(to, from)) return true;
  const slack = 0.5 * (vertical(dir) ? Math.min(height(from), height(to)) : Math.min(width(from), width(to)));
  if (dir === "down") return to.top >= from.bottom - slack;
  if (dir === "up") return to.bottom <= from.top + slack;
  if (dir === "right") return to.left >= from.right - slack;
  return to.right <= from.left + slack;
}

/** `to` shares the control's column (up / down) or row (left / right) */
export function inLine(from: NavBox, to: NavBox, dir: NavDir): boolean {
  return vertical(dir)
    ? Math.min(from.right, to.right) - Math.max(from.left, to.left) > TOUCH
    : Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top) > TOUCH;
}

/**
 * The nearest in line with `from`. From above or below, a control in a settings row counts as wide as the row; the one
 * the move starts on only when nothing is in line with the control itself.
 */
function straightTo<T>(from: NavItem<T>, items: readonly NavItem<T>[], dir: NavDir): NavItem<T> | null {
  const look = (start: NavBox) =>
    nearestOf(
      from.box,
      items.filter((i) => inLine(start, vertical(dir) && i.row && i.row.key !== from.row?.key ? i.row.box : i.box, dir)),
      dir,
    );
  return look(from.box) ?? (vertical(dir) && from.row ? look(from.row.box) : null);
}

/** The space between the two along the direction */
function gap(from: NavBox, to: NavBox, dir: NavDir): number {
  const d =
    dir === "down" ? to.top - from.bottom : dir === "up" ? from.top - to.bottom : dir === "right" ? to.left - from.right : from.left - to.right;
  return Math.max(0, d);
}

/** How far off to the side the centres are */
function across(from: NavBox, to: NavBox, dir: NavDir): number {
  return vertical(dir)
    ? Math.abs(to.left + to.right - (from.left + from.right)) / 2
    : Math.abs(to.top + to.bottom - (from.top + from.bottom)) / 2;
}

/** Of the nearest row (or column) that way, the one least off to the side */
function nearestOf<T>(from: NavBox, items: readonly NavItem<T>[], dir: NavDir): NavItem<T> | null {
  if (!items.length) return null;
  const first = Math.min(...items.map((i) => gap(from, i.box, dir)));
  let best: NavItem<T> | null = null;
  for (const i of items) {
    if (gap(from, i.box, dir) > first + SAME_ROW) continue;
    if (!best || across(from, i.box, dir) < across(from, best.box, dir)) best = i;
  }
  return best;
}

const union = (boxes: readonly NavBox[]): NavBox => ({
  left: Math.min(...boxes.map((b) => b.left)),
  top: Math.min(...boxes.map((b) => b.top)),
  right: Math.max(...boxes.map((b) => b.right)),
  bottom: Math.max(...boxes.map((b) => b.bottom)),
});

/** Inside the same groups as `from`, `depth` of them */
const within = <T>(item: NavItem<T>, from: NavItem<T>, depth: number): boolean => {
  for (let i = 0; i < depth; i++) if (item.zones[i] !== from.zones[i]) return false;
  return true;
};

export function pickTarget<T>(from: NavItem<T>, items: readonly NavItem<T>[], dir: NavDir): NavItem<T> | null {
  const others = items.filter((i) => i.ref !== from.ref);
  const ahead = others.filter((i) => isAhead(from.box, i.box, dir));
  if (!ahead.length) return null;
  const own = from.zones.length;

  const inOwn = straightTo(
    from,
    ahead.filter((i) => within(i, from, own)),
    dir,
  );
  if (inOwn) return inOwn;

  for (let depth = own - 1; depth >= 0; depth--) {
    // The groups one step down from here that the control is not in, and the lone controls at this level
    const units = new Map<unknown, NavItem<T>[]>();
    for (const i of ahead) {
      if (!within(i, from, depth) || within(i, from, depth + 1)) continue;
      const key = i.zones.length > depth ? i.zones[depth] : i;
      const list = units.get(key);
      if (list) list.push(i);
      else units.set(key, [i]);
    }
    let best: NavItem<T> | null = null;
    let bestScore = Infinity;
    for (const [key, list] of units) {
      // The whole group, the parts behind the control too, says whether it reaches into the control's row / column
      const whole = union(
        others.filter((i) => i === key || (i.zones.length > depth && i.zones[depth] === key)).map((i) => i.box),
      );
      if (!inLine(vertical(dir) && from.row ? from.row.box : from.box, whole, dir)) continue;
      const straight = straightTo(from, list, dir);
      const pick = straight ?? nearestOf(from.box, list, dir)!;
      const score = gap(from.box, pick.box, dir) + (straight ? 0 : OFF_LINE_PENALTY) + across(from.box, pick.box, dir) * 0.01;
      if (score < bestScore) {
        bestScore = score;
        best = pick;
      }
    }
    if (best) return best;
  }

  if (!vertical(dir)) return null;
  // Wholly above / below only: up / down must never step sideways. Inside a group this never leaves the outermost one.
  for (let depth = own; depth >= Math.min(own, 1); depth--) {
    const rows = ahead.filter((i) => within(i, from, depth) && (dir === "down" ? i.box.top >= from.box.bottom - 2 : i.box.bottom <= from.box.top + 2));
    const row = nearestOf(from.box, rows, dir);
    if (row) return row;
  }
  return null;
}

/** The control nearest a place on screen (where the focus was when its control went) */
export function nearestToBox<T>(box: NavBox, items: readonly NavItem<T>[]): NavItem<T> | null {
  let best: NavItem<T> | null = null;
  let bestScore = Infinity;
  for (const i of items) {
    const dx = i.box.left + i.box.right - (box.left + box.right);
    const dy = i.box.top + i.box.bottom - (box.top + box.bottom);
    const score = Math.hypot(dx, dy);
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}
