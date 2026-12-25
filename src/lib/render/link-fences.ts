/**
 * WebGL in Firefox: shader programs linked without the page standing still for them.
 *
 * Firefox has no KHR_parallel_shader_compile, so nothing told the page when a link was done, and three asked for each
 * program's result straight after its link. Firefox's WebGL runs in its graphics process: the link is only a message
 * there, but that question waits until the process has got to the end of it, and on Windows each link is an HLSL
 * compile (240 ms a program on an RTX 4080 with a 13600K, 25 Dec 2026: a car picked in the menus stood the page for
 * 3.4 s, a drive with it for 24.6 s).
 *
 * A fence put behind the link answers without waiting: Firefox tells the page of a finished fence by itself, and one
 * asked with no time to wait says "not yet" at once. So the links are sent one at a time, each with its fence, and the
 * context answers for the extension Firefox lacks: `getExtension("KHR_parallel_shader_compile")` is there and
 * COMPLETION_STATUS_KHR is the fence's word. Everything that already waits for Chrome's links (link-gate.ts,
 * compile-slices.ts, three's compileAsync) then waits for these the same way, with the page alive meanwhile.
 *
 * One at a time, the last one asked for first: the graphics process links in the order it is told to and draws nothing
 * meanwhile, so a circuit's hundred links sent at once would hold up both the picture and a car picked after them. One
 * that has waited for 3 s gets every second turn, or the hundred asked after it would leave it for the end.
 * Whoever can't wait (three's draw with a program made in it) asks for the result as before: that program goes at once
 * and the page waits for it, as it did for all of them.
 *
 * Only where fences work this way: a browser that lets the page wait on one (MAX_CLIENT_WAIT_TIMEOUT_WEBGL over 0,
 * Firefox alone) and has no parallel compile. Chrome, Edge and Safari never get here. No three.js in this file.
 */
export interface LinkFences {
  /** Programs waiting for their turn, the one being linked included */
  readonly waiting: number;
  /** When the last links were done (the page's clock, ms): a wait for many goes on for as long as this moves */
  readonly lastDoneMs: number;
  /** The fences stayed silent: links are waited for where they are asked about, as without this file */
  readonly gaveUp: boolean;
}

/** The answer's number in KHR_parallel_shader_compile */
const COMPLETION_STATUS_KHR = 0x91b1;
/**
 * A fence silent for this long, and this much more for each link of its round after the first, is not waited for any
 * more: the result is asked for, which waits for the link itself (ms). Only time the page was awake in counts, a second
 * at most between two looks: one that stood has not heard of the fence yet
 */
const FENCE_SILENT_MS = 5000;
const FENCE_SILENT_LINK_MS = 1000;
const LOOK_COUNTS_MS = 1000;
/** Fences silent in a row before they are given up for good, and every link is done as before them */
const SILENT_MAX = 2;
/** Between two looks at the fence (ms) */
const POLL_MS = 4;
/** Links sent together (small ones: a round of them quicker than this lets the next be twice as big) */
const QUICK_ROUND_MS = 30;
const MAX_ROUND = 8;
/** ... and in a background tab, whose timers come once a second: nothing is on screen to keep smooth */
const HIDDEN_ROUND = 16;
/** A link asked for this long ago is not left behind those asked after it (ms) */
const WAITED_LONG_MS = 3000;

interface Link {
  program: WebGLProgram;
  state: "queued" | "sent" | "done";
  /** When it was asked for (ms) */
  at: number;
}

const installed = new WeakMap<object, LinkFences>();

/** The fences on `gl`, or null where links are done another way */
export function linkFencesOf(gl: object): LinkFences | null {
  return installed.get(gl) ?? null;
}

/**
 * Puts them on `gl` (once; null where they are not for this browser). Before the context's first program, and before
 * anything asks for its extensions. `env`: the clock, the timers and the page's visibility, for the checks
 */
