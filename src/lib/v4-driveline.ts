/**
 * What the car's sounds need of its driveline and V4 publishes none of, worked out from what it does publish, each by
 * the physics' own rule:
 *
 * - the driven shafts' torque (Nm, − on the overrun): the engine's (v4-turbo.ts) and the motor's through the gearing.
 *   It leaves out the engine's own inertia and the clutch, which is near enough for a gear whine's level: no gauge
 *   shows it, and nothing drives by it;
 * - the motor's speed on a car that has it on the gearbox;
 * - the car running on its motor alone, the engine off, out of its pit box (`ERSData.pitLaneElectric`: V4 does it, by
 *   the rule here, and says nothing);
 * - the dirt on each tyre: picked up off the road, and shed on it.
 *
 * By the sim's clock: a pause or a replay holds it all. It makes no object a frame. No three.js import.
 */
import { advanceTreadDirt } from "./sim/ac-tyre";
import type { CarPhysicsConfig } from "./sim/f12026-car/F12026CarConfig";

/**
 * `V4Driveline.in`: the sim's time (s), speed (km/h), gear, engine speed (rpm), the battery's charge (0..1), the wheels
 * on the pit lane, the engine stalled (0 / 1), the driven shafts' speed (rad/s), the motor's power at the crank (kW,
 * − charging), the engine's torque (Nm)
 */
export const DRIVE_IN = { TIME: 0, SPEED_KMH: 1, GEAR: 2, RPM: 3, SOC: 4, PIT_WHEELS: 5, STALLED: 6, SHAFT_RAD_S: 7, MOTOR_KW: 8, ENGINE_NM: 9 } as const;
/** `V4Driveline.out`: the driven shafts' torque (Nm), the motor's speed (rpm) */
export const DRIVE_OUT = { SHAFT_NM: 0, MOTOR_RPM: 1 } as const;
/** `state`: the time and speed at the last step, the time at a steady speed on the motor alone */
const AT = 0;
const KMH = 1;
const STEADY_S = 2;
/** A longer gap in the sim's time is a new start */
const GAP_MAX_S = 2;
/** The speed holds steady under this (m/s²): VehiclePhysics.ts, "Electric running" */
const STEADY_MS2 = 0.6;
/** The slowest the crank is taken to turn, for a torque from a power (rad/s): the physics' own floor */
const OMEGA_MIN = 50;
const RADS2RPM = 30 / Math.PI;

export class V4Driveline {
  readonly in = new Float64Array(10);
  readonly out = new Float64Array(2);
  /** Each tyre's dirt (0..1; FL, FR, RL, RR) */
  readonly dirt: [number, number, number, number] = [0, 0, 0, 0];
  /** The car runs on its motor alone, the engine off */
  electric = false;
  /** The driver works the clutch: such a car never leaves its box on the motor alone */
  manualClutch = false;
  private readonly state = new Float64Array(3);
  private fired = false;
  private fresh = true;

  constructor(
    private readonly cfg: CarPhysicsConfig,
    /** The motor sits on the gearbox, behind the clutch (`CarSimProfile.motorOnGearbox`) */
    readonly motorOnGearbox: boolean
  ) {}

  /** The car was put down again: the next step starts over, on clean tyres */
  reset(): void {
    this.fresh = true;
  }

  /** Before the turbo's step (an engine that is off makes no boost); with each wheel's surface and marbles for the dirt */
  begin(surfaces: ArrayLike<string>, marbles: ArrayLike<number> | null): void {
    const i = this.in;
    const s = this.state;
    const dt = i[DRIVE_IN.TIME] - s[AT];
    if (this.fresh || !(dt >= 0 && dt <= GAP_MAX_S)) {
      this.fresh = false;
      this.electric = this.fired = false;
      s[STEADY_S] = 0;
      this.dirt.fill(0);
      this.runElectric(0);
    } else if (dt > 0) {
      this.runElectric(dt);
      const v = i[DRIVE_IN.SPEED_KMH] / 3.6;
      for (let w = 0; w < 4; w++) this.dirt[w] = advanceTreadDirt(this.dirt[w], surfaces[w], v, dt, marbles ? marbles[w] : 0);
    }
    s[AT] = i[DRIVE_IN.TIME];
    s[KMH] = i[DRIVE_IN.SPEED_KMH];
  }

  /** VehiclePhysics.ts, "Electric running", as V4 has it (lc-sim's drivetrain.rs) */
  private runElectric(dt: number): void {
    const rule = this.cfg.ers.pitLaneElectric;
    if (!rule) {
      this.electric = this.cfg.electricDrive?.electricOnly === true;
      return;
    }
    const i = this.in;
    const s = this.state;
    const kmh = i[DRIVE_IN.SPEED_KMH];
    const inPit = i[DRIVE_IN.PIT_WHEELS] >= 2;
    const soc = i[DRIVE_IN.SOC];
    if (!inPit) this.fired = false;
    if (this.electric && dt > 0) {
      s[STEADY_S] = kmh >= rule.cruiseKmh && Math.abs(kmh - s[KMH]) / 3.6 / dt < STEADY_MS2 ? s[STEADY_S] + dt : 0;
      if (s[STEADY_S] >= rule.cruiseS || kmh > rule.maxKmh || soc <= rule.minSoc) this.fired = true;
    }
    this.electric =
      (this.electric || kmh < rule.cruiseKmh) &&
      inPit &&
      i[DRIVE_IN.GEAR] >= 0 &&
      !this.manualClutch &&
      !(i[DRIVE_IN.STALLED] > 0) &&
      !this.fired &&
      soc > rule.minSoc &&
      kmh <= rule.maxKmh;
    if (!this.electric) s[STEADY_S] = 0;
  }

  /** After the turbo's step: `out` from the engine's torque and the motor's power */
  finish(): void {
    const i = this.in;
    const gb = this.cfg.gearbox;
    const gear = i[DRIVE_IN.GEAR];
    const ratio = gear >= 1 ? gb.ratios[gear - 1] * gb.finalDrive : gear < 0 ? -gb.reverse * gb.finalDrive : 0;
    const shaftRpm = Math.abs(i[DRIVE_IN.SHAFT_RAD_S] * ratio) * RADS2RPM;
    const turns = this.electric ? shaftRpm : i[DRIVE_IN.RPM];
    const motorNm = (i[DRIVE_IN.MOTOR_KW] * 1000) / Math.max(OMEGA_MIN, turns / RADS2RPM);
    const nm = ((this.electric ? 0 : i[DRIVE_IN.ENGINE_NM]) + motorNm) * ratio * gb.efficiency;
    this.out[DRIVE_OUT.SHAFT_NM] = Number.isFinite(nm) ? nm : 0;
    this.out[DRIVE_OUT.MOTOR_RPM] = ratio !== 0 ? shaftRpm : i[DRIVE_IN.RPM];
  }
}
