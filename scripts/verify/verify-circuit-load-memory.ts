/**
 * What a circuit holds in memory while it loads, on a phone (iPhones closed the page, #633, #531).
 *
 *   npx tsx scripts/verify/verify-circuit-load-memory.ts
 *
 * - The KTX2 transcoder is probed before any of the circuit's textures: behind them it ran out of time, and the phone
 *   loaded the circuit again with textures of up to eight times the memory. A page too busy to hear an answer is no silence.
 * - A phone's KTX2 textures go to the GPU as soon as they are transcoded and let go of their data (render/ktx2.ts).
 * - A circuit's compressed buffers go to the decoding workers a few MB at a time (render/gltf-loader.ts).
 */
import * as THREE from "three";
import type { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const g = globalThis as unknown as Record<string, unknown>;
const page = (search: string) => (g.window = { location: { href: `https://game.test/play${search}`, search } });
const turn = (ms = 0) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MB = 1024 * 1024;

/** A transcoder of one thread: textures wait in line, a few ms each */
class OneThread {
  readonly line: number[] = [];
  private last: Promise<unknown> = Promise.resolve();
  constructor(private readonly start: Promise<void>) {}
  init = () => this.start;
  parse(buffer: ArrayBuffer, onLoad?: (t: THREE.CompressedTexture) => void): void {
    void this.start.then(() => {
      this.line.push(buffer.byteLength);
      this.last = this.last.then(() => turn(2)).then(() => onLoad?.(new THREE.CompressedTexture([], 4, 4)));
    });
  }
}

async function transcoder(): Promise<void> {
  console.log("The transcoder's probe");
  const { startKtx2Loader } = await import("../../src/lib/render/ktx2");
  const { afterQuietSeconds } = await import("../../src/lib/loading/quiet-seconds");
  const TEXTURE = 5000;
  const ask = (loader: OneThread) => {
    const got = { in: 0, failed: 0 };
    const all = Array.from({ length: 40 }, () => new Promise<void>((done) => (loader as unknown as KTX2Loader).parse(new ArrayBuffer(TEXTURE), () => done(void got.in++), () => done(void got.failed++))));
    return { got, all: Promise.all(all) };
  };

  let up!: () => void;
  const one = new OneThread(new Promise((resolve) => (up = resolve)));
  const ready = startKtx2Loader(one as unknown as KTX2Loader);
  // The circuit's file is in before the transcoder is
  const early = ask(one);
  await turn(5);
  up();
  await ready;
  await early.all;
  check("a circuit in before the transcoder: the probe still goes first", one.line.length === 41 && one.line[0] !== TEXTURE && one.line.slice(1).every((n) => n === TEXTURE), `${one.line.length} in line, the first of ${one.line[0]} bytes`);
  check("...and every texture arrives", early.got.in === 40 && early.got.failed === 0, JSON.stringify(early.got));

  const broken = new OneThread(Promise.reject(new Error("no transcoder")));
  broken.init().catch(() => {});
  const failed = startKtx2Loader(broken as unknown as KTX2Loader).then(() => false, () => true);
  const none = ask(broken);
  await none.all;
  check("a transcoder that can't start fails its textures, none left waiting", (await failed) && none.got.failed === 40, JSON.stringify(none.got));

  // The answer is in the page's queue while the page is busy for longer than the limit
  let ranOut = false;
  let answered = false;
  const { port1, port2 } = new MessageChannel();
  const stop = afterQuietSeconds(2, () => (ranOut = true));
  port1.onmessage = () => {
    answered = true;
    stop();
    port1.close();
  };
  port2.postMessage("here");
  for (const until = performance.now() + 2600; performance.now() < until; );
  await turn(1300);
  check("a page busy past the limit still hears the answer", answered && !ranOut);
  const from = performance.now();
  await new Promise<void>((resolve) => afterQuietSeconds(1, resolve));
  check("and no answer is no answer", performance.now() - from > 900, `${(performance.now() - from).toFixed(0)} ms`);
}

/** The part of three's renderer an upload goes through: a picture shared by two textures goes up once */
class Gpu {
  uploads = 0;
  bytes = 0;
  held: number[] = [];
  private readonly sources = new Set<unknown>();
  constructor(readonly isWebGPURenderer = false, private readonly each: () => void = () => {}) {}
  initTexture(t: THREE.CompressedTexture): void {
    if (this.sources.has(t.source)) return;
    this.sources.add(t.source);
    this.uploads++;
    for (const m of t.mipmaps) this.bytes += m.data.byteLength;
    t.onUpdate?.(t);
    this.each();
  }
}

async function uploads(): Promise<void> {
  console.log("\nA phone's textures");
  const { ktx2ReleaseTexels, setKtx2Renderer, uploadKtx2Textures } = await import("../../src/lib/render/ktx2");
  const circuit = async (n: number) => {
    const scene = new THREE.Group();
    const textures: THREE.CompressedTexture[] = [];
    for (let i = 0; i < n; i++) {
      const t = new THREE.CompressedTexture([{ data: new Uint8Array(MB), width: 1024, height: 1024 }, { data: new Uint8Array(MB / 4), width: 512, height: 512 }], 1024, 1024);
      t.userData.mimeType = "image/ktx2";
      // Every fourth is worn a second time with a transform of its own, as GLTFLoader makes them: a clone
      const second = i % 4 === 0 ? t.clone() : null;
      textures.push(t, ...(second ? [second as THREE.CompressedTexture] : []));
      scene.add(new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: t, normalMap: second })));
    }
    await (ktx2ReleaseTexels() as unknown as { afterRoot(result: object): Promise<void> }).afterRoot({ scenes: [scene] });
    const held = () => textures.reduce((sum, t) => sum + t.mipmaps.reduce((s, m) => s + (m.data?.byteLength ?? 0), 0), 0);
    return { scene, textures, held };
  };
  const put = (gpu: Gpu) => setKtx2Renderer(gpu as unknown as THREE.WebGLRenderer);

  page("?carmem=light");
  let turns = 0;
  let counting = true;
  void (async () => {
    for (; counting; turns++) await turn();
  })();
  const seen: number[] = [];
  const gpu = new Gpu(false, () => seen.push(turns));
  put(gpu);
  const c = await circuit(24);
  const before = c.held();
  await uploadKtx2Textures(c.scene, () => true);
  counting = false;
  check("each goes to the GPU once, whole", gpu.uploads === 24 && gpu.bytes === 24 * 1.25 * MB, `${gpu.uploads} uploads, ${gpu.bytes / MB} MB`);
  check("and none keeps its data, one that shares a picture neither", before > 30 * MB && c.held() === 0, `${before / MB} MB before, ${c.held() / MB} after`);
  check("their sizes stay", c.textures.every((t) => t.mipmaps[0].width === 1024 && t.mipmaps[1].height === 512));
  check("the page gets its turns in between", new Set(seen).size >= 5, `${new Set(seen).size} turns`);

  const dropped = new Gpu();
  put(dropped);
  await uploadKtx2Textures((await circuit(24)).scene, () => false);
  check("a circuit left meanwhile stops", dropped.uploads > 0 && dropped.uploads < 24, `${dropped.uploads} of 24`);

  for (const [name, search, webgpu] of [["a desktop's wait for the warm-up", "?carmem=full", false], ["so do WebGPU's", "?carmem=light", true]] as const) {
    page(search);
    const other = new Gpu(webgpu);
    put(other);
    const d = await circuit(4);
    await uploadKtx2Textures(d.scene, () => true);
    check(name, other.uploads === 0 && d.held() > 0);
  }
  setKtx2Renderer(null);
}

