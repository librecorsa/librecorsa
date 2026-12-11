/**
 * The deforming tyre's shape on the real tyre meshes (`src/lib/render/tyre-shape.ts`, the maths the GLSL and TSL
 * transcribe): a car's tyre mesh with the shipped deformation installed, the road put under it the way the corner rig
 * does (a plane under the hub, profiles across and along the tread), every vertex deformed, and what the shape comes to
 * measured in the carrier frame: how far the bead moves, how far any vertex is under the road, the footprint against the
 * tread the road reaches at rest, the widest the footprint gets, and how sharply each ring round the tyre turns.
 *
 * `shippedShape` is the shape before this change (a plane clip along the road's normal, the squash × 1.4, a bulge of
 * 0.8 × the squash at the shoulders), for the before / after numbers.
 */
import * as THREE from 'three';
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { installTyreDeformation, setLevelProfile, type TyreDeformationHandle } from '../../src/lib/render/tyre-deformation';
import { deformTyreVertex, roadProfile, tyreProfileRadii, type TyreProfileRadii, type TyreShapeUniforms } from '../../src/lib/render/tyre-shape';
import type { TyreVisualState } from '../../src/lib/sim/simulator-car';
import { loadGlbGeometry } from './glb-geometry';

export interface TyreUnderTest {
  label: string;
  handle: TyreDeformationHandle;
  uniforms: TyreShapeUniforms;
  /** The deformation's GLSL as injected into a depth material's vertex shader */
  glsl: string;
  /** The geometry the tyre is drawn with (subdivided where coarse) */
  geometry: THREE.BufferGeometry;
  radii: TyreProfileRadii;
  /** The mesh's innermost radius, read here on its own */
  meshBeadM: number;
  /** The radius the rig seats the tyre with (the car's own figure) */
  seatRadiusM: number;
  halfWidthM: number;
}

/** A car's tyre (the first mesh named `node`) with the shipped deformation installed, as the car models do */
export function loadTyre(glb: string, node: string, seatRadiusM: number, halfWidthM: number, label: string): TyreUnderTest {
  const model = loadGlbGeometry(glb);
  let source: THREE.Mesh | undefined;
  model.traverse((o) => {
    if (!source && (o as THREE.Mesh).isMesh && o.name.includes(node)) source = o as THREE.Mesh;
  });
  if (!source) throw new Error(`${glb}: no ${node}`);
  const mesh = new THREE.Mesh(source.geometry, new THREE.MeshStandardMaterial());
  const handle = installTyreDeformation(mesh, { unloadedRadiusM: seatRadiusM, halfWidthM, subdivide: true });
  // The uniforms and GLSL the depth material compiles with (its onBeforeCompile hands over the shared uniform map)
  const shader = { uniforms: {} as TyreShapeUniforms, vertexShader: '#include <common>\n#include <begin_vertex>\n', fragmentShader: '' };
  (mesh.customDepthMaterial!.onBeforeCompile as unknown as (s: typeof shader) => void)(shader);
  const geometry = mesh.geometry.clone();
  geometry.computeVertexNormals();
  const sourcePos = source.geometry.getAttribute('position');
  let meshBeadM = Infinity;
  for (let i = 0; i < sourcePos.count; i++) meshBeadM = Math.min(meshBeadM, Math.hypot(sourcePos.getY(i), sourcePos.getZ(i)));
  return {
    label,
    handle,
    uniforms: shader.uniforms,
    glsl: shader.vertexShader,
    geometry,
    radii: tyreProfileRadii(source.geometry),
    meshBeadM,
    seatRadiusM,
    halfWidthM,
  };
}

/** The road under the tyre and the tyre's state, as the rig hands them over */
export interface ShapeCase {
  name: string;
  /** The patch's squash (m): the hub sits this much under the seat radius above the road */
  squashM: number;
  /** The road plane's tilt across the tread (rad, about the carrier z: a cambered wheel) */
  camberRad?: number;
  /** A kerb's step across the tread: its edge's x (m) and rise (m) */
  stepAcross?: [number, number];
  /** A step along the tread: its edge's z (m, ahead) and rise (m) */
  stepAlong?: [number, number];
  spinRad?: number;
  /** The carcass deflections (m): lateral (y) and fore-aft (x) */
  carcass?: [number, number];
}

const _n = new THREE.Vector3();

