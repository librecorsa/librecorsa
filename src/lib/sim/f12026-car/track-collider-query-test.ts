/**
 * TrackColliderQuery's per-frame cost and its answers (node --expose-gc --import tsx src/lib/sim/f12026-car/track-collider-query-test.ts):
 *
 *  1. `hypot3` gives V8's `Math.hypot` bits (1,000,000 normals and other triples, NaN, infinities, zeros, subnormals),
 *     and `HYPOT3_EXACT` is true here (V8); elsewhere (Firefox, Safari) the module's own check turns it off
 *  2. `queryAt(at)` answers exactly as `query(x, z, y)`, and `queryMany` as `query` for each of its points, over
 *     road, kerbs (with their ripple) and grass
 *  3. `queryAt` and `query` allocate nothing a call (< 2 B, --expose-gc), three.js's WebGPU build loaded as on the page,
 *     on a point whose normal comes out a hair off unit length too
 */
// (loaded first, as on the page: it changes how number fields of object literals are stored)
import "three/webgpu";
import * as THREE from "three";
import { GROUND_QUERY_MANY_MAX, HYPOT3_EXACT, TrackColliderQuery, createGroundHit, hypot3, type GroundHit } from "./TrackColliderQuery";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}

let seed = 20261215;
const rnd = (): number => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

// 1. hypot3
{
  let diff = 0;
  let first = "";
  const test = (x: number, y: number, z: number): void => {
    const a = hypot3(x, y, z);
    const b = Math.hypot(x, y, z);
    if (!Object.is(a, b)) {
      if (diff++ === 0) first = `(${x}, ${y}, ${z}): ${a} against ${b}`;
    }
  };
  for (let i = 0; i < 600_000; i++) test((rnd() * 2 - 1) * 0.3, 0.8 + (rnd() * 2 - 1) * 0.2, (rnd() * 2 - 1) * 0.3);
  const wide = (): number => (rnd() - 0.5) * 10 ** (rnd() * 40 - 20);
  for (let i = 0; i < 400_000; i++) test(wide(), wide(), wide());
  const specials = [0, -0, 1, -1, NaN, Infinity, -Infinity, 5e-324, -5e-324, 2.2250738585072014e-308, 1.7976931348623157e308];
  for (const x of specials) for (const y of specials) for (const z of specials) test(x, y, z);
  check("1. hypot3 gives Math.hypot's bits on V8 (1,000,000 triples and every mix of NaN, ±Infinity, ±0, subnormals, the largest)", diff === 0, `${diff} differ, first ${first}`);
  check("1. HYPOT3_EXACT on V8", HYPOT3_EXACT === true);
}

// A ground of road, a kerb strip along it (its texture u along the strip: the ripple) and grass beyond, uneven
function ground(): TrackColliderQuery {
  const root = new THREE.Group();
  const add = (name: string, surface: string, w: number, d: number, segW: number, segD: number, x: number, y: number, lift: number): void => {
    const g = new THREE.PlaneGeometry(w, d, segW, segD);
    g.rotateX(-Math.PI / 2);
    const p = g.getAttribute("position");
    for (let i = 0; i < p.count; i++) p.setY(i, y + lift * Math.sin(p.getX(i) * 0.37) * Math.cos(p.getZ(i) * 0.23));
    g.translate(x, 0, 0);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    m.name = name;
    m.userData.surface = surface;
    root.add(m);
  };
  add("Track_Collider_Road", "road", 12, 400, 6, 80, 0, 0, 0.05);
  add("Track_Kerbs", "kerb", 1.2, 400, 1, 160, 6.6, 0.03, 0.02);
  add("Ground_Verge", "grass", 30, 400, 10, 40, 22, -0.05, 0.15);
  return TrackColliderQuery.fromBuffers(TrackColliderQuery.fromTrackRoot(root).toBuffers());
}
const q = ground();

