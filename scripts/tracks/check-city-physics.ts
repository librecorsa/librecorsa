/**
 * Whether a free-roam map can be driven everywhere: ground under every lane of every street, at the street's height,
 * no wall across a lane, and how large its colliders are (the game builds them as here).
 *
 *   npx tsx scripts/tracks/check-city-physics.ts <id>
 */
import { readFileSync } from "node:fs";

(process.env as Record<string, string | undefined>).NODE_ENV = "development";

async function main(): Promise<void> {
  const id = process.argv[2];
  if (!id) throw new Error("usage: npx tsx scripts/tracks/check-city-physics.ts <id>");
  const { setActiveTrack } = await import("../../src/lib/track-data");
  const { activeStreets } = await import("../../src/lib/streets");
  const { trackColliders } = await import("../../src/lib/sim/track-colliders");
  const { createGroundHit, WALL_SEGMENT_STRIDE } = await import("../../src/lib/sim/f12026-car/TrackColliderQuery");
  const { loadTrackGeometry } = await import("../lib/glb-geometry");

  const raw = JSON.parse(readFileSync(`public/tracks/${id}/track_data.json`, "utf8"));
  setActiveTrack(id, raw);
  const net = activeStreets();
  if (!net) throw new Error(`${id} has no streets`);
  const root = loadTrackGeometry({ id, meshUrl: raw.metadata.mesh.url });
  const from = performance.now();
  const { ground, walls } = trackColliders(root);
  console.log(`colliders built in ${((performance.now() - from) / 1000).toFixed(1)} s`);
  if (!ground) throw new Error("no ground");
  const size = (o: object) => Object.values(o).reduce((n: number, v) => n + (ArrayBuffer.isView(v) ? v.byteLength : 0), 0) / 1e6;
  console.log(`ground ${size(ground.toBuffers()).toFixed(1)} MB, walls ${size(walls.toBuffers()).toFixed(1)} MB (${walls.segments.length / WALL_SEGMENT_STRIDE})`);

  const hit = createGroundHit();
  const near = new Int32Array(64);
  let points = 0;
  let missing = 0;
  let steps = 0;
  const off: number[] = [];
  const by: Record<string, number> = {};
  const walled = new Map<number, string>();
  const holes: string[] = [];
  let beside = 0;
  let bare = 0;
  const bareAt: number[][] = [];
  const seg = walls.segments;
  // The map ends inside the streets' cut
  const edge = 10;
  for (const st of net.streets) {
    for (let s = 1; s < st.lengthM - 1; s += 1.5) {
      let i = 1;
      while (i < st.at.length - 1 && st.at[i] < s) i++;
      const k = (s - st.at[i - 1]) / Math.max(1e-6, st.at[i] - st.at[i - 1]);
      const p = (c: number) => st.points[(i - 1) * 3 + c] + (st.points[i * 3 + c] - st.points[(i - 1) * 3 + c]) * k;
      const dx = st.points[i * 3] - st.points[(i - 1) * 3];
      const dz = st.points[i * 3 + 2] - st.points[(i - 1) * 3 + 2];
      const len = Math.hypot(dx, dz) || 1;
      const [x, y, z] = [p(0), p(1), p(2)];
      const b = net.bounds;
      if (x < b.minX + edge + 9 || x > b.maxX - edge - 9 || z < b.minZ + edge + 9 || z > b.maxZ - edge - 9) continue;
      const half = st.widthM / 2 - 0.6;
      let last = NaN;
      for (let r = -half; r <= half + 1e-6; r += half / 6) {
        const qx = x + (-dz / len) * r;
        const qz = z + (dx / len) * r;
        points++;
        if (!ground.query(qx, qz, y + 1.2, hit)) {
          missing++;
          if (holes.length < 12) holes.push(`${qx.toFixed(1)}, ${qz.toFixed(1)}`);
          last = NaN;
          continue;
        }
        by[hit.surface] = (by[hit.surface] ?? 0) + 1;
        off.push(Math.abs(hit.height - y));
        if (Math.abs(hit.height - last) > 0.08) steps++;
        last = hit.height;
      }
      // The pavements either side, for the count alone: a yard or a flower bed may have none
      for (const r of [-1, 1].flatMap((side) => [1, 2, 3, 4].map((d) => side * (st.widthM / 2 + d)))) {
        beside++;
        const [qx, qz] = [x + (-dz / len) * r, z + (dx / len) * r];
        if (ground.query(qx, qz, y + 1.5, hit)) continue;
        bare++;
        if (bareAt.length < 4000) bareAt.push([qx, qz]);
      }
      const n = walls.near(x, z, half - 0.3, near);
      for (let j = 0; j < n; j++) {
        const o = near[j] * WALL_SEGMENT_STRIDE;
        if (seg[o + 4] < y + 1 && seg[o + 5] > y + 0.2 && !walled.has(near[j])) walled.set(near[j], `${x.toFixed(1)}, ${z.toFixed(1)} (street ${st.id})`);
      }
    }
  }
  off.sort((a, b) => a - b);
  const q = (f: number) => (off[Math.floor(f * (off.length - 1))] * 100).toFixed(1);
  console.log(`${points} points in the lanes of ${net.streets.length} streets: ${missing} without ground${holes.length ? ` (${holes.join(" | ")})` : ""}`);
  console.log("on", by, `off the street's height: median ${q(0.5)} cm, 99% ${q(0.99)} cm, most ${q(1)} cm; steps over 8 cm in a lane: ${steps}`);
  console.log(`beside the streets: ${bare} of ${beside} points without ground${bare ? `, e.g. ${bareAt.filter((_, i) => i % Math.ceil(bareAt.length / 8) === 0).map((p) => p.map((v) => v.toFixed(1)).join(", ")).join(" | ")}` : ""}`);
  console.log(`walls in a lane: ${walled.size}${walled.size ? ` at ${[...new Set(walled.values())].slice(0, 12).join(" | ")}` : ""}`);
  // A hairline between two triangles is under what a tyre stands on
  if (missing > points / 10000 || walled.size) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