/** Puts the case's road under the tyre and writes its uniforms (`TyreDeformationHandle.update`) */
export function applyCase(tyre: TyreUnderTest, c: ShapeCase): void {
  const { handle } = tyre;
  const road = handle.road;
  const h = tyre.seatRadiusM - c.squashM;
  const g = c.camberRad ?? 0;
  _n.set(Math.sin(g), Math.cos(g), 0);
  // The hub is h above the plane along its normal: n · p = w with n · 0 − w = h
  road.plane.set(_n.x, _n.y, _n.z, -h);
  road.contact = 1;
  road.left.set(Math.cos(g), -Math.sin(g), 0);
  road.forward.set(0, 0, 1);
  setLevelProfile(road.across, 0.9 * tyre.halfWidthM);
  setLevelProfile(road.along, 0.45 * tyre.seatRadiusM);
  if (c.stepAcross) {
    const [x0, e] = c.stepAcross;
    const ext = 0.9 * tyre.halfWidthM;
    road.across.pos.set(x0, 0, x0 + 0.01, e);
    road.across.ends.set(ext, 0, ext, e);
  }
  if (c.stepAlong) {
    const [z0, e] = c.stepAlong;
    const ext = 0.45 * tyre.seatRadiusM;
    road.along.pos.set(z0, 0, z0 + 0.01, e);
    road.along.ends.set(ext, 0, ext, e);
  }
  const state = {
    verticalDeflectionM: c.squashM,
    lateralForceN: 0,
    carcassDeflectionYM: c.carcass?.[0] ?? 0,
    carcassDeflectionXM: c.carcass?.[1] ?? 0,
  } as unknown as TyreVisualState;
  handle.update(state, c.spinRad ?? 0, c.squashM);
}

/** The road's height above a carrier-frame point (m, along the plane's normal; negative under it) */
export function roadClearance(u: TyreShapeUniforms, p: { x: number; y: number; z: number }): number {
  const v = (n: string) => u[n].value as THREE.Vector4;
  const plane = v('uRoadPlane');
  const across = roadProfile(p.x, v('uAcrossNeg'), v('uAcrossPos'), v('uAcrossEnds'))[0];
  const along = roadProfile(p.z, v('uAlongNeg'), v('uAlongPos'), v('uAlongEnds'))[0];
  return plane.x * p.x + plane.y * p.y + plane.z * p.z - plane.w - across - along;
}

/** Mesh-local to carrier: Rx(spin) */
function toCarrier(p: { x: number; y: number; z: number }, spin: number) {
  const c = Math.cos(spin);
  const s = Math.sin(spin);
  return { x: p.x, y: c * p.y - s * p.z, z: s * p.y + c * p.z };
}

export interface ShapeVertex {
  rest: { x: number; y: number; z: number };
  out: { x: number; y: number; z: number };
  n: { x: number; y: number; z: number };
  restR: number;
  flat: number;
}

/** Every vertex of the drawn tyre deformed (`deform`: the shipped shape by default), in the carrier frame */
export function deformAll(
  tyre: TyreUnderTest,
  spin: number,
  deform: (pos: THREE.Vector3, nrm: THREE.Vector3) => { p: { x: number; y: number; z: number }; n: { x: number; y: number; z: number }; flat: number } = (
    pos,
    nrm
  ) => deformTyreVertex(tyre.uniforms, pos, nrm)
): ShapeVertex[] {
  const pos = tyre.geometry.getAttribute('position');
  const nrm = tyre.geometry.getAttribute('normal');
  const out: ShapeVertex[] = [];
  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    const d = deform(p, n);
    const rest = toCarrier(p, spin);
    out.push({ rest, out: toCarrier(d.p, spin), n: toCarrier(d.n, spin), restR: Math.hypot(rest.y, rest.z), flat: d.flat });
  }
  return out;
}

export interface ShapeStats {
  /** Largest move of a vertex on the bead (its innermost ring), and of one within 1.4 mm of it (the audit's band) (mm) */
  beadMoveMm: number;
  nearBeadMoveMm: number;
  /** Deepest any vertex ends under the road (mm) */
  underRoadMm: number;
  /** The footprint (vertices within 1 mm of the road): its width and length, and its widest |x| (mm) */
  footWidthMm: number;
  footLengthMm: number;
  footMaxXMm: number;
  /** The tread the road reaches at rest: its width (mm) */
  restChordWidthMm: number;
  /** The tyre's own width (mm) */
  tyreWidthMm: number;
  /** Highest a tread vertex the road reached by 2 mm or more at rest ends above it (mm) */
  treadHoverMm: number;
  /** Largest turn between neighbouring segments of a sidewall ring in the lower half (deg), and at rest */
  ringTurnDeg: number;
  ringTurnRestDeg: number;
  /** Widest the tyre gets (mm, |x|) and at rest */
  maxXMm: number;
  restMaxXMm: number;
  /** Bad normals (not finite or not unit) */
  badNormals: number;
}

