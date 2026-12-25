/**
 * The physics' start when something of it stands still. The drive waits for it at 99 % (sim/v4-start-wait.ts); a file
 * that got no answer, or a worker that never spoke, held the loading screen for 90 s and then asked for a reload, which
 * cured it. Now:
 *  - transport/wasm-loader.ts `compileBuild`: a file that gives no answer, or stops half-way, is asked for again past the
 *    caches beside the first request; one that goes on coming in, however slowly, is never cut off; a refusal is final
 *  - transport/v4-transport.ts: a worker that says nothing is ended, then a new one starts the same build past the
 *    caches, then the single-threaded one; never two at once, none for a page that has gone on; a worker that says it
 *    waits is left alone
 *  - neither is judged while the circuit's and the cars' files come in: on a slow line the physics' own wait their turn
 *    among them, and each new try would throw away what had nearly arrived (loading/asset-progress.ts `arriving`)
 *  - sim/v4-start-wait.ts: the 90 s count from the start's last step, and the loading screen is told what it waits for
 *
 *   npx tsx scripts/verify/verify-physics-start.ts
 */
import { assetProgress } from "../../src/lib/loading/asset-progress";
import { EXPECTED_ABI_SHA256, SAB_TOTAL_BYTES } from "../../src/lib/sim/transport/abi";
import { createV4SimTransport, type V4SimTransport, type V4TransportOptions } from "../../src/lib/sim/transport/v4-transport";
import * as loader from "../../src/lib/sim/transport/wasm-loader";
import * as simWorker from "../../src/lib/sim/transport/wasm-sim-worker";
import * as transport from "../../src/lib/sim/transport/wasm-worker-transport";
import { V4_START_CAP_MS, V4StartWait } from "../../src/lib/sim/v4-start-wait";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failures++;
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const text = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

/** An empty WebAssembly module, with a custom section that makes it `bytes` long */
function build(bytes: number): Uint8Array<ArrayBuffer> {
  const pad = bytes - 8 - 1 - 3 - 1;
  return new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 0, ((pad + 1) & 127) | 128, (((pad + 1) >> 7) & 127) | 128, (pad + 1) >> 14, 0, ...new Uint8Array(pad)]);
}
const FILE = build(40_000);

/** How the server answers one request */
type Answer = { after?: number; status?: number; chunk?: number; every?: number; stopAt?: number; drop?: boolean } | "never";
interface Asked {
  cache: string;
  done: boolean;
  /** Ended by the asker before it was whole */
  cutOff: boolean;
}
function server(answers: Answer[]) {
  const asked: Asked[] = [];
  const fetchFile = (_url: string, init: RequestInit): Promise<Response> => {
    const how = answers[asked.length] ?? "never";
    const me: Asked = { cache: String(init.cache ?? "default"), done: false, cutOff: false };
    asked.push(me);
    const aborted = new Promise<never>((_, reject) => {
      init.signal?.addEventListener("abort", () => {
        if (!me.done) me.cutOff = true;
        reject(new DOMException("aborted", "AbortError"));
      });
    });
    aborted.catch(() => {});
    if (how === "never") return aborted;
    const go = async (): Promise<Response> => {
      await sleep(how.after ?? 0);
      if (how.drop) throw new TypeError("network error");
      if (how.status) return new Response("no", { status: how.status });
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(c) {
          if (at >= FILE.length) {
            me.done = true;
            return c.close();
          }
          if (how.stopAt !== undefined && at >= how.stopAt) return aborted;
          if (at > 0 && how.every) await Promise.race([sleep(how.every), aborted]);
          c.enqueue(FILE.slice(at, (at += how.chunk ?? FILE.length)));
        },
      });
      return new Response(body, { headers: { "content-type": "application/wasm" } });
    };
    return Promise.race([go(), aborted]);
  };
  return { asked, fetchFile };
}

