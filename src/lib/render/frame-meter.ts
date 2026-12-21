/**
 * The frames the game drew, for the Discord Activity's test panel (DiscordActivityPanel.tsx): drive-session.ts notes
 * each frame its loop draws (the frame-rate cap, a precompile or a lost GPU context can skip one), and the panel counts
 * those of the last second beside the browser's own animation frames. The two differ when the game holds its picture,
 * and both drop when the page's main thread is busy (loading a circuit, compiling shaders).
 *
 * A fixed ring of the last frames' times (ms, the animation frame's timestamp: performance.now's clock); nothing else
 * is kept, and noting a frame is one store.
 */
const SIZE = 512;
const drawnAt = new Float64Array(SIZE);
let next = 0;
let count = 0;

/** The game drew a frame at `nowMs` */
export function noteDrawnFrame(nowMs: number): void {
  drawnAt[next] = nowMs;
  next = (next + 1) % SIZE;
  if (count < SIZE) count++;
}

/** Frames the game drew in the second up to `nowMs`; null before it drew any (no session yet) */
export function drawnFramesLastSecond(nowMs: number): number | null {
  if (count === 0) return null;
  let n = 0;
  for (let i = 0; i < count; i++) {
    const at = drawnAt[(next - 1 - i + SIZE) % SIZE];
    if (at > nowMs) continue;
    if (nowMs - at > 1000) break;
    n++;
  }
  return n;
}

/** Forgets every frame (the checks) */
export function resetFrameMeter(): void {
  next = 0;
  count = 0;
}
