/**
 * Puts a free-roam map's pavements (walks_from_xodr.py) on the game's ground and clears them of what stands there
 * (walks-obstacles.ts), and makes the walkways of it (src/lib/people/walks.ts): for every point, how far to each side
 * a person may walk, and how far they may step aside. Stretches that are blocked end there; ends that meet are joined.
 * Then track_data.json names the file, and the figures beside it (people.ktx2.glb, else people.glb). Run after city-physics.mjs and
 * traffic-ground.ts (parked cars). A file that is done stays as it is and only the figures are looked for again.
 *
 *   npx tsx scripts/tracks/walks-ground.ts <id>
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

(process.env as Record<string, string | undefined>).NODE_ENV = "development";

/** A person's shoulders from their middle, with a little air (m) */
const BODY_M = 0.3;
/** Looked at this far beyond the sidewalk's edges for room to step aside, in steps of (m) */
const ESCAPE_M = 2.5;
const PROBE_M = 0.15;
/** The pavement may be this much above or below the walkway's middle: past it is a kerb, which nobody steps off (m) */
const STEP_HEIGHT_M = 0.11;
/** A corridor may move this far sideways between two samples (m) */
const DRIFT_M = 0.35;
/** Ends this close are one place; an end this close to another walkway's side joins it (m) */
const JOIN_M = 1.1;
const TOUCH_M = 1.4;
/** Pieces of the network shorter than this altogether are left out (m) */
const LEAST_M = 12;
/** The kept points (m): how far they may leave the sampled line, heights and corridor */
const LINE_M = 0.06;
const RISE_M = 0.025;
const NARROWER_M = 0.35;
const SPAN_M = 25;

