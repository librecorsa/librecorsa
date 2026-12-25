/**
 * The physics of a free-roam map's whole city (a converted circuit's physics is a band along its lap; a city is driven
 * everywhere): its drawn ground as one collider for the asphalt and one for the pavements and yards, and walls round its
 * buildings, fences, lamp posts and tree trunks, and along the map's edge. Writes <id>.physics.glb, which
 * swap-track-physics.mjs puts into the model:
 *
 *   node scripts/tracks/city-physics.mjs public/tracks/<id> [scenery.glb]
 *   node scripts/tracks/swap-track-physics.mjs public/tracks/<id>/<id>.physics.glb public/tracks/<id>/<id>.glb
 *
 * It also writes into track_data.json where the map's edge closes a street (`streets.closed`), and that the pavements
 * stay a kerb's step above the road (`metadata.mesh.conformSurfaces`: false).
 *
 * The scenery is a city GLB as src/lib/render/city-scenery.ts reads (default scenery/carla.glb). The outlines are
 * worked out in city_walls.py (shapely, run through uv).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Document, NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder, MeshoptSimplifier } from "meshoptimizer";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2];
if (!dir) {
  console.error("usage: node scripts/tracks/city-physics.mjs public/tracks/<id> [scenery.glb]");
  process.exit(2);
}
const id = path.basename(path.resolve(dir));
const sceneryPath = process.argv[3] ?? path.join(dir, "scenery/carla.glb");

/** How far the simplified ground may leave the drawn one (m): under what a tyre feels */
const GROUND_ERROR_M = 0.01;
/** Drawn vertices closer than this are one (m): the model's 16-bit positions leave a shared corner a few mm apart */
const WELD_M = 0.012;
/** What stops a car, and the heights over the ground its outline is taken at (m) */
const SOLID = [
  // Awnings, balconies and signs start above 2.2 m
  { match: /^City_SM_(Apt|Skysc|House)/, kind: "building", heights: [0.4, 0.9, 1.6] },
  { match: /^City_SM_(CityWall|ParkWall|fence)/, kind: "wall", heights: [0.3, 0.6, 1] },
  { match: /^City_SM_(StreetLight0[67](?!.*Glass)|Billboard|BusStop|FoodCart|Fountain|Plant[Pp]ot|Bench_Plant|LightBox|MapTable|BikeParking)/, kind: "prop", heights: [0.2, 0.5, 1] },
  // A tree's trunk: its bark near its foot (a sapling gives way)
  { match: /^City_SM_(Maple|Oak|Pine)(Base)?\d+_[LM]_/, kind: "trunk", heights: [0.5, 0.9], material: /Bark/ },
];

await Promise.all([MeshoptDecoder.ready, MeshoptSimplifier.ready]);
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });

/** A mesh node's triangles (9 floats each) through `m`, column-major; `keep(material)` picks the primitives */
function trianglesOf(mesh, m, keep = () => true) {
  const out = [];
  const p = [0, 0, 0];
  for (const prim of mesh.listPrimitives()) {
    if (prim.getMode() !== 4 || !keep(prim.getMaterial()?.getName() ?? "")) continue;
    const pos = prim.getAttribute("POSITION");
    const idx = prim.getIndices();
    const n = idx ? idx.getCount() : pos.getCount();
    for (let i = 0; i < n; i++) {
      pos.getElement(idx ? idx.getScalar(i) : i, p);
      const [x, y, z] = p;
      out.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
    }
  }
  return out;
}

// ---- The ground
const track = await io.read(path.join(dir, `${id}.glb`));
const drawn = { road: [], ground: [] };
for (const node of track.getRoot().listNodes()) {
  const mesh = node.getMesh();
  const name = node.getName();
  if (!mesh || node.getExtras().hidden) continue;
  const kind = /^Road(_lines)?_/.test(name) ? "road" : /^Runoff_/.test(name) ? "ground" : null;
  if (kind) for (const v of trianglesOf(mesh, node.getWorldMatrix())) drawn[kind].push(v);
}

function simplified(soup) {
  // Cells as wide as the weld: a vertex's match is in its own or one beside it
  const cells = new Map();
  const xyz = [];
  const index = [];
  const vertex = (x, y, z) => {
    const cx = Math.floor(x / WELD_M);
    const cy = Math.floor(y / WELD_M);
    const cz = Math.floor(z / WELD_M);
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++) {
          const v = cells.get(`${cx + i},${cy + j},${cz + k}`);
          if (v !== undefined && Math.hypot(xyz[v * 3] - x, xyz[v * 3 + 1] - y, xyz[v * 3 + 2] - z) <= WELD_M) return v;
        }
    const v = xyz.length / 3;
    xyz.push(x, y, z);
    cells.set(`${cx},${cy},${cz}`, v);
    return v;
  };
  const seen = new Set();
  for (let i = 0; i < soup.length; i += 9) {
    const t = [0, 3, 6].map((k) => vertex(soup[i + k], soup[i + k + 1], soup[i + k + 2]));
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
    const key = [...t].sort((a, b) => a - b).join();
    if (seen.has(key)) continue;
    seen.add(key);
    index.push(...t);
  }
  const positions = Float32Array.from(xyz);
  const [indices, error] = MeshoptSimplifier.simplify(Uint32Array.from(index), positions, 3, 0, GROUND_ERROR_M, ["ErrorAbsolute"]);
  // The vertices still used, in order
  const used = new Map();
  const outPos = [];
  const outIdx = Array.from(indices, (v) => {
    let k = used.get(v);
    if (k === undefined) {
      k = used.size;
      used.set(v, k);
      outPos.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    }
    return k;
  });
  console.log(`  ${soup.length / 9} triangles, ${index.length / 3} welded -> ${outIdx.length / 3} (within ${(error * 1000).toFixed(1)} mm)`);
  return { positions: Float32Array.from(outPos), indices: Uint32Array.from(outIdx) };
}
console.log("road");
const road = simplified(drawn.road);
console.log("pavement and yards");
const ground = simplified(drawn.ground);

