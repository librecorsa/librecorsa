/**
 * A flying lap's lead-in driven on V4 (the countdown is lead-in.ts): where the car is put down for it, the hand to V4's AI
 * driver that takes it to the flying lap's start, and the hand back to the driver at GO.
 *
 * The run-up is the same whatever the frames: the car is held until it is V4's and the AI has it, and the AI then has it
 * for `LEAD_IN_STEPS` of the sim's own steps, counted by the sim (`hand_back_after`, wasm-sim-worker.ts). The HUD's
 * count follows those steps. So every attempt from one start reaches GO in the same state.
 *
 * No DOM, no three.js.
 */
import type { BuiltTrackData } from "@/lib/track-data";
import type { ControlInputs, RacingLineId, TrackSamplePoint, VehicleModelId } from "@/types/f1";
import { LEAD_IN_S } from "./lead-in";
import { ownPaceFor, ownSpeedAt } from "./own-pace";
import { aiLineOffsetM } from "./speed-profile";
import { FIXED_DT_S } from "./transport/abi";

/** The sim's steps V4's AI driver has the car for */
export const LEAD_IN_STEPS = Math.round(LEAD_IN_S / FIXED_DT_S);
/** The AI driver has this long to take the spawned car (s of driving) before the run-up is drawn instead */
export const LEAD_IN_ARM_S = 5;

/** V4's AI driver goes at about this share of the car's own pace (own-pace.ts): the car is put down for it */
const AI_PACE_SHARE = 0.97;
/** ... and at this share of it where it is put down with no yaw rate in a bend this tight (1/m), which it has to catch */
const BEND_PACE_SHARE = 0.9;
const BEND_CURV = 0.0045;
/** Where the road asks more than this across the car (m/s²), one put down with no yaw rate runs wide and brakes */
const SPAWN_LAT_MS2 = 35;
/** The share of the circuit's speed profile a car with no pace of its own is taken to go at */
const PROFILE_SHARE = 0.9;
/** A car is never taken to go slower than this over the run-up (m/s) */
const MIN_SPEED_MS = 8;
/** The line's heading is read across this much of it, each way (m) */
const HEADING_HALF_M = 3;
/** The car is put down this far inside the road's edges (m) */
const EDGE_MARGIN_M = 1.2;

/** Where the car is put down for a driven run-up, `backM` behind the flying lap's start */
export interface LeadInPlace {
  x: number;
  z: number;
  yawRad: number;
  speedMs: number;
  s: number;
  backM: number;
}

/**
 * Where the car is put down, `startS` m along the lap being where the flying lap starts and `startSpeedMs` the speed it
 * starts at: on the racing line, as far back as the car takes `LEAD_IN_S` to cover at its own pace, at the speed it goes
 * at there (a slow corner's own, where the road behind holds one), never faster than the start's
 */
export function leadInPlace(
  track: BuiltTrackData,
  car: { vehicleId?: VehicleModelId; racingLineId?: RacingLineId },
  startS: number,
  startSpeedMs: number
): LeadInPlace {
  const L = track.totalLengthM;
  const line = car.racingLineId ?? "f1";
  const wrap = (s: number) => ((s % L) + L) % L;
  const pace = ownPaceFor(track, car.vehicleId, line);
  const paceMs = (s: number): number => {
    const at = pace ? AI_PACE_SHARE * ownSpeedAt(pace, wrap(s)) : (PROFILE_SHARE * track.getSampleAtDistance(wrap(s)).optimalSpeedKmh) / 3.6;
    return Math.max(MIN_SPEED_MS, Math.min(startSpeedMs, at));
  };
  let backM = 0;
  for (let t = 0; t < LEAD_IN_S && backM < L / 3; backM++) t += 1 / paceMs(startS - backM - 0.5);
  // (in a bend too tight for that at its speed, closer to the start: no further than half way)
  const asks = (m: number) => paceMs(startS - m) ** 2 * Math.abs(track.getSampleAtDistance(wrap(startS - m)).curvature ?? 0);
  let near = backM;
  while (near > backM / 2 && asks(near) > SPAWN_LAT_MS2) near--;
  if (asks(near) <= SPAWN_LAT_MS2) backM = near;
  const s = wrap(startS - backM);
  const bend = Math.abs(track.getSampleAtDistance(s).curvature ?? 0) > BEND_CURV;
  const point = (at: number): { x: number; z: number } => {
    const sample: TrackSamplePoint = track.getSampleAtDistance(wrap(at));
    const edge = Math.max(0, sample.width / 2 - EDGE_MARGIN_M);
    const off = Math.min(edge, Math.max(-edge, aiLineOffsetM(sample, line)));
    return { x: sample.position.x + sample.binormal.x * off, z: sample.position.z + sample.binormal.z * off };
  };
  const behind = point(s - HEADING_HALF_M);
  const ahead = point(s + HEADING_HALF_M);
  const here = point(s);
  return {
    x: here.x,
    z: here.z,
    yawRad: Math.atan2(ahead.x - behind.x, ahead.z - behind.z),
    speedMs: paceMs(s) * (bend ? BEND_PACE_SHARE : 1),
    s,
    backM,
  };
}

