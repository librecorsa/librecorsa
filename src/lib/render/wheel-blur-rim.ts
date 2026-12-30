import * as THREE from "three";

/*
 * A spinning rim made from the car's own (wheel-blur.ts): what the rim looks like averaged round its axle. The rim's
 * triangles are drawn once, in software, as seen from outside the car (the outermost surface wins); then for each
 * radius it takes the share of the circle that is covered (the ring's opacity), the mean colour there, the mean depth
 * and the mean way the surface faces (so a dished cover keeps its shine). That gives a surface of revolution with colour
 * and opacity per vertex: a bright lip stays a bright ring, spokes become a soft band with the brake disc showing
 * through, a hub or a wheel cover stays solid. Behind the face come the rim's barrel and the edge at its inner end: a
 * tyre has no inside, so without them one would see through an open rim from outside, and through any rim from the car.
 * No textures, so the AI field's pool instances it.
 */

/** Rings from the axle to the rim's edge, and segments round the circle */
const RINGS = 32;
const SEGMENTS = 32;
/** The software picture's side (px) across the rim's diameter */
const GRID = 128;
/** A texture is read back no larger than this (px) */
const TEXEL_SIDE = 256;
/** A ring covered less than this is left out of the mesh */
const BARE = 0.03;
/** Thin dark spokes all but vanish at their bare share: the opacity is 1 - (1 - share) ^ LIFT */
const LIFT = 1.5;
/** A rim with a ring covered less than this is open: it gets a barrel */
const OPEN = 0.95;
/** Faces of the rim's barrel: farther out than this share of the rim, facing the axle or away from it */
const BARREL_FROM = 0.65;
const BARREL_FACING = 0.85;
/** The barrel of a rim with nothing at a barrel's radius is no deeper than this (m) */
const BARREL_DEPTH_M = 0.3;
/** What reaches within this of the rim's edge (m) says where the tyre sits on it */
const BEAD_M = 0.004;
/** A closed rim shallower than this (m) has no barrel to stand in for, and no rim that shallow an inner edge */
const BARREL_LEAST_M = 0.05;
/** Where a closed rim that shows no barrel of its own gets one (share of the rim) */
const CLOSED_BARREL = 0.9;
/** A textured rim whose picture can't be read, on a car that names no colour for it: a dark metal (linear) */
const DARK_METAL: readonly [number, number, number] = [0.07, 0.07, 0.075];

export interface RimPart {
  mesh: THREE.Mesh;
  /** The mesh in its wheel's spin frame (the axle is X) */
  toSpin: THREE.Matrix4;
}

export interface RimLook {
  /** The ring mesh, in the spin frame. Shared by every wheel that looks the same: not to be changed */
  geometry: THREE.BufferGeometry;
  metalness: number;
  roughness: number;
}

export interface RimOptions {
  isLeft: boolean;
  /** Nothing past this radius (m) is rim */
  limitM: number;
  /** The rim's colour where the car's file names one, for a picture that can't be read (linear) */
  colour?: readonly [number, number, number];
}

interface Texels {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

const texelCache = new WeakMap<object, Texels | null>();

/** A texture's pixels, smaller: from its own array, or drawn once on a 2D canvas. Null: can't be read cheaply */
function texelsOf(map: THREE.Texture): Texels | null {
  if ((map as THREE.CompressedTexture).isCompressedTexture) return null;
  const image = map.image as (CanvasImageSource & { width: number; height: number; data?: unknown }) | null | undefined;
  // Not decoded yet: asked again next time
  if (!image || !(image.width > 0) || !(image.height > 0)) return null;
  const cached = texelCache.get(image);
  if (cached !== undefined) return cached;
  let out: Texels | null = null;
  const data = image.data;
  if (data instanceof Uint8Array || data instanceof Uint8ClampedArray) {
    if (data.length === image.width * image.height * 4) out = { data, width: image.width, height: image.height };
  } else if (typeof OffscreenCanvas !== "undefined" || typeof document !== "undefined") {
    try {
      const width = Math.min(TEXEL_SIDE, image.width);
      const height = Math.min(TEXEL_SIDE, image.height);
      const canvas =
        typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(width, height) : Object.assign(document.createElement("canvas"), { width, height });
      const ctx = canvas.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | null;
      if (ctx) {
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(image, 0, 0, width, height);
        out = { data: ctx.getImageData(0, 0, width, height).data, width, height };
      }
    } catch {
      out = null;
    }
  }
  texelCache.set(image, out);
  return out;
}

const LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) LINEAR[i] = new THREE.Color().setRGB(i / 255, 0, 0, THREE.SRGBColorSpace).r;