async function files(): Promise<void> {
  const { compileBuild } = loader;
  if (typeof compileBuild !== "function") {
    check("a build's file that stands still is asked for again", false, "this build waits for it for ever");
    return;
  }
  const waits = { stallMs: 700, bodyMs: 900, lastMs: 1200 };
  const ask = async (answers: Answer[], lineBusy?: () => boolean) => {
    const s = server(answers);
    const notes: string[] = [];
    const t = performance.now();
    const got = await compileBuild("/wasm/mt/x.wasm", { fetchFile: s.fetchFile, note: (n) => notes.push(n), waits, lineBusy }).then(
      (mod) => ({ mod, err: null as unknown }),
      (err: unknown) => ({ mod: null, err })
    );
    const ms = performance.now() - t;
    await sleep(20);
    return { ...got, ms, asked: s.asked, notes };
  };

  const plain = await ask([{}]);
  check("a file that comes: one request, as the browser would make it", plain.mod instanceof WebAssembly.Module && plain.asked.length === 1 && plain.asked[0].cache === "default", text(plain.err));

  const dead = await ask(["never", {}]);
  check("no answer: asked for again past the caches, and that one is taken", dead.mod instanceof WebAssembly.Module && dead.asked.map((a) => a.cache).join() === "default,reload", dead.asked.map((a) => a.cache).join());
  check("... within two waits, the dead request let go", dead.ms < 2 * waits.stallMs + 200 && dead.asked[0].cutOff, `${dead.ms.toFixed(0)} ms`);
  check("... and said so", dead.notes.includes("again"), dead.notes.join());

  const half = await ask([{ chunk: 10_000, stopAt: 20_000 }, {}]);
  check("stopped half-way: asked for again", half.mod instanceof WebAssembly.Module && half.asked.length === 2, text(half.err));

  const slow = await ask([{ chunk: 1_000, every: 80 }, { chunk: 500, every: 80 }, { chunk: 500, every: 80 }]);
  check("a slow line, still bringing it in: the first request is never cut off", slow.mod instanceof WebAssembly.Module && slow.asked[0].done && !slow.asked[0].cutOff, `whole after ${slow.ms.toFixed(0)} ms, ${slow.asked.length} requests`);
  check("... long past every wait", slow.ms > waits.stallMs + waits.bodyMs, `${slow.ms.toFixed(0)} ms`);

  const slower = await ask(["never", { chunk: 1_000, every: 80 }]);
  check("... nor is a second one that comes in slowly", slower.mod instanceof WebAssembly.Module && slower.asked.length === 2 && slower.ms > 2 * waits.stallMs, `whole after ${slower.ms.toFixed(0)} ms, ${slower.asked.length} requests`);

  // The circuit comes in over the same line: our file's answer takes three waits, its bytes three more
  const behind = await ask([{ after: 2_100, chunk: 1_000, every: 70 }, {}, {}], () => true);
  check("a slow line busy with other files: the first request is given its time, nothing asked for twice", behind.mod instanceof WebAssembly.Module && behind.asked.length === 1 && behind.ms > 6 * waits.stallMs, `whole after ${behind.ms.toFixed(0)} ms, ${behind.asked.length} request(s)`);
  const from = performance.now();
  const after = await ask(["never", {}], () => performance.now() - from < 2_000);
  check("... and a dead one is asked for again once the others are in", after.mod instanceof WebAssembly.Module && after.asked.length === 2 && after.ms > 2_000 && after.ms < 2_000 + 2 * waits.stallMs + 200, `${after.ms.toFixed(0)} ms, ${after.asked.length} requests`);

  const none = await ask(["never", "never", "never"]);
  check("nothing answers: given up on after three requests", none.err instanceof loader.StalledFileError && none.asked.length === 3 && none.ms < 4 * waits.stallMs + 200, `${text(none.err)}, ${none.ms.toFixed(0)} ms`);

  const refused = await ask([{ status: 404 }, {}]);
  check("a refusal is final: not asked for again", refused.err instanceof loader.RefusedFileError && refused.asked.length === 1, text(refused.err));

  const dropped = await ask([{ drop: true }, {}]);
  check("a dropped connection: asked for again", dropped.mod instanceof WebAssembly.Module && dropped.asked.length === 2, text(dropped.err));
}

