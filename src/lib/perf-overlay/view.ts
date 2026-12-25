/**
 * What the performance overlay writes: each row's value from a snapshot (`perfRows`, no DOM), and the loop that puts
 * the values on screen and draws the frame time graph. No React after the first render: values about three times a
 * second, the graph on its own small canvas. The labels are React's (components/hud/PerfOverlay.tsx).
 */
import type { PerfOverlayLevel } from "./levels";
import { perfProbe, type PerfSnapshot } from "./probe";

/** Every value the overlay can show, a `[data-perf="<id>"]` element each */
export const PERF_ROW_IDS = [
  "fps", "frameMs",
  "avg", "low", "worst",
  "quality", "picture", "renderer",
  "script", "scene", "hud", "other",
  "card",
  "step", "load", "delay",
  "draws", "triangles", "textures", "meshes", "memory",
  "screen", "limit", "auto",
  "ping", "loss",
] as const;
export type PerfRowId = (typeof PERF_ROW_IDS)[number];

/** The values each level shows (Basic's one line, Medium's six more and the graph, Advanced's all) */
export const PERF_LEVEL_ROWS: Record<Exclude<PerfOverlayLevel, "off">, readonly PerfRowId[]> = {
  basic: ["fps", "frameMs"],
  medium: ["fps", "frameMs", "avg", "low", "worst", "quality", "picture", "renderer"],
  advanced: PERF_ROW_IDS,
};

/** `hud.perf.values` messages: a number with its unit, or a word */
export type PerfText = (
  key: "fps" | "ms" | "percent" | "mb" | "hz" | "none" | "off" | "full" | "steps",
  values?: Record<string, string>
) => string;

const whole = (v: number) => String(Math.round(v));
const tenth = (v: number) => v.toFixed(1);
/** 950, 12 k, 1.2 M */
export const compactCount = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e4 ? `${Math.round(n / 1e3)} k` : String(n));

/** Each value's text, or null for one the browser or the session can't fill (its row is left out, never shown as 0) */
export function perfRows(
  level: Exclude<PerfOverlayLevel, "off">,
  snapshot: PerfSnapshot,
  tx: PerfText,
  qualityName: (id: PerfSnapshot["gauges"]["quality"]) => string
): Partial<Record<PerfRowId, string | null>> {
  const { frames: f, gauges: g, advanced: a } = snapshot;
  const fps = (v: number) => tx("fps", { n: whole(v) });
  const ms = (v: number) => tx("ms", { n: tenth(v) });
  const rows: Partial<Record<PerfRowId, string | null>> = { fps: fps(f.fps), frameMs: ms(f.frameMs) };
  if (level === "basic") return rows;
  rows.avg = fps(f.avgFps);
  rows.low = fps(f.lowFps);
  rows.worst = ms(f.worstMs);
  rows.quality = qualityName(g.quality);
  // (isolated left to right: in Arabic the two numbers would change places)
  rows.picture = g.width > 0 ? `\u2066${g.width}×${g.height}\u2069` : null;
  rows.renderer = g.renderer;
  if (level === "medium") return rows;
  rows.script = a ? ms(a.scriptMs) : null;
  rows.scene = a ? ms(a.sceneMs) : null;
  rows.hud = a ? ms(a.hudMs) : null;
  rows.other = a ? ms(a.otherMs) : null;
  rows.card = a && a.gpuMs !== null ? ms(a.gpuMs) : null;
  const p = a?.physics ?? null;
  rows.step = p ? tx("ms", { n: p.stepMs.toFixed(2) }) : null;
  rows.load = p ? tx("percent", { n: whole(p.busyPct) }) : null;
  rows.delay = p && p.behindMs !== null ? ms(p.behindMs) : null;
  const drawn = a !== null && a.drawCalls > 0;
  rows.draws = drawn ? compactCount(a.drawCalls) : null;
  rows.triangles = drawn ? compactCount(a.triangles) : null;
  rows.textures = a && a.textures > 0 ? compactCount(a.textures) : null;
  rows.meshes = a && a.geometries > 0 ? compactCount(a.geometries) : null;
  rows.memory = a && a.heapMb !== null ? tx("mb", { n: whole(a.heapMb) }) : null;
  rows.screen = g.screenHz === null ? null : tx("hz", { n: whole(g.screenHz) });
  rows.limit = g.fpsCap === 0 ? tx("none") : fps(g.fpsCap);
  rows.auto = g.auto === null ? tx("off") : g.auto.level === 0 ? tx("full") : tx("steps", { level: String(g.auto.level), floor: String(g.auto.floor) });
  rows.ping = g.pingMs === null ? null : tx("ms", { n: whole(g.pingMs) });
  rows.loss = g.lossPct === null ? null : tx("percent", { n: tenth(g.lossPct) });
  return rows;
}

/** The graph's height (ms of frame time): a longer frame is cut at the top and marked */
const GRAPH_MAX_MS = 40;
/** The room right of the plot for the two rates' numbers (CSS px) */
const GUTTER_PX = 22;
/** The loop's turns: the graph every one, the values every third */
const TICK_MS = 100;
const TEXT_EVERY = 3;