function wrap(t: number, mode: THREE.Wrapping): number {
  if (mode === THREE.ClampToEdgeWrapping) return Math.min(Math.max(t, 0), 1);
  if (mode === THREE.MirroredRepeatWrapping) {
    const m = t - 2 * Math.floor(t / 2);
    return m > 1 ? 2 - m : m;
  }
  return t - Math.floor(t);
}

/**
 * The software picture: per pixel the outermost depth and that surface's colour, finish and normal (its share along the
 * axle, outwards, and its share away from the axle)
 */
const depth = new Float32Array(GRID * GRID);
const SHADE = 7;
const shade = new Float32Array(GRID * GRID * SHADE);

/** Which of a texture's texels a UV lands on: the offset of its first byte */
function texelAt(map: THREE.Texture, texels: Texels, u: number, v: number): number {
  const e = map.matrix.elements;
  const tu = wrap(e[0] * u + e[3] * v + e[6], map.wrapS);
  let tv = wrap(e[1] * u + e[4] * v + e[7], map.wrapT);
  if (map.flipY) tv = 1 - tv;
  return 4 * (Math.min(texels.height - 1, Math.floor(tv * texels.height)) * texels.width + Math.min(texels.width - 1, Math.floor(tu * texels.width)));
}

/** A texture as the rasteriser samples it, or null where it can't be read */
function sampler(geometry: THREE.BufferGeometry, map: THREE.Texture | null | undefined) {
  if (!map) return null;
  const texels = texelsOf(map);
  const uv = geometry.getAttribute(map.channel > 0 ? `uv${map.channel}` : "uv");
  if (!texels || !uv) return null;
  if (map.matrixAutoUpdate) map.updateMatrix();
  return { map, texels, uv };
}

