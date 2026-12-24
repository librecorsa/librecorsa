/**
 * What the performance overlay writes: each row's text from a snapshot (`perfRows`, no DOM), and the loop that puts it
 * on screen beside the frame time graph. No React after the first render: text about three times a second, the graph
 * on its own small canvas.
 */
import type { PerfOverlayLevel } from "./levels";
import { perfProbe, type PerfSnapshot } from "./probe";

export const PERF_ROW_IDS = ["head", "stats", "picture", "script", "gpu", "physics", "draws", "memory", "screen", "auto", "net"] as const;
export type PerfRowId = (typeof PERF_ROW_IDS)[number];

/** The rows each level writes (Basic's one line, Medium's two more and the graph, Advanced's all) */
export const PERF_LEVEL_ROWS: Record<Exclude<PerfOverlayLevel, "off">, readonly PerfRowId[]> = {
  basic: ["head"],
  medium: ["head", "stats", "picture"],
  advanced: PERF_ROW_IDS,
};

/** `hud.perf` messages */
export type PerfText = (
  key:
    | "head"
    | "stats"
    | "script"
    | "gpu"
    | "physics"
    | "behind"
    | "draws"
    | "resources"
    | "heap"
    | "screen"
    | "noLimit"
    | "limit"
    | "autoOff"
    | "autoFull"
    | "autoSteps"
    | "ping"
    | "loss",
  values?: Record<string, string>
) => string;

const whole = (v: number) => String(Math.round(v));
const ms = (v: number) => v.toFixed(1);
/** 950, 12 k, 1.2 M */
export const compactCount = (n: number): string => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n >= 1e4 ? `${Math.round(n / 1e3)} k` : String(n));
const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(" · ") || null;

/** Each row's text, or null for a row the browser or the session can't fill (it is left out, never shown as 0) */
export function perfRows(
  level: Exclude<PerfOverlayLevel, "off">,
  snapshot: PerfSnapshot,
  tx: PerfText,
  qualityName: (id: PerfSnapshot["gauges"]["quality"]) => string
): Partial<Record<PerfRowId, string | null>> {
  const { frames: f, gauges: g, advanced: a } = snapshot;
  const rows: Partial<Record<PerfRowId, string | null>> = { head: tx("head", { fps: whole(f.fps), ms: ms(f.frameMs) }) };
  if (level === "basic") return rows;
  rows.stats = tx("stats", { avg: whole(f.avgFps), low: whole(f.lowFps), worst: ms(f.worstMs) });
  // (isolated left to right: in Arabic the two numbers would change places)
  rows.picture = join(qualityName(g.quality), g.width > 0 ? `\u2066${g.width}×${g.height}\u2069` : null, g.renderer);
  if (level === "medium") return rows;
  rows.script = a ? tx("script", { total: ms(a.scriptMs), scene: ms(a.sceneMs), hud: ms(a.hudMs), other: ms(a.otherMs) }) : null;
  rows.gpu = a && a.gpuMs !== null ? tx("gpu", { ms: ms(a.gpuMs) }) : null;
  const p = a?.physics ?? null;
  rows.physics = p
    ? join(tx("physics", { step: p.stepMs.toFixed(2), busy: whole(p.busyPct) }), p.behindMs === null ? null : tx("behind", { ms: ms(p.behindMs) }))
    : null;
  rows.draws = a && a.drawCalls > 0 ? tx("draws", { calls: compactCount(a.drawCalls), triangles: compactCount(a.triangles) }) : null;
  rows.memory = a
    ? join(
        a.textures > 0 ? tx("resources", { textures: String(a.textures), geometries: String(a.geometries) }) : null,
        a.heapMb === null ? null : tx("heap", { mb: whole(a.heapMb) })
      )
    : null;
  rows.screen = join(
    g.screenHz === null ? null : tx("screen", { hz: whole(g.screenHz) }),
    g.fpsCap === 0 ? tx("noLimit") : tx("limit", { fps: String(g.fpsCap) })
  );
  rows.auto =
    g.auto === null ? tx("autoOff") : g.auto.level === 0 ? tx("autoFull") : tx("autoSteps", { level: String(g.auto.level), floor: String(g.auto.floor) });
  rows.net = join(
    g.pingMs === null ? null : tx("ping", { ms: whole(g.pingMs) }),
    g.lossPct === null ? null : tx("loss", { pct: g.lossPct.toFixed(1) })
  );
  return rows;
}

