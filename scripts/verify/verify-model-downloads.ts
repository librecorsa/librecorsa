/**
 * Model files on the download worker (src/lib/loading/downloads.ts), its own source run against a stand-in server: a
 * file arrives whole, with its size stated or not, and reports its bytes; two loads of one file share a download; a
 * file asked for early is handed over once, and dropped if nobody takes it; a failure rejects, so the loader falls back
 * to three's own download; with no worker, or one that never answers, everything loads that way; the model loader and
 * the circuit's quiet bytes give the same bytes through the worker and without it.
 *
 *   npx tsx scripts/verify/verify-model-downloads.ts
 */
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures++;
}

export {};
const g = globalThis as unknown as Record<string, unknown>;
const ORIGIN = "https://librecorsa.test";
const turn = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A file of `n` bytes no two of which repeat in step with a chunk */
const file = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255);
const same = (a: ArrayBuffer, b: Uint8Array) => a.byteLength === b.length && new Uint8Array(a).every((x, i) => x === b[i]);

interface Served {
  body: Uint8Array;
  headers?: Record<string, string>;
  status?: number;
  /** Bytes a chunk; the body waits at `holdAt` until `release` */
  chunk?: number;
  holdAt?: number;
}
const site = new Map<string, Served>();
let asked: { url: string; by: "worker" | "page"; init: RequestInit & { priority?: string } }[] = [];
let release: () => void = () => {};
let released = Promise.resolve();
const hold = () => {
  released = new Promise((r) => (release = r));
};

const serve = (by: "worker" | "page") => async (input: RequestInfo | URL, init: RequestInit = {}) => {
  const req = input instanceof Request ? input : null;
  const url = new URL(req ? req.url : String(input), ORIGIN).href;
  asked.push({ url: url.replace(ORIGIN, ""), by, init });
  const f = site.get(url.replace(ORIGIN, ""));
  if (!f || (f.status && f.status !== 200)) return new Response("no", { status: f?.status ?? 404 });
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      if (init.signal?.aborted) throw new Error("aborted");
      if (f.holdAt !== undefined && at >= f.holdAt) await released;
      if (init.signal?.aborted) throw new Error("aborted");
      if (at >= f.body.length) return c.close();
      c.enqueue(f.body.slice(at, (at += f.chunk ?? 1000)));
    },
  });
  return new Response(body, { status: 200, headers: f.headers });
};

let source = "";
let workers: FakeWorker[] = [];
let mute = false;
/** Runs the worker's own source, each message a turn of its own, as a real one's */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  gone = false;
  private inbox: ((e: { data: unknown }) => void) | undefined;
  constructor() {
    workers.push(this);
    if (mute) return;
    const post = (data: unknown) => setTimeout(() => !this.gone && this.onmessage?.({ data }), 0);
    // `onmessage` is a global of the worker's: read back once the source has run
    this.inbox = new Function("postMessage", "fetch", `let onmessage; ${source}; return onmessage;`)(post, serve("worker"));
  }
  postMessage(data: unknown) {
    setTimeout(() => !this.gone && this.inbox?.({ data }), 0);
  }
  terminate() {
    this.gone = true;
  }
}