interface Sample {
  x: number;
  y: number;
  z: number;
  /** The corridor (m, + to the right of the way the samples run), and as far as one may step aside */
  lo: number;
  hi: number;
  out0: number;
  out1: number;
  /** Which side the road is: -1 left, 1 right, 0 neither */
  road: number;
}

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("usage: npx tsx scripts/tracks/walks-ground.ts <id>");
  const { setActiveTrack } = await import("../../src/lib/track-data");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { createGroundHit, WALL_SEGMENT_STRIDE } = await import("../../src/lib/sim/f12026-car/TrackColliderQuery");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");
  const { cityObstacles } = await import("./walks-obstacles");
  const dir = `public/tracks/${id}`;
  const raw = JSON.parse(readFileSync(`${dir}/track_data.json`, "utf8"));
  setActiveTrack(id, raw);
  const file = `${dir}/people.json`;
  const made = JSON.parse(readFileSync(file, "utf8")) as { sidewalks?: { j: number; p: number[]; w: number[] }[]; crossings?: number[][]; edges?: unknown };
  if (!made.sidewalks) {
    console.log(`${file} is on the ground already (after new pavements run walks_from_xodr.py first)`);
    return nameFiles(id, dir);
  }
  const { ground, walls } = trackColliders(loadTrackGeometry({ id, meshUrl: raw.metadata.mesh.url }));
  if (!ground) throw new Error("no ground");
  const grid = await cityObstacles(dir, raw);
  const seg = walls.segments;
  for (let o = 0; o < seg.length; o += WALL_SEGMENT_STRIDE) grid.line(seg[o], seg[o + 1], seg[o + 2], seg[o + 3]);

  const hit = createGroundHit();
  /** The pavement's height at a place near `y`, or NaN on the road, off a kerb or where there is no ground */
  const pavement = (x: number, z: number, y: number): number => (ground.query(x, z, y + 1, hit) && hit.surface !== "road" && Math.abs(hit.height - y) < STEP_HEIGHT_M ? hit.height : NaN);
  const onRoad = (x: number, z: number, y: number): boolean => ground.query(x, z, y + 1, hit) && hit.surface === "road";
  const free = (x: number, z: number, y: number): boolean => !Number.isNaN(pavement(x, z, y)) && !grid.near(x, z, BODY_M);

  // ---- Every sidewalk's samples, cut where it is blocked
  const runs: Sample[][] = [];
  let blocked = 0;
  // (the streets' own pavements first: the corners of junctions lie over them in places)
  for (const walk of [...made.sidewalks].sort((a, b) => a.j - b.j)) {
    const n = walk.w.length;
    let run: Sample[] = [];
    const end = () => {
      if (run.length > 2) runs.push(run);
      run = [];
    };
    for (let i = 0; i < n; i++) {
      const [x, y, z] = [walk.p[i * 3], walk.p[i * 3 + 1], walk.p[i * 3 + 2]];
      const k = Math.min(Math.max(i, 1), n - 2 < 1 ? 1 : n - 2);
      const a = k - 1;
      const b = Math.min(k + 1, n - 1);
      let dx = walk.p[b * 3] - walk.p[a * 3];
      let dz = walk.p[b * 3 + 2] - walk.p[a * 3 + 2];
      const long = Math.hypot(dx, dz) || 1;
      dx /= long;
      dz /= long;
      const half = walk.w[i] / 2;
      // The ground at the middle: the road's height file is good to a few cm, the model's kerbs are what count
      const found = ground.query(x, z, y + 1, hit) && Math.abs(hit.height - y) < 0.6 ? hit.height : NaN;
      if (Number.isNaN(found)) {
        blocked++;
        end();
        continue;
      }
      const reach = half + ESCAPE_M;
      const steps = Math.ceil((2 * reach) / PROBE_M);
      const open: [number, number][] = [];
      let from: number | null = null;
      let to = 0;
      for (let s = 0; s <= steps; s++) {
        const o = -reach + (s * 2 * reach) / steps;
        const ok = free(x - dz * o, z + dx * o, found);
        if (ok) {
          from ??= o;
          to = o;
        } else if (from !== null) {
          open.push([from, to]);
          from = null;
        }
      }
      if (from !== null) open.push([from, to]);
      // The stretch that goes on from the last sample, else the one on the sidewalk itself
      const prev = run[run.length - 1];
      let best: [number, number] | null = null;
      let score = -Infinity;
      for (const [o0, o1] of open) {
        const lap = prev ? Math.min(o1, prev.hi + DRIFT_M) - Math.max(o0, prev.lo - DRIFT_M) : Math.min(o1, half) - Math.max(o0, -half);
        if (lap >= 0 && lap > score) {
          score = lap;
          best = [o0, o1];
        }
      }
      if (!best) {
        blocked++;
        end();
        continue;
      }
      const inner = Math.max(half - 0.2, 0);
      let lo = Math.max(best[0], -inner);
      let hi = Math.min(best[1], inner);
      // (beside the sidewalk rather than on it, where something stands across it)
      if (lo > hi) lo = hi = best[0] > inner ? best[0] : best[1];
      if (prev && (lo > prev.hi + DRIFT_M || hi < prev.lo - DRIFT_M)) end();
      const road = onRoad(x - dz * (half + 1.2), z + dx * (half + 1.2), found) ? 1 : onRoad(x + dz * (half + 1.2), z - dx * (half + 1.2), found) ? -1 : 0;
      run.push({ x, y: found, z, lo, hi, out0: best[0], out1: best[1], road });
    }
    end();
  }
  console.log(`${runs.length} stretches clear to walk (${blocked} samples blocked)`);

  // ---- Ends that come to another walkway's side cut it there, so the two can join
  const nearEnd = (p: Sample, q: Sample) => Math.hypot(p.x - q.x, p.z - q.z) < JOIN_M && Math.abs(p.y - q.y) < 0.3;
  const hash = new Map<string, [number, number][]>();
  runs.forEach((run, r) => run.forEach((p, i) => {
    const key = `${Math.floor(p.x / 2)},${Math.floor(p.z / 2)}`;
    if (!hash.has(key)) hash.set(key, []);
    hash.get(key)!.push([r, i]);
  }));
  const around = (p: Sample): [number, number][] => {
    const out: [number, number][] = [];
    const [cx, cz] = [Math.floor(p.x / 2), Math.floor(p.z / 2)];
    for (let i = -1; i <= 1; i++) for (let k = -1; k <= 1; k++) out.push(...(hash.get(`${cx + i},${cz + k}`) ?? []));
    return out;
  };
  const clearLine = (p: Sample, q: Sample): boolean => {
    const far = Math.hypot(q.x - p.x, q.z - p.z);
    for (let d = 0; d <= far; d += 0.15) {
      const t = far ? d / far : 0;
      if (!free(p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t, p.y + (q.y - p.y) * t)) return false;
    }
    return true;
  };
  const cuts = runs.map(() => new Set<number>());
  runs.forEach((run, r) => {
    for (const p of [run[0], run[run.length - 1]]) {
      const near = around(p);
      if (near.some(([o, i]) => (o !== r || Math.abs(i - (p === run[0] ? 0 : run.length - 1)) > 6) && (i === 0 || i === runs[o].length - 1) && nearEnd(p, runs[o][i]))) continue;
      let best: [number, number] | null = null;
      let far = TOUCH_M;
      for (const [o, i] of near) {
        if (o === r || i < 3 || i > runs[o].length - 4) continue;
        const q = runs[o][i];
        const d = Math.hypot(q.x - p.x, q.z - p.z);
        if (d < far && Math.abs(q.y - p.y) < 0.3 && clearLine(p, q)) {
          far = d;
          best = [o, i];
        }
      }
      if (best) cuts[best[0]].add(best[1]);
    }
  });
  const pieces: Sample[][] = [];
  runs.forEach((run, r) => {
    let from = 0;
    for (const at of [...cuts[r]].sort((a, b) => a - b)) {
      if (at - from < 3) continue;
      pieces.push(run.slice(from, at + 1));
      from = at;
    }
    pieces.push(run.slice(from));
  });

  // ---- Ends that meet are one node
  const ends: { p: Sample; piece: number; side: 0 | 1 }[] = [];
  pieces.forEach((run, piece) => ends.push({ p: run[0], piece, side: 0 }, { p: run[run.length - 1], piece, side: 1 }));
  const root = ends.map((_, i) => i);
  const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
  const cell = new Map<string, number[]>();
  ends.forEach((e, i) => {
    const [cx, cz] = [Math.floor(e.p.x / 2), Math.floor(e.p.z / 2)];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const o of cell.get(`${cx + dx},${cz + dz}`) ?? []) if (nearEnd(e.p, ends[o].p) && clearLine(e.p, ends[o].p)) root[find(i)] = find(o);
    const key = `${cx},${cz}`;
    if (!cell.has(key)) cell.set(key, []);
    cell.get(key)!.push(i);
  });
  const lengthOf = (run: Sample[]) => run.reduce((s, p, i) => (i ? s + Math.hypot(p.x - run[i - 1].x, p.z - run[i - 1].z) : 0), 0);
  let edges = pieces.map((run, i) => ({ run, a: find(i * 2), b: find(i * 2 + 1), long: lengthOf(run) })).filter((e) => !(e.a === e.b && e.long < 6));

  // ---- Leave out scraps: parts of the network too short to walk
  const group = new Map<number, number>();
  const groupOf = (n: number): number => {
    let at = n;
    while (group.has(at) && group.get(at) !== at) at = group.get(at)!;
    group.set(n, at);
    return at;
  };
  for (const e of edges) group.set(groupOf(e.a), groupOf(e.b));
  const total = new Map<number, number>();
  for (const e of edges) total.set(groupOf(e.a), (total.get(groupOf(e.a)) ?? 0) + e.long);
  edges = edges.filter((e) => total.get(groupOf(e.a))! >= LEAST_M);

  // ---- Numbered, simplified and written
  const nodes = new Map<number, number>();
  const nodeOf = (n: number) => nodes.get(n) ?? (nodes.set(n, nodes.size), nodes.size - 1);
  const out: number[][] = [];
  let points = 0;
  /**
   * The straight runs between the kept points can cut a corner the samples went round: what they would let one into is
   * taken back from the points at both ends, looked at as the game reads them (people/walks.ts)
   */
  const narrowed = (pts: Sample[]): number => {
    let bad = 0;
    for (let pass = 0; pass < 30; pass++) {
      bad = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const [dx, dz] = [b.x - a.x, b.z - a.z];
        const long = Math.hypot(dx, dz) || 1;
        const n = Math.max(1, Math.ceil(long / 0.25));
        for (let k = 0; k <= n; k++) {
          const t = k / n;
          for (const key of ["lo", "hi", "out0", "out1"] as const) {
            const o = a[key] + (b[key] - a[key]) * t;
            const x = a.x + dx * t - (dz / long) * o;
            const z = a.z + dz * t + (dx / long) * o;
            if (!Number.isNaN(pavement(x, z, a.y + (b.y - a.y) * t)) && !grid.near(x, z, BODY_M * 0.7)) continue;
            bad++;
            const inwards = key === "lo" || key === "out0" ? 0.1 : -0.1;
            if (t < 0.75) a[key] += inwards;
            if (t > 0.25) b[key] += inwards;
          }
        }
      }
      for (const p of pts) {
        if (p.lo > p.hi) p.lo = p.hi = (p.lo + p.hi) / 2;
        p.out0 = Math.min(p.out0, p.lo);
        p.out1 = Math.max(p.out1, p.hi);
      }
      if (!bad) break;
    }
    return bad;
  };
  let tight = 0;
  for (const e of edges) {
    const [a, b] = [nodeOf(e.a), nodeOf(e.b)];
    const kept = simplified(e.run).map((p) => ({ ...p }));
    tight += narrowed(kept);
    points += kept.length;
    const roads = e.run.reduce((s, p) => s + p.road, 0);
    const row = [a, b, Math.abs(roads) > e.run.length * 0.2 ? Math.sign(roads) : 0];
    let last = [0, 0, 0];
    for (const p of kept) {
      const at = [p.x, p.y, p.z].map((v) => Math.round(v * 100));
      row.push(at[0] - last[0], at[1] - last[1], at[2] - last[2]);
      // (5 cm steps, rounded inwards)
      row.push(Math.ceil(p.lo * 20 - 1e-6), Math.floor(p.hi * 20 + 1e-6), Math.ceil(p.out0 * 20 - 1e-6), Math.floor(p.out1 * 20 + 1e-6));
      last = at;
    }
    out.push(row);
  }
  // ---- Where a marked crossing starts, people stand to wait: the walkway there, how far along it and which way they look
  const waits: number[][] = [];
  const lines = edges.map((e) => ({ e, at: e.run.map((_, i) => lengthOf(e.run.slice(0, i + 1))) }));
  for (const [ax, ay, az, bx, , bz] of made.crossings ?? []) {
    for (const [x, z, tx, tz] of [[ax, az, bx, bz], [bx, bz, ax, az]]) {
      let best: [number, number] | null = null;
      let far = 3.2;
      lines.forEach(({ e, at }, k) => {
        if (Math.abs(e.run[0].y - ay) > 25) return;
        for (let i = 0; i < e.run.length; i++) {
          const d = Math.hypot(e.run[i].x - x, e.run[i].z - z);
          if (d < far) {
            far = d;
            best = [k, at[i]];
          }
        }
      });
      if (best) waits.push([best[0], Math.round(best[1] * 10) / 10, Math.round((Math.atan2(tz - z, tx - x) * 180) / Math.PI)]);
    }
  }
  const km = edges.reduce((s, e) => s + e.long, 0) / 1000;
  console.log(`${tight} places left closer to something than a person's half width`);
  const hides = JSON.parse(readFileSync(`${dir}/traffic.json`, "utf8")).hides;
  writeFileSync(file, JSON.stringify({ version: 1, edges: out, waits, hides }));
  console.log(`${file}: ${out.length} walkways (${km.toFixed(1)} km), ${nodes.size} meeting places, ${waits.length} places to wait at a kerb, ${points} points, ${(readFileSync(file).length / 1024).toFixed(0)} KB`);
  nameFiles(id, dir);
}