function drawPart(part: RimPart, s: number, radius: number, colour: readonly [number, number, number] | undefined): void {
  const geometry = part.mesh.geometry;
  const position = geometry.getAttribute("position");
  if (!position) return;
  const index = geometry.getIndex();
  const count = index ? index.count : position.count;
  const k = GRID / (2 * radius);
  const e = part.toSpin.elements;
  // Every vertex once: its pixel place and its depth outwards
  const px = new Float32Array(position.count);
  const py = new Float32Array(position.count);
  const out = new Float32Array(position.count);
  const along = new Float32Array(position.count);
  const away = new Float32Array(position.count);
  const normal = geometry.getAttribute("normal");
  const turn = new THREE.Matrix3().getNormalMatrix(part.toSpin);
  const n = new THREE.Vector3(s, 0, 0);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    px[i] = (e[2] * x + e[6] * y + e[10] * z + e[14] + radius) * k;
    py[i] = (e[1] * x + e[5] * y + e[9] * z + e[13] + radius) * k;
    out[i] = (e[0] * x + e[4] * y + e[8] * z + e[12]) * s;
    if (normal) n.fromBufferAttribute(normal, i).applyMatrix3(turn).normalize();
    const u = e[1] * x + e[5] * y + e[9] * z + e[13];
    const w = e[2] * x + e[6] * y + e[10] * z + e[14];
    along[i] = n.x * s;
    away[i] = (n.y * u + n.z * w) / (Math.hypot(u, w) || 1);
  }
  // A mirrored transform turns the winding round
  const turned = part.toSpin.determinant() < 0 ? -1 : 1;
  const materials = Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material];
  const groups = Array.isArray(part.mesh.material) && geometry.groups.length ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
  for (const group of groups) {
    const material = materials[group.materialIndex ?? 0] as THREE.MeshStandardMaterial | undefined;
    if (!material || material.visible === false) continue;
    const picture = sampler(geometry, material.map);
    const srgb = material.map?.colorSpace === THREE.SRGBColorSpace;
    const tint = material.color;
    let r = tint?.r ?? 1;
    let g = tint?.g ?? 1;
    let b = tint?.b ?? 1;
    if (material.map && !picture) [r, g, b] = colour ?? DARK_METAL;
    const holed = material.transparent || material.alphaTest > 0;
    const cut = material.alphaTest > 0 ? material.alphaTest : 0.5;
    const vertexColour = material.vertexColors ? geometry.getAttribute("color") : undefined;
    // (glTF keeps roughness in the green of one picture and metalness in its blue)
    const finish = sampler(geometry, material.roughnessMap ?? material.metalnessMap);
    const metalness = material.metalnessMap && !finish ? Math.min(material.metalness ?? 0, 0.4) : (material.metalness ?? 0);
    const roughness = material.roughnessMap && !finish ? 0.5 : (material.roughness ?? 0.5);
    const end = Math.min(group.start + group.count, count);
    for (let t = group.start; t + 2 < end; t += 3) {
      const i0 = index ? index.getX(t) : t;
      const i1 = index ? index.getX(t + 1) : t + 1;
      const i2 = index ? index.getX(t + 2) : t + 2;
      const x0 = px[i0];
      const y0 = py[i0];
      const ax = px[i1] - x0;
      const ay = py[i1] - y0;
      const bx = px[i2] - x0;
      const by = py[i2] - y0;
      // Twice the area seen along the axle: its sign is the side of the face turned to +X
      const area = ay * bx - ax * by;
      if (area === 0) continue;
      const front = area * s * turned > 0;
      if (material.side !== THREE.DoubleSide && front !== (material.side === THREE.FrontSide)) continue;
      const left = Math.max(0, Math.ceil(Math.min(x0, px[i1], px[i2]) - 0.5));
      const right = Math.min(GRID - 1, Math.floor(Math.max(x0, px[i1], px[i2]) - 0.5));
      const bottom = Math.max(0, Math.ceil(Math.min(y0, py[i1], py[i2]) - 0.5));
      const top = Math.min(GRID - 1, Math.floor(Math.max(y0, py[i1], py[i2]) - 0.5));
      for (let row = bottom; row <= top; row++) {
        for (let col = left; col <= right; col++) {
          const qx = col + 0.5 - x0;
          const qy = row + 0.5 - y0;
          const w1 = (qy * bx - qx * by) / area;
          const w2 = (qx * ay - qy * ax) / area;
          const w0 = 1 - w1 - w2;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const d = w0 * out[i0] + w1 * out[i1] + w2 * out[i2];
          const p = row * GRID + col;
          if (d <= depth[p]) continue;
          let cr = r;
          let cg = g;
          let cb = b;
          let alpha = material.opacity;
          if (picture) {
            const { uv, texels, map } = picture;
            const u = w0 * uv.getX(i0) + w1 * uv.getX(i1) + w2 * uv.getX(i2);
            const v = w0 * uv.getY(i0) + w1 * uv.getY(i1) + w2 * uv.getY(i2);
            const texel = texelAt(map, texels, u, v);
            const data = texels.data;
            cr *= srgb ? LINEAR[data[texel]] : data[texel] / 255;
            cg *= srgb ? LINEAR[data[texel + 1]] : data[texel + 1] / 255;
            cb *= srgb ? LINEAR[data[texel + 2]] : data[texel + 2] / 255;
            alpha *= data[texel + 3] / 255;
          }
          if (vertexColour) {
            cr *= w0 * vertexColour.getX(i0) + w1 * vertexColour.getX(i1) + w2 * vertexColour.getX(i2);
            cg *= w0 * vertexColour.getY(i0) + w1 * vertexColour.getY(i1) + w2 * vertexColour.getY(i2);
            cb *= w0 * vertexColour.getZ(i0) + w1 * vertexColour.getZ(i1) + w2 * vertexColour.getZ(i2);
          }
          if (holed && alpha < cut) continue;
          let metal = metalness;
          let rough = roughness;
          if (finish) {
            const { uv, texels, map } = finish;
            const u = w0 * uv.getX(i0) + w1 * uv.getX(i1) + w2 * uv.getX(i2);
            const v = w0 * uv.getY(i0) + w1 * uv.getY(i1) + w2 * uv.getY(i2);
            const texel = texelAt(map, texels, u, v);
            if (material.roughnessMap) rough *= texels.data[texel + 1] / 255;
            if (material.metalnessMap) metal *= texels.data[texel + 2] / 255;
          }
          let na = w0 * along[i0] + w1 * along[i1] + w2 * along[i2];
          let nr = w0 * away[i0] + w1 * away[i1] + w2 * away[i2];
          // (the back of a two-sided face)
          if (na < 0) {
            na = -na;
            nr = -nr;
          }
          depth[p] = d;
          shade.set([cr, cg, cb, metal, rough, na, nr], p * SHADE);
        }
      }
    }
  }
}