/** What the deformed shape comes to (`verts` from `deformAll`) */
export function shapeStats(tyre: TyreUnderTest, verts: ShapeVertex[]): ShapeStats {
  const u = tyre.uniforms;
  const { beadM, shoulderM, outerM } = tyre.radii;
  let beadMove = 0;
  let nearBeadMove = 0;
  let under = 0;
  let fx0 = Infinity;
  let fx1 = -Infinity;
  let fz0 = Infinity;
  let fz1 = -Infinity;
  let footMaxX = 0;
  let cx0 = Infinity;
  let cx1 = -Infinity;
  let hover = 0;
  let maxX = 0;
  let restMaxX = 0;
  let tx0 = Infinity;
  let tx1 = -Infinity;
  let badNormals = 0;
  for (const v of verts) {
    const move = Math.hypot(v.out.x - v.rest.x, v.out.y - v.rest.y, v.out.z - v.rest.z);
    if (v.restR <= beadM + 0.00005) beadMove = Math.max(beadMove, move);
    if (v.restR <= beadM + 0.0014) nearBeadMove = Math.max(nearBeadMove, move);
    const clear = roadClearance(u, v.out);
    under = Math.max(under, -clear);
    if (clear <= 0.001) {
      fx0 = Math.min(fx0, v.out.x);
      fx1 = Math.max(fx1, v.out.x);
      fz0 = Math.min(fz0, v.out.z);
      fz1 = Math.max(fz1, v.out.z);
      footMaxX = Math.max(footMaxX, Math.abs(v.out.x));
    }
    const restClear = roadClearance(u, v.rest);
    if (restClear < 0) {
      cx0 = Math.min(cx0, v.rest.x);
      cx1 = Math.max(cx1, v.rest.x);
    }
    if (restClear <= -0.002 && v.restR >= shoulderM) hover = Math.max(hover, clear);
    maxX = Math.max(maxX, Math.abs(v.out.x));
    restMaxX = Math.max(restMaxX, Math.abs(v.rest.x));
    tx0 = Math.min(tx0, v.rest.x);
    tx1 = Math.max(tx1, v.rest.x);
    const nl = Math.hypot(v.n.x, v.n.y, v.n.z);
    if (!Number.isFinite(nl) || Math.abs(nl - 1) > 1e-3) badNormals++;
  }
  const turn = ringTurns(verts, beadM + 0.45 * (shoulderM - beadM), outerM);
  const mm = (x: number) => (Number.isFinite(x) ? x * 1000 : 0);
  return {
    beadMoveMm: mm(beadMove),
    nearBeadMoveMm: mm(nearBeadMove),
    underRoadMm: mm(under),
    footWidthMm: mm(fx1 - fx0),
    footLengthMm: mm(fz1 - fz0),
    footMaxXMm: mm(footMaxX),
    restChordWidthMm: mm(cx1 - cx0),
    tyreWidthMm: mm(tx1 - tx0),
    treadHoverMm: mm(hover),
    ringTurnDeg: turn.deformed,
    ringTurnRestDeg: turn.rest,
    maxXMm: mm(maxX),
    restMaxXMm: mm(restMaxX),
    badNormals,
  };
}

/**
 * The sharpest turn between neighbouring segments of the outer sidewall ring nearest `ringR` (the vertices within
 * 1.5 mm of it on the +x face), over its lower half: the deformed ring and the same ring at rest
 */
function ringTurns(verts: ShapeVertex[], targetR: number, outerM: number): { deformed: number; rest: number } {
  // The mesh's own ring nearest the target radius
  let ringR = targetR;
  for (const v of verts) if (v.rest.x > 0 && Math.abs(v.restR - targetR) < Math.abs(ringR - targetR) + (ringR === targetR ? 1 : 0)) ringR = v.restR;
  const ring = verts
    .filter((v) => v.rest.x > 0 && Math.abs(v.restR - ringR) < 0.0015 && v.rest.y < -0.3 * outerM)
    .map((v) => ({ a: Math.atan2(v.rest.z, -v.rest.y), v }))
    .sort((p, q) => p.a - q.a);
  // One vertex per angle (seams duplicate them)
  const uniq = ring.filter((p, i) => i === 0 || p.a - ring[i - 1].a > 1e-4);
  const turn = (pick: (v: ShapeVertex) => { x: number; y: number; z: number }) => {
    let worst = 0;
    for (let i = 1; i + 1 < uniq.length; i++) {
      const a = pick(uniq[i - 1].v);
      const b = pick(uniq[i].v);
      const c = pick(uniq[i + 1].v);
      const u1 = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z).normalize();
      const u2 = new THREE.Vector3(c.x - b.x, c.y - b.y, c.z - b.z).normalize();
      worst = Math.max(worst, THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(u1.dot(u2), -1, 1))));
    }
    return worst;
  };
  return { deformed: turn((v) => v.out), rest: turn((v) => v.rest) };
}

