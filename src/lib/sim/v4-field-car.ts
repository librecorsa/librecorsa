/**
 * An AI car of a race run on the V4 physics (`?sim=v4&v4field=1`), as the race's field (`AiOpponentField`) holds it:
 * a car of the same profile that follows V4's (`followed-car.ts`), its pose, speeds, wheels and pedals V4's for its grid
 * place, read each frame from the pose frames (`CarPoseFrame`), so the field's race (its lights, timing, standings,
 * race control, results) runs on where V4 has the car:
 *
 * - its step follows V4's pose (`followExternalPose`) and hands the field's racecraft for the car (the speed cap and
 *   the lateral bias it set this frame) to V4's driver (`V4FieldPort.capMs` / `biasM`);
 * - a placement (the grid, a teleport, a recovery) places it and V4's car there (`V4FieldPort.place`);
 * - what the session tells it goes to V4's car (`v4SessionState`);
 * - contact and its damage are V4's: the field's push between cars does nothing here.
 */
import type { AiErsIntent } from "./ai-racecraft";
import type { RaceFuelLoad } from "./race-fuel";
import * as THREE from "three";
import type { CarTelemetry, ControlInputs } from "@/types/f1";
import type { V4SessionState } from "@/lib/v4-session-inputs";
import type { F12026CarSim } from "./f12026-car/F12026CarSim";
import { defaultColdPressurePsi, type FollowedPose } from "./f12026-car/VehiclePhysics";
import { placeFollowed } from "./f12026-car/settle-memo";
import { FollowedCar, type RestoredPose } from "./followed-car";
import { FULL_REALISM } from "./sim-realism";
import type { FieldSim, SimulatorCar } from "./simulator-car";
import { v4CapToSend, v4PlanBrakingMs2 } from "./v4-cap-limits";
import { fieldTyreGrip } from "./v4-field-tyre";
import { isRainCompound } from "./wet-tyres";

/** A pose of a grid place, as the V4 pose bridge reads it (`CarPoseSlot`) */
export interface V4FieldPose extends FollowedPose {
  readonly valid: boolean;
  /** `POSE_FLAG` bits */
  readonly flags: number;
}

/** `POSE_FLAG.IN_PIT` (abi.ts; not imported, so the sim takes nothing of the transport) */
const POSE_IN_PIT = 1 << 4;

/** What a V4 field's car needs of the V4 session: the page's side of the field ABI request */
export interface V4FieldPort {
  /**
   * The newest pose of grid place `slot`; null while there is none to follow (no pose yet, or V4 has not yet put the
   * car where it was last placed)
   */
  pose(slot: number): V4FieldPose | null;
  /** How far the poses are carried forward to the frame's time (s), as car 0's */
  readonly leadS: number;
  /** `car` was placed (on the grid, by a teleport): V4's car of grid place `slot` goes where it now is */
  place(slot: number, car: V4FieldCar): void;
  /**
   * The field's racecraft for each grid place this frame, written by its car's step (arrays, not a call: a double passed
   * to a call is boxed, every car every frame): the speed cap (m/s; Infinity: none, ≤ 0: stop) and the lateral bias (m)
   */
  readonly capMs: Float64Array;
  readonly biasM: Float64Array;
  /**
   * The limits each grid place's V4 driver plans on (`ai_plan_limits`: v4-cap-limits.ts reads them); null, or absent:
   * none known
   */
  readonly planLimits?: readonly (Float32Array | null)[];
  /** Each grid place's tyres' unloaded radius as V4 runs them (front, rear, m); null, or absent: not known */
  readonly tyreR0?: readonly (ArrayLike<number> | null)[];
  /** Tread gone of each grid place's tyres at V4's newest field frame (FL FR RL RR, 0..255; absent: none) */
  readonly carTyreWear?: Uint8Array;
  /** What the session has told `car` goes to V4's car of grid place `slot`, where it changed */
  tellSession?(slot: number, car: V4FieldCar): void;
  /** How full each grid place's battery is on V4 (a share of its store; −1: none, or not known) */
  readonly battery?: Float32Array;
  /** What the field's racecraft asks of the battery of grid place `slot`'s car, for its V4 driver */
  setErsIntent?(slot: number, intent: AiErsIntent | null): void;
  /** Grid place `slot`'s race fuel for V4 (kg, burnt as it drives), sent once its car is there; `burns` false: out again */
  setCarFuel?(slot: number, kg: number, burns: boolean): void;
}