/** A car's heading in the sim's yaw, from its rotation (v4-session-adapter.ts `yawOfQuaternion`, not imported: its chunk is loaded late) */
export const headingOf = (q: { x: number; y: number; z: number; w: number }): number =>
  Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));

/** A racing line further out than this share of the road's half width runs off it, onto the kerb */
const WIDE_LINE_SHARE = 1.05;
/** ... a bend the car takes harder than this (m/s² across it) is one it takes at its limit */
const HARD_BEND_MS2 = 30;
/** ... and the share of a practised corner's start speed its run-up is driven at after both */
const WIDE_START_SHARE = 0.93;
/** How far back from the start the line, and the bend, are looked for (m) */
const WIDE_LINE_BACK_M = 60;
const HARD_BEND_BACK_M = 150;

/**
 * The speed (m/s) a practised corner's run-up is driven to, `startSpeedMs` being the corner's own start. Where the car
 * comes out of a bend taken at its limit with the line running off the road, V4's AI, put down in it, runs wider than its
 * line and would hand the car over with a wheel past the track limit: it is driven slower there. A flying lap's start is
 * never changed
 */
export function cornerSpeedMs(
  track: BuiltTrackData,
  car: { vehicleId?: VehicleModelId; racingLineId?: RacingLineId },
  startS: number,
  startSpeedMs: number
): number {
  const L = track.totalLengthM;
  const line = car.racingLineId ?? "f1";
  const wrap = (s: number) => ((s % L) + L) % L;
  const pace = ownPaceFor(track, car.vehicleId, line);
  let hard = false;
  let wide = false;
  for (let back = 0; back <= HARD_BEND_BACK_M && !(hard && wide); back += 2) {
    const at = wrap(startS - back);
    const sample: TrackSamplePoint = track.getSampleAtDistance(at);
    const ms = pace ? ownSpeedAt(pace, at) : sample.optimalSpeedKmh / 3.6;
    hard ||= ms * ms * Math.abs(sample.curvature ?? 0) > HARD_BEND_MS2;
    wide ||= back <= WIDE_LINE_BACK_M && Math.abs(aiLineOffsetM(sample, line)) > (WIDE_LINE_SHARE * sample.width) / 2;
  }
  return hard && wide ? WIDE_START_SHARE * startSpeedMs : startSpeedMs;
}

/** The pedals (0..1) and steering (−1..1, + right) a car is driven by */
export interface LeadInPedals {
  throttle: number;
  brake: number;
  steer: number;
}

const mix = (a: number, b: number, share: number): number => a + (b - a) * share;
const unit = (v: number): number => (Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0);
const signed = (v: number): number => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0);

/**
 * The driver's inputs with the AI's pedals and steering passing into them: the AI's at `share` 0, the driver's own at 1.
 * A steering that is the rim's own angle (a wheel, mouse, touch or tilt: `analogSteer`) is passed over the same way, and
 * so is a centred stick's or keys': the wheel unwinds from the AI's angle. A stick or a key that is steering asks the
 * sim's steering aid for an angle, which it turns to from there no faster than hands turn it, so that goes as it is
 */
export function handOverInputs(inputs: Partial<ControlInputs>, ai: LeadInPedals, share: number): Partial<ControlInputs> {
  if (share >= 1) return inputs;
  const out: Partial<ControlInputs> = {
    ...inputs,
    throttle: mix(ai.throttle, unit(inputs.throttle ?? 0), share),
    brake: mix(ai.brake, unit(inputs.brake ?? 0), share),
  };
  if (inputs.analogSteer !== undefined) out.analogSteer = mix(ai.steer, signed(inputs.analogSteer), share);
  else if (!inputs.padSteer && !inputs.kbSteer && !inputs.steerLeft && !inputs.steerRight) {
    out.analogSteer = mix(ai.steer, 0, share);
    out.steerRim = true;
  }
  return out;
}

/** What the run-up needs of the V4 session (`V4PlaySession`) */
export interface LeadInV4 {
  /** The car is spawned as it was last put down: no spawn on its way */
  readonly spawnSettled: boolean;
  /** Why the sim cannot run the car, or null */
  readonly failed: string | null;
  /** The session's count of the car's spawns */
  readonly spawns: number;
  /** The sim's steps run so far, as it last published them; NaN while unknown */
  simSteps(): number;
  /** The sim takes its AI driver off the car after this many steps more; resolves with the step it counts from */
  handBackAfter(steps: number): Promise<number>;
}

