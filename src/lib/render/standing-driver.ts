/**
 * A driver on foot, in the suit of their car's livery with the helmet still on: beside their car while a shootout's
 * other runs go up the hill (leader-spot.ts). The body is the roadside spectators' near figure (crowds.ts), without what
 * a driver hasn't got (a face, hair, a hat, a skirt, a phone), bent at the same joints. One figure, posed on the page:
 * its few hundred vertices are written each frame, so every pass draws it as any other mesh.
 */
import * as THREE from "three";
import { buildNearFigureGeometry } from "./crowds";
import { createDriverHelmet } from "./driver-helmet";

/** How the driver takes it: waiting for the next car, still quickest, beaten, the winner */
export type DriverMood = "waits" | "holds" | "falls" | "wins";

/** From one bearing to the next (s) */
const EASE_S = 0.45;
/** The head goes down this long before a beaten driver claps the other one, and the arms stay up this long (s) */
const TAKES_IT_S = 1.7;
const CHEERS_S = 2.3;

/** What the body does: arms folded, hands on the hips, clapping, both arms up, jumping with them up */
type Bearing = "folds" | "hips" | "claps" | "up" | "jumps";
const bearingOf = (mood: DriverMood, sinceS: number): Bearing =>
  mood === "wins" ? "jumps" : mood === "falls" ? (sinceS < TAKES_IT_S ? "hips" : "claps") : mood === "holds" && sinceS < CHEERS_S ? "up" : "folds";

/** The rig's parts (crowds.ts): the torso, the head, each side's upper arm and forearm, each side's thigh and shin */
const TORSO = 0;
const HEAD = 1;
/** Its tones: skin, shirt, trousers, shoes, sleeves, the shirt under an open jacket; the others aren't a driver's */
const SKIN = 0;
const SHOES = 5;
const JACKET_FRONT = 11;
const WORN = new Set([SKIN, 1, 2, SHOES, 6, JACKET_FRONT]);

const NECK_Y = 1.5;
const HIP_Y = 0.92;
const WAIST_Y = 0.9;
const KNEE_Y = 0.48;
const SHOULDER_Y = 1.42;
const ELBOW_Y = 1.13;
/** The shoulders stand this far out (m), the figure's arms this far */
const ARM_X = 0.196;
const FIGURE_ARM_X = 0.245;
/** The helmet's middle over the neck, and a little forward (m) */
const HELMET = new THREE.Vector3(0, 0.165, 0.012);

/** The bend of every joint (rad), named as the crowd's: right is the figure's +x side */
interface Pose {
  /** Each upper arm, forward (negative) and out; each forearm forward, out, and in across the chest */
  upperL: [number, number];
  upperR: [number, number];
  foreL: [number, number, number];
  foreR: [number, number, number];
  /** The head's turn and nod, the back's lean and turn */
  headY: number;
  headX: number;
  lean: number;
  turn: number;
  /** The weight, from one foot (-1) to the other (1) */
  shift: number;
  jump: number;
  fist: number;
}

const still = (): Pose => ({ upperL: [0, 0], upperR: [0, 0], foreL: [0, 0, 0], foreR: [0, 0, 0], headY: 0, headX: 0, lean: 0, turn: 0, shift: 0, jump: 0, fist: 0 });

/** Where every joint is `t` s into the shot */
function poseOf(bearing: Bearing, t: number, p: Pose): Pose {
  p.jump = p.fist = p.turn = 0;
  if (bearing === "folds") {
    // An eye on the road
    p.upperL = [-0.46, 0.06];
    p.upperR = [-0.56, 0.08];
    p.foreL = [-1.25, 0, 1.2];
    p.foreR = [-1.4, 0, 1.2];
    p.headY = 0.5 * Math.sin(t * 0.45) + 0.12 * Math.sin(t * 1.1);
    p.headX = 0.04 * Math.sin(t * 0.8);
    p.lean = 0.03;
    p.turn = 0.08 * Math.sin(t * 0.45);
    p.shift = Math.max(-1, Math.min(1, 1.6 * Math.sin(t * 0.6)));
    return p;
  }
  if (bearing === "hips") {
    // The head down, and a shake of it
    p.upperL = [0.3, 0.72];
    p.upperR = [0.3, 0.72];
    p.foreL = [-0.25, -1.5, 0];
    p.foreR = [-0.25, -1.5, 0];
    p.headY = 0.3 * Math.sin(t * 5.2);
    p.headX = 0.48;
    p.lean = 0.12;
    p.shift = 0.5;
    return p;
  }
  if (bearing === "claps") {
    const beat = 0.5 + 0.5 * Math.sin(t * 13);
    p.upperL = [-0.5, 0.1];
    p.upperR = [-0.5, 0.1];
    p.foreL = [-1.3, 0, 0.42 + 0.3 * beat];
    p.foreR = [-1.3, 0, 0.42 + 0.3 * beat];
    p.headY = -0.35;
    p.headX = 0.1 + 0.1 * Math.max(0, Math.sin(t * 2.4));
    p.lean = 0.03;
    p.shift = 0.5;
    return p;
  }
  // Both arms up, and off the ground: a shorter one for a lead kept than for the win
  const beat = 0.5 + 0.5 * Math.sin(t * 4.4);
  const lift = 1.5 + 0.55 * beat;
  const shake = 0.12 * Math.sin(t * 9);
  p.upperL = [-0.2, lift];
  p.upperR = [-0.2, lift];
  p.foreL = [-0.2, 3.05 - lift + shake, 0];
  p.foreR = [-0.2, 3.05 - lift - shake, 0];
  p.headY = 0.15 * Math.sin(t * 2);
  p.headX = -0.18;
  p.lean = -0.04;
  p.shift = 0;
  p.jump = Math.max(0, Math.sin(t * 8.8)) * (bearing === "jumps" ? 0.16 : 0.08);
  p.fist = 1;
  return p;
}

