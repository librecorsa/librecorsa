/**
 * Puts a free-roam map's traffic (traffic_from_xodr.py) on the ground the game has: the lanes' heights from the model's
 * colliders, the parking spaces something stands in left out and the rest packed as rows, and where a building hides
 * what is behind it, so that cars can come and go out of sight. Then track_data.json names the file, and the car models
 * beside it if there are any (traffic-cars.ktx2.glb, or traffic-cars.glb; without them the game makes plain ones). Run
 * after city-physics.mjs. A file that is on the ground already stays as it is and only the car models are looked for again.
 *
 *   npx tsx scripts/tracks/traffic-ground.ts <id>
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";

(process.env as Record<string, string | undefined>).NODE_ENV = "development";

/** One square of what the buildings hide (m) */
const CELL_M = 4;
/** A wall higher than this is the map's edge (m), which hides nothing */
const EDGE_WALL_M = 30;
/** A car in a parking space, with the room it wants round it (m) */
const CAR_HALF_LENGTH_M = 2.4;
const CAR_HALF_WIDTH_M = 1;

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("usage: npx tsx scripts/tracks/traffic-ground.ts <id>");
  const { setActiveTrack } = await import("../../src/lib/track-data");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { createGroundHit, WALL_SEGMENT_STRIDE } = await import("../../src/lib/sim/f12026-car/TrackColliderQuery");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");
  const dir = `public/tracks/${id}`;
  const raw = JSON.parse(readFileSync(`${dir}/track_data.json`, "utf8"));
  setActiveTrack(id, raw);
  const file = `${dir}/traffic.json`;
  const traffic = JSON.parse(readFileSync(file, "utf8")) as {
    lanes: { p: number[] }[];
    parking: number[][];
    rows?: unknown;
    hides?: unknown;
  };
  if (traffic.rows) {
    console.log(`${file} is on the ground already (after new lanes run traffic_from_xodr.py first)`);
    return nameFiles(id, dir);
  }
  const { ground, walls } = trackColliders(loadTrackGeometry({ id, meshUrl: raw.metadata.mesh.url }));
  if (!ground) throw new Error("no ground");
  const hit = createGroundHit();

  // ---- The lanes' heights
  const off: number[] = [];
  let bare = 0;
  for (const lane of traffic.lanes) {
    const p = lane.p;
    let [x, y, z] = p;
    let before = y;
    for (let i = 0; i < p.length; i += 3) {
      if (i > 0) {
        x += p[i];
        y += p[i + 1];
        z += p[i + 2];
      }
      let on = y;
      if (ground.query(x / 100, z / 100, y / 100 + 1, hit) && Math.abs(hit.height * 100 - y) < 60) {
        on = Math.round(hit.height * 100);
        off.push(Math.abs(on - y));
      } else bare++;
      p[i + 1] = i === 0 ? on : on - before;
      before = on;
    }
  }
  off.sort((a, b) => a - b);
  console.log(`lanes: ${off.length} points on the ground, off the file's height by ${off[off.length >> 1]} cm (half), ${off[Math.floor(off.length * 0.99)]} cm (99%), ${off[off.length - 1]} cm at most; ${bare} without ground`);

  // ---- The parking spaces nothing stands in, as rows: x, z of the first, the step to the next, how many, the way the cars look (degrees), y of the first and the last
  const near = new Int32Array(256);
  const seg = walls.segments;
  const out = { wall: 0, ground: 0, step: 0 };
  const free = traffic.parking.filter(([x, y, z, look, long]) => {
    const a = (look * Math.PI) / 180;
    const [ux, uz] = [Math.cos(a), Math.sin(a)];
    let [low, high] = [Infinity, -Infinity];
    for (const [f, s] of [[1.35, 0.8], [1.35, -0.8], [-1.35, 0.8], [-1.35, -0.8]]) {
      if (!ground.query(x + ux * f - uz * s, z + uz * f + ux * s, y + 1, hit)) return void out.ground++;
      low = Math.min(low, hit.height);
      high = Math.max(high, hit.height);
    }
    // (a kerb or a planter under a wheel; a steep street is still under this)
    if (high - low > 0.45) return void out.step++;
    const n = walls.near(x, z, 3.2, near);
    for (let j = 0; j < n; j++) {
      const o = near[j] * WALL_SEGMENT_STRIDE;
      if (seg[o + 4] > y + 1.2 || seg[o + 5] < y + 0.3) continue;
      // the wall's piece inside the car's box, in the car's axes
      const ax = (seg[o] - x) * ux + (seg[o + 1] - z) * uz, az = (seg[o + 1] - z) * ux - (seg[o] - x) * uz;
      const bx = (seg[o + 2] - x) * ux + (seg[o + 3] - z) * uz, bz = (seg[o + 3] - z) * ux - (seg[o + 2] - x) * uz;
      let [t0, t1] = [0, 1];
      const half = Math.min(CAR_HALF_LENGTH_M, long / 2);
      for (const [p, d, h] of [[ax, bx - ax, half], [az, bz - az, CAR_HALF_WIDTH_M]]) {
        if (Math.abs(d) < 1e-9) {
          if (Math.abs(p) > h) t1 = -1;
          continue;
        }
        const [e, f] = [(-h - p) / d, (h - p) / d];
        t0 = Math.max(t0, Math.min(e, f));
        t1 = Math.min(t1, Math.max(e, f));
      }
      if (t0 < t1) return void out.wall++;
    }
    return true;
  });
  const rows: number[][] = [];
  for (let i = 0; i < free.length; ) {
    const [x, , z, look] = free[i];
    let n = 1;
    let [dx, dz] = [0, 0];
    if (free[i + 1] && Math.hypot(free[i + 1][0] - x, free[i + 1][2] - z) < 9) {
      [dx, dz] = [free[i + 1][0] - x, free[i + 1][2] - z];
      while (i + n < free.length) {
        const q = free[i + n];
        // the step over the whole row so far, so that rounding does not add up
        const [sx, sz] = [(q[0] - x) / n, (q[2] - z) / n];
        let fits = Math.abs(((q[3] - look + 540) % 360) - 180) < 1 && Math.hypot(sx - dx, sz - dz) < 0.05;
        for (let k = 1; fits && k < n; k++) fits = Math.hypot(free[i + k][0] - x - sx * k, free[i + k][2] - z - sz * k) < 0.06 && Math.abs(free[i + k][1] - free[i][1] - ((q[1] - free[i][1]) * k) / n) < 0.1;
        if (!fits) break;
        [dx, dz] = [sx, sz];
        n++;
      }
    }
    const last = free[i + n - 1];
    rows.push([x, z, Math.round(dx * 1000) / 1000, Math.round(dz * 1000) / 1000, n, look, free[i][1], last[1]]);
    i += n;
  }
  console.log(`parking: ${free.length} of ${traffic.parking.length} spaces in ${rows.length} rows; left out`, out);

  // ---- What the buildings hide: the squares wholly inside one, a bit each, along x then z
  const [minX, minZ, maxX, maxZ] = raw.streets.bounds as number[];
  const [nx, nz] = [Math.ceil((maxX - minX) / CELL_M), Math.ceil((maxZ - minZ) / CELL_M)];
  // A point is inside where a line from it crosses the outlines an odd number of times. An outline has hairline gaps, so
  // two lines have to say so, one along x and one along z. The map's own edge, a wall far higher, is no outline
  const samples = 2;
  const inside = (axis: 0 | 1): Uint8Array => {
    const [n, m] = axis === 0 ? [nx, nz] : [nz, nx];
    const [from, across] = axis === 0 ? [minX, minZ] : [minZ, minX];
    const step = CELL_M / samples;
    const marks = new Uint8Array((nx * samples + 1) * (nz * samples + 1));
    const lines: number[][] = Array.from({ length: m * samples + 1 }, () => []);
    for (let o = 0; o < seg.length; o += WALL_SEGMENT_STRIDE) {
      if (seg[o + 5] - seg[o + 4] > EDGE_WALL_M) continue;
      const [a0, b0, a1, b1] = [seg[o + axis], seg[o + 1 - axis], seg[o + 2 + axis], seg[o + 3 - axis]];
      const [low, high] = [Math.min(b0, b1), Math.max(b0, b1)];
      for (let k = Math.max(0, Math.ceil((low - across) / step)); k < lines.length && across + k * step < high; k++) lines[k].push(a0 + ((a1 - a0) * (across + k * step - b0)) / (b1 - b0));
    }
    lines.forEach((hits, k) => {
      hits.sort((p, q) => p - q);
      for (let i = 0, h = 0; i <= n * samples; i++) {
        while (h < hits.length && hits[h] < from + i * step) h++;
        if (h % 2 === 1) marks[axis === 0 ? k * (nx * samples + 1) + i : i * (nx * samples + 1) + k] = 1;
      }
    });
    return marks;
  };
  const [byX, byZ] = [inside(0), inside(1)];
  const bits = new Uint8Array(Math.ceil((nx * nz) / 8));
  let solid = 0;
  for (let at = 0; at < nx * nz; at++) {
    const [i, k] = [(at % nx) * samples, Math.floor(at / nx) * samples];
    let whole = true;
    for (let a = 0; whole && a <= samples; a++) for (let b = 0; whole && b <= samples; b++) whole = byX[(k + b) * (nx * samples + 1) + i + a] + byZ[(k + b) * (nx * samples + 1) + i + a] === 2;
    if (!whole) continue;
    solid++;
    bits[at >> 3] |= 1 << (at & 7);
  }
  console.log(`hides: ${solid} of ${nx * nz} squares of ${CELL_M} m are inside a building`);

  const { lanes } = traffic;
  writeFileSync(file, JSON.stringify({ version: 1, lanes, rows, hides: { x: minX, z: minZ, cell: CELL_M, nx, nz, bits: Buffer.from(bits).toString("base64") } }));
  console.log(`${file}: ${(readFileSync(file).length / 1024).toFixed(0)} KB`);
  nameFiles(id, dir);
}

/** Tells track_data.json which traffic and car models the map has (read again: what the game made of it is not what goes into the file) */
function nameFiles(id: string, dir: string): void {
  const track = JSON.parse(readFileSync(`${dir}/track_data.json`, "utf8"));
  const cars = ["traffic-cars.ktx2.glb", "traffic-cars.glb"].find((name) => existsSync(`${dir}/${name}`));
  track.traffic = { url: `/tracks/${id}/traffic.json`, ...(cars ? { cars: `/tracks/${id}/${cars}` } : {}) };
  writeFileSync(`${dir}/track_data.json`, JSON.stringify(track));
  console.log(`car models: ${cars ?? "none, the game makes plain ones"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