/**
 * Writes into `root` until the returned stop is called: each `[data-perf="<id>"]` element's value (its row, the
 * closest `[data-perf-row]`, hidden without one, and a `[data-perf-group]` with no row left), and the graph on the
 * canvas (Medium and up)
 */
export function startPerfView(
  root: HTMLElement,
  level: Exclude<PerfOverlayLevel, "off">,
  tx: PerfText,
  qualityName: (id: PerfSnapshot["gauges"]["quality"]) => string
): () => void {
  const rows = PERF_LEVEL_ROWS[level].flatMap((id) => {
    const el = root.querySelector<HTMLElement>(`[data-perf="${id}"]`);
    // (no text yet: the first write sets every row, whatever a level before left in it)
    return el ? [{ id, el, row: el.closest<HTMLElement>("[data-perf-row]"), text: null as string | null }] : [];
  });
  const groups = [...root.querySelectorAll<HTMLElement>("[data-perf-group]")].map((el) => ({
    el,
    rows: [...el.querySelectorAll<HTMLElement>("[data-perf-row]")],
  }));
  const canvas = root.querySelector("canvas");
  const context = canvas?.getContext("2d") ?? null;
  let columns = new Float32Array(0);
  let dpr = 1;
  let height = 0;
  let colours = { line: "", hitch: "", guide: "", label: "", font: "" };
  const size = () => {
    if (!canvas || !context) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    columns = new Float32Array(Math.max(1, Math.floor(width - GUTTER_PX)));
    const css = getComputedStyle(canvas);
    const colour = (name: string) => css.getPropertyValue(name).trim();
    colours = {
      line: colour("--color-lc-volt"),
      hitch: colour("--color-lc-crimson"),
      guide: "rgba(255,255,255,0.22)",
      label: colour("--color-lc-slate"),
      font: `600 9px ${css.fontFamily}`,
    };
  };

  let hitchMs = Infinity;
  let screenHz: number | null = null;

  const yOf = (ms: number) => height - (Math.min(ms, GRAPH_MAX_MS) / GRAPH_MAX_MS) * height;

  /** A rate's guide line across the plot, and its number beyond the plot's end */
  const guide = (hz: number, baseline: CanvasTextBaseline) => {
    if (!context) return;
    const y = Math.round(yOf(1000 / hz)) + 0.5;
    context.fillStyle = colours.guide;
    context.fillRect(0, y - 0.5, columns.length, 1);
    context.fillStyle = colours.label;
    context.textBaseline = baseline;
    // (a short graph has no room under its lowest line: the number moves up into the gutter, which no line crosses)
    context.fillText(String(Math.round(hz)), columns.length + 4, baseline === "top" ? Math.min(y, height - 9) : y);
  };

  const draw = () => {
    const probe = perfProbe();
    if (!context || !probe || height === 0) return;
    probe.columns(performance.now(), columns);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, columns.length + GUTTER_PX, height);
    context.font = colours.font;
    // The screen's own rate, where it is another one: each number on its own side of its line, so they never meet
    const other = screenHz !== null && Math.abs(screenHz - 60) > 3 ? screenHz : null;
    guide(60, other === null ? "middle" : other > 60 ? "bottom" : "top");
    if (other !== null) guide(other, other > 60 ? "top" : "bottom");
    // A hitch: its whole height in red, so one jumps out
    context.fillStyle = colours.hitch;
    for (let x = 0; x < columns.length; x++) if (columns[x] > Math.min(hitchMs, GRAPH_MAX_MS)) context.fillRect(x - 0.5, 0, 2, height);
    context.beginPath();
    let started = false;
    for (let x = 0; x < columns.length; x++) {
      const v = columns[x];
      if (v <= 0) continue;
      const y = Math.max(0.75, yOf(v));
      if (started) context.lineTo(x + 0.5, y);
      else context.moveTo(x + 0.5, y);
      started = true;
    }
    context.strokeStyle = colours.line;
    context.lineWidth = 1.25;
    context.lineJoin = "round";
    context.stroke();
  };

  const write = () => {
    const snapshot = perfProbe()?.read(performance.now());
    if (!snapshot) return;
    hitchMs = snapshot.frames.hitchMs;
    screenHz = snapshot.gauges.screenHz;
    const next = perfRows(level, snapshot, tx, qualityName);
    let shown = false;
    for (const row of rows) {
      const text = next[row.id] ?? "";
      if (text === row.text) continue;
      // (a row that came or went: the groups look again)
      if (row.text === null || (row.text === "") !== (text === "")) shown = true;
      row.text = text;
      row.el.textContent = text;
      if (row.row) row.row.hidden = text === "";
    }
    if (shown) for (const group of groups) group.el.hidden = group.rows.every((r) => r.hidden);
  };

  size();
  // (the canvas's own box: the window resized, or the graph left off for want of room and back)
  const resize = canvas && typeof ResizeObserver !== "undefined" ? new ResizeObserver(size) : null;
  if (canvas) resize?.observe(canvas);
  let turn = 0;
  const tick = () => {
    if (turn++ % TEXT_EVERY === 0) write();
    draw();
  };
  tick();
  const timer = window.setInterval(tick, TICK_MS);
  return () => {
    window.clearInterval(timer);
    resize?.disconnect();
  };
}