const mix = (a: number, b: number, k: number) => a + (b - a) * k;
function blend(out: Pose, a: Pose, b: Pose, k: number): Pose {
  for (const key of ["upperL", "upperR", "foreL", "foreR"] as const) for (let i = 0; i < out[key].length; i++) out[key][i] = mix(a[key][i], b[key][i], k);
  for (const key of ["headY", "headX", "lean", "turn", "shift", "jump", "fist"] as const) out[key] = mix(a[key], b[key], k);
  return out;
}

const rotX = (v: THREE.Vector3, a: number) => v.set(v.x, v.y * Math.cos(a) - v.z * Math.sin(a), v.y * Math.sin(a) + v.z * Math.cos(a));
const rotY = (v: THREE.Vector3, a: number) => v.set(v.x * Math.cos(a) + v.z * Math.sin(a), v.y, -v.x * Math.sin(a) + v.z * Math.cos(a));
const rotZ = (v: THREE.Vector3, a: number) => v.set(v.x * Math.cos(a) - v.y * Math.sin(a), v.x * Math.sin(a) + v.y * Math.cos(a), v.z);

/** The part of the figure a driver has: its corners as they stand, and what each is */
interface Body {
  position: Float32Array;
  normal: Float32Array;
  /** Part, tone, the joint's share, the back's share */
  rig: Float32Array;
  index: number[];
}

let body: Body | null = null;
function bodyOf(): Body {
  if (body) return body;
  const g = buildNearFigureGeometry();
  const rigs = g.getAttribute("aRig");
  const from = g.getIndex()!;
  const to = new Map<number, number>();
  const index: number[] = [];
  const worn = (v: number) => WORN.has(Math.floor(rigs.getX(v) === HEAD ? -1 : rigs.getY(v)));
  for (let i = 0; i < from.count; i += 3) {
    const tri = [from.getX(i), from.getX(i + 1), from.getX(i + 2)];
    if (!tri.every(worn)) continue;
    for (const v of tri) {
      if (!to.has(v)) to.set(v, to.size);
      index.push(to.get(v)!);
    }
  }
  const take = (name: string, size: number) => {
    const a = g.getAttribute(name);
    const out = new Float32Array(to.size * size);
    for (const [v, k] of to) for (let c = 0; c < size; c++) out[k * size + c] = a.getComponent(v, c);
    return out;
  };
  body = { position: take("position", 3), normal: take("normal", 3), rig: take("aRig", 4), index };
  g.dispose();
  return body;
}

