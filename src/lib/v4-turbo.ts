/**
 * A car's turbo boost while V4 drives it, for the sound and the gauges: V4 runs it but publishes none. It is the
 * physics' own law (F12026CarConfig.ts `turboBoostAsked`, spooled as `VehiclePhysics` and lc-sim's `step_turbo` do) on
 * V4's own engine speed, pedal and gear: the throttle plate trails the pedal (`torqueResponseS`), the rotor trails the
 * boost that plate asks for, each extra turbo by itself, no more than the setup's wastegate lets through.
 *
 * By the sim's clock, in steps of the sim's 2 ms: a pause or a replay holds it. After a respawn, and where the sim's
 * time went back (a flashback), it starts as the sim's reset does: at the steady boost for the engine speed on a car put
 * down rolling, at none on one put down standing.
 *
 * It makes no object a frame: the inputs and the state are typed arrays. No three.js import.
 */
import { type CarPhysicsConfig, turboBoostAsked, turboSteadyBoost } from "./sim/f12026-car/F12026CarConfig";
import { Lut } from "./sim/lut";

/**
 * `V4Turbo.in`: the sim's time (s), engine speed (rpm), pedals (0..1), gear, speed (m/s), the driven wheels' speed (rpm),
 * the motor's power at the crank (kW, − charging), the battery's charge (0..1), the front's share of the brakes as it is
 * now (0..1), the driver's engine map (1..5), the road's wetness (0..1), the setup's share of the wastegate's pressure,
 * the engine stalled (0 / 1)
 */
export const TURBO_IN = { TIME: 0, RPM: 1, THROTTLE: 2, BRAKE: 3, GEAR: 4, SPEED: 5, WHEEL_RPM: 6, MOTOR_KW: 7, SOC: 8, BRAKE_BIAS: 9, ENGINE_MAP: 10, WETNESS: 11, WASTEGATE: 12, STALLED: 13 } as const;
const IN_COUNT = 14;
/**
 * `state`: the plate the cylinders see, the time since the last down-shift, what is left of a shift, the plate over the
 * pedal's that turns the generator; the step's length, engine speed and plate (written here and not passed: a double
 * passed to a call that is not inlined is boxed); then the turbos' boost (`TurboData` units)
 */
