/**
 * A built circuit's road meshes cut k times finer along the lap, in the model as it is: the porter lays
 * Track_Surface_Road and Track_Collider_Road as rows of vertices across the road at each track sample, 5 m apart, flat
 * between rows, so a car feels a kink every 5 m through a banked or rising corner. This keeps every row as built and
 * puts k − 1 new ones between each two, each vertex on a Catmull-Rom curve through its column's vertices in the rows
 * around (as the game's road height curves through the samples); each triangle between two rows becomes k. It is
 * `colliderRowsPerSample` (port_ac_track.py) for a circuit whose porter build no longer matches the shipped model
 * (Grobnik: the porter has moved on since), touching nothing but the road. Run/off-road bands are fitted to the road's
 * edge when the game loads (conformTrackSurfaceColliders); kerbs stay as built.
 *
 * A road already built finer (`colliderRowsPerSample`: rows between the samples) is cut from its own rows. A
 * point-to-point course's road stops at its ends: the rows next to an end curve through the rows on one side only.
 * Where a tight corner's cross-lines meet on its inside, a vertex lying on two rows' lines takes the row its triangles
 * agree on. A road cut finer where it twists (subdivide_twisted_road: rows of different widths) is refused.
 *
 *   node scripts/tracks/refine-road-rows.mjs <circuit.glb> <trackId> <k> <out.physics.glb> [--track-data <track_data.json>]
 *   node scripts/tracks/swap-track-physics.mjs --keep-others <out.physics.glb> <circuit.glb> [<circuit.ktx2.<build>.glb>]
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const dataAt = argv.indexOf('--track-data');
const dataArg = dataAt >= 0 ? argv.splice(dataAt, 2)[1] : undefined;
const [glb, id, kArg, out] = argv;
const K = Number(kArg);
if (!glb || !id || !(Number.isInteger(K) && K >= 2) || !out) {
  console.error('usage: node scripts/tracks/refine-road-rows.mjs <circuit.glb> <trackId> <k ≥ 2> <out.physics.glb> [--track-data <track_data.json>]');
  process.exit(2);
}
await MeshoptDecoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
const doc = await io.read(glb);
const S = JSON.parse(readFileSync(dataArg ?? path.join(ROOT, 'public/tracks', id, 'track_data.json'), 'utf8')).samples;
const n = S.length;
const xz = S.map((s) => [s.p[0], s.p[2]]);
const tan = xz.map((_, i) => {
  const a = xz[(i - 1 + n) % n], b = xz[(i + 1) % n];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
});
const ON_ROW_M = 0.01; // a vertex this close to a row's cross-line lies on it
const NEAR_M = 30; // rows further than this from a vertex are not its own

const outDoc = new Document();
const buffer = outDoc.createBuffer();
const scene = outDoc.createScene();

/** Each vertex's candidate rows, numbered sample × k0 + the row's place between that sample and the next */
function candidateRows(P, k0) {
  const nv = P.length / 3;
  const cand = Array.from({ length: nv }, () => []);
  let missing = 0;
  for (let v = 0; v < nv; v++) {
    const x = P[v * 3], z = P[v * 3 + 2];
    const along = new Map();
    for (let i = 0; i < n; i++) {
      const dx = x - xz[i][0], dz = z - xz[i][1];
      if (dx * dx + dz * dz > NEAR_M * NEAR_M) continue;
      const a = dx * tan[i][0] + dz * tan[i][1];
      along.set(i, a);
      if (Math.abs(a) <= ON_ROW_M) cand[v].push(i * k0);
    }
    if (!cand[v].length && k0 > 1) {
      // between two samples' lines: how far along, to the nearest of the rows cut between them. Rows cut finer lie
      // across the porter's lap spline (upsample_rows), so even a sample's own row strays a few cm off its line here
      const near = new Set();
      for (const [i, a0] of along) {
        const a1 = along.get((i + 1) % n);
        if (a1 === undefined || !(a0 >= 0 && a1 <= 0) || a0 === a1) continue;
        const f = (a0 / (a0 - a1)) * k0;
        const m = Math.round(f);
        if (Math.abs(f - m) < 0.25) near.add((i * k0 + m) % (n * k0));
      }
      cand[v].push(...near);
    }
    if (!cand[v].length) missing++;
  }
  return { cand, missing };
}