/** The turn a drawn car's heading takes over its lead (scratch) */
const _drawnTurn = new THREE.Quaternion();

/** The most a car is drawn ahead of a pose it has not been given a newer one after (s; as the player's, POSE_LEAD_MAX_S) */
const DRAWN_LEAD_MAX_S = 0.05;

export class V4FieldCar extends FollowedCar {
  private readonly inPitLane = { laneM: 0, offsetM: 0, inLimitZone: true };
  /** The speed cap last handed to V4's driver (m/s; Infinity: none since the car was last placed) */
  private capSentMs = Infinity;
  /**
   * How far the drawn car is carried forward from the pose it last took (s): the field's lead when it takes one, and
   * that lead plus the frame's time when it takes none. The field's lead is of the newest poses; a car drawn from an
   * older one at that lead jumped back (a whole field ~0.7 m at 60 Hz when a frame's poses were not taken)
   */
  private drawnLeadS = 0;
  /** Its last pose's yaw rate (rad/s, + left), for the drawn heading over `drawnLeadS` */
  private poseYawRate = 0;
  private tyreGrip: ReturnType<typeof fieldTyreGrip> | null = null;
  /** It has followed a pose since it was last placed: until then it is drawn where it was put */
  private posed = false;
  /** The times the field has placed it: a drawn car goes to a new place at once (v4-drawn-ease.ts) */
  placements = 0;

  constructor(
    source: F12026CarSim,
    /** Its grid place in V4 (1..19; 0 is the player's) */
    readonly slot: number,
    private readonly port: V4FieldPort
  ) {
    super(source);
    this.aiAutoTyres = true;
    this.toStartCompound();
  }

  /** Slicks: the compound V4 starts the car on, which is the player's own start (`v4StartCompoundSlot`) */
  private toStartCompound(): void {
    const start = this.v4StartCompound;
    if (!isRainCompound(this.tireCompound) && this.tireCompound !== start) this.tireCompound = start;
  }

  /** The car of `base`'s profile and colliders, placed in V4 at grid place `slot` */
  static of(base: F12026CarSim, slot: number, port: V4FieldPort): V4FieldCar {
    return new V4FieldCar(base, slot, port);
  }

  /**
   * Where the newest pose puts the drawn car at the frame's time: its place, heading and velocity (world), carried
   * forward as the player's own V4 car is. Drawing only: nothing of the car is read or changed. False: no pose to
   * follow, or it has not followed one since it was last placed, and is drawn where it was put
   */
  drawnAt(pos: THREE.Vector3, quat: THREE.Quaternion, vel: THREE.Vector3): boolean {
    if (!this.posed) return false;
    const p = this.port.pose(this.slot);
    if (p === null || !p.valid) return false;
    const lead = Math.max(0, this.port.leadS);
    vel.set(p.vel[0], p.vel[1], p.vel[2]);
    pos.set(p.pos[0], p.pos[1], p.pos[2]).addScaledVector(vel, lead);
    quat.set(p.quat[0], p.quat[1], p.quat[2], p.quat[3]);
    const turn = Number.isFinite(p.yawRate) ? p.yawRate * lead : 0;
    if (turn) quat.multiply(_drawnTurn.set(0, Math.sin(0.5 * turn), 0, Math.cos(0.5 * turn)));
    return true;
  }

  get renderLeadS(): number {
    return this.drawnLeadS;
  }

  /** Its tyres' unloaded radius as V4 runs them (front or rear, m; NaN until V4 has said) */
  protected override followedTyreR0(front: boolean): number {
    // (also asked by the placement the car is built with, before it has its port)
    const r = this.port?.tyreR0?.[this.slot];
    return r ? r[front ? 0 : 1] : Number.NaN;
  }

  /** Its drawn wheels held under the model's arches: V4's travel and tyre are the real car's (arch-room.ts) */
  readonly drawnArchClamp = true;

  /** The heading carried forward as the place is, by its pose's yaw rate (as the player's V4 car is drawn) */
  get renderYawLeadRad(): number {
    return this.poseYawRate * this.drawnLeadS;
  }

