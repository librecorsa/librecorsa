/**
 * WebGL in Firefox: programs linked behind fences (src/lib/render/link-fences.ts), so that the page never stands for one.
 *   npx tsx scripts/verify/verify-link-fences.ts
 *
 * On a context made here whose graphics process works through its messages in order on a clock of its own, as Firefox's
 * does: a question about a program stands the page until the process has got to the end of its link, a fence asked with
 * no time to wait says "not yet" at once. What a real driver takes is not checked here.
 */
import assert from "node:assert/strict";
import { installLinkFences, linkFencesOf } from "../../src/lib/render/link-fences";
import { LinkGate, type LinkGateReport } from "../../src/lib/render/link-gate";
import type { LinkingProgram } from "../../src/lib/render/compile-slices";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const LINK_STATUS = 0x8b82;
const COMPLETION_STATUS_KHR = 0x91b1;
const TIMEOUT_EXPIRED = 0x911b;
const CONDITION_SATISFIED = 0x911c;
const MAX_CLIENT_WAIT_TIMEOUT_WEBGL = 0x9247;

interface P {
  name: string;
  shaders: { compiled: boolean }[];
  /** When the graphics process has linked it (ms); undefined: never sent */
  linkedAt?: number;
  links: number;
  /** The page has its answer: no more messages about it */
  known: boolean;
  deleted: boolean;
}

/** A page's clock and timers, and a context whose graphics process does one thing after another */
function browser(opts: { linkMs?: number; parallel?: boolean; clientWaitMax?: number | null; mute?: boolean } = {}) {
  const b = {
    now: 0,
    hidden: false,
    lost: false,
    linkMs: opts.linkMs ?? 240,
    /** Fences never report */
    mute: opts.mute ?? false,
    /** What the graphics process is busy until */
    busyUntil: 0,
    /** The page's time stood in questions */
    stood: 0,
    /** Programs in the order they were sent */
    order: [] as string[],
    /** Programs used or asked about before the process had linked them */
    early: [] as string[],
    timers: [] as { at: number; fn: () => void }[],
    fences: 0,
  };
  const answer = (p: P) => {
    if (b.lost || p.known) return;
    assert.ok(p.linkedAt !== undefined, `${p.name}: asked about and never linked`);
    if (p.linkedAt > b.now) {
      b.early.push(p.name);
      b.stood += p.linkedAt - b.now;
      b.now = p.linkedAt;
    }
    p.known = true;
  };
  const gl = {
    SYNC_GPU_COMMANDS_COMPLETE: 0x9117,
    TIMEOUT_EXPIRED,
    LINK_STATUS,
    MAX_CLIENT_WAIT_TIMEOUT_WEBGL: opts.clientWaitMax === null ? undefined : MAX_CLIENT_WAIT_TIMEOUT_WEBGL,
    getExtension: (name: string) => (name === "KHR_parallel_shader_compile" ? (opts.parallel ? { COMPLETION_STATUS_KHR } : null) : { name }),
    getParameter: (name: number) => (name === MAX_CLIENT_WAIT_TIMEOUT_WEBGL ? (opts.clientWaitMax ?? 1e9) : null),
    isContextLost: () => b.lost,
    createProgram: (): P => ({ name: "", shaders: [], links: 0, known: false, deleted: false }),
    createShader: () => ({ compiled: false }),
    shaderSource() {},
    compileShader: (s: { compiled: boolean }) => void (s.compiled = true),
    attachShader: (p: P, s: { compiled: boolean }) => void p.shaders.push(s),
    linkProgram: (p: P) => {
      if (b.lost) return;
      assert.ok(p.shaders.every((s) => s.compiled), `${p.name}: linked before its shaders were compiled`);
      assert.ok(!p.deleted, `${p.name}: linked after it was let go`);
      b.order.push(p.name);
      b.busyUntil = Math.max(b.busyUntil, b.now) + b.linkMs;
      p.linkedAt = b.busyUntil;
      p.links++;
      p.known = false;
    },
    getProgramParameter: (p: P) => (answer(p), true),
    getProgramInfoLog: (p: P) => (answer(p), ""),
    getActiveUniform: (p: P) => (answer(p), { name: "u" }),
    getUniformLocation: (p: P) => (answer(p), {}),
    useProgram: (p: P | null) => void (p && answer(p)),
    getShaderInfoLog: () => "",
    deleteProgram: (p: P | null) => void (p && (p.deleted = true)),
    deleteShader() {},
    fenceSync: () => (b.fences++, { at: Math.max(b.busyUntil, b.now) }),
    clientWaitSync: (s: { at: number }, _flags: number, timeout: number) => {
      assert.equal(timeout, 0, "a fence is only looked at, never waited on");
      return !b.mute && b.now >= s.at ? CONDITION_SATISFIED : TIMEOUT_EXPIRED;
    },
    deleteSync() {},
    flush() {},
  };
  const env = {
    now: () => b.now,
    later: (fn: () => void, ms: number) => void b.timers.push({ at: b.now + Math.max(ms, b.hidden ? 1000 : 0), fn }),
    hidden: () => b.hidden,
  };
  /** The page's timers until `until` (ms), or until none is left */
  const run = (until = Infinity) => {
    while (b.timers.length > 0) {
      b.timers.sort((x, y) => x.at - y.at);
      if (b.timers[0].at > until) break;
      const t = b.timers.shift()!;
      b.now = Math.max(b.now, t.at);
      t.fn();
    }
    if (until !== Infinity) b.now = Math.max(b.now, until);
  };
  const context = gl as unknown as WebGL2RenderingContext;
  /** A program as three makes one: shaders compiled, linked, nothing asked */
  const make = (name: string) => {
    const p = context.createProgram() as unknown as P;
    p.name = name;
    for (let i = 0; i < 2; i++) {
      const s = context.createShader(0)!;
      context.shaderSource(s, name);
      context.compileShader(s);
      context.attachShader(p as unknown as WebGLProgram, s);
    }
    context.linkProgram(p as unknown as WebGLProgram);
    return p;
  };
  const done = (p: P) => context.getProgramParameter(p as unknown as WebGLProgram, COMPLETION_STATUS_KHR) as boolean;
  const use = (p: P) => context.useProgram(p as unknown as WebGLProgram);
  const letGo = (p: P) => context.deleteProgram(p as unknown as WebGLProgram);
  return { b, gl: context, env, run, make, done, use, letGo };
}