const PLATE = 0;
const SINCE_DOWN = 1;
const SHIFT_LEFT = 2;
const CHARGING = 3;
const STEP = 4;
const RPM_NOW = 5;
const PLATE_NOW = 6;
const BOOST = 7;
/** The share of the full torque the engine makes on each engine map (VehiclePhysics.ts, `ENGINE_MAP_TORQUE_SCALE`) */
const MAP_TORQUE = [1, 0.985, 0.96, 0.925, 0.87];
const STEP_S = 0.002;
/** The 2026 car's part-throttle band its engine runs above the pedal in (VehiclePhysics.ts, `DEPLOY_THROTTLE_START`) */
const ARB_THROTTLE_MAX = 0.6;
/** A longer gap in the sim's time is a new start */
const GAP_MAX_S = 2;
/** Below this the car was put down standing (m/s) */
const ROLLING_MS = 0.5;
const RADS2RPM = 30 / Math.PI;

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (x: number, a: number, b: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class V4Turbo {
  /** What the next `step()` reads (`TURBO_IN`) */
  readonly in = new Float64Array(IN_COUNT);
  /** [0] the boost pressure as the telemetry gives it (absolute bar, to 0.01; 1: none) */
  readonly bar = new Float64Array([1]);
  /** [0] the engine's own torque at the crank (Nm, − on the overrun), without the motor's: 0 while a down-shift has it free */
  readonly engineNm = new Float64Array(1);
  /** The performance mode as the car has it now (`F12026Channels.performanceMode`): an MGU-H holds the rotor only while it deploys */
  mode = "";
  private readonly state: Float64Array;
  /** The last reading's `in` */
  private readonly was = new Float64Array(IN_COUNT);
  private readonly turbos;
  private readonly throttleLut: Lut;
  private readonly powerLut: Lut;
  private readonly chargeLut: Lut;
  private readonly coastLut: Lut;
  private fresh = true;

  constructor(private readonly cfg: CarPhysicsConfig) {
    const eng = cfg.engine;
    this.turbos = eng.turbo ? [eng.turbo, ...(eng.extraTurbos ?? [])] : [];
    this.state = new Float64Array(BOOST + this.turbos.length);
    this.throttleLut = new Lut(eng.throttleResponseCurve);
    this.powerLut = new Lut(eng.powerCurve);
    this.chargeLut = new Lut(cfg.ers.coastLut);
    this.coastLut = new Lut(eng.coastCurve);
  }

  /** The car was put down again: the next step starts over */
  reset(): void {
    this.fresh = true;
  }

  /** `in` as the car is now, into `bar` */
  step(): void {
    const turbos = this.turbos;
    if (turbos.length === 0) return;
    const i = this.in;
    const s = this.state;
    const gap = i[TURBO_IN.TIME] - this.was[TURBO_IN.TIME];
    if (this.fresh || !(gap >= 0 && gap <= GAP_MAX_S)) this.settle();
    else if (gap > 0) this.run(gap);
    else return;
    this.was.set(i);
    let bar = 1;
    for (let k = 0; k < turbos.length; k++) if (turbos[k].maxBoost > 0) bar += (turbos[k].displayMaxBoostBar * s[BOOST + k]) / turbos[k].maxBoost;
    this.bar[0] = Math.round(bar * 100) / 100;
    this.torque();
  }

  /** The engine's torque with this plate and boost (VehiclePhysics.ts, "Combustion torque" and "Turbo lag") */
  private torque(): void {
    const i = this.in;
    const s = this.state;
    const { engine: eng, gearbox: gb } = this.cfg;
    const rpm = i[TURBO_IN.RPM];
    const plate = s[PLATE];
    const cap = clamp(i[TURBO_IN.WASTEGATE], 0.4, 1);
    let live = 0;
    let full = 0;
    for (let k = 0; k < this.turbos.length; k++) {
      const turbo = this.turbos[k];
      live += Math.min(s[BOOST + k], turbo.maxBoost * cap, turboBoostAsked(turbo, rpm, plate));
      full += turboSteadyBoost(turbo, rpm);
    }
    const share = Math.min(1, (1 + live) / (1 + (this.turbos[0].throttleInBoostLaw ? full : full * plate)));
    const omega = Math.max(rpm, eng.idleRpm) / RADS2RPM;
    const most = (this.powerLut.evaluate(rpm) * MAP_TORQUE[clamp(Math.round(i[TURBO_IN.ENGINE_MAP]), 1, 5) - 1] * 1000) / omega;
    let nm = plate * most * share - (1 - plate) * this.coastLut.evaluate(rpm) * this.modeNow().coastTorqueScale;
    if (s[SHIFT_LEFT] > 0) nm = s[SINCE_DOWN] < Infinity ? 0 : Math.min(nm, nm * gb.shiftTorqueFraction);
    else nm += (s[PLATE_NOW] - plate) * most;
    this.engineNm[0] = i[TURBO_IN.STALLED] > 0 || !Number.isFinite(nm) ? 0 : nm;
  }

  private settle(): void {
    const i = this.in;
    const s = this.state;
    this.fresh = false;
    s[PLATE] = s[PLATE_NOW] = 0;
    s[SINCE_DOWN] = Infinity;
    s[SHIFT_LEFT] = 0;
    const share = clamp(i[TURBO_IN.WASTEGATE], 0.4, 1);
    for (let k = 0; k < this.turbos.length; k++) {
      s[BOOST + k] = i[TURBO_IN.SPEED] > ROLLING_MS ? Math.min(this.turbos[k].maxBoost * share, turboSteadyBoost(this.turbos[k], i[TURBO_IN.RPM])) : 0;
    }
  }

  private run(gapS: number): void {
    const i = this.in;
    const was = this.was;
    const s = this.state;
    const eng = this.cfg.engine;
    const gb = this.cfg.gearbox;
    const dn = gb.downshift;
    const gear = i[TURBO_IN.GEAR];
    if (gear !== was[TURBO_IN.GEAR]) {
      const down = gear < was[TURBO_IN.GEAR] && gear >= 1;
      // (somewhere between the two readings: from half-way)
      s[SINCE_DOWN] = down ? -0.5 * gapS : Infinity;
      s[SHIFT_LEFT] = down ? (gb.downshiftTimeS ?? gb.shiftTimeS) : gb.shiftTimeS;
    }
    const toEngine = gear >= 1 ? gb.ratios[gear - 1] * gb.finalDrive : 0;
    // The pedal the engine map gives (its softer foot from map 3, and in the low gears from map 4 or in the wet)
    const map = clamp(Math.round(i[TURBO_IN.ENGINE_MAP]), 1, 5);
    const soft = Math.max(eng.wetPedalMap ? i[TURBO_IN.WETNESS] : 0, map >= 4 ? (map - 3) * 0.35 : 0);
    const exponent = (map >= 3 ? 1 + (map - 2) * 0.12 : 1) + (gear >= 1 && gear <= 4 ? (5 - gear) * 0.065 * soft : 0);
    // (the sim takes the pedal at the start of a frame's steps and holds it)
    const pedal = clamp(i[TURBO_IN.THROTTLE], 0, 1);
    const asked = this.throttleLut.evaluate(exponent > 1 ? Math.pow(pedal, exponent) : pedal);
    const managed = this.cfg.ers.regulations === "f1-2026";
    if (managed) this.charge();
    const n = Math.max(1, Math.round(gapS / STEP_S));
    const h = gapS / n;
    s[STEP] = h;
    for (let k = 1; k <= n; k++) {
      const at = k / n;
      const rpm = was[TURBO_IN.RPM] + (i[TURBO_IN.RPM] - was[TURBO_IN.RPM]) * at;
      s[RPM_NOW] = rpm;
      let plate = asked;
      s[SINCE_DOWN] += h;
      if (dn?.blip && s[SINCE_DOWN] > 0 && s[SINCE_DOWN] < Math.max(dn.neutralS, dn.clutchReleaseS)) {
        // The blip of a down-shift, until the engine turns as fast as the lower gear asks
        const wheel = was[TURBO_IN.WHEEL_RPM] + (i[TURBO_IN.WHEEL_RPM] - was[TURBO_IN.WHEEL_RPM]) * at;
        const wanted = Math.min(Math.abs(wheel * toEngine), gb.gears.redline_rpm);
        const omega = Math.max(rpm, eng.idleRpm) / RADS2RPM;
        const emptiesS = (eng.torqueResponseS?.fall ?? 0) + 60 / Math.max(rpm, eng.idleRpm);
        const gains = ((s[PLATE] * this.powerLut.evaluate(rpm) * 1000) / omega / eng.inertia) * emptiesS * RADS2RPM;
        if (rpm + gains < wanted) plate = Math.max(plate, dn.blip.level * Math.min(1, s[SINCE_DOWN] / Math.max(1e-6, dn.blip.riseS)));
      }
      const resp = eng.torqueResponseS;
      if (i[TURBO_IN.STALLED] > 0) s[PLATE] = 0;
      else if (resp) s[PLATE] += (plate - s[PLATE]) * Math.min(1, h / ((plate > s[PLATE] ? resp.rise : resp.fall) + 60 / Math.max(rpm, eng.idleRpm)));
      else s[PLATE] = plate;
      s[PLATE_NOW] = managed && s[SHIFT_LEFT] <= 0 && rpm > eng.idleRpm + 800 ? Math.min(1, s[PLATE] + s[CHARGING]) : s[PLATE];
      this.spool();
      s[SHIFT_LEFT] = Math.max(0, s[SHIFT_LEFT] - h);
    }
  }

  /**
   * The 2026 car's plate while its engine turns the generator (VehiclePhysics.ts, "torque arbitration"): on part throttle
   * and in braking the engine makes more than the pedal asks and the motor takes it for the battery, which keeps the
   * rotor up. How much is read back from the motor's charging torque, which V4 publishes: all of it on part throttle, in
   * braking what is over the brakes' own harvest
   */
  private charge(): void {
    const i = this.in;
    const s = this.state;
    const { engine: eng, ers, brakes, gearbox: gb } = this.cfg;
    s[CHARGING] = 0;
    const rpm = i[TURBO_IN.RPM];
    const pedal = i[TURBO_IN.THROTTLE];
    const brake = i[TURBO_IN.BRAKE];
    const own = s[PLATE];
    const omega = Math.max(rpm, eng.idleRpm) / RADS2RPM;
    const charging = (-i[TURBO_IN.MOTOR_KW] * 1000) / omega;
    const full = (this.powerLut.evaluate(rpm) * MAP_TORQUE[clamp(Math.round(i[TURBO_IN.ENGINE_MAP]), 1, 5) - 1] * 1000) / omega;
    if (!(charging > 1) || !(full > 1) || i[TURBO_IN.SOC] >= 0.92) return;
    let braked = 0;
    if (brake > 0.05) {
      const gear = i[TURBO_IN.GEAR];
      const toEngine = gear >= 1 ? gb.ratios[gear - 1] * gb.finalDrive : 1;
      const drag = Math.max(0, (1 - own) * this.coastLut.evaluate(rpm) - own * full);
      const rear = (2 * brake * brakes.maxTorqueNm * (1 - i[TURBO_IN.BRAKE_BIAS])) / (toEngine * gb.efficiency);
      braked = Math.min((ers.maxHarvestW * this.modeNow().brakeHarvestScale * Math.min(1, brake * 3)) / omega, this.chargeLut.evaluate(rpm), Math.max(0, rear - drag));
    } else if (!(pedal > 0.05 && pedal < ARB_THROTTLE_MAX)) return;
    s[CHARGING] = Math.max(0, charging - braked) / full;
  }

  private modeNow() {
    const modes = this.cfg.performanceModes;
    return modes[this.mode as keyof typeof modes] ?? modes.RAC;
  }

  private spool(): void {
    const i = this.in;
    const s = this.state;
    const h = s[STEP];
    const rpm = s[RPM_NOW];
    const plate = s[PLATE_NOW];
    const gear = i[TURBO_IN.GEAR];
    const share = clamp(i[TURBO_IN.WASTEGATE], 0.4, 1);
    const idle = this.cfg.engine.idleRpm;
    const mguH = this.cfg.ers.mguH;
    const assisted = mguH !== undefined && !this.cfg.electricDrive && i[TURBO_IN.SOC] > 0 && this.modeNow().deployFraction > 0;
    for (let k = 0; k < this.turbos.length; k++) {
      const turbo = this.turbos[k];
      const asked = Math.min(turbo.maxBoost * share, turboBoostAsked(turbo, rpm, plate));
      const boost = s[BOOST + k];
      let target = asked;
      let tau: number;
      if (assisted && k === 0) {
        // The MGU-H holds the rotor up on a lift and spins it up at once
        target = Math.max(asked, turboSteadyBoost(turbo, rpm) * mguH.liftFloorBoostFraction * smoothstep(rpm, idle + 500, 7500));
        tau = target > boost ? mguH.spoolUpS : turbo.spoolDownS;
      } else {
        const lag = turbo.antiLag;
        if (lag && gear > 0 && rpm > lag.minRpm && plate < lag.belowPlate) target = Math.max(asked, lag.boost);
        tau = target > boost ? (turbo.spoolUpS * turbo.spoolRefRpm) / Math.max(rpm, idle) : turbo.spoolDownS;
      }
      const next = boost + (target - boost) * Math.min(1, h / Math.max(1e-6, tau));
      s[BOOST + k] = Number.isFinite(next) ? next : 0;
    }
  }
}
