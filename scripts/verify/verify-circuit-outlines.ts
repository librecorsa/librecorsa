/**
 * The circuit list's thumbnails (components/menu/circuit-outline.tsx): every circuit of the site comes from the one
 * file the home page uses, whole `track_data.json` files are only read for what isn't in it, and the file's outline is
 * the same picture as the one drawn from the whole track data. No hosted circuit is needed.
 *
 *   npx tsx scripts/verify/verify-circuit-outlines.ts
 */
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildHudMap } from "../../src/components/hud/styles/hud-style-parts";
import type * as Loader from "../../src/components/menu/circuit-outline";
import { lapOutlineOf, type LapOutline } from "../../src/lib/home/lap-outline";
import type { TrackInfo } from "../../src/lib/track-registry";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

// --- Stand-in circuits ---

type P2P = { startS: number; finishS: number; endS: number };
const rawOf = (n: number, pointToPoint?: P2P) => ({
  metadata: { lengthMeters: 4000, ...(pointToPoint ? { pointToPoint } : {}) },
  samples: Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return { p: [-250 + (600 + 90 * Math.sin(3 * a)) * Math.cos(a), 3, 90 + (240 + 40 * Math.cos(5 * a)) * Math.sin(a)], sec: 1 + Math.floor((i / n) * 3) };
  }),
});
const RING = rawOf(1000);
const HILL = rawOf(1000, { startS: 3900, finishS: 2600, endS: 2800 });

type Answer = "ok" | "down";
/**
 * A fresh copy of the loader (it keeps what it has fetched), on a stand-in server. `file` is what loading the one file
 * gives; `whole` answers for a circuit's track data
 */
function loader(file: () => Promise<Record<string, LapOutline>>, whole: (url: string) => Answer = () => "ok") {
  const lazy = require.resolve("../../src/lib/home/home-lazy-data");
  const path = require.resolve("../../src/components/menu/circuit-outline");
  require(lazy);
  const real = require.cache[lazy]!;
  let files = 0;
  require.cache[lazy] = Object.assign(Object.create(Object.getPrototypeOf(real)), real, {
    exports: {
      loadCircuitOutlines: () => {
        files++;
        return file();
      },
    },
  });
  delete require.cache[path];
  const m = require(path) as typeof Loader;
  require.cache[lazy] = real;
  const asked: string[] = [];
  let open = 0;
  let most = 0;
  globalThis.fetch = (async (input: string) => {
    const url = String(input);
    asked.push(url);
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open--;
    if (whole(url) === "down") throw new TypeError("fetch failed");
    return new Response(JSON.stringify(url.includes("/hill/") ? HILL : RING));
  }) as typeof fetch;
  return { m, asked, files: () => files, most: () => most };
}

const circuit = (id: string, more: Partial<TrackInfo> = {}) => ({ id, dataUrl: `/tracks/${id}/track_data.json`, ...more }) as TrackInfo;
const LISTED = Array.from({ length: 40 }, (_, i) => circuit(`c${i}`));
const FILE: Record<string, LapOutline> = Object.fromEntries(LISTED.map((t) => [t.id, lapOutlineOf(RING)]));
FILE.hill = lapOutlineOf(HILL);

/** Until every circuit is drawn or has failed */
async function settle(m: typeof Loader, tracks: TrackInfo[], sectors = false): Promise<void> {
  for (let i = 0; i < 2000 && tracks.some((t) => m.outlineNow(t, sectors) === undefined); i++) await new Promise((resolve) => setImmediate(resolve));
}
const drawn = (m: typeof Loader, tracks: TrackInfo[], sectors = false) => tracks.filter((t) => m.outlineNow(t, sectors)).length;

