import * as THREE from "three";

/**
 * "Is anything in the way?" for sight lines across a circuit scan, fast. three's Raycaster tests every triangle of
 * every mesh a ray's bounding spheres let through, and a scan's merged meshes span the whole circuit: on a 1-million-
 * triangle Sketchfab track a ray cost ~100 ms on Firefox, and the TV cameras' ~120 sight lines (camera-rig.ts) stalled
 * the first 15 s of driving there.
 *
 * A plain mesh's triangles are copied to world space once and filed in a flat grid of 20 m cells (XZ). An instanced
 * mesh's triangles are kept once, in its own space, and each instance is filed by its world box: a sight line that
 * reaches the box is taken into the instance's space and tested there, as three's InstancedMesh.raycast does. Copying
 * every instance to world space instead cost 36 bytes per triangle per instance: RISE Motordrome's 14,000 trees came
 * to 16 M triangles and a 750 MB array, enough on its own to get the tab killed on a phone.
 *
 * A sight line only tests what lies in the cells it crosses, and stops at the first hit. Faces are culled as three's
 * raycast culls them (front faces of FrontSide materials, back faces of BackSide ones, both for DoubleSide), and only
 * objects on a default Raycaster's layers count (not the sun's shadow-only proxies), so the answers match
 * `Raycaster.intersectObjects(meshes, false)` (scripts/verify/verify-tv-occlusion.ts). The build is a generator: it yields
 * every few thousand triangles so it can be spread over idle time.
 *
 * The copy is 37 bytes a triangle, 61 with holes in its texture: 200 MB on Las Vegas, beside the circuit itself.
 * `inPlace` leaves the triangles in their meshes and reads the few a sight line meets from there, in world space
 * rounded as the copy would be, for the same answers: slower per ray, for a caller with few of them (the TV cameras; the
 * probe grid's bake has millions).
 */

const CELL_M = 20;
/** Triangles (or instances) processed between yields while building */
const BUILD_SLICE = 4000;
/** Slack on an instance's world box, so rounding never drops a triangle that lies on its face */
const BOX_PAD_M = 1e-3;
/** The layers a default THREE.Raycaster tests: objects on none of them are skipped, as it skips them */
const RAYCAST_LAYERS = new THREE.Layers();

const SIDE_FRONT = 0;
const SIDE_BACK = 1;
const SIDE_DOUBLE = 2;

/** A texture that cuts holes in what it covers (cutout-masks.ts): a sight line goes through them */
export interface Cutout {
  /** How far it covers what is behind it (0..255) over 0..1 of u and v, `size` texels a side, v = 0 first */
  readonly alpha: Uint8Array;
  readonly size: number;
  /** Below this it is a hole */
  readonly cutoff: number;
  /** The mesh's set of texture coordinates it goes by */
  readonly channel: number;
  readonly wrapS: THREE.Wrapping;
  readonly wrapT: THREE.Wrapping;
}

/**
 * What of the things with holes blocks a sight line: all but their holes, nothing ("solid": only what has none does), or
 * whatever covers the least bit ("wire": a mesh thinner than its texture is kept fine)
 */
export type Holed = "holes" | "solid" | "wire";
const WIRE_ALPHA = 25;

interface Source {
  pos: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  index: THREE.BufferAttribute | null;
  /** First and past-the-end vertex-index positions (in index units, or vertices when unindexed) */
  start: number;
  end: number;
  side: number;
  /** The mesh's world matrix */
  matrix: THREE.Matrix4;
  /** Each instance's world matrix (the mesh's times the instance's); null for a plain mesh */
  instances: THREE.Matrix4[] | null;
  cut: Cutout | null;
  uv: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | null;
}

function texelOf(u: number, wrap: THREE.Wrapping, size: number): number {
  const f = wrap === THREE.ClampToEdgeWrapping ? u : wrap === THREE.MirroredRepeatWrapping ? 1 - Math.abs((((u % 2) + 2) % 2) - 1) : u - Math.floor(u);
  return Math.min(size - 1, Math.max(0, Math.floor(f * size)));
}

function sideOf(m: THREE.Material): number {
  return m.side === THREE.BackSide ? SIDE_BACK : m.side === THREE.DoubleSide ? SIDE_DOUBLE : SIDE_FRONT;
}