for (const name of ['Track_Surface_Road', 'Track_Collider_Road']) {
  const node = doc.getRoot().listNodes().find((nd) => nd.getName() === name);
  if (!node) throw new Error(`${name} missing`);
  const M = node.getWorldMatrix();
  if (M.some((v, i) => v !== [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1][i])) throw new Error(`${name}: not at the origin`);
  const prims = node.getMesh().listPrimitives();
  if (prims.length !== 1) throw new Error(`${name}: one primitive expected`);
  const P = prims[0].getAttribute('POSITION').getArray();
  const I = prims[0].getIndices().getArray();
  const nv = P.length / 3;
  const nt = I.length / 3;

  // Rows per sample as built: 1, or the porter's colliderRowsPerSample when vertices lie between the samples' lines
  let k0 = 1;
  let { cand, missing } = candidateRows(P, 1);
  for (let k = 2; missing && k <= 4; k++) {
    const c = candidateRows(P, k);
    if (!c.missing) ({ cand, missing } = c), (k0 = k);
  }
  if (missing) throw new Error(`${name}: ${missing} vertices lie on no row (1-4 rows per sample tried)`);
  const R = n * k0;
  const rowDist = (a, b) => Math.min((a - b + R) % R, (b - a + R) % R);

  // A vertex on two rows' lines (a tight corner's inside, where the lines meet) takes the row its triangles' other
  // vertices agree with: every triangle spans one row and the next
  const row = new Int32Array(nv).fill(-1);
  cand.forEach((c, v) => { if (c.length === 1) row[v] = c[0]; });
  const adj = Array.from({ length: nv }, () => []);
  for (let t = 0; t < nt; t++) {
    for (let j = 0; j < 3; j++) adj[I[t * 3 + j]].push(I[t * 3 + (j + 1) % 3], I[t * 3 + (j + 2) % 3]);
  }
  for (let left = Infinity; ; ) {
    const todo = [];
    for (let v = 0; v < nv; v++) if (row[v] < 0) todo.push(v);
    if (!todo.length) break;
    if (todo.length >= left) throw new Error(`${name}: ${todo.length} vertices lie on more than one row and their triangles do not settle which`);
    left = todo.length;
    for (const v of todo) {
      const known = adj[v].map((u) => row[u]).filter((r) => r >= 0);
      if (!known.length) continue;
      const fit = cand[v].filter((r) => known.every((q) => rowDist(q, r) <= 1));
      if (fit.length === 1) row[v] = fit[0];
    }
  }

  // Columns: each row's vertices across, ordered by offset (then height, for a step's two vertices)
  const lat = new Float64Array(nv);
  for (let v = 0; v < nv; v++) {
    const i = Math.floor(row[v] / k0);
    lat[v] = (P[v * 3] - xz[i][0]) * -tan[i][1] + (P[v * 3 + 2] - xz[i][1]) * tan[i][0];
  }
  const rows = Array.from({ length: R }, () => []);
  for (let v = 0; v < nv; v++) rows[row[v]].push(v);
  const cols = Math.max(...rows.map((r) => r.length));
  if (rows.some((r) => r.length && r.length !== cols)) {
    const h = {};
    rows.forEach((r) => (h[r.length] = (h[r.length] ?? 0) + 1));
    throw new Error(`${name}: rows of different widths (${Object.entries(h).map(([w, c]) => `${c} rows of ${w}`).join(', ')})`);
  }
  const col = new Int32Array(nv);
  const at = new Int32Array(R * cols).fill(-1); // built vertex at (row, column)
  rows.forEach((r, i) => {
    r.sort((a, b) => Math.round((lat[a] - lat[b]) * 100) || P[a * 3 + 1] - P[b * 3 + 1]);
    r.forEach((v, c) => { col[v] = c; at[i * cols + c] = v; });
  });

  // Every triangle spans two neighbouring rows, and keeps to its columns
  const lo = new Int32Array(nt);
  const strips = new Int32Array(R); // triangles between row i and the next
  for (let t = 0; t < nt; t++) {
    const vs = [I[t * 3], I[t * 3 + 1], I[t * 3 + 2]];
    const rs = vs.map((v) => row[v]);
    // the strip's first row: the one the other is one after (mod R)
    const first = rs.find((r) => rs.every((q) => q === r || q === (r + 1) % R));
    if (first === undefined) throw new Error(`${name}: triangle ${t} spans rows ${rs.join(',')}`);
    // a quad's half: two columns, side by side, on both rows
    const cs = new Set(vs.map((v) => col[v]));
    const [c0, c1] = [...cs].sort((a, b) => a - b);
    if (cs.size !== 2 || c1 - c0 !== 1) throw new Error(`${name}: triangle ${t} has columns ${vs.map((v) => col[v]).join(',')}`);
    lo[t] = first;
    strips[first]++;
  }

  // A strip's new rows curve through its column's vertices in the rows around: the row before it when a strip joins
  // them, and the row after the next likewise; at a road's end the curve runs straight on
  const vid = new Int32Array(R * K * cols).fill(-1);
  const pos = [];
  const cr = (a, b, c, d, t) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (-a + 3 * b - 3 * c + d) * t * t * t);
  const vertex = (r, m, c) => {
    const key = (r * K + m) * cols + c;
    if (vid[key] >= 0) return vid[key];
    const vb = at[r * cols + c];
    let p;
    if (m === 0) p = [P[vb * 3], P[vb * 3 + 1], P[vb * 3 + 2]];
    else {
      const r1 = (r + 1) % R, rp = (r - 1 + R) % R, r2 = (r + 2) % R;
      const vc = at[r1 * cols + c];
      const va = strips[rp] ? at[rp * cols + c] : -1;
      const vd = strips[r1] ? at[r2 * cols + c] : -1;
      p = [0, 1, 2].map((e) => {
        const b = P[vb * 3 + e], c2 = P[vc * 3 + e];
        const a = va >= 0 ? P[va * 3 + e] : 2 * b - c2;
        const d = vd >= 0 ? P[vd * 3 + e] : 2 * c2 - b;
        return cr(a, b, c2, d, m / K);
      });
    }
    vid[key] = pos.length / 3;
    pos.push(...p);
    return vid[key];
  };
  const idx = new Uint32Array(nt * K * 3);
  for (let t = 0; t < nt; t++) {
    const r0 = lo[t];
    for (let m = 0; m < K; m++) {
      for (let j = 0; j < 3; j++) {
        const v = I[t * 3 + j];
        idx[(t * K + m) * 3 + j] =
          row[v] === r0 ? vertex(r0, m, col[v]) : m + 1 < K ? vertex(r0, m + 1, col[v]) : vertex((r0 + 1) % R, 0, col[v]);
      }
    }
  }
  const P2 = new Float32Array(pos);
  // Area-weighted vertex normals, facing up
  const nrm = new Float32Array(P2.length);
  for (let t = 0; t < idx.length / 3; t++) {
    const [a, b, c] = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    const e1 = [0, 1, 2].map((e) => P2[b * 3 + e] - P2[a * 3 + e]);
    const e2 = [0, 1, 2].map((e) => P2[c * 3 + e] - P2[a * 3 + e]);
    let f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    if (f[1] < 0) f = f.map((x) => -x);
    for (const v of [a, b, c]) for (let e = 0; e < 3; e++) nrm[v * 3 + e] += f[e];
  }
  for (let v = 0; v < nrm.length / 3; v++) {
    const l = Math.hypot(nrm[v * 3], nrm[v * 3 + 1], nrm[v * 3 + 2]) || 1;
    for (let e = 0; e < 3; e++) nrm[v * 3 + e] /= l;
    if (!(l > 0)) nrm[v * 3 + 1] = 1;
  }
  const prim = outDoc.createPrimitive()
    .setAttribute('POSITION', outDoc.createAccessor().setType('VEC3').setArray(P2).setBuffer(buffer))
    .setAttribute('NORMAL', outDoc.createAccessor().setType('VEC3').setArray(nrm).setBuffer(buffer))
    .setIndices(outDoc.createAccessor().setType('SCALAR').setArray(idx).setBuffer(buffer));
  const outNode = outDoc.createNode(name).setMesh(outDoc.createMesh(name).addPrimitive(prim)).setExtras(node.getExtras());
  scene.addChild(outNode);
  const used = rows.filter((r) => r.length).length;
  const roadEnds = rows.filter((r, i) => r.length && strips[(i - 1 + R) % R] && !strips[i]).length;
  console.log(
    `${name}: ${used} rows x ${cols}, ${k0} per sample${used < R ? ` (${R - used} without road, ${roadEnds} road end${roadEnds === 1 ? '' : 's'})` : ''}` +
      ` -> ${P2.length / 3 / cols} rows; ${nt} -> ${nt * K} triangles`
  );
}
await new NodeIO().write(out, outDoc);
