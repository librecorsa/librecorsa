/**
 * The player's car as an online room reads it (drive-session.ts: the state packet the others draw, the race's progress,
 * contact, race control's and the guard's inputs): V4's car while it drives the drawn one (`?sim=v4`), else the TS car,
 * read the same way for both. One frame's reading is a plain record, so nothing read online mixes the two cars.
 *
 * No DOM, no three.js.
 */
import { wheelRpmAtSpeed, wheelRpmOf } from "./car-pose";

/** What is read of the TS car (`SimulatorCar`) */
export interface OnlineTsCar {
  readonly worldPosition: { readonly x: number; readonly y: number; readonly z: number };
  readonly worldQuaternion: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  readonly worldVelocity?: { readonly x: number; readonly y: number; readonly z: number } | null;
  readonly vxMs: number;
  readonly vyMs: number;
  /** + right */
  readonly yawRateRadS: number;
  /** -1…1, + right */
  readonly steerAngleNorm: number;
  readonly wheels: readonly { readonly spinVel: number }[];
  readonly sMeters: number;
  readonly telemetry: { readonly speedKmh: number; readonly throttle: number; readonly brake: number; readonly offTrack: boolean };
}

/** What is read of V4's car (`V4PlaySession.pose`, its drawn telemetry, its place on the lap) */
export interface OnlineV4Car {
  /** Car 0's pose slot: V4's yaw rate is + left */
  readonly pose: {
    readonly valid: boolean;
    readonly pos: ArrayLike<number>;
    readonly quat: ArrayLike<number>;
    readonly vel: ArrayLike<number>;
    readonly yawRate: number;
  };
  /** Its drawn telemetry (v4-visual-bridge.ts): steering -1…1 + right, as the TS car's */
  readonly telemetry: { readonly speedKmh: number; readonly throttle: number; readonly brake: number; readonly offTrack: boolean; readonly steering: number };
  /** Its place on the lap (the page's projection of its pose, as V4's lap clock reads it) */
  readonly trackS: number;
  /** Its wheels' spin rates (rad/s, FL FR RL RR) when the rig drew its tyres; else they roll at its speed */
  readonly wheelSpinRadS?: ArrayLike<number> | null;
}

export interface OnlineCarReading {
  /** Read from V4's car */
  fromV4: boolean;
  readonly pos: { x: number; y: number; z: number };
  readonly quat: { x: number; y: number; z: number; w: number };
  readonly vel: { x: number; y: number; z: number };
  /** Forward speed (m/s, signed) */
  vxMs: number;
  /** + right */
  yawRateRadS: number;
  /** -1…1, + right */
  steerNorm: number;
  readonly wheelRpms: [number, number, number, number];
  speedKmh: number;
  throttle: number;
  brake: number;
  offTrack: boolean;
  trackS: number;
}

export function newOnlineCarReading(): OnlineCarReading {
  return {
    fromV4: false,
    pos: { x: 0, y: 0, z: 0 },
    quat: { x: 0, y: 0, z: 0, w: 1 },
    vel: { x: 0, y: 0, z: 0 },
    vxMs: 0,
    yawRateRadS: 0,
    steerNorm: 0,
    wheelRpms: [0, 0, 0, 0],
    speedKmh: 0,
    throttle: 0,
    brake: 0,
    offTrack: false,
    trackS: 0,
  };
}

const finite = (v: number, or = 0): number => (Number.isFinite(v) ? v : or);

/** (x, y, z) turned by the unit quaternion q, into `out` */
function rotate(q: { x: number; y: number; z: number; w: number }, x: number, y: number, z: number, out: { x: number; y: number; z: number }): void {
  const tx = 2 * (q.y * z - q.z * y);
  const ty = 2 * (q.z * x - q.x * z);
  const tz = 2 * (q.x * y - q.y * x);
  out.x = x + q.w * tx + (q.y * tz - q.z * ty);
  out.y = y + q.w * ty + (q.z * tx - q.x * tz);
  out.z = z + q.w * tz + (q.x * ty - q.y * tx);
}

const fwd = { x: 0, y: 0, z: 0 };

/**
 * The car an online room reads this frame, into `out`: V4's (`v4`, given while V4 drives the drawn car and its pose
 * slot is valid) or the TS car's. Returns `out`
 */
export function readOnlineCar(out: OnlineCarReading, ts: OnlineTsCar, v4: OnlineV4Car | null): OnlineCarReading {
  const p = v4?.pose;
  if (v4 && p && p.valid && Number.isFinite(p.pos[0] + p.pos[1] + p.pos[2] + p.quat[0] + p.quat[1] + p.quat[2] + p.quat[3])) {
    out.fromV4 = true;
    out.pos.x = p.pos[0];
    out.pos.y = p.pos[1];
    out.pos.z = p.pos[2];
    out.quat.x = p.quat[0];
    out.quat.y = p.quat[1];
    out.quat.z = p.quat[2];
    out.quat.w = p.quat[3];
    out.vel.x = finite(p.vel[0]);
    out.vel.y = finite(p.vel[1]);
    out.vel.z = finite(p.vel[2]);
    rotate(out.quat, 0, 0, 1, fwd);
    out.vxMs = out.vel.x * fwd.x + out.vel.y * fwd.y + out.vel.z * fwd.z;
    out.yawRateRadS = -finite(p.yawRate);
    const t = v4.telemetry;
    out.steerNorm = Math.max(-1, Math.min(1, finite(t.steering)));
    out.speedKmh = finite(t.speedKmh);
    out.throttle = finite(t.throttle);
    out.brake = finite(t.brake);
    out.offTrack = t.offTrack === true;
    out.trackS = finite(v4.trackS);
    const spin = v4.wheelSpinRadS;
    for (let i = 0; i < 4; i++) out.wheelRpms[i] = spin && spin.length > i ? wheelRpmOf(finite(spin[i])) : wheelRpmAtSpeed(out.speedKmh);
    return out;
  }
  out.fromV4 = false;
  out.pos.x = ts.worldPosition.x;
  out.pos.y = ts.worldPosition.y;
  out.pos.z = ts.worldPosition.z;
  const q = ts.worldQuaternion;
  out.quat.x = q.x;
  out.quat.y = q.y;
  out.quat.z = q.z;
  out.quat.w = q.w;
  if (ts.worldVelocity) {
    out.vel.x = ts.worldVelocity.x;
    out.vel.y = ts.worldVelocity.y;
    out.vel.z = ts.worldVelocity.z;
  } else rotate(q, ts.vyMs, 0, ts.vxMs, out.vel);
  out.vxMs = ts.vxMs;
  out.yawRateRadS = ts.yawRateRadS;
  out.steerNorm = ts.steerAngleNorm;
  for (let i = 0; i < 4; i++) out.wheelRpms[i] = wheelRpmOf(ts.wheels[i]?.spinVel ?? 0);
  out.speedKmh = ts.telemetry.speedKmh;
  out.throttle = ts.telemetry.throttle;
  out.brake = ts.telemetry.brake;
  out.offTrack = ts.telemetry.offTrack;
  out.trackS = ts.sMeters;
  return out;
}