  /**
   * V4 drives the car: the field's racecraft goes to its driver, and the car is where V4 has it. A cap below the car's
   * speed comes down no faster than the car brakes on V4 (v4-cap-limits.ts), not as a step its driver can't follow
   */
  override step(dtSeconds: number, _raw: Partial<ControlInputs>): CarTelemetry {
    const port = this.port;
    const cap = this.aiSpeedCapMs;
    const v = this.vxMs;
    this.capSentMs = v4CapToSend(cap, v, this.capSentMs, dtSeconds, cap < v ? this.planBrakingMs2(v) : null);
    port.capMs[this.slot] = this.capSentMs;
    port.biasM[this.slot] = this.aiLineBiasM;
    port.tellSession?.(this.slot, this);
    if (this.config.ers.ERS_MAX_DEPLOY > 0) port.setErsIntent?.(this.slot, this.aiErsIntent);
    const p = port.pose(this.slot);
    if (p === null || !p.valid) {
      if (Number.isFinite(dtSeconds) && dtSeconds > 0) this.drawnLeadS = Math.min(this.drawnLeadS + dtSeconds, DRAWN_LEAD_MAX_S);
      return this.telemetry;
    }
    this.followExternalPose(p, dtSeconds);
    this.posed = true;
    this.drawnLeadS = Math.max(0, port.leadS);
    this.poseYawRate = Number.isFinite(p.yawRate) ? p.yawRate : 0;
    // Its own store, not the full one a car is put down with: what the racecraft asks of it goes by how full it is
    const store = port.battery?.[this.slot] ?? -1;
    if (store >= 0) this.telemetry.ersBatteryPercent = 100 * store;
    // In V4's pit lane: where along it is V4's to say (not yet in the frame), so only that it is
    this.telemetry.pitLane = (p.flags & POSE_IN_PIT) !== 0 ? this.inPitLane : null;
    return this.telemetry;
  }

  /** How hard the car brakes at `speedMs` as its V4 driver plans (m/s²); null where V4 has not said (no driver yet) */
  planBrakingMs2(speedMs: number): number | null {
    return v4PlanBrakingMs2(this.port.planLimits?.[this.slot], speedMs);
  }

  override resetToStartGrid(flyingStart = false, gridSlot = 0, fieldSize?: number, raceStart = false, fairStart = false): void {
    super.resetToStartGrid(flyingStart, gridSlot, fieldSize, raceStart, fairStart);
    // A race run again starts on the start's tyres, not on its last stop's
    if (raceStart) this.toStartCompound();
    this.capSentMs = Infinity;
    this.drawnLeadS = 0;
    this.posed = false;
    this.placements++;
    // A new run starts on the garage's load, as the page's car just has: an earlier race's fuel is not carried into one
    // that burns none
    if (this.slot > 0) this.port.setCarFuel?.(this.slot, this.telemetry.fuelKg, false);
    this.port.place(this.slot, this);
  }

  override teleportToDistance(sMeters: number, speedMs = 0, lateral = 0, keepTyres = false): void {
    super.teleportToDistance(sMeters, speedMs, lateral, keepTyres);
    this.capSentMs = Infinity;
    this.drawnLeadS = 0;
    this.posed = false;
    this.placements++;
    this.port.place(this.slot, this);
  }

  override teleportToTurn(turnNumber: number): void {
    super.teleportToTurn(turnNumber);
    this.capSentMs = Infinity;
    this.drawnLeadS = 0;
    this.posed = false;
    this.placements++;
    this.port.place(this.slot, this);
  }

  /** Put back at a recorded pose (a rewind, a recovery): V4's car goes there too */
  override restorePose(pose: RestoredPose): void {
    super.restorePose(pose);
    this.capSentMs = Infinity;
    this.drawnLeadS = 0;
    this.posed = false;
    this.placements++;
    this.port.place(this.slot, this);
  }

  /** A race's fuel: the page's load, and V4's car given the same (the player's goes as its session's: see V4FieldPlayerCar) */
  override setRaceFuel(load: RaceFuelLoad | null): void {
    super.setRaceFuel(load);
    // (taken out: the garage's load back in, burning none)
    if (this.slot > 0) this.port.setCarFuel?.(this.slot, this.telemetry.fuelKg, load !== null);
  }

