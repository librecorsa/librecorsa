/**
 * A circuit's own scenery files (track data `mesh.scenery`: RISE's trees and stands, the Nordschleife's, the city) come
 * in when they were asked for before the circuit's loader exists (loading/early-files.ts: Drive on the home page,
 * `?drive`). Such a file reports the bytes it already has inside the call that takes it over, before the loader's first
 * turn is out; the loader threw there and the circuit was drawn without that scenery.
 *
 *   npx tsx scripts/verify/verify-early-scenery.ts
 */
import type { RawTrackJson } from "../../src/lib/track-data";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures++;
}

const g = globalThis as unknown as Record<string, unknown>;
const ORIGIN = "https://librecorsa.test";
const turn = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** A glTF with one named node, padded to `bytes` (spaces after the JSON) */
const gltf = (node: string, bytes: number) =>
  new TextEncoder().encode(JSON.stringify({ asset: { version: "2.0" }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: node }] }).padEnd(bytes, " "));

const site = new Map<string, Uint8Array>();
let asked: string[] = [];
const serve = async (input: RequestInfo | URL): Promise<Response> => {
  const path = new URL(input instanceof Request ? input.url : String(input), ORIGIN).pathname;
  asked.push(path);
  const body = site.get(path);
  return body ? new Response(body.slice(), { status: 200, headers: { "X-File-Size": String(body.length) } }) : new Response("no", { status: 404 });
};

let source = "";
/** Runs the download worker's own source, each message a turn of its own (as verify-model-downloads.ts) */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private gone = false;
  private readonly inbox: ((e: { data: unknown }) => void) | undefined;
  constructor() {
    const post = (data: unknown) => setTimeout(() => !this.gone && this.onmessage?.({ data }), 0);
    this.inbox = new Function("postMessage", "fetch", `let onmessage; ${source}; return onmessage;`)(post, serve);
  }
  postMessage(data: unknown) {
    setTimeout(() => !this.gone && this.inbox?.({ data }), 0);
  }
  terminate() {
    this.gone = true;
  }
}

/** The data of a flat circular lap whose model and scenery are the given files (`RawTrackJson`, as a track_data.json) */
function circuitJson(id: string, meshUrl: string, scenery: string[]): RawTrackJson {
  const lengthMeters = 1000;
  const n = 200;
  const radius = lengthMeters / (Math.PI * 2);
  const samples = Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    return { s: (i / n) * lengthMeters, p: [Math.cos(a) * radius, 0, Math.sin(a) * radius], w: 12, b: 0, g: 1, v: 150, ro: 0, sec: 1 + Math.floor((i / n) * 3), turn: 0, ro3: 0 };
  });
  return {
    metadata: { id, name: id, lengthMeters, baseAltitudeM: 0, mesh: { url: meshUrl, scenery } },
    samples,
    turns: [],
    drsZones: [],
    cameras: [],
    spawnGrid: [],
  } as unknown as RawTrackJson;
}

async function main(): Promise<void> {
  g.window = { location: { href: `${ORIGIN}/play?drive`, search: "" } };
  g.document = { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
  g.fetch = serve;
  g.ProgressEvent ??= class extends Event {
    constructor(type: string, init: object) {
      super(type);
      Object.assign(this, init);
    }
  };
  const downloads = await import("../../src/lib/loading/downloads");
  const early = await import("../../src/lib/loading/early-files");
  const { assetProgress } = await import("../../src/lib/loading/asset-progress");
  const { getActiveTrackData, setActiveTrack } = await import("../../src/lib/track-data");
  const { buildCircuitScene } = await import("../../src/lib/scene-builder");
  source = downloads.WORKER_SOURCE;
  g.Worker = FakeWorker;

  const warnings: string[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(" "));

  /** Loads a circuit with two scenery files; `inFirst`: each file asked for early and whole before the loader is made */
  const load = async (name: string, inFirst: boolean) => {
    const files = [`/tracks/${name}/${name}.glb`, `/tracks/${name}/scenery/trees.glb`, `/tracks/${name}/scenery/stands.glb`];
    site.set(files[0], gltf("Track_Model", 90_000));
    site.set(files[1], gltf(`${name}_trees`, 50_000));
    site.set(files[2], gltf(`${name}_stands`, 60_000));
    asked = [];
    warnings.length = 0;
    if (inFirst) {
      for (const f of files) early.fetchEarly(f);
      await Promise.all(files.map((f) => downloads.startDownload(f)!.bytes));
    }
    assetProgress.reset(["track"]);
    setActiveTrack(name, circuitJson(name, files[0], files.slice(1)));
    const built = buildCircuitScene(getActiveTrackData(), {});
    let there = new Set<string>();
    for (let i = 0; i < 100; i++) {
      await turn(10);
      there = new Set<string>();
      built.sceneGroup.traverse((o) => there.add(o.name));
      if (there.has(`${name}_trees`) && there.has(`${name}_stands`)) break;
    }
    const lost = warnings.filter((w) => w.includes("[scenery]"));
    const track = assetProgress.get().tasks.find((t) => t.id === "track");
    built.dispose();
    return { trees: there.has(`${name}_trees`), stands: there.has(`${name}_stands`), lost, asked: asked.length, bytes: track?.loadedBytes ?? 0 };
  };

  const plain = await load("plain", false);
  check("asked for by the loader itself: the scenery stands", plain.trees && plain.stands && plain.lost.length === 0, plain.lost[0] ?? "");
  const got = await load("early", true);
  check("in before the loader was made: no scenery file is given up on", got.lost.length === 0, got.lost[0]?.slice(0, 160) ?? "");
  check("in before the loader was made: each file's scenery stands", got.trees && got.stands, `trees ${got.trees}, stands ${got.stands}`);
  check("in before the loader was made: no file is asked for twice", got.asked === 3, `${got.asked}`);
  check("in before the loader was made: the track's bytes count all three files", got.bytes === 200_000, `${got.bytes}`);

  console.warn = warn;
  console.log(failures ? `\n${failures} failed` : "\nall passed");
  process.exit(failures ? 1 : 0);
}

void main();
