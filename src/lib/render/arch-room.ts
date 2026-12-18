/**
 * How high a drawn wheel may ride in its arch before its tyre shows through the car's bodywork, and the soft limit the
 * rig holds a V4 car's drawn hubs to.
 *
 * V4 runs each car's real tyre and suspension: at speed its hubs rise 30-40 mm into the body (aero and braking
 * compression), and a model whose arches were drawn around a smaller tyre, or around less travel, shows the tyre
 * through the outside of its wings. The physics is right and stays as it is; only the drawn wheel is held down, by a
 * soft knee over the last `ARCH_KNEE_M` below the limit, and never more than `ARCH_SINK_MAX_M` below where the
 * physics has it: past that the tyre meets the arch rather than sinking into the road.
 *
 * The limit per car and axle (`ArchRoom`, generated into arch-room-table.ts by scripts/render/arch-room-table.mjs)
 * is the hub height, in the car body's frame, at which the model's tyre first reaches bodywork seen from outside: a
 * surface facing away from the wheel (a wing's skin, its lip), never an inner arch liner, which faces the tyre and
 * which nobody sees.
 */
import * as THREE from "three";

/**
 * One axle's limits: the hub height (m, car body frame) on each side where the model's tyre of radius `radiusM` meets
 * its arch (a model need not be the same both sides)
 */
export interface ArchAxle {
  left: number;
  right: number;
  radiusM: number;
  /**
   * The axle's hub as the car stood when measured (m, body frame): a limit never comes within `ARCH_KNEE_M` of it, so
   * a model whose bodywork already reaches into the tyre at rest (its fault) is held only as the wheel rises. The rig
   * takes the hub's own rest instead once it has seen the car stand (`RigCorner.archRestY`): the physics' stance and
   * tyre can differ from the one measured
   */
  restY: number;
}

/** A car's limits, front and rear */
export interface ArchRoom {
  front: ArchAxle;
  rear: ArchAxle;
}

/** The soft knee: the drawn hub starts to lag the physics' this far below the limit (m) */
export const ARCH_KNEE_M = 0.01;
/** The most the drawn hub is held below the physics' (m): the tyre squashes into the road by at most this */
export const ARCH_SINK_MAX_M = 0.008;

/**
 * The limit for a wheel drawn at radius `drawnRadiusM` (a tyre drawn at V4's size, `drawnTyreScale`): its crown is
 * that much higher or lower than the model's tyre at the same hub, so the hub's limit moves the other way
 */
export function drawnHubLimit(axle: ArchAxle, isLeft: boolean, drawnRadiusM: number): number {
  return Math.max((isLeft ? axle.left : axle.right) - (drawnRadiusM - axle.radiusM), axle.restY + ARCH_KNEE_M);
}

/**
 * The drawn hub height for a hub the physics puts at `hubY` under a limit `limitY` (both m, car body frame): itself up
 * to the knee, then easing toward the limit (an exponential: as steep as the hub at the knee, never reaching the
 * limit), and never more than `ARCH_SINK_MAX_M` below `hubY`
 */
export function softArchHub(hubY: number, limitY: number): number {
  if (!Number.isFinite(limitY) || !Number.isFinite(hubY)) return hubY;
  const knee = limitY - ARCH_KNEE_M;
  if (hubY <= knee) return hubY;
  const eased = knee + ARCH_KNEE_M * (1 - Math.exp(-(hubY - knee) / ARCH_KNEE_M));
  return Math.max(eased, hubY - ARCH_SINK_MAX_M);
}

/** A rig corner as `measureArchRoom` reads it: its steer pivot (its hub, in the body frame) and its model's tyre */
export interface ArchCorner {
  isFront: boolean;
  isLeft: boolean;
  steer: THREE.Object3D;
  tyre?: { unloadedRadiusM: number; halfWidthM: number } | null;
}