async function decoding(): Promise<void> {
  console.log("\nCompressed buffers");
  let queued = 0;
  let most = 0;
  let decodes = 0;
  /** three's decoding worker: its probe answered, everything else decoded to its number after a moment */
  class Decoder {
    onmessage: ((e: { data: object }) => void) | null = null;
    postMessage({ id, count, source }: { id?: number; count: number; source: Uint8Array }): void {
      if (!id) return;
      const probe = count === 4;
      if (!probe) {
        most = Math.max(most, (queued += source.byteLength));
        decodes++;
      }
      setTimeout(() => {
        if (!probe) queued -= source.byteLength;
        const bad = !probe && source[0] === 255;
        this.onmessage?.({ data: { id, count, action: bad ? "reject" : "resolve", value: probe ? Uint8Array.from({ length: 16 }, (_, i) => i + 1) : bad ? new Error("damaged") : Uint8Array.of(source[0]) } });
      }, 1);
    }
  }
  page("");
  g.Worker = Decoder;
  const { MeshoptDecoder } = await import("../../src/lib/render/gltf-loader");
  const decode = (n: number, bytes: number) => MeshoptDecoder.decodeGltfBufferAsync(8, 8, new Uint8Array(bytes).fill(n), "ATTRIBUTES", "NONE");
  const sizes = Array.from({ length: 120 }, (_, i) => (i === 50 ? 20 * MB : i % 3 ? MB : 40_000));
  const got = await Promise.allSettled(sizes.map((bytes, i) => decode(i === 70 ? 255 : i, bytes)));
  const right = got.every((r, i) => (i === 70 ? r.status === "rejected" : r.status === "fulfilled" && r.value[0] === i));
  check("all are decoded, a damaged one fails alone", right && decodes === 120, `${decodes}`);
  check("at most 8 MB of copies wait at once, or the one buffer that is larger", most === 20 * MB && queued === 0, `${(most / MB).toFixed(1)} MB`);
  most = 0;
  await Promise.all(sizes.filter((n) => n < 20 * MB).map((bytes, i) => decode(i, bytes)));
  check("...8 MB without it", most <= 8 * MB && most > 6 * MB, `${(most / MB).toFixed(1)} MB of ${(sizes.filter((n) => n < 20 * MB).reduce((a, b) => a + b, 0) / MB).toFixed(0)}`);
}

(async () => {
  page("");
  await transcoder();
  await uploads();
  await decoding();
  if (failures.length) {
    console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll circuit load memory checks passed");
  process.exit(0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