/** The triangle ranges (with their material's side) and world matrices three's raycast would test for these meshes */
function sourcesOf(meshes: readonly THREE.Object3D[], accept?: (m: THREE.Material) => boolean, cutoutOf?: (m: THREE.Material) => Cutout | null): Source[] {
  const out: Source[] = [];
  const holes = (m: THREE.Material, geom: THREE.BufferGeometry): Pick<Source, "cut" | "uv"> => {
    const cut = cutoutOf?.(m) ?? null;
    const uv = cut ? (geom.getAttribute(cut.channel > 0 ? `uv${cut.channel}` : "uv") as Source["uv"] | undefined) : undefined;
    return uv ? { cut, uv } : { cut: null, uv: null };
  };
  for (const obj of meshes) {
    const mesh = obj as THREE.Mesh;
    const geom = mesh.geometry as THREE.BufferGeometry | undefined;
    const pos = geom?.attributes.position;
    if (!mesh.isMesh || !geom || !pos || !mesh.material || !mesh.layers.test(RAYCAST_LAYERS)) continue;
    mesh.updateWorldMatrix(true, false);
    let instances: THREE.Matrix4[] | null = null;
    const inst = mesh as THREE.InstancedMesh;
    if (inst.isInstancedMesh) {
      instances = [];
      const m = new THREE.Matrix4();
      for (let i = 0; i < inst.count; i++) {
        inst.getMatrixAt(i, m);
        instances.push(new THREE.Matrix4().multiplyMatrices(mesh.matrixWorld, m));
      }
    }
    const index = geom.index;
    const total = index ? index.count : pos.count;
    const drawStart = Math.max(0, geom.drawRange.start);
    const drawEnd = Math.min(total, geom.drawRange.start + geom.drawRange.count);
    const mats = mesh.material;
    const matrix = mesh.matrixWorld;
    if (Array.isArray(mats)) {
      for (const g of geom.groups) {
        const mat = mats[g.materialIndex ?? 0];
        if (!mat || (accept && !accept(mat))) continue;
        const start = Math.max(g.start, drawStart);
        const end = Math.min(g.start + g.count, drawEnd);
        if (end > start) out.push({ pos, index, start, end, side: sideOf(mat), matrix, instances, ...holes(mat, geom) });
      }
    } else if (drawEnd > drawStart && (!accept || accept(mats))) {
      out.push({ pos, index, start: drawStart, end: drawEnd, side: sideOf(mats), matrix, instances, ...holes(mats, geom) });
    }
  }
  return out;
}

/** A plain mesh's triangles left where they are (`inPlace`): items `first` to `end` - 1 */
interface Place {
  first: number;
  end: number;
  source: Source;
  /** Which texture with holes it wears (-1: none) */
  cut: number;
  /**
   * Its positions and corner numbers, read straight from their arrays: through three's getters, on a compressed
   * circuit's 16-bit positions, Safari hadn't got through Las Vegas's sight lines after two minutes
   */
  data: ArrayLike<number>;
  stride: number;
  offset: number;
  /** What a normalized position is divided by (0: read as it is) */
  scale: number;
  index: ArrayLike<number> | null;
  matrix: readonly number[];
}

function placeAt(source: Source, first: number, end: number, cut: number): Place {
  const { pos, index, matrix } = source;
  const inter = (pos as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (pos as THREE.InterleavedBufferAttribute) : null;
  const data = inter ? inter.data.array : (pos as THREE.BufferAttribute).array;
  return {
    first, end, source, cut, data,
    stride: inter ? inter.data.stride : pos.itemSize,
    offset: inter ? inter.offset : 0,
    scale: pos.normalized && !(data instanceof Float32Array) ? THREE.MathUtils.normalize(1, data as Parameters<typeof THREE.MathUtils.normalize>[1]) : 0,
    index: index ? index.array : null,
    matrix: matrix.toArray(),
  };
}

/** Takes vertex `vi` of a mesh read in place into `out`: in world space, as the copy's 32-bit floats would have it */
function vertexAt(place: Place, vi: number, out: THREE.Vector3): void {
  const { data, scale, matrix: e } = place;
  const at = vi * place.stride + place.offset;
  let x = data[at];
  let y = data[at + 1];
  let z = data[at + 2];
  if (scale > 0) {
    x = Math.max(x / scale, -1);
    y = Math.max(y / scale, -1);
    z = Math.max(z / scale, -1);
  }
  const w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15]);
  out.x = Math.fround((e[0] * x + e[4] * y + e[8] * z + e[12]) * w);
  out.y = Math.fround((e[1] * x + e[5] * y + e[9] * z + e[13]) * w);
  out.z = Math.fround((e[2] * x + e[6] * y + e[10] * z + e[14]) * w);
}

/** Slack on an in-place mesh's world box, for its corners' rounding (m) */
const PLACE_PAD_M = 0.01;

const triCount = (s: Source) => Math.floor((s.end - s.start) / 3);

/**
 * What nearestHit met: the triangle's world normal (by its winding), whether the ray met its back face, and whether
 * that face is one the renderer culls (the back of a front-sided material, the front of a back-sided one): `blocked`
 * lets a sight line through such a face, as three's raycast does
 */