  /** What the session has told the car, for V4 (as `F12026CarSim.v4SessionState` tells the session car's) */
  v4SessionState(out: V4SessionState): void {
    out.rules = this.overtakingRules ?? "none";
    out.burnsFuel = this.burnsFuel;
    out.raceFuelNeedKg = this.raceFuelLoad?.needKg ?? NaN;
    out.raceFuelOwnOffset = this.raceFuelLoad?.ownOffset ?? false;
    out.compound = this.compound;
    // V4 runs full realism whatever the session's (v4-session-inputs.ts): its cold start, at a place that has one
    out.coldGarageStart = FULL_REALISM.coldGarageStart && this.coldStartPlace;
    // An AI car's pressures are the tyres' own
    const [front, rear] = this.tyreRuntimes();
    out.coldPsi[0] = out.coldPsi[1] = defaultColdPressurePsi(front.data);
    out.coldPsi[2] = out.coldPsi[3] = defaultColdPressurePsi(rear.data);
    const susp = this.config.suspensions;
    out.camberDeg[0] = susp.front.staticCamber;
    out.camberDeg[1] = susp.rear.staticCamber;
    const pkg = this.profile.aeroPackagesDeg[this.aeroPreset];
    out.aeroPackageDeg[0] = pkg?.[0] ?? 0;
    out.aeroPackageDeg[1] = pkg?.[1] ?? 0;
    out.inRace = this.inRace || !!this.raceControl?.racing;
    out.timeTrial = false;
    out.aidsLocked = !!this.raceControl?.racing && !!this.raceControl.aidsLocked;
    // (the gap and lap rules as of now, at every zone alike; only a car with flaps or Overtake is judged)
    out.detectionOk = this.raceControl?.racing && this.overtakingRules ? this.raceControl.earnedAtDetection("") : null;
    out.autoOvertake = this.autoOvertake;
    out.putBack = this.timesPutBack;
    const w = this.lastWeather;
    out.hasWeather = w !== null;
    if (w) {
      out.waterMm = w.waterMm;
      out.wetness = w.wetness;
      out.ambientC = w.ambientC;
      const ww = w.wheelWaterMm;
      for (let i = 0; i < 4; i++) out.wheelWaterMm[i] = ww ? (ww[i] ?? NaN) : NaN;
      out.windVxMs = w.windVxMs ?? 0;
      out.windVzMs = w.windVzMs ?? 0;
      out.lowGrip = w.lowGrip === true;
    }
  }

  /** V4 wears the tyres: the most worn over the cliff of this car's compound on its axle, for the AI's stops */
  tyreWearToCliff(): number {
    const wear = this.port.carTyreWear;
    if (!wear) return 0;
    const tyres = this.tyreRuntimes();
    const at = this.slot * 4;
    let most = 0;
    for (let i = 0; i < 4; i++) most = Math.max(most, wear[at + i] / 255 / tyres[i < 2 ? 0 : 1].wearCliff);
    return most;
  }

  aiTyreGrip(): number {
    this.tyreGrip ??= fieldTyreGrip(this.config);
    return this.tyreGrip(this.tireCompound, this.tyreConditions);
  }
}

/**
 * The player's car in a V4 field (grid place 0): what the field reads of the player is V4's car 0, followed as the AI
 * cars are. The car the player drives is the session's own (`player`, the TS car V4 is given the controls of): where
 * the field places the player (the grid, a teleport), that car goes too and V4's car 0 is put there again (`respawn`).
 * The session steps it once a frame, before the field's update (the field steps only its AI cars)
 */
export class V4FieldPlayerCar extends V4FieldCar {
  constructor(
    source: F12026CarSim,
    port: V4FieldPort,
    private readonly player: SimulatorCar,
    private readonly respawn: () => void,
    /** `player`'s physics, to be given its first rest again by a race run again (`placeFollowed`); absent: it settles */
    private readonly playerPhysics?: object
  ) {
    super(source, 0, port);
  }

  /** Whether this is the stand-in for `sim` */
  standsFor(sim: FieldSim): boolean {
    return sim === this.player;
  }

  /** The stand-in for `player` (whose profile `base` has) on the field's port */
  static ofPlayer(base: F12026CarSim, port: V4FieldPort, player: SimulatorCar, respawn: () => void, playerPhysics?: object): V4FieldPlayerCar {
    return new V4FieldPlayerCar(base, port, player, respawn, playerPhysics);
  }

