/**
 * `?perf=1`, WebGL: what the page asked of the GPU process and how long it stood there, for the load report
 * (load-profiler.ts). A long frame says only which script ran; whether it computed, waited for a shader's link, put
 * textures on the GPU or stood in some other call that waits for the GPU process shows here, with the materials.
 * The context's calls are wrapped on the context itself, and only with `?perf=1`: nothing else pays for it.
 *
 * No three.js here.
 */
interface Call {
  t: number;
  ms: number;
  kind: "link" | "wait" | "sync" | "upload" | "draw";
  /** The shader's name for a link and its waits, else the call's */
  what: string;
  bytes?: number;
  /** Where the page asked for it (a link's): the chunk, line and column of the callers */
  from?: string;
}

/** A wait of the garage's picture, or of a car picked in it (link-gate.ts, drive-session.ts) */
export interface PictureWait {
  what: string;
  /** The picture stood still meanwhile (else the frames went on) */
  held: boolean;
  ms: number;
  made: number;
  waitedFor: number;
  textures: number;
  gaveUp: boolean;
}

/** Calls shorter than this are only counted when they are links (ms) */
const KEEP_FROM_MS = 0.5;
const MAX_CALLS = 6000;
const calls: Call[] = [];
const waits: (PictureWait & { t: number })[] = [];
let dropped = 0;

const COMPLETION_STATUS_KHR = 0x91b1;
/** Calls that wait for the GPU process whatever their result */
const SYNC = [
  "getParameter", "getExtension", "getError", "readPixels", "checkFramebufferStatus", "getShaderParameter", "getShaderInfoLog",
  "clientWaitSync", "getSyncParameter", "getQueryParameter", "getBufferSubData", "finish", "getInternalformatParameter", "getShaderPrecisionFormat",
  "getSupportedExtensions", "getContextAttributes",
] as const;
/** ... and those that wait for a program's link */
const PROGRAM = ["getProgramInfoLog", "getActiveUniform", "getActiveUniforms", "getActiveAttrib", "getUniformLocation", "getAttribLocation", "getUniformBlockIndex"] as const;
const UPLOAD = ["texImage2D", "texSubImage2D", "texImage3D", "texSubImage3D", "compressedTexImage2D", "compressedTexSubImage2D", "compressedTexSubImage3D", "texStorage2D", "texStorage3D", "generateMipmap", "bufferData", "bufferSubData"] as const;
const DRAW = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements", "blitFramebuffer", "useProgram", "clear"] as const;

const keep = (c: Call) => {
  if (calls.length >= MAX_CALLS) dropped++;
  else calls.push(c);
};

function sizeOf(args: readonly unknown[]): number {
  for (let i = args.length - 1; i >= 0; i--) {
    const a = args[i] as { byteLength?: number; width?: number; height?: number } | null;
    if (!a || typeof a !== "object") continue;
    if (typeof a.byteLength === "number") return a.byteLength;
    if (typeof a.width === "number" && typeof a.height === "number") return a.width * a.height * 4;
  }
  return 0;
}

/** The callers' places in the build's chunks, three's own frames and all (mapped back with the build's source maps) */
function callers(): string {
  const lines = (new Error().stack ?? "").split("\n").slice(4);
  const out: string[] = [];
  for (const l of lines) {
    const m = /([\w.~-]+\.js):(\d+):(\d+)/.exec(l);
    if (m) out.push(`${m[1]}:${m[2]}:${m[3]}`);
    if (out.length >= 12) break;
  }
  return out.join(" ");
}