export class StandingDriver {
  readonly group = new THREE.Group();
  private readonly helmet = createDriverHelmet();
  private readonly geometry = new THREE.BufferGeometry();
  private readonly material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 });
  private readonly mesh: THREE.Mesh;
  private readonly from = still();
  private readonly to = still();
  private readonly now = still();
  private mood: DriverMood = "waits";
  private bearing: Bearing = "folds";
  /** Since the mood, and since the last change of bearing (s) */
  private moodS = 0;
  private bearingS = EASE_S;
  private timeS = 0;
  private readonly v = new THREE.Vector3();
  private readonly n = new THREE.Vector3();

  constructor() {
    const { position, normal, index } = bodyOf();
    this.geometry.setAttribute("position", new THREE.BufferAttribute(position.slice(), 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("normal", new THREE.BufferAttribute(normal.slice(), 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(position.length).fill(1), 3));
    this.geometry.setIndex(index);
    // (its arms go over its head: the bounds take that in, whatever the pose)
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.1, 0), 1.5);
    this.geometry.boundingBox = new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 2.5, 1));
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.name = "LC_StandingDriver";
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    // (drawn where the seated drivers' heads are left out)
    this.helmet.group.traverse((o) => o.layers.set(0));
    this.group.name = "LC_STANDING_DRIVER";
    this.group.add(this.mesh, this.helmet.group);
    this.setColours("#d8d8d8", "#1a1a1a", "#c0ff1f");
    this.pose("waits", true);
    this.update(0);
  }

  /** The livery's colours: the suit, its front panel, the gloves' trim, the helmet */
  setColours(primary: THREE.ColorRepresentation, secondary: THREE.ColorRepresentation, accent: THREE.ColorRepresentation): void {
    this.helmet.setColours(new THREE.Color(primary).getStyle(), new THREE.Color(secondary).getStyle(), new THREE.Color(accent).getStyle());
    const suit = new THREE.Color(primary);
    const panel = new THREE.Color(secondary);
    const glove = new THREE.Color(0x16181c);
    const shoe = new THREE.Color(0x101215);
    const c = this.geometry.getAttribute("color") as THREE.BufferAttribute;
    const { rig } = bodyOf();
    for (let i = 0; i < c.count; i++) {
      const tone = Math.floor(rig[i * 4 + 1]);
      const dark = 1 - (rig[i * 4 + 1] - tone);
      const of = tone === SKIN ? glove : tone === SHOES ? shoe : tone === JACKET_FRONT ? panel : suit;
      c.setXYZ(i, of.r * dark, of.g * dark, of.b * dark);
    }
    c.needsUpdate = true;
  }

  /** From here on the driver takes it like this; `atOnce`: without the move to it */
  pose(mood: DriverMood, atOnce = false): void {
    if (mood === this.mood && !atOnce) return;
    this.mood = mood;
    this.moodS = 0;
    if (!atOnce) return;
    this.bearing = bearingOf(mood, 0);
    this.bearingS = EASE_S;
  }

  update(dtS: number): void {
    this.timeS += dtS;
    this.moodS += dtS;
    this.bearingS += dtS;
    const bearing = bearingOf(this.mood, this.moodS);
    if (bearing !== this.bearing) {
      this.bearing = bearing;
      this.bearingS = 0;
      blend(this.from, this.now, this.now, 0);
    }
    const k = Math.min(1, this.bearingS / EASE_S);
    blend(this.now, this.from, poseOf(bearing, this.timeS, this.to), k * k * (3 - 2 * k));
    this.write(this.now);
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.helmet.dispose();
    this.group.removeFromParent();
  }

  private write(p: Pose): void {
    const { position, normal, rig } = bodyOf();
    const out = this.geometry.getAttribute("position") as THREE.BufferAttribute;
    const outN = this.geometry.getAttribute("normal") as THREE.BufferAttribute;
    const { v, n } = this;
    const stand = (y: number) => p.shift * (0.035 * Math.min(1, Math.max(0, y / WAIST_Y)) - 0.02 * Math.min(1, Math.max(0, (y - 0.95) / 0.55)));
    const about = (y: number, x: number, turn: (at: THREE.Vector3) => void) => {
      v.x -= x;
      v.y -= y;
      turn(v);
      v.x += x;
      v.y += y;
      turn(n);
    };
    for (let i = 0; i < out.count; i++) {
      v.fromArray(position, i * 3);
      n.fromArray(normal, i * 3);
      const part = rig[i * 4];
      const tone = Math.floor(rig[i * 4 + 1]);
      const bend = rig[i * 4 + 2];
      const spine = rig[i * 4 + 3];
      const arm = part >= 2 && part <= 5;
      if (arm) {
        const right = part >= 4;
        const side = right ? 1 : -1;
        const upper = right ? p.upperR : p.upperL;
        const fore = right ? p.foreR : p.foreL;
        if (tone === SKIN && v.y < 0.87) {
          v.x = mix(v.x, v.x + (v.x - FIGURE_ARM_X * side) * 0.9, p.fist);
          v.y = mix(v.y, 0.87 + (v.y - 0.87) * 0.62, p.fist);
        }
        v.x += side * (ARM_X - FIGURE_ARM_X);
        if (part === 3 || part === 5)
          about(ELBOW_Y, side * ARM_X, (at) => {
            rotX(at, fore[0] * bend);
            rotZ(at, side * fore[1] * bend);
            rotY(at, -side * fore[2] * bend);
          });
        about(SHOULDER_Y, side * ARM_X, (at) => {
          rotX(at, upper[0]);
          rotZ(at, side * upper[1]);
        });
        v.y += 0.035 * Math.min(1, Math.max(0, (Math.abs(upper[1]) - 1) / 1.2));
      }
      if (arm || part === TORSO)
        about(WAIST_Y, 0, (at) => {
          rotX(at, p.lean * spine);
          rotY(at, p.turn * spine);
        });
      if (part >= 6) {
        // The foot with no weight on it stands with its knee bent
        const side = part >= 8 ? 1 : -1;
        const loose = Math.max(0, -side * p.shift);
        if (part === 7 || part === 9) about(KNEE_Y, 0, (at) => rotX(at, 0.38 * loose * bend));
        about(HIP_Y, 0, (at) => rotX(at, -0.2 * loose));
      }
      v.y += p.jump;
      v.x += stand(v.y);
      out.setXYZ(i, v.x, v.y, v.z);
      outN.setXYZ(i, n.x, n.y, n.z);
    }
    out.needsUpdate = outN.needsUpdate = true;
    // The helmet on the neck, the neck on the back
    const h = this.helmet.group;
    h.rotation.set(p.headX, p.headY, 0, "YXZ");
    v.copy(HELMET).applyEuler(h.rotation);
    v.y += NECK_Y - WAIST_Y;
    rotX(v, p.lean);
    rotY(v, p.turn);
    v.y += WAIST_Y + p.jump;
    v.x += stand(NECK_Y);
    h.position.copy(v);
  }
}