export interface NearestHit {
  normal: THREE.Vector3;
  back: boolean;
  culled?: boolean;
}

/** How far over a camera the ground is looked for (m): one under it is inside an embankment */
const BURIED_REACH_M = 60;
const UP_DIR: Readonly<THREE.Vector3> = new THREE.Vector3(0, 1, 0);
const above: NearestHit = { normal: new THREE.Vector3(), back: false, culled: false };

/**
 * Whether a place is under the ground: straight up, the first thing met is the underside of a one-sided face that looks
 * up (a bank's or a hill's surface, which the renderer culls from below, so sight lines pass it too). Not a bridge's deck
 * or a roof, which face down at a camera under them, nor a two-sided sheet (leaf cards, an awning)
 */
export function underGround(occluder: SegmentOccluder, p: THREE.Vector3): boolean {
  return occluder.nearestHit(p, UP_DIR, BURIED_REACH_M, above) < BURIED_REACH_M && above.back && above.culled === true && above.normal.y > 0.7;
}

export class SegmentOccluder {
  /** The plain meshes, when their triangles aren't copied; then `tris`, `sides`, `uvs` and `cutOf` stay empty */
  private places: Place[] | null = null;
  private place: Place | null = null;
  private readonly placeUvs = new Float32Array(6);
  /** World-space triangles of the plain meshes (9 floats each) and their faces' side */
  private tris = new Float32Array(0);
  private sides = new Uint8Array(0);
  /** Instanced geometry, once per shape in its own space: triangles, and each shape's first triangle, count, side */
  private shapeTris = new Float32Array(0);
  private shapeStart = new Uint32Array(0);
  private shapeCount = new Uint32Array(0);
  private shapeSide = new Uint8Array(0);
  /** The textures with holes, and the texture coordinates of what wears one: of the plain triangles from `solidCount`
   *  on (6 floats each, and which texture), and of the shapes (which texture, or -1, and where its first triangle's are) */
  private cuts: Cutout[] = [];
  private solidCount = 0;
  private uvs = new Float32Array(0);
  private cutOf = new Uint16Array(0);
  private shapeUvs = new Float32Array(0);
  private shapeCut = new Int16Array(0);
  private shapeUvStart = new Uint32Array(0);
  /** Per instance: its shape, world matrix (16, column-major) and world box (min xyz, max xyz) */
  private instShape = new Uint32Array(0);
  private instMatrix = new Float64Array(0);
  private instBox = new Float32Array(0);
  /** Items filed in the grid: triangles 0..triCount-1, then instances */
  private triCount = 0;
  private stamp = new Uint32Array(0);
  private query = 0;
  private cellStart = new Uint32Array(0);
  private cellItems = new Uint32Array(0);
  private minX = 0;
  private minZ = 0;
  private nx = 0;
  private nz = 0;
  private readonly ray = new THREE.Ray();
  private readonly localRay = new THREE.Ray();
  private readonly box = new THREE.Box3();
  private readonly matrix = new THREE.Matrix4();
  private readonly inverse = new THREE.Matrix4();
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();
  private readonly hit = new THREE.Vector3();

  /** Whether the last sight line went through a hole in something, blocked further on or not */
  throughHole = false;
  private holed: Holed = "holes";

  constructor(private readonly inPlace = false) {}

  /** Memory the index holds, in bytes (the meshes' own, read in place, not counted) */
  get byteLength(): number {
    return [
      this.tris, this.sides, this.shapeTris, this.shapeStart, this.shapeCount, this.shapeSide,
      this.instShape, this.instMatrix, this.instBox, this.stamp, this.cellStart, this.cellItems,
      this.uvs, this.cutOf, this.shapeUvs, this.shapeCut, this.shapeUvStart,
    ].reduce((sum, a) => sum + a.byteLength, 0);
  }

