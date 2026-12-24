/**
 * Where the performance overlay stands in its column of the screen: between the HUD's boxes there, never on one
 * (components/hud/use-perf-place.ts measures them, and leaves off the lower rows that don't fit)
 */
export interface Span {
  top: number;
  bottom: number;
}

/** Room kept at the screen's top and bottom edge (px) */
const EDGE_ROOM = 2;

/**
 * The stretch of a column `viewport` high the overlay gets, `taken` boxes in it and `gap` kept from each (below 0:
 * it may reach that far into one's padding): at `start`, its own place, if all `want` px fit there; else the first
 * stretch that holds them, else the tallest.
 */
export function placeInColumn(taken: readonly Span[], start: number, want: number, viewport: number, gap: number): Span {
  const free: Span[] = [];
  let from = EDGE_ROOM;
  for (const box of [...taken].sort((a, b) => a.top - b.top)) {
    if (box.top - gap > from) free.push({ top: from, bottom: box.top - gap });
    from = Math.max(from, box.bottom + gap);
  }
  if (viewport - EDGE_ROOM > from) free.push({ top: from, bottom: viewport - EDGE_ROOM });
  const home = free.find((s) => start >= s.top && start < s.bottom);
  if (home && home.bottom - start >= want) return { top: start, bottom: home.bottom };
  const height = (s: Span) => s.bottom - s.top;
  return (
    free.find((s) => height(s) >= want) ??
    free.reduce((best, s) => (height(s) > height(best) ? s : best), { top: start, bottom: start })
  );
}