/** A start after one that stood still: the glue and the script it imports are fetched anew before the import, which can't say so itself */
async function glues(): Promise<void> {
  const capabilities = loader.detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
  const run = async (fresh: boolean) => {
    const log: string[] = [];
    const got = await loader.loadSimWasm({
      capabilities,
      origin: "https://librecorsa.org/play",
      fresh,
      threads: 1,
      memoryPages: { initial: 1, maximum: 1 },
      fetchFile: async (url, init) => {
        const name = url.split("/").pop()!;
        log.push(`${name} ${init.cache ?? "default"}`);
        if (name.endsWith(".wasm")) return new Response(FILE, { headers: { "content-type": "application/wasm" } });
        return new Response(name === "lc-sim-mt.js" ? "/* glue */\nimport { startWorkers } from './snippets/pool/helpers.js';\nlet x = 1;\n" : "export {};\n");
      },
      importModule: async (url) => {
        log.push(`import ${url.split("/").pop()}`);
        return { default: async (init) => void log.push(`init with a module: ${init?.module_or_path instanceof WebAssembly.Module}`), abi_total_bytes: () => SAB_TOTAL_BYTES, abi_layout_fingerprint_hex: () => EXPECTED_ABI_SHA256 };
      },
    }).then(
      (l) => l.mode,
      (err: unknown) => text(err)
    );
    return { got, log: log.join(", ") };
  };
  const first = await run(false);
  check("a first start: the glue imported as it is, its file fetched once", first.got === "mt" && first.log === "import lc-sim-mt.js, lc-sim-mt_bg.wasm default, init with a module: true", first.log);
  const again = await run(true);
  check("one after a stall: glue, its helper and its file past the caches", again.got === "mt" && again.log === "lc-sim-mt.js reload, helpers.js reload, import lc-sim-mt.js, lc-sim-mt_bg.wasm reload, init with a module: true", again.log);
}

/** What a start's worker does with `init` */
type Does = "ready" | "silent" | "script late" | "up then silent" | "waits then ready" | "error";
interface Made {
  fresh: boolean;
  forced: string;
  ended: boolean;
  /** Times the page said that the line is busy */
  toldBusy: number;
}
function workers(plan: Does[]) {
  const made: Made[] = [];
  let mostAlive = 0;
  const create = (): transport.WorkerLike => {
    const does = plan[made.length] ?? "silent";
    const me: Made = { fresh: false, forced: "", ended: false, toldBusy: 0 };
    made.push(me);
    mostAlive = Math.max(mostAlive, made.filter((m) => !m.ended).length);
    const post = (data: unknown) => setTimeout(() => !me.ended && worker.onmessage?.({ data }), 0);
    const worker: transport.WorkerLike = {
      onmessage: null,
      onerror: null,
      onmessageerror: null,
      postMessage(message) {
        const m = message as { type: string; id: number; sab: unknown; load: { fresh?: boolean; forceMode?: string } };
        if (m.type === "line-busy") return void me.toldBusy++;
        if (m.type !== "init") return void post({ type: "ack", id: m.id });
        me.fresh = m.load.fresh === true;
        me.forced = m.load.forceMode ?? "";
        const mode = m.load.forceMode === "st" ? "st" : "mt";
        const ready = () => post({ type: "ready", id: m.id, mode, threads: mode === "mt" ? 6 : 1, gridCap: 20, abiSha256: EXPECTED_ABI_SHA256, goldenSha256: "", physicsRevision: 0, fallbackReason: null, useSab: m.sab !== null });
        if (does === "ready") ready();
        else if (does === "error") post({ type: "error", id: m.id, kind: "world", message: "no memory" });
        else if (does === "script late") setTimeout(ready, 3_000);
        else if (does === "up then silent") post({ type: "note", note: "up" });
        else if (does === "waits then ready") {
          let n = 0;
          const beat = setInterval(() => {
            post({ type: "note", note: "wait" });
            if (++n < 8) return;
            clearInterval(beat);
            ready();
          }, 500);
        }
      },
      terminate() {
        me.ended = true;
      },
    };
    return worker;
  };
  return { create, made, mostAlive: () => mostAlive };
}