  /**
   * On the autopilot when the session's car is: the field then races it by its own rules (following, room), and hands
   * its cap and line to V4's driver as it does for its own cars. Off it, neither is left over from the last time.
   * On the session's car's tyres: the garage and the crew change that car's, and what the field says of the player (the
   * standings, the results) is read from this one
   */
  override step(dtSeconds: number, raw: Partial<ControlInputs>): CarTelemetry {
    if (this.tireCompound !== this.player.tireCompound) this.tireCompound = this.player.tireCompound;
    this.aiAutopilot = this.player.aiAutopilot === true;
    if (!this.aiAutopilot) {
      this.aiSpeedCapMs = Infinity;
      this.aiLineBiasM = 0;
    }
    return super.step(dtSeconds, raw);
  }

  override resetToStartGrid(flyingStart = false, gridSlot = 0, fieldSize?: number, raceStart = false, fairStart = false): void {
    super.resetToStartGrid(flyingStart, gridSlot, fieldSize, raceStart, fairStart);
    const place = () => this.player.resetToStartGrid(flyingStart, gridSlot, fieldSize, raceStart, fairStart);
    if (raceStart && this.playerPhysics) {
      const { fl, fr, rl, rr } = this.player.getTyreSetup().coldPressurePsi;
      placeFollowed(this.playerPhysics, [fl, fr, rl, rr], place);
    } else place();
    this.respawn();
  }

  override teleportToDistance(sMeters: number, speedMs = 0, lateral = 0, keepTyres = false): void {
    super.teleportToDistance(sMeters, speedMs, lateral, keepTyres);
    this.player.teleportToDistance?.(sMeters, speedMs, lateral, keepTyres);
    this.respawn();
  }

  /** The race's fuel is the player's car's: V4's car 0 is given it as the session's (`setRaceFuel`, with the garage's offset) */
  override setRaceFuel(load: RaceFuelLoad | null): void {
    super.setRaceFuel(load);
    this.player.setRaceFuel?.(load);
  }

  override teleportToTurn(turnNumber: number): void {
    super.teleportToTurn(turnNumber);
    this.player.teleportToTurn?.(turnNumber);
    this.respawn();
  }

  override restorePose(pose: RestoredPose): void {
    super.restorePose(pose);
    if (this.player.restorePose) this.player.restorePose(pose);
    else this.player.teleportToDistance(pose.s ?? this.player.sMeters, pose.speedMs);
    this.respawn();
  }
}

/**
 * The session's own car under V4: every placement of it is followed by `placed()`, V4's car 0 put where the TS car now
 * is, so no caller of the session's has to remember it: `restorePose` (a tow to the pits, a rejoin, a room qualifying's
 * pit box), `resetToStartGrid` (a race's grid slot, standing or in a rolling formation, online too), `teleportToDistance`
 * (a pits order with no pit lane, a tow with no grid slot) and `teleportToTurn`. Not while `quiet()` (a flashback that
 * brings V4's whole world back, car 0 with it). A placement the car does not have is left as it is
 */
export function followPlacements(car: SimulatorCar, placed: () => void, quiet: () => boolean = () => false): () => void {
  const own = car.restorePose;
  if (own) {
    car.restorePose = (pose) => {
      own.call(car, pose);
      if (!quiet()) placed();
    };
  }
  const grid = car.resetToStartGrid;
  if (grid) {
    car.resetToStartGrid = (...args) => {
      grid.apply(car, args);
      if (!quiet()) placed();
    };
  }
  const toDistance = car.teleportToDistance;
  if (toDistance) {
    car.teleportToDistance = (...args) => {
      toDistance.apply(car, args);
      if (!quiet()) placed();
    };
  }
  const toTurn = car.teleportToTurn;
  if (toTurn) {
    car.teleportToTurn = (...args) => {
      toTurn.apply(car, args);
      if (!quiet()) placed();
    };
  }
  // On late adoption the game follows the stand-in. Internal moves of its twin stay local.
  return () => {
    if (own) car.restorePose = own;
    if (grid) car.resetToStartGrid = grid;
    if (toDistance) car.teleportToDistance = toDistance;
    if (toTurn) car.teleportToTurn = toTurn;
  };
}