// ---- What stands on it: each solid model's outline near its foot, and where its placements are
const scenery = await io.read(sceneryPath);
const models = [];
const solidTriangles = [];
let first = 0;
for (const node of scenery.getRoot().listNodes()) {
  const instancing = node.getExtension("EXT_mesh_gpu_instancing");
  const mesh = node.getMesh();
  const e = node.getExtras();
  if (!instancing || !mesh || (e.level ?? 0) !== 0 || /far$/.test(String(e.citySet))) continue;
  const solid = SOLID.find((s) => s.match.test(node.getName()));
  if (!solid) continue;
  const placements = [];
  const T = instancing.getAttribute("TRANSLATION");
  const R = instancing.getAttribute("ROTATION");
  const S = instancing.getAttribute("SCALE");
  const m = node.getWorldMatrix();
  for (let i = 0; i < T.getCount(); i++) placements.push({ t: T.getElement(i, []), r: R ? R.getElement(i, []) : [0, 0, 0, 1], s: S ? S.getElement(i, []) : [1, 1, 1] });
  const own = trianglesOf(mesh, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], solid.material ? (name) => solid.material.test(name) : undefined);
  if (!own.length) throw new Error(`${node.getName()}: no triangles of ${solid.material}`);
  solidTriangles.push(Float32Array.from(own));
  models.push({ name: node.getName(), kind: solid.kind, heights: solid.heights, node: Array.from(m), first, count: own.length / 9, placements });
  first += own.length / 9;
}
console.log(`${models.length} solid models, ${models.reduce((n, m) => n + m.placements.length, 0)} placements`);

const work = mkdtempSync(path.join(tmpdir(), "city-physics-"));
const dataPath = path.join(dir, "track_data.json");
const data = JSON.parse(readFileSync(dataPath, "utf8"));
const { streets } = data;
if (!streets) throw new Error(`${dataPath} has no streets: run streets_from_xodr.py first`);
writeFileSync(path.join(work, "in.json"), JSON.stringify({ models, streets }));
writeFileSync(path.join(work, "triangles.f32"), Buffer.concat(solidTriangles.map((a) => Buffer.from(a.buffer))));
writeFileSync(path.join(work, "ground.f32"), Buffer.from(Float32Array.from([road, ground].flatMap((g) => Array.from(g.indices, (v) => Array.from(g.positions.subarray(v * 3, v * 3 + 3))).flat())).buffer));
execFileSync("uv", ["run", "--with", "shapely>=2.1", "--with", "numpy", "--with", "scipy", "python", path.join(HERE, "city_walls.py"), work], { stdio: "inherit" });
const walls = JSON.parse(readFileSync(path.join(work, "out.json"), "utf8"));
rmSync(work, { recursive: true, force: true });

// ---- The file
const doc = new Document();
const buffer = doc.createBuffer();
const scene = doc.createScene();
function add(name, extras, positions, indices) {
  const prim = doc
    .createPrimitive()
    .setAttribute("POSITION", doc.createAccessor().setType("VEC3").setArray(positions).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType("SCALAR").setArray(indices).setBuffer(buffer));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)).setExtras({ ...extras, hidden: true }));
}
// The converter's road collider names the ground beside a lap; here the drawn ground is all there is, so the node the
// game looks for is one small face far under the start, met by nothing
const s0 = data.samples[0].p;
add("Track_Collider_Road", { collider: "road" }, Float32Array.from([s0[0], s0[1] - 60, s0[2], s0[0] + 0.1, s0[1] - 60, s0[2], s0[0], s0[1] - 60, s0[2] + 0.1]), Uint32Array.from([0, 1, 2]));
const patched = road.positions.length / 3;
add(
  "Track_Surface_Road",
  { surface: "road", grip: 1 },
  Float32Array.from([...road.positions, ...walls.patches]),
  Uint32Array.from([...road.indices, ...Array.from({ length: walls.patches.length / 3 }, (_, i) => patched + i)]),
);
add("Track_Surface_Runoff", { surface: "runoff" }, ground.positions, ground.indices);
const pos = [];
const idx = [];
for (const [ax, az, bx, bz, low, high] of walls.segments) {
  const v = pos.length / 3;
  pos.push(ax, low, az, bx, low, bz, bx, high, bz, ax, high, az);
  idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
}
add("Track_Collider_Wall_City", { collider: "wall" }, Float32Array.from(pos), Uint32Array.from(idx));
const out = path.join(dir, `${id}.physics.glb`);
await io.write(out, doc);
console.log(`${out}: ${road.indices.length / 3} road and ${ground.indices.length / 3} other ground triangles, ${walls.segments.length} walls`);

// The map's own data: where its edge closes a street, and that its pavements keep their kerbs' step (a circuit's run-off
// is brought level with its asphalt). A new file, so another copy linked to this one stays as it was
streets.closed = walls.closed;
data.metadata.mesh = { ...data.metadata.mesh, conformSurfaces: false };
writeFileSync(`${dataPath}.new`, JSON.stringify(data));
renameSync(`${dataPath}.new`, dataPath);
