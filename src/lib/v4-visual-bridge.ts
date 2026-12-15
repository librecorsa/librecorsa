/**
 * The V4 car as it is drawn: what the car's rig reads (`updateFromTelemetry`, `WheelSeating`) made from the V4 sim's
 * own pose (`CarPoseSlot`, v4-sab-bridge.ts) instead of the TS car's, so the drawn body, its wheels, wishbones, steer,
 * spin, aero flaps and brake glow all move as the V4 car does.
 *
 * - The tyres (`tyres`, `TyreVisualState` in the rigs' order `VF_ORDER` = FR, FL, RR, RL): each hub in the car frame
 *   from V4's world hub height (`wheel_hub_y`) over the corner's mounting point (the TS car's `hubInCar` x and z, the
 *   same car's hardpoints) at V4's pose, as F12026CarSim's `syncTyreVisuals` makes them from its own wheels; the
 *   bottom of each tyre on the road under it where the road is within the tyre's radius, else the hub less it. The rig
 *   then seats each wheel on V4's own unsprung hub (`WheelSeating.hubs`).
 * - The telemetry (`telemetry`): the TS car's live one (read through, not copied), for everything the pose does not
 *   carry, with V4's steer (normalised,
 *   + right), speed, rpm, gear, pedals, aero mode and brake temperatures (telemetry order FL, FR, RL, RR, which is the
 *   sim's own wheel order), and the HUD's ERS readings when the HUD runtime gives them.
 *
 * The pose is drawn where the sim publishes it: no ride-height or CG offset is taken off here (the sim publishes the
 * car's model position, `model_position`).
 *
 * Nothing allocated per frame: one bridge per drawn car, its objects refreshed in place. No three.js import.
 */
import type { CarTelemetry } from "@/types/f1";
import type { TyreVisualState } from "./sim/simulator-car";
import type { GroundHit, GroundQuery } from "./sim/f12026-car/TrackColliderQuery";
import { AERO_MODE } from "./sim/transport/abi";

/** The rigs' tyre order (FR, FL, RR, RL) as the sim's wheels (FL, FR, RL, RR): F12026CarSim's `VF_ORDER` */
export const VF_ORDER = [1, 0, 3, 2] as const;

/** What the bridge reads of a V4 pose (`CarPoseSlot`) */
export interface V4PoseLike {
  readonly vel: ArrayLike<number>;
  steerAngle: number;
  speedKmh: number;
  rpm: number;
  throttle: number;
  brake: number;
  gear: number;
  activeAeroMode: number;
  /** Per wheel in the sim's order (FL, FR, RL, RR) */
  readonly wheelSpinRad: ArrayLike<number>;
  readonly wheelHubY: ArrayLike<number>;
  readonly brakeDiscTempC: ArrayLike<number>;
}

interface XYZ {
  x: number;
  y: number;
  z: number;
}
interface XYZW extends XYZ {
  w: number;
}

/** The TS car the bridge takes the corners' mounting points, tyre radii and the rest of the telemetry from */
export interface V4VisualBase {
  telemetry: CarTelemetry;
  tyreVisuals?: readonly TyreVisualState[];
  /** Road-wheel angle at full lock (rad) */
  maxSteerAngleRad: number;
}

/** The ERS readings the HUD runtime's telemetry carries */
export type V4HudReadings = Pick<CarTelemetry, "mgukPowerKw" | "ersBatteryPercent">;

const TWO_PI = Math.PI * 2;
/** A spin step past this (rad/s) is a respawn, not the wheel's turn */
const MAX_SPIN_RATE_RAD_S = 1000;

function newTyre(): TyreVisualState {
  return {
    loadedRadiusM: 0.33,
    verticalDeflectionM: 0,
    lateralForceN: 0,
    camberRad: 0,
    contactInCar: { x: 0, y: 0, z: 0 },
    hubInCar: { x: 0, y: 0, z: 0 },
    hubRateInCarMs: 0,
    onRoad: false,
    spinRad: 0,
    spinVelRadS: 0,
  };
}