async function starts(): Promise<void> {
  const capabilities = loader.detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
  const warn = console.warn;
  console.warn = () => {};
  /** A start judged after 2 s of silence (`scriptS` before the worker's first word); `null` when it still hangs after `limitMs` */
  const start = async (plan: Does[], limitMs: number, extra: Partial<V4TransportOptions> = {}, scriptS = 2) => {
    const w = workers(plan);
    const notes: string[] = [];
    const going = createV4SimTransport({
      env: { location: "https://librecorsa.org/play", capabilities },
      wasm: { createWorker: w.create, autoStep: false, startSilenceS: 2, scriptSilenceS: scriptS },
      onStart: (note) => notes.push(note),
      ...extra,
    }).then(
      (t): { t: V4SimTransport | null; err: unknown } => ({ t, err: null }),
      (err: unknown) => ({ t: null, err })
    );
    const got = await Promise.race([going, sleep(limitMs).then(() => null)]);
    return { got, w, notes };
  };

  const good = await start(["ready"], 5_000);
  check("a worker that answers: the only one", good.got?.t?.backend === "wasm-mt" && good.w.made.length === 1 && !good.w.made[0].fresh);

  const once = await start(["silent", "ready"], 8_000);
  check("a silent worker: a new one starts the same build", once.got?.t?.backend === "wasm-mt" && once.w.made.length === 2, once.got ? text(once.got.err) : "still waiting after 8 s");
  check("... past the caches, the silent one ended first", once.w.made[1]?.fresh === true && once.w.made[0].ended && once.w.mostAlive() === 1, `${once.w.mostAlive()} at once`);
  check("... and said so", once.notes.includes("retry"), once.notes.join());

  const twice = await start(["silent", "silent", "ready"], 12_000);
  check("silent again: the single-threaded build", twice.got?.t?.backend === "wasm-st" && twice.w.made[2]?.forced === "st" && twice.w.mostAlive() === 1, twice.got ? text(twice.got.err) : "still waiting after 12 s");

  const never = await start(["silent", "silent", "silent"], 12_000);
  check("silent to the end: it fails, so the page can say so", never.got !== null && never.got.t === null && never.w.made.length === 3 && never.w.made.every((m) => m.ended), never.got ? text(never.got.err) : "still waiting after 12 s");

  const busy = await start(["waits then ready"], 8_000);
  check("a worker that says it waits, twice as long as the silence allowed: left alone", busy.got?.t?.backend === "wasm-mt" && busy.w.made.length === 1, `${busy.w.made.length} worker(s)`);

  const late = await start(["script late"], 8_000, {}, 5);
  check("a worker whose script takes its time: left alone", late.got?.t?.backend === "wasm-mt" && late.w.made.length === 1, `${late.w.made.length} worker(s)`);

  const mute = await start(["up then silent", "ready"], 8_000, {}, 60);
  check("one that has spoken and stops: a new one after the shorter time", mute.got?.t?.backend === "wasm-mt" && mute.w.made.length === 2, mute.got ? text(mute.got.err) : "still waiting after 8 s");

  const from = performance.now();
  const slowLine = await start(["script late"], 8_000, { lineBusy: () => performance.now() - from < 4_000 }, 1);
  check("a script three times as late as allowed, while the circuit comes in: left alone", slowLine.got?.t?.backend === "wasm-mt" && slowLine.w.made.length === 1, `${slowLine.w.made.length} worker(s)`);
  check("... and the worker told so, for its own waits", (slowLine.w.made[0]?.toldBusy ?? 0) >= 2, `${slowLine.w.made[0]?.toldBusy} times`);

  const then = performance.now();
  const deadBehind = await start(["silent", "ready"], 9_000, { lineBusy: () => performance.now() - then < 3_000 });
  check("a silent worker is found out once the circuit is in", deadBehind.got?.t?.backend === "wasm-mt" && deadBehind.w.made.length === 2, deadBehind.got ? text(deadBehind.got.err) : "still waiting after 9 s");

  // Chrome holds a request back for 20 s behind an unanswered one for the same file: a new worker given less never gets
  // its script (measured in a browser: three workers of 15 s each, all silent)
  check("a script is waited for longer than Chrome's 20 s cache lock", (transport.SCRIPT_SILENCE_S ?? 0) > 20, `${transport.SCRIPT_SILENCE_S} s`);

  const broken = await start(["error", "ready"], 5_000);
  check("a threaded build that fails: the single-threaded one at once, as before", broken.got?.t?.backend === "wasm-st" && broken.w.made.length === 2 && !broken.w.made[1].fresh);

  const gone = await start(["silent", "ready"], 8_000, { abandoned: () => true });
  check("the page gone on meanwhile: no second worker", gone.got !== null && gone.got.t === null && gone.w.made.length === 1, `${gone.w.made.length} worker(s)`);
  console.warn = warn;
}