/** A vertex counts as the outside of the bodywork when its normal faces away from the hub by at least this (cosine) */
const OUTWARD_COS = 0.25;
/** A side skin counts when its normal faces out on the wheel's side by at least this (cosine) */
const SIDE_COS = 0.5;
/** Closer to the hub than this share of the tyre's radius is inside the wheel (its brake, its upright): hidden by it */
const RIM_SHARE = 0.85;
/** The few lowest vertices skipped per corner (a stray bracket, a seam), so one vertex doesn't set the limit */
const SKIP_LOWEST = 3;
/** The tyre's cross-section is read from its mesh in strips this wide across it (m) */
const PROFILE_STRIP_M = 0.002;

/**
 * The tyre's radius across its width, from its own mesh (the steer pivot's `_TYRE` meshes, undeformed: the squash is
 * drawn in the shader): per `PROFILE_STRIP_M` strip of x from the hub, the farthest vertex from the axle, strips with no
 * vertex filled in from their neighbours. A tyre's shoulder rounds off, so bodywork that wraps over the shoulder is
 * clear of it though it sits inside a cylinder of the tread's radius. Null when the corner has no tyre mesh.
 */
function tyreProfile(steer: THREE.Object3D, toBody: THREE.Matrix4): { x0: number; radius: Float64Array } | null {
  const pts: number[] = [];
  const v = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const hub = steer.position;
  steer.traverse((o) => {
    const mesh = o as THREE.Mesh;
    const pos = mesh.isMesh ? mesh.geometry?.attributes?.position : undefined;
    if (!pos || !/_TYRE$/i.test(o.name)) return;
    m.multiplyMatrices(toBody, mesh.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      pts.push(v.x - hub.x, Math.hypot(v.y - hub.y, v.z - hub.z));
    }
  });
  if (pts.length < 6) return null;
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    lo = Math.min(lo, pts[i]);
    hi = Math.max(hi, pts[i]);
  }
  const x0 = Math.floor(lo / PROFILE_STRIP_M) * PROFILE_STRIP_M;
  const radius = new Float64Array(Math.floor((hi - x0) / PROFILE_STRIP_M) + 1).fill(Number.NaN);
  for (let i = 0; i < pts.length; i += 2) {
    const k = Math.min(radius.length - 1, Math.floor((pts[i] - x0) / PROFILE_STRIP_M));
    if (!(radius[k] >= pts[i + 1])) radius[k] = pts[i + 1];
  }
  // A strip between two with vertices (a tread drawn in rings): straight across between them
  let prev = -1;
  for (let k = 0; k < radius.length; k++) {
    if (Number.isNaN(radius[k])) continue;
    for (let j = prev + 1; prev >= 0 && j < k; j++) radius[j] = radius[prev] + ((radius[k] - radius[prev]) * (j - prev)) / (k - prev);
    prev = k;
  }
  return { x0, radius };
}

export interface ArchRoomMeasure {
  room: ArchRoom;
  /**
   * Per corner (rig order): the vertices that counted, the mesh of the one that set its limit, its hub as drawn now,
   * and how far bodywork already reaches into the tyre there at rest (m; 0 when clear: a model fault, not held for)
   */
  corners: { front: boolean; left: boolean; counted: number; hubMaxY: number; mesh: string; hubY: number; cutAtRest: number }[];
}

/**
 * Each axle's limit from the car's own meshes under `root` (the rig's body and everything drawn with it), the wheels
 * (each corner's steer pivot and what hangs from it) and shadow meshes left out: for every vertex over a tyre's width,
 * above its hub, inside its length, outside its rim (`RIM_SHARE`) and facing away from it, the hub height at which the
 * tyre's circle reaches it (the circle of the tyre's own cross-section at that x, `tyreProfile`), with the hub as it
 * stands (the car at rest when measured: `ArchAxle.restY`). Null
 * when a corner has no tyre or nothing counted.
 */
