import * as THREE from "three";

/**
 * How the city's people move (city-people.ts): a walk, a run, a stand and a stand with a phone, worked out from each
 * figure's own joints and baked as one matrix a bone a frame, for the animation texture the vertex shader reads.
 *
 * The walk and the run are in place: a planted foot goes back at exactly the speed the body goes on, so that a figure
 * moved `stride` metres in a cycle doesn't slide. Model space: y up, +z ahead, +x to the figure's left, its feet on 0.
 */

/** The bones of a figure, each after its parent */
export const BONES = [
  "hips", "spine", "chest", "neck", "head",
  "armL", "foreL", "handL", "armR", "foreR", "handR",
  "thighL", "shinL", "footL", "toeL", "thighR", "shinR", "footR", "toeR",
] as const;
export const BONE_COUNT = BONES.length;
export const PARENT = [-1, 0, 1, 2, 3, 2, 5, 6, 2, 8, 9, 0, 11, 12, 13, 0, 15, 16, 17] as const;
const B = Object.fromEntries(BONES.map((n, i) => [n, i])) as Record<(typeof BONES)[number], number>;

export type ClipName = "walk" | "run" | "idle" | "phone";
export const CLIPS: Readonly<Record<ClipName, { from: number; frames: number }>> = {
  walk: { from: 0, frames: 32 },
  run: { from: 32, frames: 24 },
  idle: { from: 56, frames: 32 },
  phone: { from: 88, frames: 32 },
};
export const FRAMES = 120;
/** A stand's cycle (s) */
export const IDLE_S = 7;

/** The share of a cycle a foot is on the ground */
export const DUTY = { walk: 0.62, run: 0.36 } as const;
/** How far the body comes in one cycle, in the leg's own length */
const STRIDE_LEGS = { walk: 1.6, run: 2.9 } as const;
/** The heel behind the ankle (m) */
export const HEEL_M = 0.055;

export interface Figure {
  /** x, y, z of each bone's joint, standing with the arms out (m) */
  joints: ArrayLike<number>;
}

/** The hip's height over the ankle: the length that walks */
export const legLength = (f: Figure): number => f.joints[B.thighL * 3 + 1] - f.joints[B.footL * 3 + 1];
/** How far a cycle of the walk or the run brings this figure (m) */
export const strideOf = (f: Figure, clip: "walk" | "run"): number => legLength(f) * STRIDE_LEGS[clip];

const smooth = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (t: number) => Math.min(Math.max(t, 0), 1);
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const turn = (axis: THREE.Vector3, rad: number) => new THREE.Quaternion().setFromAxisAngle(axis, rad);

/** One pose: the joints' rest places, a turn a bone, and where the hips go */
class Pose {
  readonly rest = Array.from({ length: BONE_COUNT }, () => new THREE.Vector3());
  readonly at = Array.from({ length: BONE_COUNT }, () => new THREE.Vector3());
  readonly q = Array.from({ length: BONE_COUNT }, () => new THREE.Quaternion());
  readonly hips = new THREE.Vector3();
  private readonly v = new THREE.Vector3();

  constructor(joints: ArrayLike<number>) {
    for (let i = 0; i < BONE_COUNT; i++) this.rest[i].fromArray(joints as number[], i * 3);
  }

  /** A bone's joint from its parent's turn (parents first) */
  place(i: number): THREE.Vector3 {
    const p = PARENT[i];
    if (p < 0) return this.at[i].copy(this.rest[i]).add(this.hips);
    return this.at[i].copy(this.rest[i]).sub(this.rest[p]).applyQuaternion(this.q[p]).add(this.at[p]);
  }

  /** The way a bone points at rest: to the joint after it */
  along(i: number, next: number, out: THREE.Vector3): THREE.Vector3 {
    return out.copy(this.rest[next]).sub(this.rest[i]).normalize();
  }

  /** A bone turned, from how it hangs after `from`, so that it points along `dir` */
  aim(i: number, next: number, dir: THREE.Vector3, from: THREE.Quaternion): void {
    const now = this.along(i, next, this.v).applyQuaternion(from);
    this.q[i].setFromUnitVectors(now, dir).multiply(from);
  }