/** The page's word that the line is busy, up to the build's loader; and what the page goes by */
async function busyLine(): Promise<void> {
  let asks: (() => boolean) | undefined;
  const port: simWorker.WorkerPortLike = { postMessage() {}, onmessage: null };
  simWorker.createWasmWorkerCore(port, {
    loadSimWasm: (opts) => {
      asks = opts.lineBusy;
      return new Promise(() => {});
    },
  });
  port.onmessage?.({ data: { type: "init", id: 1, sab: null, load: {} } });
  await sleep(20);
  const before = asks?.();
  port.onmessage?.({ data: { type: "line-busy" } });
  const told = asks?.();
  await sleep(2_700);
  check("the worker hears it while it starts, and for no longer than it is said", before === false && told === true && asks?.() === false, `${before}, ${told}, ${asks?.()}`);

  if (typeof assetProgress.arriving !== "function") {
    check("the page knows when its models come in", false, "no such thing");
    return;
  }
  assetProgress.reset(["track", "car", "opponents", "shaders"]);
  const idle = assetProgress.arriving();
  assetProgress.begin("track");
  assetProgress.progress("track", { loaded: 1000, total: 5000 });
  const coming = assetProgress.arriving();
  await sleep(300);
  const stopped = assetProgress.arriving(200);
  assetProgress.progress("track", { loaded: 5000, total: 5000 });
  const unpacks = assetProgress.arriving();
  assetProgress.done("track");
  assetProgress.begin("shaders");
  assetProgress.progress("shaders", { loaded: 1, total: 10 });
  check("the page's line is busy while a model's bytes come in; not when they stop, are all in, or for the shaders", !idle && coming && !stopped && !unpacks && !assetProgress.arriving(), `${idle}, ${coming}, ${stopped}, ${unpacks}, ${assetProgress.arriving()}`);
}

function waitsAtTheEnd(): void {
  const make = () => {
    const log: string[] = [];
    let timer: { fn: () => void; ms: number } | null = null;
    let wound = 0;
    const wait = new V4StartWait({
      ready: () => log.push("ready"),
      lost: (kind, why) => log.push(`lost ${kind}: ${why}`),
      waiting: (what) => log.push(`waits: ${what}`),
      setTimer: (fn, ms) => (wound++, (timer = { fn, ms })),
      clearTimer: () => (timer = null),
    });
    return { wait, log, timer: () => timer, wound: () => wound };
  };
  const a = make();
  a.wait.hold();
  check("the loading screen is told that it waits for the physics", a.log.join() === "waits: starting" && a.timer()?.ms === V4_START_CAP_MS, a.log.join());
  if (typeof a.wait.heard !== "function") {
    check("a step of the start winds the 90 s up again", false, "they count from the beginning");
    return;
  }
  a.wait.heard("wait");
  check("a worker saying that it waits is no step", a.wound() === 1);
  a.wait.heard("bytes");
  check("a step of the start winds the 90 s up again", a.wound() === 2 && a.timer() !== null);
  a.wait.heard("again");
  a.wait.heard("bytes");
  check("a file asked for again, or a new worker: told once", a.log.join() === "waits: starting,waits: again", a.log.join());
  a.wait.started();
  check("the physics in: no longer waiting, and the drive goes", a.log.slice(2).join() === "waits: null,ready" && a.timer() === null, a.log.slice(2).join());

  const b = make();
  b.wait.heard("retry");
  check("tried again before the rest is in: nothing told yet, no count begun", b.log.length === 0 && b.timer() === null);
  b.wait.hold();
  check("... and told once it is", b.log.join() === "waits: again", b.log.join());
}

async function main(): Promise<void> {
  await files();
  await glues();
  await starts();
  await busyLine();
  waitsAtTheEnd();
  console.log(failures ? `\n${failures} failed` : "\nall passed");
  process.exit(failures ? 1 : 0);
}
void main();