/** The farthest any of the parts reaches from the axle (m) */
export function rimReach(parts: readonly RimPart[]): number {
  let reach = 0;
  for (const part of parts) {
    const position = part.mesh.geometry.getAttribute("position");
    if (!position) continue;
    const e = part.toSpin.elements;
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      const u = e[1] * x + e[5] * y + e[9] * z + e[13];
      const v = e[2] * x + e[6] * y + e[10] * z + e[14];
      reach = Math.max(reach, u * u + v * v);
    }
  }
  return Math.sqrt(reach);
}

/** A round part no wider than this share of the rim, and no narrower than that one, lies behind it: a brake disc */
const BEHIND_WIDEST = 0.85;
const BEHIND_NARROWEST = 0.35;
/** ...covering this much of its outer band (from this share of its reach), set this far in from the rim's face (m) */
const BEHIND_BAND = 0.65;
const BEHIND_ROUND = 0.85;
const BEHIND_INSET_M = 0.01;

/**
 * The parts that are not the rim though the model files them with it: round, solid and set in behind its face, the
 * brake discs of the models that don't name theirs. A round part looks the same still as spinning, so they stay as they
 * are and show through the spokes; averaged in with them, they would close the rim into a plate.
 */
export function behindRim(parts: readonly RimPart[], isLeft: boolean): Set<RimPart> {
  if (parts.length < 2) return new Set();
  const key = [isLeft ? "L" : "R", ...parts.map(partKey)].join(";");
  let made = behinds.get(parts[0].mesh.geometry);
  if (!made) behinds.set(parts[0].mesh.geometry, (made = new Map()));
  let at = made.get(key);
  if (!at) made.set(key, (at = findBehind(parts, isLeft)));
  return new Set(at.map((i) => parts[i]));
}

const partKey = (part: RimPart) => `${part.mesh.geometry.uuid}|${part.toSpin.elements.map((v) => Math.round(v * 1000)).join(",")}`;
/** Which parts lie behind, as places in the list: told once per model's wheel, as its looks are */
const behinds = new WeakMap<THREE.BufferGeometry, Map<string, number[]>>();

function findBehind(parts: readonly RimPart[], isLeft: boolean): number[] {
  const found: number[] = [];
  const s = isLeft ? 1 : -1;
  const radius = rimReach(parts);
  if (!(radius > 0.05)) return found;
  const v = new THREE.Vector3();
  // Each part's reach, and how far out along the axle its outer band comes (a disc's hat stands proud of its ring)
  const extent = parts.map((part) => {
    const position = part.mesh.geometry.getAttribute("position");
    const at: number[] = [];
    for (let i = 0; position && i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(part.toSpin);
      at.push(Math.hypot(v.y, v.z), v.x * s);
    }
    let outer = 0;
    for (let i = 0; i < at.length; i += 2) outer = Math.max(outer, at[i]);
    let face = -Infinity;
    let band = -Infinity;
    for (let i = 0; i < at.length; i += 2) {
      face = Math.max(face, at[i + 1]);
      if (at[i] >= BEHIND_BAND * outer) band = Math.max(band, at[i + 1]);
    }
    return { outer, face, band };
  });
  const face = Math.max(...extent.map((e) => e.face));
  parts.forEach((part, k) => {
    const { outer, band } = extent[k];
    if (outer > BEHIND_WIDEST * radius || outer < BEHIND_NARROWEST * radius || band > face - BEHIND_INSET_M) return;
    depth.fill(-Infinity);
    drawPart(part, s, radius, undefined);
    const scale = GRID / 2 / radius;
    let total = 0;
    let covered = 0;
    for (let row = 0; row < GRID; row++) {
      for (let col = 0; col < GRID; col++) {
        const r = Math.hypot(col + 0.5 - GRID / 2, row + 0.5 - GRID / 2) / scale;
        if (r < BEHIND_BAND * outer || r > 0.97 * outer) continue;
        total++;
        if (depth[row * GRID + col] !== -Infinity) covered++;
      }
    }
    if (total && covered >= BEHIND_ROUND * total) found.push(k);
  });
  return found.length === parts.length ? [] : found;
}