/** Wraps `gl`'s calls (once per context) */
export function logGpuCalls(gl: WebGL2RenderingContext): void {
  if (typeof window === "undefined" || new URLSearchParams(window.location.search).get("perf") !== "1") return;
  const g = gl as unknown as Record<string, unknown> & { __lcCallLog?: true };
  if (g.__lcCallLog) return;
  g.__lcCallLog = true;
  const names = new WeakMap<object, string>();
  const wrap = (name: string, make: (own: (...a: unknown[]) => unknown) => (...a: unknown[]) => unknown) => {
    const own = g[name];
    if (typeof own === "function") g[name] = make((own as (...a: unknown[]) => unknown).bind(gl));
  };
  const timed = (kind: Call["kind"], what: (a: unknown[]) => string, bytes?: (a: unknown[]) => number) => (own: (...a: unknown[]) => unknown) =>
    (...a: unknown[]) => {
      const t = performance.now();
      const r = own(...a);
      const ms = performance.now() - t;
      if (ms >= KEEP_FROM_MS) keep({ t, ms, kind, what: what(a), ...(bytes ? { bytes: bytes(a) } : {}) });
      return r;
    };
  wrap("shaderSource", (own) => (...a) => {
    const src = String(a[1]);
    const type = /#define SHADER_TYPE (\w+)/.exec(src)?.[1] ?? "";
    const name = /#define SHADER_NAME (\S+)/.exec(src)?.[1] ?? "";
    // (which lights it was made for: the garage's and the circuit's differ)
    const lights = /directionalLights\[ (\d+) \]/.exec(src)?.[1];
    names.set(a[0] as object, `${name && name !== type ? `${type} ${name}` : type}${lights === undefined ? "" : ` D${lights}`}${src.includes("uLcProbeA") ? " p" : ""}`.trim() || "shader");
    return own(...a);
  });
  wrap("attachShader", (own) => (...a) => {
    const name = names.get(a[1] as object);
    // (the fragment shader is attached last and says the most)
    if (name) names.set(a[0] as object, name);
    return own(...a);
  });
  const programName = (p: unknown) => names.get(p as object) ?? "program";
  wrap("linkProgram", (own) => (...a) => {
    const t = performance.now();
    const r = own(...a);
    keep({ t, ms: performance.now() - t, kind: "link", what: programName(a[0]), from: callers() });
    return r;
  });
  wrap("getProgramParameter", (own) => {
    const wait = timed("wait", (a) => programName(a[0]))(own);
    return (...a) => (a[1] === COMPLETION_STATUS_KHR ? own(...a) : wait(...a));
  });
  for (const n of PROGRAM) wrap(n, timed("wait", (a) => programName(a[0])));
  for (const n of SYNC) wrap(n, timed("sync", (a) => (typeof a[0] === "string" ? `${n} ${a[0]}` : typeof a[0] === "number" ? `${n} 0x${a[0].toString(16)}` : n)));
  for (const n of UPLOAD) wrap(n, timed("upload", () => n, sizeOf));
  for (const n of DRAW) wrap(n, timed("draw", () => n));
}

/** A wait of the picture's, noted for the report */
export function notePictureWait(wait: PictureWait): void {
  if (waits.length < 60) waits.push({ t: performance.now(), ...wait });
}

const top = (rows: readonly { what: string; ms: number }[], n: number): string[] => {
  const by = new Map<string, { n: number; ms: number }>();
  for (const r of rows) {
    const e = by.get(r.what) ?? { n: 0, ms: 0 };
    e.n++;
    e.ms += r.ms;
    by.set(r.what, e);
  }
  return [...by].sort((a, b) => b[1].ms - a[1].ms).slice(0, n).map(([what, e]) => `${what}${e.n > 1 ? ` x${e.n}` : ""} ${Math.round(e.ms)}ms`);
};

const sum = (rows: readonly Call[]) => Math.round(rows.reduce((s, c) => s + c.ms, 0));

/** What the page asked of the GPU between two times (performance.now), or null where nothing was logged */
export function gpuCallsBetween(from: number, to: number): Record<string, unknown> | null {
  if (calls.length === 0) return null;
  const rows = calls.filter((c) => c.t >= from - 1 && c.t <= to);
  if (rows.length === 0) return null;
  const of = (kind: Call["kind"]) => rows.filter((c) => c.kind === kind);
  const links = of("link");
  const wait = of("wait");
  const sync = of("sync");
  const upload = of("upload");
  const draw = of("draw");
  const sites = new Map<string, number>();
  for (const l of links) if (l.from) sites.set(l.from, (sites.get(l.from) ?? 0) + 1);
  return {
    linked: links.length,
    ...(links.length ? { linkedWhat: links.slice(0, 40).map((l) => l.what), linkedFrom: [...sites].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([s, n]) => `${n}: ${s}`) } : {}),
    ...(wait.length ? { linkWaitMs: sum(wait), linkWaits: top(wait, 24) } : {}),
    ...(sync.length ? { otherWaitMs: sum(sync), otherWaits: top(sync, 8) } : {}),
    ...(upload.length ? { uploadMs: sum(upload), uploads: top(upload, 5), uploadMB: Math.round(upload.reduce((s, c) => s + (c.bytes ?? 0), 0) / 1e6) } : {}),
    ...(draw.length ? { slowDrawMs: sum(draw), slowDraws: top(draw, 4) } : {}),
  };
}

/** The whole run's: the programs linked, the time the page stood, and every wait of the picture's */
export function gpuCallTotals(startMs: number): Record<string, unknown> | null {
  if (calls.length === 0 && waits.length === 0) return null;
  const links = calls.filter((c) => c.kind === "link" && c.t >= startMs);
  const perSecond: Record<string, number> = {};
  for (const l of links) {
    const s = String(Math.floor((l.t - startMs) / 1000));
    perSecond[s] = (perSecond[s] ?? 0) + 1;
  }
  return {
    programsLinked: links.length,
    linkedPerSecond: perSecond,
    stoodForLinksMs: sum(calls.filter((c) => c.kind === "wait")),
    stoodForOtherCallsMs: sum(calls.filter((c) => c.kind === "sync")),
    stoodForUploadsMs: sum(calls.filter((c) => c.kind === "upload")),
    ...(dropped ? { callsNotKept: dropped } : {}),
    pictureWaits: waits.map(({ t, ...w }) => ({ endedAtMs: Math.round(t - startMs), ...w, ms: Math.round(w.ms) })),
  };
}