export class V4VisualBridge {
  /** The rigs' tyres (FR, FL, RR, RL), refreshed by `update` */
  readonly tyres: readonly TyreVisualState[] = [newTyre(), newTyre(), newTyre(), newTyre()];
  /**
   * The telemetry the rig draws, refreshed by `update`; null until the first. V4's readings are its own fields, the rest
   * read through to the TS car's telemetry (its prototype): read fields, never spread or list its keys
   */
  telemetry: CarTelemetry | null = null;
  private telemetryOf: CarTelemetry | null = null;
  /** The car's spin for a wheel with no spin of its own (rad): the rear left's */
  wheelRotationRad = 0;
  /** The bridge's own brake temperatures (the TS car's array is never written) */
  private readonly brakeTempsC: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastSpin = new Float64Array(4);
  private hasLastSpin = false;
  /** (the query fills it in; no surface table imported for it, so no three.js comes with this module) */
  private readonly hit = { height: 0, nx: 0, ny: 1, nz: 0, surface: "road", grip: 1, props: null, source: "" } as unknown as GroundHit;

  /** The next update starts the wheels' spin rates over (a respawn, a new car) */
  reset(): void {
    this.hasLastSpin = false;
  }

  /**
   * Refreshes `tyres`, `telemetry` and `wheelRotationRad` from V4's pose drawn at `pos` / `quat`. False (nothing
   * usable written) when the TS car gives no corner mounting points (`tyreVisuals` with `hubInCar`)
   */
  update(pose: V4PoseLike, pos: XYZ, quat: XYZW, base: V4VisualBase, ground: GroundQuery | null, dtS: number, hud?: V4HudReadings | null): boolean {
    const src = base.tyreVisuals;
    if (!src || src.length < 4) return false;
    for (let k = 0; k < 4; k++) if (!src[k].hubInCar) return false;
    const { x: qx, y: qy, z: qz, w: qw } = quat;
    // The car's up in the world (the rotation's +Y)
    const upX = 2 * (qx * qy - qw * qz);
    const upY = 1 - 2 * (qx * qx + qz * qz);
    const upZ = 2 * (qy * qz + qw * qx);
    const upClamped = Math.max(0.5, upY);
    const rate = dtS > 0 && Number.isFinite(dtS) ? 1 / dtS : 0;
    for (let k = 0; k < 4; k++) {
      const i = VF_ORDER[k];
      const from = src[k];
      const out = this.tyres[k] as TyreVisualState & { contactInCar: XYZ; hubInCar: XYZ };
      const hp = from.hubInCar!;
      // The corner's mounting point in the world at the drawn pose (y 0 in the car frame)
      const wx = pos.x + rotX(qx, qy, qz, qw, hp.x, hp.z);
      const wy = pos.y + rotY(qx, qy, qz, qw, hp.x, hp.z);
      const wz = pos.z + rotZ(qx, qy, qz, qw, hp.x, hp.z);
      // The tyre's undeflected radius as the TS car has it (its loaded radius and deflection back together)
      const r0 = Math.max(0.1, (from.loadedRadiusM > 0 ? from.loadedRadiusM : 0.33) + Math.max(0, from.verticalDeflectionM));
      const hubWorldY = pose.wheelHubY[i];
      out.hubInCar.x = hp.x;
      out.hubInCar.z = hp.z;
      out.hubInCar.y = (hubWorldY - wy) / upClamped;
      out.hubRateInCarMs = 0;
      // The bottom of the tyre: on the road under the hub while the road is within the tyre's radius
      let bottomY = hubWorldY - r0;
      let onRoad = false;
      if (ground) {
        // (the hub's world x / z: the mounting point carried along the car's up to the hub)
        const lift = out.hubInCar.y;
        const hx = wx + upX * lift;
        const hz = wz + upZ * lift;
        if (ground.query(hx, hz, hubWorldY + 0.5, this.hit) && (hubWorldY - this.hit.height) * Math.max(0.5, this.hit.ny) < r0) {
          bottomY = this.hit.height;
          onRoad = true;
        }
      }
      out.contactInCar.x = hp.x;
      out.contactInCar.z = hp.z;
      out.contactInCar.y = (bottomY - wy) / upClamped;
      out.onRoad = onRoad;
      out.loadedRadiusM = onRoad ? Math.max(0.05, hubWorldY - bottomY) : r0;
      out.verticalDeflectionM = onRoad ? Math.max(0, r0 - (hubWorldY - bottomY)) : 0;
      out.camberRad = from.camberRad;
      out.lateralForceN = 0;
      out.carcassDeflectionXM = 0;
      out.carcassDeflectionYM = 0;
      const spin = pose.wheelSpinRad[i];
      if (this.hasLastSpin && rate > 0) {
        let d = (spin - this.lastSpin[i]) % TWO_PI;
        if (d > Math.PI) d -= TWO_PI;
        else if (d < -Math.PI) d += TWO_PI;
        const w = d * rate;
        out.spinVelRadS = Math.abs(w) < MAX_SPIN_RATE_RAD_S ? w : 0;
      } else {
        out.spinVelRadS = 0;
      }
      this.lastSpin[i] = spin;
      out.spinRad = spin;
    }
    this.hasLastSpin = true;
    this.wheelRotationRad = pose.wheelSpinRad[2];
    // The telemetry: V4's own readings over the TS car's live telemetry (its prototype: read through, never copied,
    // so every other field is the TS car's as it is now)
    if (this.telemetryOf !== base.telemetry || this.telemetry === null) {
      this.telemetryOf = base.telemetry;
      this.telemetry = Object.create(base.telemetry) as CarTelemetry;
    }
    const t = this.telemetry;
    t.speedKmh = pose.speedKmh;
    t.speedMs = pose.speedKmh / 3.6;
    t.rpm = pose.rpm;
    t.gear = pose.gear;
    t.throttle = pose.throttle;
    t.brake = pose.brake;
    t.steering = steeringOf(pose.steerAngle, base.maxSteerAngleRad);
    t.activeAeroMode = pose.activeAeroMode === AERO_MODE.X_MODE ? "X_MODE" : "Z_MODE";
    // Telemetry order (FL, FR, RL, RR) is the sim's wheel order
    for (let j = 0; j < 4; j++) this.brakeTempsC[j] = Math.round(pose.brakeDiscTempC[j]);
    t.brakeTempsC = this.brakeTempsC;
    t.mgukPowerKw = hud ? hud.mgukPowerKw : base.telemetry.mgukPowerKw;
    t.ersBatteryPercent = hud ? hud.ersBatteryPercent : base.telemetry.ersBatteryPercent;
    return true;
  }
}