  write(out: Float32Array, at: number): void {
    const m = new THREE.Matrix4();
    for (let i = 0; i < BONE_COUNT; i++) {
      this.place(i);
      m.makeRotationFromQuaternion(this.q[i]);
      this.v.copy(this.rest[i]).applyQuaternion(this.q[i]);
      const e = m.elements;
      const k = at + i * 12;
      // Three rows of a 3 x 4 matrix: a turn about the rest joint, then to where the joint is
      for (let row = 0; row < 3; row++) {
        out[k + row * 4] = e[row];
        out[k + row * 4 + 1] = e[4 + row];
        out[k + row * 4 + 2] = e[8 + row];
        out[k + row * 4 + 3] = this.at[i].getComponent(row) - this.v.getComponent(row);
      }
    }
  }
}

/** An arm hanging: `out` from the side, `swing` forward and `bend` at the elbow (rad) */
function arm(pose: Pose, side: 1 | -1, out: number, swing: number, bend: number, inward = 0): void {
  const [upper, fore, hand] = side === 1 ? [B.armL, B.foreL, B.handL] : [B.armR, B.foreR, B.handR];
  const dir = new THREE.Vector3(side * Math.sin(out), -Math.cos(out) * Math.cos(swing), Math.cos(out) * Math.sin(swing)).normalize();
  const chest = pose.q[B.chest];
  pose.aim(upper, fore, dir.applyQuaternion(chest), chest);
  const lower = new THREE.Vector3(side * Math.sin(out * 0.5 - inward), -Math.cos(swing + bend), Math.sin(swing + bend)).normalize();
  pose.aim(fore, hand, lower.applyQuaternion(chest), pose.q[upper]);
  pose.q[hand].copy(pose.q[fore]);
}

/** A leg bent so that its ankle is at `ankle`, the knee forward, the foot pitched by `pitch` (rad, + toes up) */
function leg(pose: Pose, side: 1 | -1, ankle: THREE.Vector3, pitch: number): void {
  const [thigh, shin, foot, toe] = side === 1 ? [B.thighL, B.shinL, B.footL, B.toeL] : [B.thighR, B.shinR, B.footR, B.toeR];
  const hip = pose.place(thigh).clone();
  const a = pose.rest[thigh].distanceTo(pose.rest[shin]);
  const b = pose.rest[shin].distanceTo(pose.rest[foot]);
  const u = ankle.clone().sub(hip);
  const d = Math.min(Math.max(u.length(), Math.abs(a - b) + 1e-3), a + b - 1e-4);
  u.normalize();
  const pole = Z.clone().addScaledVector(u, -u.z).normalize();
  const cos = Math.min(Math.max((a * a + d * d - b * b) / (2 * a * d), -1), 1);
  const knee = hip.clone().addScaledVector(u, a * cos).addScaledVector(pole, a * Math.sqrt(1 - cos * cos));
  pose.aim(thigh, shin, knee.clone().sub(hip).normalize(), pose.q[B.hips]);
  pose.aim(shin, foot, hip.addScaledVector(u, d).sub(knee).normalize(), pose.q[thigh]);
  pose.q[foot].copy(turn(X, -pitch));
  // (the toes stay flat on the ground while the heel rises)
  pose.q[toe].copy(pitch < 0 ? new THREE.Quaternion() : pose.q[foot]);
}