/** ... and of V4's driver on the player's car (`V4FieldLink`) */
export interface LeadInDriver {
  drivesPlayer(spawn: number): boolean;
  refusesPlayer(spawn: number): boolean;
}

/**
 * `off`: no driven run-up. `arming`: the car is held until V4 has it and its driver is on. `counting`: the AI drives, the
 * countdown runs. `handover`: GO, the pedals passing to the driver
 */
export type LeadInPhase = "off" | "arming" | "counting" | "handover";

export class LeadInDrive {
  phase: LeadInPhase = "off";
  /** The AI goes no faster than this (m/s): the speed the run-up ends at */
  capMs = Number.NaN;
  private waitedS = 0;
  private fromStep = Number.NaN;
  private countedS = 0;
  /** The spawn the sim was asked to count the run-up for (−1: not asked), and the run-up's number */
  private spawn = -1;
  private run = 0;
  private failed = false;
  private readonly ai: LeadInPedals = { throttle: 0, brake: 0, steer: 0 };

  start(capMs: number): void {
    this.stop();
    this.phase = "arming";
    this.capMs = capMs;
  }

  stop(): void {
    this.run++;
    this.phase = "off";
    this.capMs = Number.NaN;
    this.waitedS = 0;
    this.fromStep = Number.NaN;
    this.countedS = 0;
    this.spawn = -1;
    this.failed = false;
    this.ai.throttle = this.ai.brake = this.ai.steer = 0;
  }

  /** V4's driver is to have the car (or has it) */
  get driving(): boolean {
    return this.phase === "arming" || this.phase === "counting";
  }

  /**
   * One driving frame, after V4's driver was asked for the car. `restart`: the car was spawned anew mid-count (a setup
   * changed), so the run-up starts over. `failed`: the AI cannot have this car, and the run-up is drawn instead
   */
  frame(v4: LeadInV4 | null, driver: LeadInDriver | null, dtS: number): "ok" | "restart" | "failed" {
    if (this.phase === "counting") return v4 !== null && v4.spawns !== this.spawn ? "restart" : "ok";
    if (this.phase !== "arming") return "ok";
    if (this.failed || (v4 !== null && v4.failed !== null)) return "failed";
    // (until the car is there the countdown waits for it, as it does for a drawn run-up)
    if (v4 === null || !v4.spawnSettled) return "ok";
    if (driver !== null) {
      const spawn = v4.spawns;
      if (driver.refusesPlayer(spawn)) return "failed";
      if (this.spawn !== spawn && driver.drivesPlayer(spawn)) {
        this.spawn = spawn;
        const run = this.run;
        v4.handBackAfter(LEAD_IN_STEPS).then(
          (from) => {
            if (run !== this.run || this.spawn !== spawn || this.phase !== "arming") return;
            if (!Number.isFinite(from)) return void (this.failed = true);
            this.fromStep = from;
            this.phase = "counting";
          },
          () => {
            if (run === this.run) this.failed = true;
          }
        );
      }
    }
    this.waitedS += dtS;
    return this.waitedS < LEAD_IN_ARM_S ? "ok" : "failed";
  }

  /** The sim time the AI has driven since the last call (s): what the countdown is stepped by */
  elapsedS(v4: LeadInV4 | null): number {
    if (this.phase !== "counting" || v4 === null) return 0;
    const steps = v4.simSteps() - this.fromStep;
    if (!(steps > 0)) return 0;
    const s = steps * FIXED_DT_S;
    const d = Math.max(0, s - this.countedS);
    this.countedS = Math.max(this.countedS, s);
    return d;
  }

  /** GO: the pedals pass to the driver from where the AI has them (`car`: the driven car's telemetry) */
  go(car: { throttle: number; brake: number; steering: number } | null): void {
    this.read(car);
    this.phase = "handover";
  }

  private read(car: { throttle: number; brake: number; steering: number } | null): void {
    if (car === null) return;
    this.ai.throttle = unit(car.throttle);
    this.ai.brake = unit(car.brake);
    this.ai.steer = signed(car.steering);
  }

  /**
   * What V4's command takes this frame in place of the driver's `inputs`, or null when the driver's go as they are.
   * While the AI drives, its own pedals are sent back to it (the steering as a rim's, taken as it is): the sim hands the
   * car over between two of its steps, and the steps after find them there. `share`: `LeadIn.driverShare`
   */
  inputs(
    inputs: Partial<ControlInputs>,
    car: { throttle: number; brake: number; steering: number } | null,
    share: number
  ): Partial<ControlInputs> | null {
    if (this.driving) {
      this.read(car);
      return { throttle: this.ai.throttle, brake: this.ai.brake, analogSteer: this.ai.steer, steerRim: true };
    }
    if (this.phase !== "handover") return null;
    if (share >= 1) {
      this.phase = "off";
      return null;
    }
    return handOverInputs(inputs, this.ai, share);
  }
}