async function checkLoader(): Promise<void> {
  {
    const s = loader(async () => FILE);
    for (const t of LISTED) s.m.requestOutline(t, false);
    s.m.requestOutline(LISTED[9], true); // the detail pane's
    await settle(s.m, LISTED);
    check("40 circuits of the site: the one file, once, and no track data", drawn(s.m, LISTED) === 40 && s.files() === 1 && s.asked.length === 0, `${s.files()} file, ${s.asked.length} whole`);
  }
  {
    const s = loader(async () => FILE);
    const rest = [circuit("hill"), circuit("new"), circuit("c1", { mod: { packageId: "a.b", packageName: "b", version: "1" } })];
    for (const t of [...LISTED.slice(2), ...rest]) s.m.requestOutline(t, false);
    await settle(s.m, rest);
    check(
      "a hill climb, a circuit the file doesn't have and a mod's are drawn from their own track data, one at a time",
      drawn(s.m, rest) === 3 && s.most() === 1 && s.asked.join() === "/tracks/hill/track_data.json,/tracks/new/track_data.json,/tracks/c1/track_data.json",
      s.asked.join(" ")
    );
    const hill = buildHudMap({
      totalLengthM: HILL.metadata.lengthMeters,
      pointToPoint: HILL.metadata.pointToPoint as never,
      samples: HILL.samples.map((q) => ({ position: { x: q.p[0], z: q.p[2] }, sector: q.sec })),
    });
    check("a hill climb keeps the road before its start and past its finish", s.m.outlineNow(rest[0])?.path === hill.path);
  }
  {
    const s = loader(async () => FILE);
    s.m.requestOutline(LISTED[0], false);
    await settle(s.m, LISTED.slice(0, 1));
    s.m.requestOutline(LISTED[0], true, true);
    await settle(s.m, LISTED.slice(0, 1), true);
    check("a drawing coloured by sector reads that circuit's track data", s.asked.join() === "/tracks/c0/track_data.json" && s.m.outlineNow(LISTED[0], true)?.sectorPaths?.length === 3, s.asked.join(" "));
  }
  {
    const s = loader(() => Promise.reject(new Error("the file is gone")));
    for (const t of LISTED) s.m.requestOutline(t, false);
    await settle(s.m, LISTED);
    check("the file can't be loaded: each circuit from its track data, as before", drawn(s.m, LISTED) === 40 && s.files() === 1 && s.asked.length === 40 && s.most() === 1, `${s.files()} try, ${s.asked.length} whole`);
  }
  {
    let cut = true;
    const s = loader(
      () => (cut ? Promise.reject(new Error("offline")) : Promise.resolve(FILE)),
      () => (cut ? "down" : "ok")
    );
    for (const t of LISTED) s.m.requestOutline(t, false);
    await settle(s.m, LISTED);
    check("no connection: every circuit says so, none is left waiting", LISTED.every((t) => s.m.outlineNow(t) === null), `${s.asked.length} tried`);
    cut = false;
    const before = s.asked.length;
    const now = performance.now.bind(performance);
    performance.now = () => now() + 16_000;
    for (const t of LISTED) s.m.requestOutline(t, false);
    await settle(s.m, LISTED);
    performance.now = now;
    check("and after 15 s the file is asked for again and draws them all", drawn(s.m, LISTED) === 40 && s.files() === 2 && s.asked.length === before, `${s.asked.length - before} whole`);
  }
}

// --- The file's outline against the one drawn from the whole track data ---

/** The furthest any centreline point lies from the outline's path (units of the 1000 wide box) */
function furthest(points: readonly [number, number][], d: string): number {
  const path = d.replace(/Z$/, "").slice(1).split("L").map((p) => p.split(" ").map(Number));
  path.push(path[0]);
  let worst = 0;
  for (const [x, y] of points) {
    let near = Infinity;
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = path[i - 1];
      const dx = path[i][0] - ax;
      const dy = path[i][1] - ay;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
      near = Math.min(near, Math.hypot(x - ax - u * dx, y - ay - u * dy));
    }
    worst = Math.max(worst, near);
  }
  return worst;
}

async function checkPicture(): Promise<void> {
  const { m } = loader(async () => FILE);
  m.requestOutline(LISTED[0], false);
  await settle(m, LISTED.slice(0, 1));
  const small = m.outlineNow(LISTED[0])!;
  const whole = buildHudMap({ totalLengthM: 4000, samples: RING.samples.map((q) => ({ position: { x: q.p[0], z: q.p[2] }, sector: q.sec })) });
  check("the same box and the same start line", small.w === whole.w && small.h === whole.h && Math.hypot(small.points[0][0] - whole.points[0][0], small.points[0][1] - whole.points[0][1]) < 0.1);
  const off = furthest(whole.points, small.path);
  check("the path is within 0.11 % of the circuit's size of the whole one", off < 1.1, `${(off / 10).toFixed(3)} %`);
  const draw = (map: Loader.CircuitOutline) => renderToStaticMarkup(createElement(m.TrackOutline, { map, thin: true, label: "c" }));
  const noPath = (svg: string) => svg.replace(/ d="[^"]*"/g, "").replace(/(<rect x=")[^"]*(" y=")[^"]*/, "$1$2");
  check("drawn with the same strokes and view", noPath(draw(small)) === noPath(draw(whole)) && draw(small).includes(small.path));

  const index = JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string; type?: string }[];
  const file = JSON.parse(readFileSync("src/lib/home/circuit-outlines.json", "utf8")) as Record<string, LapOutline>;
  const none = index.filter((t) => t.type !== "freeroam" && !file[t.id]).map((t) => t.id);
  check("the file has every circuit of the index (npm run home-outlines)", none.length === 0, none.join(" "));
}

async function main(): Promise<void> {
  await checkLoader();
  await checkPicture();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll circuit outline checks passed");
  process.exit(failed ? 1 : 0);
}
void main();