/**
 * The shape before this change (tyre-deformation.ts DEFORM_GLSL as it was): on a level road under the hub, the tread
 * below the plane lifted onto it along its normal, the squash drawn × 1.4, a bulge of 0.8 × the squash along the axle at
 * the shoulders, off the bead
 */
export function shippedShape(tyre: TyreUnderTest, squashM: number) {
  const R = tyre.seatRadiusM;
  const HW = tyre.halfWidthM;
  const d = 1.4 * squashM;
  const w0 = -(R - d);
  const patchX = Math.acos(Math.min(1, Math.max(-1, (R - d) / R)));
  const patchY = 0.12 / R;
  const smooth = (a: number, b: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  return (pos: THREE.Vector3, nrm: THREE.Vector3) => {
    const p = { x: pos.x, y: pos.y, z: pos.z };
    const r = Math.max(Math.hypot(p.y, p.z), 1e-6);
    const ang = Math.acos(Math.min(1, Math.max(-1, -p.y / r)));
    const past = Math.max(ang - patchX, 0) / patchY;
    const w = Math.exp(-past * past);
    const shoulder = smooth(0.55, 0.95, Math.abs(p.x) / HW);
    const bead = smooth(0.66 * R, 0.8 * R, r);
    const below = Math.max(-(p.y - w0), 0);
    p.y += below;
    const bulge = 0.8 * d * w * shoulder * bead;
    p.x += p.x >= 0 ? bulge : -bulge;
    return { p, n: { x: nrm.x, y: nrm.y, z: nrm.z }, flat: below > 0 ? 1 : 0 };
  };
}

/**
 * The radial remap with one squash for the whole section, r' = bead + (r − bead)(1 − δ / H), δ = crown − the road along
 * the ray (no clip): what a rounded crown comes to with it (its footprint), for the report
 */
export function uniformRemapShape(tyre: TyreUnderTest) {
  const u = tyre.uniforms;
  const { beadM, outerM } = tyre.radii;
  const H = outerM - beadM;
  const plane = u.uRoadPlane.value as THREE.Vector4;
  return (pos: THREE.Vector3, nrm: THREE.Vector3) => {
    const r = Math.max(Math.hypot(pos.y, pos.z), 1e-6);
    const cos = Math.max(-(plane.y * pos.y + plane.z * pos.z) / r, 0.05);
    const reach = (plane.x * pos.x - plane.w) / cos;
    const delta = Math.max(0, outerM - reach);
    const k = (beadM + (r - beadM) * (1 - delta / H)) / r;
    return { p: { x: pos.x, y: pos.y * k, z: pos.z * k }, n: { x: nrm.x, y: nrm.y, z: nrm.z }, flat: 0 };
  };
}

/**
 * A drawing of the deformed tyre against the road (the black line), 0.5 mm a pixel: left, the section through the
 * contact (the vertices within 2.6° of it, x across); right, the outer sidewall and shoulder from the side (z along)
 */
export function drawShape(file: string, tyre: TyreUnderTest, layers: { verts: ShapeVertex[]; rgb: [number, number, number] }[]): void {
  const W = 1700;
  const Hpx = 440;
  const px = new Uint8Array(W * Hpx * 3).fill(255);
  const dot = (x: number, y: number, c: [number, number, number], size = 1) => {
    const X = Math.round(x);
    const Y = Math.round(y);
    for (let dx = -size; dx <= size; dx++) {
      for (let dy = -size; dy <= size; dy++) {
        const xx = X + dx;
        const yy = Y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= Hpx) continue;
        const k = (yy * W + xx) * 3;
        px[k] = c[0];
        px[k + 1] = c[1];
        px[k + 2] = c[2];
      }
    }
  };
  const u = tyre.uniforms;
  const roadY = 400;
  const sideX = -0.85 * tyre.halfWidthM;
  for (const { verts, rgb } of layers) {
    for (const v of verts) {
      const h = roadClearance(u, v.out);
      if (h > 0.19) continue;
      if (v.rest.y < 0 && Math.abs(Math.atan2(v.rest.z, -v.rest.y)) < 0.045) dot(450 + v.out.x * 2000, roadY - h * 2000, rgb);
      if (v.rest.x < sideX) dot(1250 + v.out.z * 1400, roadY - h * 2000, rgb, 0);
    }
  }
  for (let x = 0; x < W; x++) dot(x, roadY + 1, [0, 0, 0], 0);
  for (let y = 0; y < Hpx; y++) dot(900, y, [0, 0, 0], 0);
  writePng(file, W, Hpx, px);
}

/** An 8-bit RGB PNG */
export function writePng(file: string, w: number, h: number, rgb: Uint8Array): void {
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc = (buf: Buffer) => {
    let c = -1;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  writeFileSync(
    file,
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  );
}