export function measureArchRoom(corners: readonly ArchCorner[], root: THREE.Object3D): ArchRoomMeasure | null {
  const body = corners[0]?.steer.parent;
  if (!body || corners.length < 4) return null;
  const wheelParts = new Set<THREE.Object3D>();
  for (const c of corners) c.steer.traverse((o) => wheelParts.add(o));
  root.updateWorldMatrix(true, true);
  const toBody = body.matrixWorld.clone().invert();
  const per = corners.map((c) => ({
    c,
    R: c.tyre?.unloadedRadiusM ?? 0,
    W: c.tyre?.halfWidthM ?? 0,
    profile: tyreProfile(c.steer, toBody),
    lows: [] as { y: number; mesh: string }[],
    counted: 0,
  }));
  if (per.some((p) => !(p.R > 0.05) || !(p.W > 0.01))) return null;
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const nm = new THREE.Matrix3();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || wheelParts.has(o) || /shadow/i.test(o.name)) return;
    for (let a: THREE.Object3D | null = o; a; a = a.parent) if (!a.visible) return;
    const pos = mesh.geometry?.attributes?.position;
    const nor = mesh.geometry?.attributes?.normal;
    if (!pos || !nor) return;
    m.multiplyMatrices(toBody, mesh.matrixWorld);
    nm.getNormalMatrix(m);
    const name = (o.name || o.parent?.name || "?").slice(0, 40);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      for (const p of per) {
        const hub = p.c.steer.position;
        const dx = v.x - hub.x;
        const dy = v.y - hub.y;
        const dz = v.z - hub.z;
        if (dy <= 0) continue;
        // The tyre's radius at this x: its mesh's cross-section, else a cylinder of the tread's radius and width
        let R = p.R;
        if (p.profile) {
          const k = Math.floor((dx - p.profile.x0) / PROFILE_STRIP_M);
          if (k < 0 || k >= p.profile.radius.length) continue;
          R = p.profile.radius[k];
          if (!(R > 0.05)) continue;
        } else if (Math.abs(dx) > p.W) continue;
        if (Math.abs(dz) >= R || Math.hypot(dy, dz) < RIM_SHARE * R) continue;
        n.fromBufferAttribute(nor, i).applyMatrix3(nm).normalize();
        // Seen from outside: the skin over the wheel (facing away from the hub), or the wing's side skin where the tyre
        // reaches out to it (facing out on its side, within the tyre's width: a tyre flush with the wing shows there)
        const r = Math.hypot(dy, dz);
        const over = (n.y * dy + n.z * dz) / r >= OUTWARD_COS;
        const side = n.x * Math.sign(hub.x || 1) >= SIDE_COS;
        if (!over && !side) continue;
        const y = v.y - Math.sqrt(R * R - dz * dz);
        p.counted++;
        const lows = p.lows;
        if (lows.length <= SKIP_LOWEST || y < lows[lows.length - 1].y) {
          lows.push({ y, mesh: name });
          lows.sort((a, b) => a.y - b.y);
          if (lows.length > SKIP_LOWEST + 1) lows.length = SKIP_LOWEST + 1;
        }
      }
    }
  });
  const out = per.map((p) => {
    const at = p.lows[Math.min(SKIP_LOWEST, p.lows.length - 1)];
    const hubY = p.c.steer.position.y;
    const raw = at ? at.y : Number.NaN;
    return { front: p.c.isFront, left: p.c.isLeft, counted: p.counted, hubMaxY: raw, mesh: at?.mesh ?? "", hubY, cutAtRest: Math.max(0, hubY - raw) };
  });
  if (out.some((o) => !Number.isFinite(o.hubMaxY))) return null;
  const axle = (front: boolean): ArchAxle => {
    const side = per.filter((p) => p.c.isFront === front);
    const at = (left: boolean) => Math.min(...out.filter((o) => o.front === front && o.left === left).map((o) => o.hubMaxY));
    const rest = out.filter((o) => o.front === front).map((o) => o.hubY);
    return { left: at(true), right: at(false), radiusM: Math.min(...side.map((p) => p.R)), restY: rest.reduce((a, b) => a + b, 0) / rest.length };
  };
  return { room: { front: axle(true), rear: axle(false) }, corners: out };
}