// 2. queryAt, query and queryMany answer alike
{
  // (a point with no ground leaves its hit as it was)
  const fields = (ok: boolean | number, h: GroundHit): string => (ok ? `1 ${h.height} ${h.nx} ${h.ny} ${h.nz} ${h.grip} ${h.surface} ${h.source}` : "0");
  const a = createGroundHit();
  const b = createGroundHit();
  const at = new Float64Array(3);
  const outs = Array.from({ length: GROUND_QUERY_MANY_MAX }, () => createGroundHit());
  const xs = new Float64Array(GROUND_QUERY_MANY_MAX);
  const zs = new Float64Array(GROUND_QUERY_MANY_MAX);
  let n = 0;
  let mismatch = "";
  let many = "";
  const surfaces = new Set<string>();
  for (let i = 0; i < 40_000 && !mismatch; i++) {
    const x = -8 + rnd() * 40;
    const z = -190 + rnd() * 380;
    const y = rnd() < 0.8 ? 0.5 : -0.1;
    at[0] = x;
    at[1] = z;
    at[2] = y;
    const fa = fields(q.queryAt(at, a), a);
    const fb = fields(q.query(x, z, y, b), b);
    if (fa !== fb) mismatch = `(${x}, ${z}, ${y}): ${fa} against ${fb}`;
    if (a.height !== 0 || a.surface !== "road") surfaces.add(a.surface);
    n++;
  }
  for (let i = 0; i < 4000 && !many; i++) {
    const cx = -8 + rnd() * 40;
    const cz = -190 + rnd() * 380;
    for (let j = 0; j < GROUND_QUERY_MANY_MAX; j++) {
      xs[j] = cx + (rnd() - 0.5) * 1.5;
      zs[j] = cz + (rnd() - 0.5) * 1.5;
    }
    const mask = q.queryMany(xs, zs, GROUND_QUERY_MANY_MAX, 0.5, outs);
    for (let j = 0; j < GROUND_QUERY_MANY_MAX && !many; j++) {
      const fm = fields((mask >> j) & 1, outs[j]);
      const fq = fields(q.query(xs[j], zs[j], 0.5, b), b);
      if (fm !== fq) many = `(${xs[j]}, ${zs[j]}): ${fm} against ${fq}`;
    }
  }
  check(`2. queryAt answers as query (${n} points over ${[...surfaces].sort().join(", ")})`, mismatch === "" && surfaces.has("kerb") && surfaces.has("grass"), mismatch || [...surfaces].join());
  check("2. queryMany answers as query for each of its points (4,000 patches)", many === "", many);
}

// 3. Nothing allocated a call
const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) console.log("SKIP  3. allocation (run with --expose-gc)");
else {
  const hit = createGroundHit();
  const at = new Float64Array(3);
  const sink = new Float64Array(1);
  const N = 4000;
  let k = 0;
  const perCall = (useAt: boolean): number => {
    const batch = (run: boolean): number => {
      gc();
      const h0 = process.memoryUsage().heapUsed;
      for (let i = 0; i < N; i++) {
        k++;
        // (the points a frame's hubs move through: over the road, the kerb and the grass, the probe just over them)
        const x = 4 + (k % 97) * 0.25;
        const z = -150 + (k % 3000) * 0.1;
        if (!run) continue;
        if (useAt) {
          at[0] = x;
          at[1] = z;
          at[2] = 0.5;
          if (q.queryAt(at, hit)) sink[0] += hit.height;
        } else if (q.query(x, z, 0.5, hit)) sink[0] += hit.height;
      }
      return process.memoryUsage().heapUsed - h0;
    };
    // (warmed past the optimising compiler's start)
    for (let i = 0; i < 10; i++) batch(true);
    let best = Infinity;
    let none = Infinity;
    for (let i = 0; i < 7; i++) {
      best = Math.min(best, batch(true));
      none = Math.min(none, batch(false));
    }
    return (best - none) / N;
  };
  const viaAt = perCall(true);
  const viaArgs = perCall(false);
  // A point of a flat road whose interpolated normal is a hair off unit length (its length 0.9999999999999999, not a
  // small integer): `resolve` boxed the length `hypot3` gave back before it went through a typed array. The point
  // /play's V4 car stood on in wasm-live-e2e-test's suite 7
  {
    const root = new THREE.Group();
    const g = new THREE.PlaneGeometry(400, 400, 8, 8);
    g.rotateX(-Math.PI / 2);
    g.translate(0, 5, 0);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
    m.name = "Track_Collider_Road";
    m.userData.surface = "road";
    root.add(m);
    const flat = TrackColliderQuery.fromBuffers(TrackColliderQuery.fromTrackRoot(root).toBuffers());
    at[0] = 32.04535262095305;
    at[1] = -0.7935537777562355;
    at[2] = 5.841384410858154;
    const batch = (run: boolean): number => {
      gc();
      const h0 = process.memoryUsage().heapUsed;
      for (let i = 0; i < N; i++) if (run && flat.queryAt(at, hit)) sink[0] += hit.ny;
      return process.memoryUsage().heapUsed - h0;
    };
    for (let i = 0; i < 10; i++) batch(true);
    let best = Infinity;
    let none = Infinity;
    for (let i = 0; i < 7; i++) {
      best = Math.min(best, batch(true));
      none = Math.min(none, batch(false));
    }
    const per = (best - none) / N;
    console.log(`      3. a flat road's point with its normal a hair off unit length: ${per.toFixed(2)} B a call`);
    check("3. a normal a hair off unit length: < 2 B a call", per < 2 && hit.height === 5, per.toFixed(2));
  }
  console.log(`      3. queryAt ${viaAt.toFixed(2)} B a call, query ${viaArgs.toFixed(2)} B a call (--expose-gc)`);
  check("3. queryAt: < 2 B a call on the heap", viaAt < 2, viaAt.toFixed(2));
  check("3. query: < 2 B a call on the heap", viaArgs < 2, viaArgs.toFixed(2));
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} TrackColliderQuery checks passed.`);
process.exit(failures ? 1 : 0);