/** How a gait's feet go: where an ankle is and how its foot is pitched at `p` (0..1) of the cycle, the heel down at 0 */
function footAt(f: Figure, pose: Pose, side: 1 | -1, clip: "walk" | "run", p: number, out: THREE.Vector3): number {
  const [foot, toe] = side === 1 ? [B.footL, B.toeL] : [B.footR, B.toeR];
  const duty = DUTY[clip];
  const stride = strideOf(f, clip);
  const run = clip === "run";
  const ankle = pose.rest[foot];
  const heel = new THREE.Vector3(ankle.x, 0, ankle.z - HEEL_M);
  const ball = new THREE.Vector3(pose.rest[toe].x, 0, pose.rest[toe].z);
  const strike = run ? 0.06 : 0.3;
  const push = run ? -0.95 : -0.65;
  // The planted place goes back under the body as fast as the body goes on; feet come down a little nearer the middle
  // than they are apart at rest
  const planted = (at: number, pitch: number, into: THREE.Vector3) => {
    const pivot = pitch > 0 ? heel : ball;
    into.copy(ankle).sub(pivot).applyQuaternion(turn(X, -pitch)).add(pivot);
    into.z += stride * (duty * (run ? 0.42 : 0.5) - at);
    into.x = ankle.x * 0.85;
    return into;
  };
  const pitchDown = (at: number) => {
    const t = at / duty;
    if (t < 0.18) return strike * (1 - t / 0.18);
    const off = run ? 0.45 : 0.62;
    return t > off ? push * smooth((t - off) / (1 - off)) : 0;
  };
  if (p < duty) {
    const pitch = pitchDown(p);
    planted(p, pitch, out);
    return pitch;
  }
  const t = (p - duty) / (1 - duty);
  const from = planted(duty, push, new THREE.Vector3());
  const to = planted(0, strike, new THREE.Vector3());
  // (ahead a little fast, then settling: the leg swings, it isn't carried)
  const e = smooth(t);
  out.lerpVectors(from, to, e);
  out.y += Math.sin(Math.PI * Math.min(t * 1.15, 1)) * (run ? 0.2 : 0.055);
  if (run) out.z -= Math.sin(Math.PI * t) * 0.14;
  return t < 0.6 ? push * (1 - smooth(t / 0.6)) * 1 : strike * smooth((t - 0.6) / 0.4);
}

/** Where the hips are in a frame of a gait, before the legs' reach has its say */
function hipsWanted(clip: "walk" | "run", p: number): number {
  // Walking is highest over the standing leg, running lowest
  return clip === "walk" ? -0.028 - 0.017 * Math.cos(4 * Math.PI * (p - 0.03)) : -0.07 + 0.045 * -Math.cos(4 * Math.PI * (p - DUTY.run / 2));
}

/** The highest the hips can be with both ankles where they are (m, against rest) */
function reach(pose: Pose, ankles: readonly THREE.Vector3[]): number {
  let highest = Infinity;
  for (const [side, ankle] of ankles.entries()) {
    const thigh = side === 0 ? B.thighL : B.thighR;
    const shin = side === 0 ? B.shinL : B.shinR;
    const foot = side === 0 ? B.footL : B.footR;
    const long = (pose.rest[thigh].distanceTo(pose.rest[shin]) + pose.rest[shin].distanceTo(pose.rest[foot])) * 0.997;
    const h = pose.rest[thigh];
    const flat = (ankle.x - h.x) ** 2 + (ankle.z - h.z) ** 2;
    highest = Math.min(highest, ankle.y + Math.sqrt(Math.max(long * long - flat, 0.01)) - h.y);
  }
  return highest;
}

function gait(f: Figure, clip: "walk" | "run", out: Float32Array): void {
  const { from, frames } = CLIPS[clip];
  const pose = new Pose(f.joints);
  const run = clip === "run";
  const ankles = [new THREE.Vector3(), new THREE.Vector3()];
  const pitches = [0, 0];
  const feet = (i: number) => {
    const p = i / frames;
    pitches[0] = footAt(f, pose, 1, clip, p, ankles[0]);
    pitches[1] = footAt(f, pose, -1, clip, (p + 0.5) % 1, ankles[1]);
    return p;
  };
  // The hips' height round the cycle: as wanted, lower where a leg would have to stretch, and smoothed
  const most = Array.from({ length: frames }, (_, i) => reach((feet(i), pose), ankles));
  let height = most.map((m, i) => Math.min(hipsWanted(clip, i / frames), m));
  for (let pass = 0; pass < 2; pass++) height = height.map((h, i) => Math.min((height[(i + frames - 1) % frames] + 2 * h + height[(i + 1) % frames]) / 4, most[i]));
  for (let i = 0; i < frames; i++) {
    const p = feet(i);
    const c = Math.cos(2 * Math.PI * p);
    const s = Math.sin(2 * Math.PI * p);
    pose.hips.set(run ? 0.008 * s : 0.018 * s, height[i], 0);
    // The hips turn with the leg that goes ahead, the shoulders against them
    pose.q[B.hips].copy(turn(Y, -(run ? 0.12 : 0.07) * c)).multiply(turn(Z, 0.035 * s)).multiply(turn(X, run ? 0.08 : 0.02));
    pose.q[B.spine].copy(turn(Y, -0.02 * c)).multiply(turn(X, run ? 0.14 : 0.035));
    pose.q[B.chest].copy(turn(Y, (run ? 0.16 : 0.09) * c)).multiply(turn(X, run ? 0.19 : 0.045));
    pose.q[B.neck].copy(turn(Y, 0.02 * c)).multiply(turn(X, run ? 0.1 : 0.03));
    pose.q[B.head].copy(turn(X, run ? 0.02 : 0.015 * Math.cos(4 * Math.PI * p)));
    for (let k = 0; k < 4; k++) pose.place(k);
    // The left leg leads at 0, so the right arm does: the left one is back
    const swing = (run ? 0.75 : 0.34) * c;
    arm(pose, 1, run ? 0.2 : 0.13, -swing + (run ? 0.1 : 0.03), run ? 1.5 - 0.25 * c : 0.28 - 0.18 * c);
    arm(pose, -1, run ? 0.2 : 0.13, swing + (run ? 0.1 : 0.03), run ? 1.5 + 0.25 * c : 0.28 + 0.18 * c);
    leg(pose, 1, ankles[0], pitches[0]);
    leg(pose, -1, ankles[1], pitches[1]);
    pose.write(out, (from + i) * BONE_COUNT * 12);
  }
}