  /**
   * Builds the index of these meshes (as collected for a Raycaster: visible meshes only). `accept` leaves out the
   * triangles of materials it turns down (the probe grid's bake skips see-through ones: fences, foliage, glass).
   * `cutoutOf` gives the holes in a material's texture, which `blocked` lets a sight line through
   */
  *build(meshes: readonly THREE.Object3D[], accept?: (m: THREE.Material) => boolean, cutoutOf?: (m: THREE.Material) => Cutout | null): Generator<void, void, void> {
    const sources = sourcesOf(meshes, accept, cutoutOf);
    const cuts = [...new Set(sources.flatMap((s) => s.cut ?? []))];
    // What has holes comes last: only that keeps its texture coordinates
    const plain = [false, true].flatMap((holed) => sources.filter((s) => !s.instances && (s.cut !== null) === holed));
    const instanced = sources.filter((s) => s.instances && s.instances.length > 0);

    // Each instanced triangle range once (the tiles of a forest share a handful of tree meshes)
    const shapes: Source[] = [];
    const shapeOf = instanced.map((s) => {
      let k = shapes.findIndex((o) => o.pos === s.pos && o.index === s.index && o.start === s.start && o.end === s.end && o.side === s.side && o.cut === s.cut);
      if (k < 0) k = shapes.push(s) - 1;
      return k;
    });
    let count = 0;
    for (const s of plain) count += triCount(s);
    const solidCount = plain.reduce((n, s) => (s.cut ? n : n + triCount(s)), 0);
    let shapeTriTotal = 0;
    for (const s of shapes) shapeTriTotal += triCount(s);
    let instances = 0;
    for (const s of instanced) instances += s.instances!.length;

    const copied = this.inPlace ? 0 : count;
    const copiedHoled = this.inPlace ? 0 : count - solidCount;
    const tris = new Float32Array(copied * 9);
    const sides = new Uint8Array(copied);
    const shapeTris = new Float32Array(shapeTriTotal * 9);
    const shapeStart = new Uint32Array(shapes.length);
    const shapeCount = new Uint32Array(shapes.length);
    const shapeSide = new Uint8Array(shapes.length);
    const uvs = new Float32Array(copiedHoled * 6);
    const cutOf = new Uint16Array(copiedHoled);
    const shapeUvs = new Float32Array(shapes.reduce((n, s) => (s.cut ? n + triCount(s) : n), 0) * 6);
    const shapeCut = new Int16Array(shapes.length).fill(-1);
    const shapeUvStart = new Uint32Array(shapes.length);
    const instShape = new Uint32Array(instances);
    const instMatrix = new Float64Array(instances * 16);
    const instBox = new Float32Array(instances * 6);
    const v = new THREE.Vector3();
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    let sinceYield = 0;
    /** Copies a range's triangles into `out` from triangle `t` on: to world space through `m`, or as they are */
    function* copy(s: Source, out: Float32Array, t: number, m: THREE.Matrix4 | null): Generator<void, number, void> {
      for (let i = s.start; i + 2 < s.end; i += 3) {
        for (let k = 0; k < 3; k++) {
          const vi = s.index ? s.index.getX(i + k) : i + k;
          v.fromBufferAttribute(s.pos, vi);
          if (m) {
            v.applyMatrix4(m);
            if (v.x < minX) minX = v.x;
            if (v.x > maxX) maxX = v.x;
            if (v.z < minZ) minZ = v.z;
            if (v.z > maxZ) maxZ = v.z;
          }
          const o = t * 9 + k * 3;
          out[o] = v.x;
          out[o + 1] = v.y;
          out[o + 2] = v.z;
        }
        t++;
        if (++sinceYield >= BUILD_SLICE) {
          sinceYield = 0;
          yield;
        }
      }
      return t;
    }

    /** Copies the texture coordinates of a range that has holes, likewise */
    function* copyUvs(s: Source, out: Float32Array, t: number): Generator<void, number, void> {
      const uv = s.uv!;
      for (let i = s.start; i + 2 < s.end; i += 3) {
        for (let k = 0; k < 3; k++) {
          const vi = s.index ? s.index.getX(i + k) : i + k;
          out[t * 6 + k * 2] = uv.getX(vi);
          out[t * 6 + k * 2 + 1] = uv.getY(vi);
        }
        t++;
        if (++sinceYield >= BUILD_SLICE) {
          sinceYield = 0;
          yield;
        }
      }
      return t;
    }

    // World-space copy of every plain triangle; or where each mesh's are, and its box
    const places: Place[] = [];
    const placeBox = new THREE.Box3();
    let t = 0;
    for (const s of plain) {
      const first = t;
      if (this.inPlace) {
        t += triCount(s);
        if (t === first) continue;
        places.push(placeAt(s, first, t, s.cut ? cuts.indexOf(s.cut) : -1));
        placeBox.setFromBufferAttribute(s.pos as THREE.BufferAttribute).applyMatrix4(s.matrix).expandByScalar(PLACE_PAD_M);
        minX = Math.min(minX, placeBox.min.x);
        maxX = Math.max(maxX, placeBox.max.x);
        minZ = Math.min(minZ, placeBox.min.z);
        maxZ = Math.max(maxZ, placeBox.max.z);
        yield;
        continue;
      }
      t = yield* copy(s, tris, t, s.matrix);
      sides.fill(s.side, first, t);
      if (!s.cut) continue;
      cutOf.fill(cuts.indexOf(s.cut), first - solidCount, t - solidCount);
      yield* copyUvs(s, uvs, first - solidCount);
    }

    // Each shape once in its own space, with its box there
    const shapeBoxes: THREE.Box3[] = [];
    t = 0;
    let uvAt = 0;
    for (let k = 0; k < shapes.length; k++) {
      shapeStart[k] = t;
      shapeSide[k] = shapes[k].side;
      const first = t;
      t = yield* copy(shapes[k], shapeTris, t, null);
      shapeCount[k] = t - first;
      const { cut } = shapes[k];
      if (cut) {
        shapeCut[k] = cuts.indexOf(cut);
        shapeUvStart[k] = uvAt;
        uvAt = yield* copyUvs(shapes[k], shapeUvs, uvAt);
      }
      const box = new THREE.Box3();
      for (let i = first * 9; i < t * 9; i += 3) box.expandByPoint(v.set(shapeTris[i], shapeTris[i + 1], shapeTris[i + 2]));
      shapeBoxes.push(box);
    }

    // Every instance: its world matrix and its shape's box in world space
    const box = new THREE.Box3();
    let j = 0;
    for (let n = 0; n < instanced.length; n++) {
      const k = shapeOf[n];
      for (const m of instanced[n].instances!) {
        instShape[j] = k;
        m.toArray(instMatrix, j * 16);
        box.copy(shapeBoxes[k]).applyMatrix4(m).expandByScalar(BOX_PAD_M);
        box.min.toArray(instBox, j * 6);
        box.max.toArray(instBox, j * 6 + 3);
        if (box.min.x < minX) minX = box.min.x;
        if (box.max.x > maxX) maxX = box.max.x;
        if (box.min.z < minZ) minZ = box.min.z;
        if (box.max.z > maxZ) maxZ = box.max.z;
        j++;
        if (++sinceYield >= BUILD_SLICE) {
          sinceYield = 0;
          yield;
        }
      }
    }

    const items = count + instances;
    if (items === 0) return;
    const nx = Math.max(1, Math.ceil((maxX - minX) / CELL_M) + 1);
    const nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL_M) + 1);
    // Cell ranges of each item's bounding box (XZ): counted, then filed (compressed rows)
    const cellStart = new Uint32Array(nx * nz + 1);
    this.places = this.inPlace ? places : null;
    this.place = places[0] ?? null;
    const span = (item: number, visit: (cell: number) => void) => {
      let x0: number, x1: number, z0: number, z1: number;
      if (item < count && this.inPlace) {
        const { a, b, c } = this;
        this.corners(item);
        x0 = Math.min(a.x, b.x, c.x);
        x1 = Math.max(a.x, b.x, c.x);
        z0 = Math.min(a.z, b.z, c.z);
        z1 = Math.max(a.z, b.z, c.z);
      } else if (item < count) {
        const o = item * 9;
        x0 = Math.min(tris[o], tris[o + 3], tris[o + 6]);
        x1 = Math.max(tris[o], tris[o + 3], tris[o + 6]);
        z0 = Math.min(tris[o + 2], tris[o + 5], tris[o + 8]);
        z1 = Math.max(tris[o + 2], tris[o + 5], tris[o + 8]);
      } else {
        const o = (item - count) * 6;
        x0 = instBox[o];
        z0 = instBox[o + 2];
        x1 = instBox[o + 3];
        z1 = instBox[o + 5];
      }
      const cx0 = Math.floor((x0 - minX) / CELL_M), cx1 = Math.floor((x1 - minX) / CELL_M);
      const cz0 = Math.floor((z0 - minZ) / CELL_M), cz1 = Math.floor((z1 - minZ) / CELL_M);
      for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) visit(cz * nx + cx);
    };
    for (let i = 0; i < items; i++) {
      span(i, (cell) => cellStart[cell + 1]++);
      if (++sinceYield >= BUILD_SLICE) {
        sinceYield = 0;
        yield;
      }
    }
    for (let c = 0; c < nx * nz; c++) cellStart[c + 1] += cellStart[c];
    const fill = cellStart.slice(0, nx * nz);
    const cellItems = new Uint32Array(cellStart[nx * nz]);
    for (let i = 0; i < items; i++) {
      span(i, (cell) => {
        cellItems[fill[cell]++] = i;
      });
      if (++sinceYield >= BUILD_SLICE) {
        sinceYield = 0;
        yield;
      }
    }
    Object.assign(this, {
      tris, sides, shapeTris, shapeStart, shapeCount, shapeSide, instShape, instMatrix, instBox,
      cuts, solidCount, uvs, cutOf, shapeUvs, shapeCut, shapeUvStart,
      triCount: count, stamp: new Uint32Array(items), cellStart, cellItems, minX, minZ, nx, nz,
    });
  }

  /** Takes plain triangle `i`'s corners in world space into a, b and c, and gives its faces' side */
  private corners(i: number): number {
    const { a, b, c } = this;
    if (this.places === null) {
      const { tris } = this;
      const o = i * 9;
      a.set(tris[o], tris[o + 1], tris[o + 2]);
      b.set(tris[o + 3], tris[o + 4], tris[o + 5]);
      c.set(tris[o + 6], tris[o + 7], tris[o + 8]);
      return this.sides[i];
    }
    const place = this.placeOf(i);
    const { index, source } = place;
    const from = source.start + (i - place.first) * 3;
    vertexAt(place, index ? index[from] : from, a);
    vertexAt(place, index ? index[from + 1] : from + 1, b);
    vertexAt(place, index ? index[from + 2] : from + 2, c);
    return source.side;
  }

  /** The mesh plain triangle `i` is in: the last one asked for, as a rule (a cell's are filed in order) */
  private placeOf(i: number): Place {
    const last = this.place!;
    if (i >= last.first && i < last.end) return last;
    const places = this.places!;
    let lo = 0;
    let hi = places.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (places[mid].first <= i) lo = mid;
      else hi = mid - 1;
    }
    return (this.place = places[lo]);
  }

  /** Whether plain triangle `i`, with holes in its texture, has one at `hit` (its corners in a, b and c) */
  private plainHole(i: number): boolean {
    if (this.places === null) {
      const h = i - this.solidCount;
      return this.isHole(this.cuts[this.cutOf[h]], this.uvs, h * 6);
    }
    const place = this.placeOf(i);
    const { index, start, uv } = place.source;
    for (let k = 0; k < 3; k++) {
      const at = start + (i - place.first) * 3 + k;
      const vi = index ? index.getX(at) : at;
      this.placeUvs[k * 2] = uv!.getX(vi);
      this.placeUvs[k * 2 + 1] = uv!.getY(vi);
    }
    return this.isHole(this.cuts[place.cut], this.placeUvs, 0);
  }

  /**
   * Whether a triangle lies on the ray from `origin` along unit `dir` within `far` metres (three's face culling); not
   * where its texture has a hole
   */
  blocked(origin: THREE.Vector3, dir: THREE.Vector3, far: number, holed: Holed = "holes"): boolean {
    this.throughHole = false;
    this.holed = holed;
    if (this.nx === 0 || far <= 0) return false;
    const q = ++this.query;
    if (q === 0xffffffff) {
      this.stamp.fill(0);
      this.query = 1;
    }
    this.ray.set(origin, dir);
    const { nx, nz, minX, minZ } = this;
    // Walk the cells the segment crosses in XZ (Amanatides & Woo)
    const x0 = (origin.x - minX) / CELL_M, z0 = (origin.z - minZ) / CELL_M;
    const x1 = x0 + (dir.x * far) / CELL_M, z1 = z0 + (dir.z * far) / CELL_M;
    let cx = Math.floor(x0), cz = Math.floor(z0);
    const ex = Math.floor(x1), ez = Math.floor(z1);
    const sx = Math.sign(x1 - x0), sz = Math.sign(z1 - z0);
    const dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0);
    const tdx = dx > 0 ? 1 / dx : Infinity, tdz = dz > 0 ? 1 / dz : Infinity;
    let tmx = dx > 0 ? (sx > 0 ? cx + 1 - x0 : x0 - cx) * tdx : Infinity;
    let tmz = dz > 0 ? (sz > 0 ? cz + 1 - z0 : z0 - cz) * tdz : Infinity;
    for (let guard = 0; guard < 100000; guard++) {
      if (cx >= 0 && cz >= 0 && cx < nx && cz < nz && this.cellHits(cz * nx + cx, q, far)) return true;
      if (cx === ex && cz === ez) return false;
      if (tmx < tmz) {
        if (tmx > 1) return false;
        cx += sx;
        tmx += tdx;
      } else {
        if (tmz > 1) return false;
        cz += sz;
        tmz += tdz;
      }
    }
    return false;
  }

  private cellHits(cell: number, q: number, far: number): boolean {
    const { stamp, cellItems, triCount } = this;
    for (let k = this.cellStart[cell], e = this.cellStart[cell + 1]; k < e; k++) {
      const i = cellItems[k];
      if (stamp[i] === q) continue;
      stamp[i] = q;
      if (i >= triCount) {
        if (this.instanceHits(i - triCount, far)) return true;
        continue;
      }
      const h = i - this.solidCount;
      if (h >= 0 && this.holed === "solid") continue;
      const side = this.corners(i);
      if (!this.triangleHit(this.ray, side) || this.hit.distanceTo(this.ray.origin) > far) continue;
      if (h < 0 || !this.plainHole(i)) return true;
    }
    return false;
  }

  /** An instance, tested in its own space as three's Mesh.raycast tests it, with the hit measured in world space */
  private instanceHits(j: number, far: number): boolean {
    const { instBox, shapeTris } = this;
    const s = this.instShape[j];
    const cut = this.shapeCut[s] < 0 ? null : this.cuts[this.shapeCut[s]];
    if (cut && this.holed === "solid") return false;
    const o = j * 6;
    this.box.min.set(instBox[o], instBox[o + 1], instBox[o + 2]);
    this.box.max.set(instBox[o + 3], instBox[o + 4], instBox[o + 5]);
    // A hit inside the box is at least as far as where the ray enters it (from inside, intersectBox gives the exit)
    if (!this.box.containsPoint(this.ray.origin)) {
      const entry = this.ray.intersectBox(this.box, this.hit);
      if (!entry || entry.distanceTo(this.ray.origin) > far) return false;
    }
    this.matrix.fromArray(this.instMatrix, j * 16);
    this.localRay.copy(this.ray).applyMatrix4(this.inverse.copy(this.matrix).invert());
    const side = this.shapeSide[s];
    for (let t = this.shapeStart[s], e = t + this.shapeCount[s]; t < e; t++) {
      const p = t * 9;
      this.a.set(shapeTris[p], shapeTris[p + 1], shapeTris[p + 2]);
      this.b.set(shapeTris[p + 3], shapeTris[p + 4], shapeTris[p + 5]);
      this.c.set(shapeTris[p + 6], shapeTris[p + 7], shapeTris[p + 8]);
      if (!this.triangleHit(this.localRay, side)) continue;
      const local = this.localHit.copy(this.hit);
      if (this.hit.applyMatrix4(this.matrix).distanceTo(this.ray.origin) > far) continue;
      if (!cut) return true;
      this.hit.copy(local);
      if (!this.isHole(cut, this.shapeUvs, (this.shapeUvStart[s] + t - this.shapeStart[s]) * 6)) return true;
    }
    return false;
  }

  private readonly localHit = new THREE.Vector3();
  private readonly weights = new THREE.Vector3();

  /** Whether triangle a-b-c has a hole at `hit` (all in one space); its texture coordinates start at `o` */
  private isHole(cut: Cutout, uvs: Float32Array, o: number): boolean {
    const w = THREE.Triangle.getBarycoord(this.hit, this.a, this.b, this.c, this.weights);
    if (!w) return false;
    const x = texelOf(uvs[o] * w.x + uvs[o + 2] * w.y + uvs[o + 4] * w.z, cut.wrapS, cut.size);
    const y = texelOf(uvs[o + 1] * w.x + uvs[o + 3] * w.y + uvs[o + 5] * w.z, cut.wrapT, cut.size);
    if (cut.alpha[y * cut.size + x] >= (this.holed === "wire" ? Math.min(WIRE_ALPHA, cut.cutoff) : cut.cutoff)) return false;
    this.throughHole = true;
    return true;
  }

  /**
   * The nearest triangle on the ray from `origin` along unit `dir` within `far` metres, either face (no culling: the
   * probe grid's bake asks what a point sees, and a roof modelled one-sided still covers it). Returns the distance, or
   * Infinity; `out` gets the hit triangle's world normal (its winding's: facing away from the ray when `out.back`).
   */
  nearestHit(origin: THREE.Vector3, dir: THREE.Vector3, far: number, out?: NearestHit): number {
    if (this.nx === 0 || far <= 0) return Infinity;
    const q = ++this.query;
    if (q === 0xffffffff) {
      this.stamp.fill(0);
      this.query = 1;
    }
    this.ray.set(origin, dir);
    this.best = Infinity;
    this.bestOut = out ?? null;
    const { nx, nz, minX, minZ } = this;
    const x0 = (origin.x - minX) / CELL_M, z0 = (origin.z - minZ) / CELL_M;
    const x1 = x0 + (dir.x * far) / CELL_M, z1 = z0 + (dir.z * far) / CELL_M;
    let cx = Math.floor(x0), cz = Math.floor(z0);
    const ex = Math.floor(x1), ez = Math.floor(z1);
    const sx = Math.sign(x1 - x0), sz = Math.sign(z1 - z0);
    const dx = Math.abs(x1 - x0), dz = Math.abs(z1 - z0);
    const tdx = dx > 0 ? 1 / dx : Infinity, tdz = dz > 0 ? 1 / dz : Infinity;
    let tmx = dx > 0 ? (sx > 0 ? cx + 1 - x0 : x0 - cx) * tdx : Infinity;
    let tmz = dz > 0 ? (sz > 0 ? cz + 1 - z0 : z0 - cz) * tdz : Infinity;
    for (let guard = 0; guard < 100000; guard++) {
      if (cx >= 0 && cz >= 0 && cx < nx && cz < nz) this.cellNearest(cz * nx + cx, q, far);
      // A hit before the ray leaves this cell can't be beaten by a later cell's triangles
      const leave = Math.min(tmx, tmz, 1) * far;
      if (this.best <= leave || (cx === ex && cz === ez)) break;
      if (tmx < tmz) {
        if (tmx > 1) break;
        cx += sx;
        tmx += tdx;
      } else {
        if (tmz > 1) break;
        cz += sz;
        tmz += tdz;
      }
    }
    return this.best <= far ? this.best : Infinity;
  }

  private best = Infinity;
  private bestOut: NearestHit | null = null;
  private readonly edge1 = new THREE.Vector3();
  private readonly edge2 = new THREE.Vector3();
  private readonly faceNormal = new THREE.Vector3();

  private cellNearest(cell: number, q: number, far: number): void {
    const { stamp, cellItems, triCount } = this;
    for (let k = this.cellStart[cell], e = this.cellStart[cell + 1]; k < e; k++) {
      const i = cellItems[k];
      if (stamp[i] === q) continue;
      stamp[i] = q;
      if (i >= triCount) {
        this.instanceNearest(i - triCount, far);
        continue;
      }
      const h = i - this.solidCount;
      if (h >= 0 && this.holed === "solid") continue;
      const side = this.corners(i);
      if (this.ray.intersectTriangle(this.a, this.b, this.c, false, this.hit) === null) continue;
      const d = this.hit.distanceTo(this.ray.origin);
      if (d < this.best && d <= far) this.takeHit(d, this.ray.direction, null, side);
    }
  }

  private instanceNearest(j: number, far: number): void {
    const { instBox, shapeTris } = this;
    const o = j * 6;
    this.box.min.set(instBox[o], instBox[o + 1], instBox[o + 2]);
    this.box.max.set(instBox[o + 3], instBox[o + 4], instBox[o + 5]);
    if (!this.box.containsPoint(this.ray.origin)) {
      const entry = this.ray.intersectBox(this.box, this.hit);
      if (!entry || entry.distanceTo(this.ray.origin) > Math.min(far, this.best)) return;
    }
    this.matrix.fromArray(this.instMatrix, j * 16);
    this.localRay.copy(this.ray).applyMatrix4(this.inverse.copy(this.matrix).invert());
    const s = this.instShape[j];
    for (let t = this.shapeStart[s], e = t + this.shapeCount[s]; t < e; t++) {
      const p = t * 9;
      this.a.set(shapeTris[p], shapeTris[p + 1], shapeTris[p + 2]);
      this.b.set(shapeTris[p + 3], shapeTris[p + 4], shapeTris[p + 5]);
      this.c.set(shapeTris[p + 6], shapeTris[p + 7], shapeTris[p + 8]);
      if (this.localRay.intersectTriangle(this.a, this.b, this.c, false, this.hit) === null) continue;
      const d = this.hit.applyMatrix4(this.matrix).distanceTo(this.ray.origin);
      if (d < this.best && d <= far) this.takeHit(d, this.localRay.direction, this.matrix, this.shapeSide[s]);
    }
  }

  /** Keeps a hit on triangle a-b-c (in the space `dir` is in; `toWorld` takes an instance's normal to world) */
  private takeHit(d: number, dir: THREE.Vector3, toWorld: THREE.Matrix4 | null, side: number): void {
    this.best = d;
    const out = this.bestOut;
    if (!out) return;
    const n = this.faceNormal.crossVectors(this.edge1.subVectors(this.b, this.a), this.edge2.subVectors(this.c, this.a));
    out.back = n.dot(dir) > 0;
    out.culled = side === SIDE_DOUBLE ? false : out.back === (side === SIDE_FRONT);
    if (toWorld) n.transformDirection(toWorld);
    else n.normalize();
    out.normal.copy(n);
  }

  /** The ray against triangle a-b-c with three's culling for this side; the point lands in `hit` */
  private triangleHit(ray: THREE.Ray, side: number): boolean {
    const p =
      side === SIDE_BACK
        ? ray.intersectTriangle(this.c, this.b, this.a, true, this.hit)
        : ray.intersectTriangle(this.a, this.b, this.c, side === SIDE_FRONT, this.hit);
    return p !== null;
  }
}