function buildRim(parts: readonly RimPart[], options: RimOptions): RimLook | null {
  const s = options.isLeft ? 1 : -1;
  const radius = Math.min(rimReach(parts), options.limitM);
  if (!(radius > 0.05)) return null;
  depth.fill(-Infinity);
  for (const part of parts) drawPart(part, s, radius, options.colour);

  const total = new Float32Array(RINGS);
  const covered = new Float32Array(RINGS);
  const sum = new Float32Array(RINGS * 6);
  let metalness = 0;
  let roughness = 0;
  let pixels = 0;
  for (let row = 0; row < GRID; row++) {
    for (let col = 0; col < GRID; col++) {
      const ring = Math.floor((Math.hypot(col + 0.5 - GRID / 2, row + 0.5 - GRID / 2) / (GRID / 2)) * RINGS);
      if (ring >= RINGS) continue;
      total[ring]++;
      const p = row * GRID + col;
      if (depth[p] === -Infinity) continue;
      covered[ring]++;
      for (let c = 0; c < 3; c++) sum[ring * 6 + c] += shade[p * SHADE + c];
      sum[ring * 6 + 3] += depth[p];
      sum[ring * 6 + 4] += shade[p * SHADE + 5];
      sum[ring * 6 + 5] += shade[p * SHADE + 6];
      metalness += shade[p * SHADE + 3];
      roughness += shade[p * SHADE + 4];
      pixels++;
    }
  }
  if (pixels === 0) return null;
  // (a bare ring takes its nearest covered neighbour's colour and depth: its opacity is zero all the same)
  const nearest = (ring: number): number => {
    for (let d = 0; d < RINGS; d++) {
      if (ring - d >= 0 && covered[ring - d] > 0) return ring - d;
      if (ring + d < RINGS && covered[ring + d] > 0) return ring + d;
    }
    return ring;
  };

  // The rim's barrel: the face of the rim inwards from the lip, so nothing is seen through the car
  const share = (ring: number) => covered[ring] / Math.max(1, total[ring]);
  let lip = RINGS - 1;
  while (lip > 0 && share(lip) < OPEN) lip--;
  while (lip > 0 && share(lip) >= OPEN) lip--;
  const open = Array.from({ length: RINGS }, (_, i) => share(i)).some((v, i) => v < OPEN && i > RINGS * 0.3 && i < lip + 1);
  let barrel = barrelOf(parts, s, radius, options.colour, open ? ((lip + 1) / RINGS) * radius : CLOSED_BARREL * radius);
  if (barrel && !open) {
    // (behind the cover: out to the farthest part of the rim it would stand proud of the averaged face)
    const at = nearest(Math.min(RINGS - 1, Math.floor((barrel.radius / radius) * RINGS)));
    barrel.front = Math.min(barrel.front, sum[at * 6 + 3] / Math.max(1, covered[at]));
    if (barrel.front - barrel.back < BARREL_LEAST_M) barrel = null;
  }
  // Its corners stand out by what its straight sides cut in, or the road would show in slivers between it and the tyre
  const corner = radius / Math.cos(Math.PI / SEGMENTS);
  const edge = barrel !== null && barrel.front - barrel.back >= BARREL_LEAST_M;

  // Vertex rings: the axle, each ring's middle, the edge; then the barrel's two and its inner edge's two
  const rows = RINGS + 2;
  const round = SEGMENTS + 1;
  const count = (rows + (barrel ? 2 : 0) + (edge ? 2 : 0)) * round;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colours = new Float32Array(count * 4);
  const uvs = new Float32Array(count * 2);
  const depthOf = new Float32Array(rows);
  const opacityOf = new Float32Array(rows);
  const put = (i: number, x: number, r: number, a: number, nx: number, nr: number, rgb: ArrayLike<number>, opacity: number) => {
    positions.set([x, r * Math.cos(a), r * Math.sin(a)], i * 3);
    normals.set([nx, nr * Math.cos(a), nr * Math.sin(a)], i * 3);
    colours.set([rgb[0], rgb[1], rgb[2], opacity], i * 4);
    uvs.set([0.5 + (0.5 * r * Math.sin(a)) / radius, 0.5 + (0.5 * r * Math.cos(a)) / radius], i * 2);
  };
  for (let row = 0; row < rows; row++) {
    const ring = Math.min(RINGS - 1, Math.max(0, row - 1));
    const from = nearest(ring);
    const n = Math.max(1, covered[from]);
    const r = row === 0 ? 0 : row === rows - 1 ? corner : ((row - 0.5) / RINGS) * radius;
    // (a millimetre proud of the rim it stands in for, and at its edge out to where the tyre sits on it)
    const x = s * (Math.max(sum[from * 6 + 3] / n, row === rows - 1 && barrel ? barrel.beadOut : -Infinity) + 0.001);
    depthOf[row] = s * x;
    opacityOf[row] = 1 - (1 - share(ring)) ** LIFT;
    const rgb = [sum[from * 6] / n, sum[from * 6 + 1] / n, sum[from * 6 + 2] / n];
    // The mean way it faces (at the axle there is no away from it)
    const na = Math.max(0.2, sum[from * 6 + 4] / n);
    const nr = row === 0 ? 0 : sum[from * 6 + 5] / n;
    const long = Math.hypot(na, nr);
    for (let seg = 0; seg < round; seg++) {
      put(row * round + seg, x, r, (seg / SEGMENTS) * Math.PI * 2, (s * na) / long, nr / long, rgb, opacityOf[row]);
    }
  }
  const indices: number[] = [];
  if (barrel) {
    // Drawn first: it lies behind all of the face. Its front is the side towards the axle
    for (let row = 0; row < 2; row++) {
      for (let seg = 0; seg < round; seg++) {
        put((rows + row) * round + seg, s * (row === 0 ? barrel.front : barrel.back), barrel.radius, (seg / SEGMENTS) * Math.PI * 2, 0, -1, barrel.colour, 1);
      }
    }
    for (let seg = 0; seg < SEGMENTS; seg++) {
      const a = rows * round + seg;
      const b = a + round;
      if (s > 0) indices.push(a, b + 1, b, a, a + 1, b + 1);
      else indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
    // From its inner end out to where the tyre sits, facing the car
    for (let row = 0; edge && row < 2; row++) {
      for (let seg = 0; seg < round; seg++) {
        put((rows + 2 + row) * round + seg, s * (row === 0 ? barrel.back : barrel.bead), row === 0 ? barrel.radius : corner, (seg / SEGMENTS) * Math.PI * 2, -s, 0, barrel.colour, 1);
      }
    }
    for (let seg = 0; edge && seg < SEGMENTS; seg++) {
      const a = (rows + 2) * round + seg;
      const b = a + round;
      if (s > 0) indices.push(a, b + 1, b, a, a + 1, b + 1);
      else indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  // Deepest band first: the lip and the hub blend over what lies behind them
  const bands = Array.from({ length: rows - 1 }, (_, i) => i)
    .filter((i) => Math.max(opacityOf[i], opacityOf[i + 1]) >= BARE)
    .sort((a, b) => depthOf[a] + depthOf[a + 1] - depthOf[b] - depthOf[b + 1]);
  for (const band of bands) {
    for (let seg = 0; seg < SEGMENTS; seg++) {
      const a = band * round + seg;
      const b = a + round;
      // Front faces outwards, on either side of the car
      if (s > 0) indices.push(a, b, b + 1, a, b + 1, a + 1);
      else indices.push(a, b + 1, b, a, a + 1, b + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(colours, 4));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const step = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)) * 10) / 10;
  return { geometry, metalness: step(metalness / pixels, 0, 0.8), roughness: step(roughness / pixels, 0.3, 0.8) };
}

/**
 * The barrel behind an open rim: as wide as the rim's own faces that run round the axle (the lip's inner edge where it
 * has none), from the rim's face back to its inner end, in their mean colour
 */
function barrelOf(parts: readonly RimPart[], s: number, radius: number, colour: readonly [number, number, number] | undefined, lip: number) {
  const v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const across = new THREE.Vector3();
  const side = new THREE.Vector3();
  const rgb = [0, 0, 0];
  const all = [0, 0, 0];
  let area = 0;
  let wide = 0;
  let faces = 0;
  let front = -Infinity;
  let back = Infinity;
  // (a hub or a stub axle may reach farther in than the rim does)
  let rimBack = Infinity;
  let bead = Infinity;
  let beadOut = -Infinity;
  for (const part of parts) {
    const geometry = part.mesh.geometry;
    const position = geometry.getAttribute("position");
    if (!position) continue;
    const index = geometry.getIndex();
    const count = index ? index.count : position.count;
    const material = (Array.isArray(part.mesh.material) ? part.mesh.material[0] : part.mesh.material) as THREE.MeshStandardMaterial;
    const picture = sampler(geometry, material.map);
    const srgb = material.map?.colorSpace === THREE.SRGBColorSpace;
    const tint = material.map && !picture ? (colour ?? DARK_METAL) : [material.color?.r ?? 1, material.color?.g ?? 1, material.color?.b ?? 1];
    for (let t = 0; t + 2 < count; t += 3) {
      const i = [index ? index.getX(t) : t, index ? index.getX(t + 1) : t + 1, index ? index.getX(t + 2) : t + 2];
      for (let k = 0; k < 3; k++) v[k].fromBufferAttribute(position, i[k]).applyMatrix4(part.toSpin);
      across.subVectors(v[1], v[0]).cross(side.subVectors(v[2], v[0]));
      const twice = across.length();
      if (!(twice > 0)) continue;
      const y = (v[0].y + v[1].y + v[2].y) / 3;
      const z = (v[0].z + v[1].z + v[2].z) / 3;
      const r = Math.hypot(y, z);
      for (let k = 0; k < 3; k++) {
        front = Math.max(front, v[k].x * s);
        back = Math.min(back, v[k].x * s);
        const reach = Math.hypot(v[k].y, v[k].z);
        if (reach >= BARREL_FROM * radius && reach <= radius * 1.001) rimBack = Math.min(rimBack, v[k].x * s);
        if (reach < radius - BEAD_M || reach > radius * 1.001) continue;
        bead = Math.min(bead, v[k].x * s);
        beadOut = Math.max(beadOut, v[k].x * s);
      }
      const c = [tint[0], tint[1], tint[2]];
      if (picture) {
        const { uv, texels, map } = picture;
        const texel = texelAt(map, texels, (uv.getX(i[0]) + uv.getX(i[1]) + uv.getX(i[2])) / 3, (uv.getY(i[0]) + uv.getY(i[1]) + uv.getY(i[2])) / 3);
        for (let k = 0; k < 3; k++) c[k] *= srgb ? LINEAR[texels.data[texel + k]] : texels.data[texel + k] / 255;
      }
      for (let k = 0; k < 3; k++) all[k] += c[k] * twice;
      faces += twice;
      if (r < BARREL_FROM * radius || r > radius || Math.abs(across.y * y + across.z * z) < BARREL_FACING * twice * r) continue;
      for (let k = 0; k < 3; k++) rgb[k] += c[k] * twice;
      wide += r * twice;
      area += twice;
    }
  }
  if (!(faces > 0)) return null;
  const at = area > 0 ? Math.min(0.97 * radius, Math.max(0.92 * lip, wide / area)) : lip;
  const end = rimBack < Infinity ? rimBack : Math.max(front - BARREL_DEPTH_M, back);
  return {
    radius: at,
    front,
    back: end,
    /** Where the rim's edge meets the tyre: at the inner end, and at the outer */
    bead: bead < Infinity ? bead : end,
    beadOut,
    colour: area > 0 ? rgb.map((c) => c / area) : all.map((c) => c / faces),
  };
}

/** Looks made, by the first part's geometry (so they go with its model) and everything else that shapes them */
const looks = new WeakMap<THREE.BufferGeometry, Map<string, RimLook | null>>();

/**
 * The rim's averaged look, made once for a model's wheel in a livery: every rig of it (the AI field's) gets the same
 * geometry, so the pool draws them all at once. Null: no rim to be seen
 */
export function rimLook(parts: readonly RimPart[], options: RimOptions): RimLook | null {
  if (!parts.length) return null;
  const key = [
    options.isLeft ? "L" : "R",
    options.limitM.toFixed(3),
    options.colour?.join(",") ?? "",
    ...parts.map((part) => {
      const materials = (Array.isArray(part.mesh.material) ? part.mesh.material : [part.mesh.material]) as THREE.MeshStandardMaterial[];
      return [partKey(part), ...materials.map((m) => `${m.color?.getHex()}/${m.map?.source.uuid ?? ""}/${m.map?.source.version ?? ""}`)].join("|");
    }),
  ].join(";");
  let made = looks.get(parts[0].mesh.geometry);
  if (!made) looks.set(parts[0].mesh.geometry, (made = new Map()));
  let look = made.get(key);
  if (look === undefined) made.set(key, (look = buildRim(parts, options)));
  return look;
}