/** V4's road-wheel steer (rad, + left: the sim's) as telemetry's steering (−1..1, + right) */
export function steeringOf(steerAngleRad: number, maxSteerAngleRad: number): number {
  if (!Number.isFinite(steerAngleRad) || !(maxSteerAngleRad > 1e-3)) return 0;
  return Math.max(-1, Math.min(1, -steerAngleRad / maxSteerAngleRad));
}

/** The car's forward (+Z) and left (+X) speeds (m/s) from a world velocity and the car's rotation */
export function bodyVelocity(vel: ArrayLike<number>, q: XYZW, out: { vxMs: number; vyMs: number }): void {
  const { x, y, z, w } = q;
  // The rotation's +Z and +X in the world
  const fx = 2 * (x * z + w * y);
  const fy = 2 * (y * z - w * x);
  const fz = 1 - 2 * (x * x + y * y);
  const lx = 1 - 2 * (y * y + z * z);
  const ly = 2 * (x * y + w * z);
  const lz = 2 * (x * z - w * y);
  out.vxMs = vel[0] * fx + vel[1] * fy + vel[2] * fz;
  out.vyMs = vel[0] * lx + vel[1] * ly + vel[2] * lz;
}

// The car-frame point (px, 0, pz) rotated by q, one world axis each
function rotX(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return (1 - 2 * (y * y + z * z)) * px + 2 * (x * z + w * y) * pz;
}
function rotY(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return 2 * (x * y + w * z) * px + 2 * (y * z - w * x) * pz;
}
function rotZ(x: number, y: number, z: number, w: number, px: number, pz: number): number {
  return 2 * (x * z - w * y) * px + (1 - 2 * (x * x + y * y)) * pz;
}