async function main(): Promise<void> {
  g.window = { location: { href: `${ORIGIN}/play?drive`, search: "" } };
  g.fetch = serve("page");
  g.ProgressEvent ??= class extends Event {
    constructor(type: string, init: object) {
      super(type);
      Object.assign(this, init);
    }
  };
  const downloads = await import("../../src/lib/loading/downloads");
  const early = await import("../../src/lib/loading/early-files");
  const { createGltfLoader, loadBytesQuietly } = await import("../../src/lib/render/gltf-loader");
  source = downloads.WORKER_SOURCE;
  const { startDownload } = downloads;

  check("no worker here: the caller downloads the ordinary way", startDownload("/a.glb") === null);
  g.Worker = FakeWorker;

  const big = file(2_500_000);
  site.set("/sized.glb", { body: big, chunk: 65_536, headers: { "X-File-Size": String(big.length) } });
  site.set("/unsized.glb", { body: big, chunk: 65_536 });
  site.set("/short.glb", { body: big, chunk: 65_536, headers: { "Content-Length": "900000" } });
  for (const url of ["/sized.glb", "/unsized.glb", "/short.glb"]) {
    let last = 0;
    const d = startDownload(url)!;
    d.onProgress((p) => (last = p.loaded));
    const got = await d.bytes;
    check(`${url}: whole, byte for byte, its progress ending at its size`, same(got, big) && last === big.length, `${got.byteLength} ${last}`);
  }
  check("one worker for all of them", workers.length === 1, `${workers.length}`);
  check("asked for with three's credentials, by a whole URL", asked.every((a) => a.by === "worker" && a.init.credentials === "same-origin"));

  asked = [];
  const [one, two] = [startDownload("/sized.glb")!, startDownload("/sized.glb")!];
  const both = await Promise.all([one.bytes, two.bytes]);
  check("two loads of one file at once: one download", asked.length === 1 && both.every((b) => same(b, big)), `${asked.length}`);

  site.set("/broken.glb", { body: big, status: 500 });
  check("a server error rejects", await startDownload("/broken.glb")!.bytes.then(() => false, () => true));

  // --- early-files.ts
  asked = [];
  hold();
  site.set("/early.glb", { body: big, chunk: 65_536, holdAt: 1_000_000, headers: { "X-File-Size": String(big.length) } });
  early.fetchEarly("/early.glb");
  early.fetchEarly("/early.glb");
  await new Promise<void>((some) => startDownload("/early.glb")!.onProgress(() => some()));
  const taken = early.takeEarly("/early.glb");
  const seen: number[] = [];
  taken?.onProgress((p) => seen.push(p.loaded));
  check("early: asked for once, taken with what is in so far", asked.length === 1 && seen.length > 0, `${asked.length} ${seen[0]}`);
  check("early: handed over once", early.takeEarly("/early.glb") === null);
  release();
  check("early: arrives whole", same(await taken!.bytes, big));
  hold();
  const drop = (early.fetchEarly("/early.glb"), startDownload("/early.glb")!);
  await turn(20);
  early.dropEarly();
  check("early: one nobody took stops", await drop.bytes.then(() => false, () => true));
  release();

  // --- the loaders over it (whole URLs: Node's Request, which three's own download makes, takes no others)
  const json = JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ name: "worker" }] }).padEnd(80, " ");
  const glb = new Uint8Array(20 + json.length);
  const dv = new DataView(glb.buffer);
  [0x46546c67, 2, glb.length, json.length, 0x4e4f534a].forEach((v, i) => dv.setUint32(i * 4, v, true));
  glb.set(new TextEncoder().encode(json), 20);
  site.set("/model.glb", { body: glb, headers: { "X-File-Size": String(glb.length) } });
  asked = [];
  const model = await createGltfLoader().loadAsync(`${ORIGIN}/model.glb`);
  check("a model loads through the worker", model.scene.name === "worker" && asked.length === 1 && asked[0].by === "worker", asked.map((a) => a.by).join(" "));
  asked = [];
  // Two loads and this one read the same file: it is freed by the last of them, and not before
  hold();
  site.set("/shared.glb", { body: glb, chunk: 40, holdAt: 60 });
  const loads = [1, 2].map(() => createGltfLoader().loadAsync(`${ORIGIN}/shared.glb`));
  const third = startDownload(`${ORIGIN}/shared.glb`)!;
  release();
  const names = (await Promise.all(loads)).map((m) => m.scene.name);
  const file3 = await third.bytes;
  const kept = file3.byteLength;
  third.letGo(file3);
  check("two loads of one model at once both read it, and the last to let go frees it", names.join() === "worker,worker" && kept === glb.length && file3.byteLength === 0, `${names} ${kept} ${file3.byteLength}`);
  asked = [];
  check("a missing model fails its load, after three's own try", await createGltfLoader().loadAsync(`${ORIGIN}/none.glb`).then(() => false, () => true), asked.map((a) => a.by).join(" "));
  check("...the worker's first, then the page's", asked.map((a) => a.by).join() === "worker,page");
  asked = [];
  const quiet = await loadBytesQuietly(`${ORIGIN}/sized.glb`, () => {});
  check("a circuit's quiet bytes: at low priority on the worker", same(quiet, big) && asked[0]?.by === "worker" && asked[0]?.init.priority === "low");

  // --- a worker that never answers
  await turn(0);
  for (const w of workers) w.onerror?.({ preventDefault() {}, message: "stopped by the test" });
  check("a worker that fails is given up on", startDownload("/sized.glb") === null && workers.every((w) => w.gone));
  asked = [];
  const without = await createGltfLoader().loadAsync(`${ORIGIN}/model.glb`);
  const quietly = await loadBytesQuietly(`${ORIGIN}/sized.glb`, () => {});
  check("without it models and quiet bytes load as before", without.scene.name === "worker" && same(quietly, big) && asked.every((a) => a.by === "page"));

  const fresh = require.resolve("../../src/lib/loading/downloads");
  delete require.cache[fresh];
  mute = true;
  const again = require(fresh) as typeof downloads;
  const t0 = Date.now();
  const lost = await again.startDownload("/sized.glb")!.bytes.then(() => "in", () => "rejected");
  const s = (Date.now() - t0) / 1000;
  check("a worker that never answers: given up on after a few seconds", lost === "rejected" && s > 4 && s < 60 && again.startDownload("/sized.glb") === null, `${lost} ${s.toFixed(1)} s`);

  console.log(failures === 0 ? "\nAll model download checks passed" : `\n${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}
void main();