/** The fewest samples whose straight runs keep to the line, the height and inside the corridor */
function simplified(run: Sample[]): Sample[] {
  const kept = [run[0]];
  let from = 0;
  const fits = (to: number): boolean => {
    const a = run[from];
    const b = run[to];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const long = Math.hypot(dx, dz);
    if (long > SPAN_M) return false;
    for (let k = from + 1; k < to; k++) {
      const p = run[k];
      const t = long ? Math.min(Math.max(((p.x - a.x) * dx + (p.z - a.z) * dz) / (long * long), 0), 1) : 0;
      if (Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t) > LINE_M || Math.abs(p.y - a.y - (b.y - a.y) * t) > RISE_M) return false;
      for (const [key, sign, give] of [["lo", 1, NARROWER_M], ["hi", -1, NARROWER_M], ["out0", 1, 0.7], ["out1", -1, 0.7]] as const) {
        // (inwards from what is there is fine to a point, outwards is not)
        const off = sign * (a[key] + (b[key] - a[key]) * t - p[key]);
        if (off < -0.06 || off > give) return false;
      }
    }
    return true;
  };
  for (let i = 2; i < run.length; i++) {
    if (fits(i)) continue;
    from = i - 1;
    kept.push(run[from]);
  }
  kept.push(run[run.length - 1]);
  return kept;
}

/** Tells track_data.json which walkways and figures the map has */
function nameFiles(id: string, dir: string): void {
  const track = JSON.parse(readFileSync(`${dir}/track_data.json`, "utf8"));
  // (the compressed file first; its loader falls back to the other)
  const figures = ["people.ktx2.glb", "people.glb"].find((f) => existsSync(`${dir}/${f}`));
  if (figures) track.people = { url: `/tracks/${id}/people.json`, figures: `/tracks/${id}/${figures}` };
  else delete track.people;
  writeFileSync(`${dir}/track_data.json.new`, JSON.stringify(track));
  renameSync(`${dir}/track_data.json.new`, `${dir}/track_data.json`);
  console.log(figures ? "track_data.json names the walkways and the figures" : "no figures yet: track_data.json names no people");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