export function installLinkFences(
  gl: WebGL2RenderingContext,
  env: { now(): number; later(fn: () => void, ms: number): void; hidden(): boolean } = {
    now: () => performance.now(),
    later: (fn, ms) => void setTimeout(fn, ms),
    hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  }
): LinkFences | null {
  const had = installed.get(gl);
  if (had) return had;
  if (typeof gl.fenceSync !== "function" || gl.MAX_CLIENT_WAIT_TIMEOUT_WEBGL === undefined) return null;
  if (gl.getExtension("KHR_parallel_shader_compile")) return null;
  if (!(Number(gl.getParameter(gl.MAX_CLIENT_WAIT_TIMEOUT_WEBGL)) > 0)) return null;

  const links = new Map<WebGLProgram, Link>();
  const queue: Link[] = [];
  let sent: Link[] = [];
  let round = 1;
  const shadersOf = new WeakMap<WebGLProgram, WebGLShader[]>();
  /** Shaders whose compile waits for their program's turn */
  const uncompiled = new WeakSet<WebGLShader>();
  let silent = 0;
  let lastDoneMs = 0;
  /** The last turn went to one that had waited long: the next is the newest's again */
  let oldTurn = false;
  let gaveUp = false;
  const own = {
    getExtension: gl.getExtension.bind(gl),
    compileShader: gl.compileShader.bind(gl),
    linkProgram: gl.linkProgram.bind(gl),
    attachShader: gl.attachShader.bind(gl),
    getProgramParameter: gl.getProgramParameter.bind(gl),
  };

  const compileNow = (shader: WebGLShader) => {
    if (uncompiled.delete(shader)) own.compileShader(shader);
  };
  /** The link sent to the graphics process, its shaders' compiles before it */
  const send = (link: Link) => {
    for (const s of shadersOf.get(link.program) ?? []) compileNow(s);
    own.linkProgram(link.program);
    link.state = "sent";
  };
  const drop = (link: Link) => {
    const at = queue.indexOf(link);
    if (at >= 0) queue.splice(at, 1);
  };
  /** Someone asks for what only a linked program can say, or can't wait: sent now, and the asking waits for it */
  const needNow = (program: WebGLProgram | null) => {
    if (links.size === 0 || !program) return;
    const link = links.get(program);
    if (!link) return;
    if (link.state === "queued") {
      drop(link);
      send(link);
    }
    links.delete(program);
    link.state = "done";
  };

  const next = () => {
    if (sent.length > 0 || queue.length === 0) return;
    const lost = gl.isContextLost();
    if (lost || gaveUp) {
      // Nothing links any more in a lost context: every answer is "done", as its own is
      for (const l of queue) {
        if (!lost) send(l);
        links.delete(l.program);
        l.state = "done";
      }
      queue.length = 0;
      return;
    }
    const n = Math.min(env.hidden() ? HIDDEN_ROUND : round, queue.length);
    const old = env.now() - queue[0].at > WAITED_LONG_MS && !oldTurn ? 1 : 0;
    sent = [...queue.splice(0, old), ...queue.splice(Math.max(0, queue.length - (n - old)), n - old).reverse()];
    oldTurn = old > 0 && n === 1;
    for (const l of sent) send(l);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const t0 = env.now();
    const patience = FENCE_SILENT_MS + (n - 1) * FENCE_SILENT_LINK_MS;
    let last = t0;
    let waited = 0;
    const look = () => {
      if (sync && !gl.isContextLost()) {
        const quiet = gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED;
        const now = env.now();
        waited += Math.min(LOOK_COUNTS_MS, now - last);
        last = now;
        if (quiet && waited < patience) return env.later(look, POLL_MS);
        silent = quiet ? silent + 1 : 0;
        if (silent >= SILENT_MAX) gaveUp = true;
        gl.deleteSync(sync);
      }
      const took = env.now() - t0;
      for (const l of sent) {
        // The browser keeps the answer from here on: three's own questions about the program are not messages then, and
        // so don't stand behind the next link
        if (l.state === "sent" && !gl.isContextLost()) own.getProgramParameter(l.program, gl.LINK_STATUS);
        l.state = "done";
        links.delete(l.program);
      }
      lastDoneMs = env.now();
      round = took < QUICK_ROUND_MS ? Math.min(MAX_ROUND, round * 2) : 1;
      sent = [];
      next();
    };
    env.later(look, 0);
  };

  let startAsked = false;
  /** Once the task that asks for links is over, so that all of its programs are there to choose from */
  const start = () => {
    if (startAsked) return;
    startAsked = true;
    env.later(() => {
      startAsked = false;
      next();
    }, 0);
  };

  const g = gl as unknown as Record<string, (...a: never[]) => unknown>;
  const extension = { COMPLETION_STATUS_KHR };
  g.getExtension = ((name: string) => (String(name).toLowerCase() === "khr_parallel_shader_compile" ? extension : own.getExtension(name))) as never;
  g.attachShader = ((program: WebGLProgram, shader: WebGLShader) => {
    const list = shadersOf.get(program);
    if (list) list.push(shader);
    else shadersOf.set(program, [shader]);
    own.attachShader(program, shader);
  }) as never;
  g.compileShader = ((shader: WebGLShader) => void uncompiled.add(shader)) as never;
  g.linkProgram = ((program: WebGLProgram) => {
    needNow(program);
    if (gaveUp) {
      for (const s of shadersOf.get(program) ?? []) compileNow(s);
      return own.linkProgram(program);
    }
    const link: Link = { program, state: "queued", at: env.now() };
    links.set(program, link);
    queue.push(link);
    start();
  }) as never;
  g.getProgramParameter = ((program: WebGLProgram, name: number) => {
    if (name === COMPLETION_STATUS_KHR) return !links.has(program);
    needNow(program);
    return own.getProgramParameter(program, name);
  }) as never;
  // What asks about a program, or uses it
  for (const name of [
    "getProgramInfoLog", "getActiveUniform", "getActiveUniforms", "getActiveAttrib", "getUniformLocation", "getAttribLocation", "getUniformBlockIndex",
    "getActiveUniformBlockParameter", "getActiveUniformBlockName", "getUniformIndices", "getUniform", "getFragDataLocation", "getTransformFeedbackVarying",
    "uniformBlockBinding", "validateProgram", "useProgram", "detachShader", "bindAttribLocation", "transformFeedbackVaryings",
  ]) {
    const f = g[name];
    if (typeof f !== "function") continue;
    const call = f.bind(gl) as (...a: unknown[]) => unknown;
    // (the common case, nothing waiting, costs one look at the map's size: useProgram is called for every draw's program)
    g[name] = ((...a: unknown[]) => {
      if (links.size > 0) needNow(a[0] as WebGLProgram | null);
      return call(...a);
    }) as never;
  }
  // ... or about a shader
  for (const name of ["getShaderParameter", "getShaderInfoLog", "getTranslatedShaderSource", "shaderSource"]) {
    const f = g[name];
    if (typeof f !== "function") continue;
    const call = f.bind(gl) as (...a: unknown[]) => unknown;
    g[name] = ((...a: unknown[]) => {
      compileNow(a[0] as WebGLShader);
      return call(...a);
    }) as never;
  }
  const deleteProgram = gl.deleteProgram.bind(gl);
  g.deleteProgram = ((program: WebGLProgram | null) => {
    const link = program ? links.get(program) : undefined;
    if (link) {
      // Let go before its turn: never linked. One being linked is waited for by its fence as before
      if (link.state === "queued") drop(link);
      links.delete(link.program);
      link.state = "done";
    }
    deleteProgram(program);
  }) as never;
  const deleteShader = gl.deleteShader.bind(gl);
  g.deleteShader = ((shader: WebGLShader | null) => {
    // (a shader let go while a program still waits to be linked with it stays with that program, compiled or not; the
    // compile has to come first)
    if (shader) compileNow(shader);
    deleteShader(shader);
  }) as never;

  const fences: LinkFences = {
    get waiting() {
      return queue.length + sent.length;
    },
    get lastDoneMs() {
      return lastDoneMs;
    },
    get gaveUp() {
      return gaveUp;
    },
  };
  installed.set(gl, fences);
  return fences;
}