function stand(f: Figure, clip: "idle" | "phone", out: Float32Array): void {
  const { from, frames } = CLIPS[clip];
  const pose = new Pose(f.joints);
  const ankles = [pose.rest[B.footL].clone(), pose.rest[B.footR].clone()];
  ankles[0].x *= 0.95;
  ankles[1].x *= 0.95;
  for (let i = 0; i < frames; i++) {
    const a = (2 * Math.PI * i) / frames;
    const breath = Math.sin(a * 2);
    const phone = clip === "phone";
    const shift = Math.sin(a) * (phone ? 0.01 : 0.022);
    pose.hips.set(shift, -0.012 - Math.abs(shift) * 0.15, 0);
    pose.q[B.hips].copy(turn(Z, -shift * 1.4));
    pose.q[B.spine].copy(turn(Z, shift * 0.6)).multiply(turn(X, 0.01));
    pose.q[B.chest].copy(turn(Z, shift * 0.9)).multiply(turn(X, 0.012 * breath + (phone ? 0.06 : 0)));
    pose.q[B.neck].copy(pose.q[B.chest]).multiply(turn(X, phone ? 0.22 : 0));
    // Looks about now and then; with a phone, down at it
    const look = phone ? 0.04 * Math.sin(a) : 0.5 * Math.sin(a + 0.6) * Math.max(Math.sin(a * 2), 0) - 0.12 * Math.sin(a * 3);
    pose.q[B.head].copy(turn(Y, look)).multiply(turn(X, phone ? 0.42 : 0.02 * Math.sin(a * 3)));
    for (let k = 0; k < 4; k++) pose.place(k);
    if (phone) {
      arm(pose, -1, 0.16, 0.34, 1.55 + 0.03 * breath, 0.3);
      arm(pose, 1, 0.14, 0.02 + 0.015 * breath, 0.18);
    } else {
      arm(pose, 1, 0.12 + 0.01 * breath, 0.02 + 0.03 * Math.sin(a), 0.16);
      arm(pose, -1, 0.12 + 0.01 * breath, 0.02 - 0.03 * Math.sin(a), 0.2);
    }
    const low = Math.min(reach(pose, ankles), pose.hips.y);
    pose.hips.y = low;
    for (let k = 0; k < 4; k++) pose.place(k);
    leg(pose, 1, ankles[0], 0);
    leg(pose, -1, ankles[1], 0);
    pose.write(out, (from + i) * BONE_COUNT * 12);
  }
}

/** All the clips of one figure: FRAMES x BONE_COUNT matrices of 12 numbers (rows of 3 x 4) */
export function bakeClips(f: Figure, out = new Float32Array(FRAMES * BONE_COUNT * 12)): Float32Array {
  gait(f, "walk", out);
  gait(f, "run", out);
  stand(f, "idle", out);
  stand(f, "phone", out);
  return out;
}