async function main() {
  console.log("== Where it is for");
  await check("Chrome, Edge (parallel compile) and Safari (no wait on a fence) keep their context as it is", () => {
    for (const o of [{ parallel: true }, { clientWaitMax: 0 }, { clientWaitMax: null }]) {
      const w = browser(o);
      const before = { ...(w.gl as unknown as Record<string, unknown>) };
      assert.equal(installLinkFences(w.gl, w.env), null);
      assert.equal(linkFencesOf(w.gl), null);
      const after = w.gl as unknown as Record<string, unknown>;
      for (const k of Object.keys(before)) assert.equal(after[k], before[k], `${k} was replaced`);
      w.make("a");
      assert.deepEqual(w.b.order, ["a"], "linked at once, as asked");
    }
  });
  await check("in Firefox it is put on once, and the context has the extension three looks for", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env);
    assert.ok(f);
    assert.equal(installLinkFences(w.gl, w.env), f);
    assert.equal(linkFencesOf(w.gl), f);
    assert.deepEqual(w.gl.getExtension("KHR_parallel_shader_compile"), { COMPLETION_STATUS_KHR });
    assert.deepEqual(w.gl.getExtension("EXT_color_buffer_float"), { name: "EXT_color_buffer_float" });
  });

  console.log("== The links");
  await check("ten programs asked for in one task link one at a time, the last first, and the page stands for none", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const programs = Array.from({ length: 10 }, (_, i) => w.make(`p${i}`));
    assert.equal(w.b.order.length, 0, "nothing goes before the task is over");
    assert.ok(programs.every((p) => !w.done(p)));
    assert.equal(f.waiting, 10);
    let most = 0;
    for (let t = 0; t < 10 * 300; t += 4) {
      w.run(t);
      most = Math.max(most, programs.filter((p) => p.linkedAt !== undefined && p.linkedAt > w.b.now).length);
      for (const p of programs) {
        // The word "done" and the graphics process agree, and a program it is said of is used without a wait
        if (w.done(p)) assert.ok(p.linkedAt !== undefined && p.linkedAt <= w.b.now, `${p.name} said done before it was`);
      }
    }
    assert.equal(most, 1, "one under way at a time");
    assert.deepEqual(w.b.order, programs.map((p) => p.name).reverse());
    for (const p of programs) w.use(p);
    assert.deepEqual(w.b.early, []);
    assert.equal(w.b.stood, 0);
    assert.equal(f.waiting, 0);
    assert.equal(w.b.timers.length, 0, "no timer left over");
  });
  await check("the first asked for are not left for the end by a hundred asked after them, nor a car picked by those that wait", () => {
    const w = browser();
    installLinkFences(w.gl, w.env);
    const sky = Array.from({ length: 4 }, (_, i) => w.make(`sky${i}`));
    const circuit = Array.from({ length: 100 }, (_, i) => w.make(`c${i}`));
    let skyDone = 0;
    while (!sky.every(w.done)) {
      w.run(w.b.now + 16);
      skyDone = w.b.now;
    }
    assert.ok(skyDone < 6000, `the first four done after ${skyDone} ms`);
    // A car picked now, everything else having waited long: every second turn is its
    const from = w.b.now;
    const car = Array.from({ length: 6 }, (_, i) => w.make(`car${i}`));
    while (!car.every(w.done)) w.run(w.b.now + 16);
    assert.ok(w.b.now - from < 13.5 * 260, `the car's six done after ${w.b.now - from} ms`);
    w.run();
    assert.ok(circuit.every((p) => w.done(p) && p.links === 1));
    assert.equal(w.b.stood, 0);
  });
  await check("quick ones go up to eight together, and one at a time again after a slow round", () => {
    const w = browser({ linkMs: 1 });
    installLinkFences(w.gl, w.env);
    const many = Array.from({ length: 40 }, (_, i) => w.make(`q${i}`));
    w.run();
    assert.ok(many.every(w.done));
    assert.ok(w.b.fences >= 5 && w.b.fences <= 9, `${w.b.fences} rounds for 40`);
    w.b.linkMs = 240;
    w.make("slow1");
    w.run();
    const fences = w.b.fences;
    for (let i = 0; i < 3; i++) w.make(`s${i}`);
    w.run();
    assert.equal(w.b.fences - fences, 3);
    assert.equal(w.b.stood, 0);
  });
  await check("in a background tab, whose timers come once a second, more go together", () => {
    const w = browser();
    w.b.hidden = true;
    installLinkFences(w.gl, w.env);
    const many = Array.from({ length: 64 }, (_, i) => w.make(`h${i}`));
    w.run();
    assert.ok(many.every(w.done));
    assert.ok(w.b.now < 64 * 240 * 1.6, `${w.b.now} ms`);
    assert.equal(w.b.stood, 0);
    assert.equal(linkFencesOf(w.gl)!.gaveUp, false);
  });
  await check("a program used before its turn goes at once: the page waits for that one, not for those before it in the queue", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const programs = Array.from({ length: 10 }, (_, i) => w.make(`p${i}`));
    w.use(programs[0]);
    assert.deepEqual(w.b.order, ["p0"]);
    assert.equal(w.b.stood, 240);
    assert.equal(w.done(programs[0]), true);
    assert.equal(f.waiting, 9);
    w.run();
    assert.equal(w.b.stood, 240, "the others' wait stood nothing");
    assert.ok(programs.every((p) => p.links === 1), "each linked once");
  });
  await check("a question about the result, a uniform or the log is answered as without it", () => {
    for (const ask of ["getProgramInfoLog", "getUniformLocation", "getActiveUniform"] as const) {
      const w = browser();
      installLinkFences(w.gl, w.env);
      const p = w.make("a");
      (w.gl[ask] as (p: unknown, x?: unknown) => unknown)(p, 0);
      assert.deepEqual(w.b.order, ["a"]);
      assert.equal(w.b.stood, 240);
    }
    const w = browser();
    installLinkFences(w.gl, w.env);
    const p = w.make("a");
    assert.equal(w.gl.getProgramParameter(p as unknown as WebGLProgram, LINK_STATUS), true);
    assert.deepEqual(w.b.order, ["a"]);
  });

  await check("it tells when a link was last done, so that a wait for a hundred of them is not taken for a stuck one", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const programs = Array.from({ length: 140 }, (_, i) => w.make(`p${i}`));
    let longest = 0;
    let last = 0;
    while (f.waiting > 0) {
      w.run(w.b.now + 16);
      if (f.lastDoneMs !== last) {
        longest = Math.max(longest, f.lastDoneMs - last);
        last = f.lastDoneMs;
      }
    }
    assert.ok(programs.every(w.done));
    assert.ok(w.b.now > 30_000, "longer in all than any one wait has");
    assert.ok(longest < 300, `${longest} ms between two`);
  });

  console.log("== Let go meanwhile");
  await check("another car picked while the first one's links are pending: those let go never link, the new ones do", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const first = Array.from({ length: 8 }, (_, i) => w.make(`first${i}`));
    w.run(300);
    const under = w.b.order.length;
    assert.ok(under >= 1 && under < 8);
    for (const p of first) w.letGo(p);
    const second = Array.from({ length: 3 }, (_, i) => w.make(`second${i}`));
    assert.ok(first.every(w.done), "nobody waits for one that is gone");
    w.run();
    assert.equal(w.b.order.length, under + 3);
    assert.ok(second.every((p) => w.done(p) && p.links === 1));
    assert.equal(f.waiting, 0);
    assert.equal(w.b.timers.length, 0);
    assert.equal(w.b.stood, 0);
  });
  await check("a lost context: every wait ends, nothing more is sent, no timer stays; after its return links go on", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const programs = Array.from({ length: 12 }, (_, i) => w.make(`p${i}`));
    w.run(500);
    const sent = w.b.order.length;
    w.b.lost = true;
    w.run();
    assert.equal(w.b.order.length, sent);
    assert.ok(programs.every(w.done));
    assert.equal(f.waiting, 0);
    assert.equal(w.b.timers.length, 0);
    // (asked for while it is lost: not waited for either)
    const lost = w.make("lost");
    w.run();
    assert.ok(w.done(lost));
    w.b.lost = false;
    w.b.busyUntil = w.b.now;
    const again = w.make("again");
    assert.equal(w.done(again), false);
    w.run();
    assert.ok(w.done(again));
    assert.equal(w.b.order.at(-1), "again");
    assert.equal(f.gaveUp, false);
    assert.equal(w.b.stood, 0);
  });

  console.log("== A fence that never says so");
  await check("two silent ones and links are done as before: every program is there, none is waited for again", () => {
    const w = browser({ mute: true });
    const f = installLinkFences(w.gl, w.env)!;
    const programs = Array.from({ length: 30 }, (_, i) => w.make(`p${i}`));
    w.run();
    assert.equal(f.gaveUp, true);
    assert.equal(f.waiting, 0);
    assert.ok(w.b.now < 11_000, `given up after ${w.b.now} ms`);
    assert.ok(programs.every((p) => w.done(p) && p.links === 1));
    for (const p of programs) w.use(p);
    const fences = w.b.fences;
    const later = w.make("later");
    assert.equal(w.b.order.at(-1), "later", "sent as it is asked for");
    assert.equal(w.done(later), true, "and read where it is used");
    w.use(later);
    assert.equal(w.b.fences, fences);
    assert.equal(w.b.timers.length, 0);
  });
  await check("one that is only late (the graphics process busy for 7 s) costs one wait, not the fences", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    w.b.busyUntil = 7000;
    const programs = Array.from({ length: 5 }, (_, i) => w.make(`p${i}`));
    w.run();
    assert.equal(f.gaveUp, false);
    assert.ok(programs.every((p) => w.done(p) && p.links === 1));
    assert.ok(w.b.stood < 2500, `${w.b.stood} ms`);
  });
  await check("a page that stood for 8 s itself does not take its fences for silent", () => {
    const w = browser();
    const f = installLinkFences(w.gl, w.env)!;
    const wasMuted = Array.from({ length: 3 }, (_, i) => w.make(`p${i}`));
    w.run(20);
    // The page's own work, the fence done meanwhile and its word not heard yet
    w.b.mute = true;
    w.b.now += 8000;
    w.run(w.b.now + 8);
    w.b.mute = false;
    w.run();
    assert.equal(f.gaveUp, false);
    assert.ok(wasMuted.every(w.done));
    assert.equal(w.b.stood, 0);
  });

  console.log("== The garage's gate on it");
  await check("no frame is drawn with a program that isn't linked, and the old picture stays meanwhile", async () => {
    const real = globalThis.requestAnimationFrame;
    const w = browser({ linkMs: 30 });
    // The gate waits on the page's own frames: they come as the fake clock goes on
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (fn: (t: number) => void) => {
      setTimeout(() => {
        w.run(w.b.now + 16);
        fn(w.b.now);
      }, 0);
      return 1;
    };
    try {
      installLinkFences(w.gl, w.env);
      const list: (LinkingProgram & { p: P })[] = [];
      const program = (name: string) => {
        const p = w.make(name);
        list.push({ p, isReady: () => w.done(p), getUniforms: () => (w.use(p), {}), getAttributes: () => (w.use(p), {}) } as unknown as LinkingProgram & { p: P });
      };
      const reports: LinkGateReport[] = [];
      const gate = new LinkGate({ programs: () => list, stop: () => w.b.lost, done: (r) => void reports.push(r), now: w.env.now });
      const compile = () => {
        for (let i = 0; i < 14; i++) program(`car${i}`);
        return { programs: new Set<LinkingProgram>(list), materials: new Set<never>() };
      };
      assert.equal(gate.holds(1, compile as never), true);
      let held = 0;
      while (gate.holds(1, compile as never) && held < 2000) {
        held++;
        await new Promise((r) => setTimeout(r, 1));
      }
      assert.equal(gate.holding, false, "the wait ends");
      assert.equal(reports.length, 1);
      assert.equal(reports[0].gaveUp, false);
      assert.equal(reports[0].waitedFor, 14);
      assert.ok(list.every((l) => l.p.linkedAt! <= w.b.now && w.done(l.p)));
      for (const l of list) w.use(l.p);
      assert.deepEqual(w.b.early, [], "none used before it was linked");
      assert.equal(w.b.stood, 0);
    } finally {
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = real;
    }
  });

  console.log(`\n${passed} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