/** The graph's height (ms of frame time): a longer frame fills it */
const GRAPH_MAX_MS = 40;
/** The loop's turns: the graph every one, the text every third */
const TICK_MS = 100;
const TEXT_EVERY = 3;
/** One column of the graph (CSS px) */
const COLUMN_PX = 1;

/**
 * Writes into `root` until the returned stop is called: a `[data-perf="<row id>"]` element per row, and a canvas for
 * the graph (Medium and up)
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
    return el ? [{ id, el, text: null as string | null }] : [];
  });
  const canvas = root.querySelector("canvas");
  const context = canvas?.getContext("2d") ?? null;
  let columns = new Float32Array(0);
  let dpr = 1;
  let height = 0;
  let colours = { bar: "", hitch: "", line: "", label: "" };
  const size = () => {
    if (!canvas || !context) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    columns = new Float32Array(Math.max(1, Math.floor(width / COLUMN_PX)));
    const css = getComputedStyle(canvas);
    const colour = (name: string) => css.getPropertyValue(name).trim();
    colours = { bar: colour("--color-lc-volt"), hitch: colour("--color-lc-crimson"), line: "rgba(255,255,255,0.45)", label: colour("--color-lc-chalk") };
  };

  let hitchMs = Infinity;
  let screenHz: number | null = null;

  const line = (hz: number, labelX: number) => {
    if (!context) return;
    const y = Math.round(height - (1000 / hz / GRAPH_MAX_MS) * height) + 0.5;
    context.fillStyle = colours.line;
    context.fillRect(0, y, columns.length * COLUMN_PX, 1);
    context.fillStyle = colours.label;
    context.fillText(String(Math.round(hz)), labelX, y - 1);
  };

  const draw = () => {
    const probe = perfProbe();
    if (!context || !probe || height === 0) return;
    probe.columns(performance.now(), columns);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, columns.length * COLUMN_PX, height);
    // Every bar of one colour in one go, then the hitches
    for (const hitch of [false, true]) {
      context.fillStyle = hitch ? colours.hitch : colours.bar;
      for (let x = 0; x < columns.length; x++) {
        const v = columns[x];
        if (v <= 0 || v > hitchMs !== hitch) continue;
        const h = Math.max(1, (Math.min(v, GRAPH_MAX_MS) / GRAPH_MAX_MS) * height);
        context.fillRect(x * COLUMN_PX, height - h, COLUMN_PX, h);
      }
    }
    context.font = "9px sans-serif";
    line(60, 2);
    // The screen's own rate, where it is another one (its number beside the 60: the two lines are close)
    if (screenHz !== null && Math.abs(screenHz - 60) > 3) line(screenHz, 18);
  };

  const write = () => {
    const snapshot = perfProbe()?.read(performance.now());
    if (!snapshot) return;
    hitchMs = snapshot.frames.hitchMs;
    screenHz = snapshot.gauges.screenHz;
    const next = perfRows(level, snapshot, tx, qualityName);
    for (const row of rows) {
      const text = next[row.id] ?? "";
      if (text === row.text) continue;
      row.text = text;
      row.el.textContent = text;
      row.el.hidden = text === "";
    }
  };

  size();
  window.addEventListener("resize", size);
  let turn = 0;
  const tick = () => {
    if (turn++ % TEXT_EVERY === 0) write();
    draw();
  };
  tick();
  const timer = window.setInterval(tick, TICK_MS);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("resize", size);
  };
}
