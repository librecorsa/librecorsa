/**
 * A car of the race's field that another sim drives (V4): it is put on a spot as a car is (the grid, a teleport, a
 * recovery) and then moved by that sim's poses. Nothing of it is integrated: what the field reads of it (`FieldSim`)
 * is the last pose's, and what the field tells it is kept for the sim that drives it (`v4-field-car.ts`).
 *
 * Its circuit, line, profile and colliders are those of the session's car of the same profile (`source`).
 *
 * No DOM; three.js for its vectors.
 */
import * as THREE from "three";
import type { BuiltTrackData, TrackProjectionResult } from "@/lib/track-data";
import { createTrackSampleBuffer } from "@/lib/track-data";
import type { AeroSetupPreset, CarTelemetry, ControlInputs, DriverAssistPreset, F12026Channels, RacingLineId, TireCompound, VehicleModelId } from "@/types/f1";
import type { AeroWakeState } from "./aero-wake";
import type { AiDrivePlan } from "./ai/drive-plan";
import { type CarDamageEffects, withDamage } from "./car-damage";
import { DEFAULT_CHASSIS_SETUP, FUEL_LOAD, startingFuelKg } from "./car-setup";
import { newCarChannels, newCarTelemetry } from "./car-telemetry";
import type { ContactBox } from "./contact-box";
import { AMBIENT_C, type CarSimProfile, type CarSpot, distanceSpot, type F12026CarSim, type SpotCar, startSpot, TrackSampleGroundQuery, turnSpot } from "./f12026-car/F12026CarSim";
import { carCompoundSlots, compoundData, compoundForSlot, v4StartCompoundSlot, type CarPhysicsConfig } from "./f12026-car/F12026CarConfig";
import { createGroundHit, type GroundQuery, type WallQuery } from "./f12026-car/TrackColliderQuery";
import { createTyreRuntime, defaultColdPressurePsi, type FollowedPose, MIN_ROLLING_RADIUS_M, type TyreRuntime } from "./f12026-car/VehiclePhysics";
import type { OvertakingRaceControl, OvertakingRules } from "./overtaking-rules";
import { raceStartFuel, type RaceFuelLap, type RaceFuelLoad } from "./race-fuel";
import { FULL_REALISM, type SimRealismFlags } from "./sim-realism";
import type { BrakingGuide } from "./speed-profile";
import type { FieldSim, SimulatorCar, SimulatorWheel, TyreVisualState } from "./simulator-car";
import { trackColliders } from "./track-colliders";
import type { FieldTyreConditions } from "./v4-field-tyre";
import type { WeatherContactSample } from "./weather";

/** What `restorePose` takes (simulator-car.ts) */
export type RestoredPose = Parameters<NonNullable<SimulatorCar["restorePose"]>>[0];

/** A spot a car was put on (`placedOn`): world x / z, heading (rad) and speed (m/s) */
export interface PlacedSpot {
  readonly x: number;
  readonly z: number;
  readonly yawRad: number;
  readonly speedMs: number;
}

const G = 9.81;
/** How far above the height it is thought to be at the ground under a spot is looked for (m): not a bridge's deck */
const SPOT_PROBE_UP_M = 1;
/** How far above a wheel's mounting point its ground is looked for (m) */
const WHEEL_PROBE_UP_M = 0.6;
/** The highest ground under a spot is the one a car put there stands on */
const TOPMOST_PROBE_M = 1e4;
/** The most a parked tyre is drawn squashed (m) */
const MAX_DEFLECTION_M = 0.045;
/** The simulator's wheel order FR, FL, RR, RL in the physics' FL, FR, RL, RR (which is how a pose counts them) */
const POSE_WHEEL = [1, 0, 3, 2] as const;

const wrap = (s: number, L: number) => ((s % L) + L) % L;
const wrapHalf = (d: number, L: number) => ((((d + L / 2) % L) + L) % L) - L / 2;

const spotHit = createGroundHit();
const spotUp = new THREE.Vector3();
const spotLeft = new THREE.Vector3();
const spotAhead = new THREE.Vector3();
const spotBasis = new THREE.Matrix4();
const spotTurn = new THREE.Quaternion();
const _proj: TrackProjectionResult = { sample: createTrackSampleBuffer(), s: 0, lateralOffset: 0, distSq: 0 };
const _basis = new THREE.Matrix4();
const _up = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _v = new THREE.Vector3();

/**
 * The pose of a car standing on `spot`: on the ground there and level with it (about `nearY`, the height without
 * ground), at the spot's speed along its heading, pedals off; `gear` and `rpm` are what it shows meanwhile
 */
export function spotPose(spot: PlacedSpot, ground: GroundQuery | null | undefined, nearY: number, gear: number, rpm: number): FollowedPose {
  let y = nearY;
  spotUp.set(0, 1, 0);
  if (ground?.query(spot.x, spot.z, nearY + SPOT_PROBE_UP_M, spotHit)) {
    y = spotHit.height;
    spotUp.set(spotHit.nx, spotHit.ny, spotHit.nz).normalize();
  }
  // Model axes: +X left, +Y up, +Z forward
  spotLeft.set(Math.cos(spot.yawRad), 0, -Math.sin(spot.yawRad));
  spotAhead.crossVectors(spotLeft, spotUp).normalize();
  spotLeft.crossVectors(spotUp, spotAhead);
  spotTurn.setFromRotationMatrix(spotBasis.makeBasis(spotLeft, spotUp, spotAhead));
  return {
    pos: [spot.x, y, spot.z],
    quat: [spotTurn.x, spotTurn.y, spotTurn.z, spotTurn.w],
    vel: [spot.speedMs * spotAhead.x, spot.speedMs * spotAhead.y, spot.speedMs * spotAhead.z],
    yawRate: 0,
    steerAngle: 0,
    speedKmh: spot.speedMs * 3.6,
    rpm,
    throttle: 0,
    brake: 0,
    gear,
    wheelSpinRad: [0, 0, 0, 0],
    wheelHubY: [NaN, NaN, NaN, NaN],
  };
}

/** One corner of a followed car, in the simulator's wheel order */
interface Corner {
  readonly front: boolean;
  /** Its mounting point in the car frame about the centre of gravity (x + left, z + forward) */
  readonly hardpoint: THREE.Vector3;
  readonly hardpointWorld: THREE.Vector3;
  hubY: number;
  groundY: number;
}

export class FollowedCar implements FieldSim {
  readonly telemetry: CarTelemetry;
  readonly worldPosition = new THREE.Vector3();
  readonly worldQuaternion = new THREE.Quaternion();
  readonly worldVelocity = new THREE.Vector3();
  readonly wheels: [SimulatorWheel, SimulatorWheel, SimulatorWheel, SimulatorWheel];
  readonly tyreVisuals: [TyreVisualState, TyreVisualState, TyreVisualState, TyreVisualState];
  readonly wheelbaseM: number;
  readonly contactBox: ContactBox;
  /** The spot the car was last put on (world m, rad, m/s) */
  placedOn: PlacedSpot | null = null;

  // What the field says to a car it races
  aiAutopilot = false;
  aiSelfRecovery = true;
  aiKickdown = false;
  aiPaceScale = 0.8;
  aiLineBiasM = 0;
  aiSpeedCapMs = Infinity;
  aiTopSpeedOpen = false;
  aiAssistedAids = false;
  aiTargetSpeedMs: Float64Array | null = null;
  aiSteerGain = 1;
  aiSkill = 70;
  aiErsIntent: "conserve" | "balanced" | "attack" | null = null;
  aiPlan: AiDrivePlan | null = null;
  aiAutoTyres = false;
  assistPreset: DriverAssistPreset = "semi_pro";
  autoGearbox = true;
  autoOvertake = true;
  gridHold = false;
  inRace = false;
  speedLimiterMs: number | undefined = undefined;
  raceControl: OvertakingRaceControl | null = null;
  aeroPreset: AeroSetupPreset = "balanced";

  protected readonly track: BuiltTrackData;
  protected readonly profile: CarSimProfile;
  protected readonly config: CarPhysicsConfig;
  /** Where its tyres start from and the road's water, for the grip the race plans it with */
  protected readonly tyreConditions: FieldTyreConditions;
  private readonly wheelWaterMm: [number, number, number, number] = [0, 0, 0, 0];
  private readonly runtimes = new Map<TireCompound, readonly [TyreRuntime, TyreRuntime]>();
  protected compound: TireCompound;
  protected rules: OvertakingRules;
  protected raceFuelLoad: RaceFuelLoad | null = null;
  protected coldStartPlace = false;
  protected timesPutBack = 0;
  protected lastWeather: WeatherContactSample | null = null;
  private raceFuelOn = false;
  private lastWake: AeroWakeState | null = null;
  private damage: Readonly<CarDamageEffects> | null = null;
  private readonly channels: F12026Channels = newCarChannels();
  private readonly line: RacingLineId;
  private collider: GroundQuery | null;
  private walls: WallQuery | null;
  private readonly sampleGround: TrackSampleGroundQuery;
  private readonly corners: readonly [Corner, Corner, Corner, Corner];
  /** The centre of gravity, from which the wheels hang */
  private readonly cg = new THREE.Vector3();
  private s = 0;
  private lateral = 0;
  private hintS: number | undefined;
  private vy = 0;
  private yawRate = 0;
  private steer = 0;
  private lastSpeedMs = 0;
  private fuelKg = 0;
  /** The lap clock of the followed place: laps over the line, and the lap under way's time */
  private simTimeMs = 0;
  private lapStartMs = 0;
  /** The next crossing of the line starts the first lap rather than ending one (from a standing start behind it) */
  private lineCrossingStartsLap = true;
  /** A standing car's load on a front and a rear tyre (N) and how far it squashes it (m), for this fuel and compound */
  private readonly restLoadN: [number, number] = [0, 0];
  private readonly restDeflM: [number, number] = [0, 0];

  constructor(private readonly source: F12026CarSim) {
    const car = source.spotCar();
    const profile = (this.profile = car.profile);
    this.track = car.track;
    this.line = car.line;
    this.collider = car.collider;
    this.walls = car.walls;
    this.sampleGround = new TrackSampleGroundQuery(car.track);
    const config = (this.config = profile.config);
    const chassis = config.chassis;
    this.compound = carCompoundSlots(config.compoundSlots)[0];
    this.rules = source.overtakingRules ?? "none";
    this.wheelbaseM = chassis.wheelbase;
    this.contactBox = source.contactBox;
    const a = chassis.wheelbase * (1 - chassis.frontWeightFraction);
    const b = chassis.wheelbase * chassis.frontWeightFraction;
    const corner = (k: number): Corner => {
      const front = k < 2;
      // (FR, FL, RR, RL: +X is the car's left)
      const half = (front ? chassis.trackWidthFront : chassis.trackWidthRear) * 0.5;
      return { front, hardpoint: new THREE.Vector3(k % 2 === 1 ? half : -half, 0, front ? a : -b), hardpointWorld: new THREE.Vector3(), hubY: 0, groundY: 0 };
    };
    this.corners = [corner(0), corner(1), corner(2), corner(3)];
    const wheel = (): SimulatorWheel => ({
      worldPos: { x: 0, y: 0, z: 0 },
      zRoad: 0,
      fzN: 0,
      combinedSlipNorm: 0,
      slideSpeedMs: 0,
      lockShare: 0,
      surfaceType: "asphalt",
      surfaceKind: "road",
      spinVel: 0,
    });
    this.wheels = [wheel(), wheel(), wheel(), wheel()];
    const tyres = this.compoundData;
    const visual = (radius: number): TyreVisualState => ({
      loadedRadiusM: radius,
      // A number from the start (NaN: no other sim's size), never undefined: a field written both ways is boxed
      r0M: Number.NaN,
      verticalDeflectionM: 0,
      lateralForceN: 0,
      camberRad: 0,
      contactInCar: { x: 0, y: 0, z: 0 },
      hubInCar: { x: 0, y: 0, z: 0 },
      hubRateInCarMs: 0,
      carcassDeflectionXM: 0,
      carcassDeflectionYM: 0,
      onRoad: true,
    });
    this.tyreVisuals = [visual(tyres.front.radius), visual(tyres.front.radius), visual(tyres.rear.radius), visual(tyres.rear.radius)];
    this.telemetry = newCarTelemetry(config.engine.idleRpm, chassis.totalMassKg);
    this.telemetry.f12026 = this.channels;
    this.channels.carId = profile.model ?? profile.id;
    this.channels.hasErs = profile.hasErs;
    this.channels.hasBattery = profile.hasErs || !!profile.config.electricDrive;
    this.channels.hasCoolantModel = profile.config.aero.cooling !== undefined;
    this.channels.hasDrs = profile.hasDrs && this.rules !== "none";
    this.tyreConditions = {
      tyreBlankets: null,
      coldGarageStart: false,
      ambientC: AMBIENT_C,
      realism: { ...FULL_REALISM },
      waterMm: 0,
      wheelWaterMm: this.wheelWaterMm,
      wetness: 0,
      totalMassKg: chassis.totalMassKg,
    };
    // On the grid's first slot until the field places it
    this.putOnGrid(false, 0, undefined, false);
  }

  get vehicleId(): VehicleModelId {
    return this.profile.model ?? (this.profile.id as VehicleModelId);
  }

  /** The physics of its own its profile is (a mod car's file), null on its model's */
  get ownPhysics(): CarSimProfile | null {
    return this.source.ownPhysics;
  }

  /** The braking guide of the car it is made from: the same profile and line, under the same sky */
  get brakingGuide(): BrakingGuide {
    return this.source.brakingGuide;
  }

  get racingLineId(): RacingLineId {
    return this.line;
  }

  get contactMassKg(): number {
    return this.tyreConditions.totalMassKg;
  }

  get contactYawInertiaKgM2(): number {
    const ch = this.config.chassis;
    return (ch.inertia.yaw * this.tyreConditions.totalMassKg) / ch.totalMassKg;
  }

  get groundQuery(): GroundQuery | null {
    return this.collider;
  }

  get sMeters(): number {
    return this.s;
  }

  set sMeters(value: number) {
    const L = this.track.totalLengthM;
    const ds = wrapHalf(value - this.s, L);
    if (ds === 0) return;
    const t = this.track.getSampleAtDistance(this.s).tangent;
    const tl = Math.hypot(t.x, t.z) || 1;
    this.cg.x += (t.x / tl) * ds;
    this.cg.z += (t.z / tl) * ds;
    this.hintS = wrap(value, L);
    this.moved();
  }

  get lateralOffsetM(): number {
    return this.lateral;
  }

  set lateralOffsetM(value: number) {
    const dl = value - this.lateral;
    if (dl === 0) return;
    const b = this.track.getSampleAtDistance(this.s).binormal;
    const bl = Math.hypot(b.x, b.z) || 1;
    this.cg.x += (b.x / bl) * dl;
    this.cg.z += (b.z / bl) * dl;
    this.moved();
  }

  get vxMs(): number {
    return this.worldVelocity.dot(_axis.set(0, 0, 1).applyQuaternion(this.worldQuaternion));
  }

  set vxMs(value: number) {
    const along = value - this.vxMs;
    this.worldVelocity.addScaledVector(_axis.set(0, 0, 1).applyQuaternion(this.worldQuaternion), along);
  }

  get vyMs(): number {
    return this.vy;
  }

  get yawRateRadS(): number {
    return this.yawRate;
  }

  get steerAngleNorm(): number {
    return this.steer;
  }

  get tireCompound(): TireCompound {
    return this.compound;
  }

  set tireCompound(compound: TireCompound) {
    // A compound the car has no slot for (another car's super soft) is its soft
    this.compound = this.config.compoundSlots[compound] ? compound : "soft";
    this.weighTyres();
  }

  get tyreCompounds(): TireCompound[] {
    return carCompoundSlots(this.config.compoundSlots);
  }

  get v4StartCompound(): TireCompound {
    return v4StartCompoundSlot(this.config.compoundSlots);
  }

  get qualifyingCompound(): TireCompound | undefined {
    return this.config.qualifyingSlot;
  }

  /** The overtaking aids of the car's era; undefined: none */
  get overtakingRules(): OvertakingRules | undefined {
    return this.profile.hasDrs && this.rules !== "none" ? this.rules : undefined;
  }

  /** Fuel is burnt: the realism's fuel use, or a race's fuel (`setRaceFuel`) */
  protected get burnsFuel(): boolean {
    return this.tyreConditions.realism.fuelUse || this.raceFuelOn;
  }

  protected get compoundData() {
    return compoundData(this.config, compoundForSlot(this.config.compoundSlots, this.compound));
  }

  /** The fitted compound's front and rear tyres, as the car's data has them */
  protected tyreRuntimes(): readonly [TyreRuntime, TyreRuntime] {
    let tyres = this.runtimes.get(this.compound);
    if (!tyres) this.runtimes.set(this.compound, (tyres = [createTyreRuntime(this.compoundData), createTyreRuntime(this.compoundData, true)]));
    return tyres;
  }

  /** Not integrated: the sim it follows drives it */
  step(_dtSeconds: number, _raw: Partial<ControlInputs>): CarTelemetry {
    return this.telemetry;
  }

  // --- placements -----------------------------------------------------------

  resetToStartGrid(flyingStart = false, gridSlot = 0, fieldSize?: number, raceStart = false, _fairStart = false): void {
    this.putOnGrid(flyingStart, gridSlot, fieldSize, raceStart);
  }

  teleportToDistance(sMeters: number, speedMs = 0, lateral = 0, _keepTyres = false): void {
    this.lineCrossingStartsLap = false;
    this.put(distanceSpot(this.track, wrap(sMeters, this.track.totalLengthM), lateral, Math.max(0, speedMs)));
  }

  teleportToTurn(turnNumber: number): void {
    this.lineCrossingStartsLap = false;
    this.put(turnSpot(this.spotCar(), turnNumber));
  }

  /** Put back at a recorded pose (a rewind, a recovery) */
  restorePose(pose: RestoredPose): void {
    if (!pose.keepLap) this.timesPutBack++;
    if (pose.outLap !== undefined) this.lineCrossingStartsLap = pose.outLap;
    if (pose.lapCount !== undefined && Number.isFinite(pose.lapCount)) this.telemetry.lapCount = Math.max(0, Math.floor(pose.lapCount));
    const p = this.track.projectWorldToTrack(pose.x, pose.z, pose.s ?? this.s);
    this.put({ s: p.s, x: pose.x, z: pose.z, yawRad: pose.yawRad, speedMs: Math.max(0, pose.speedMs) });
    if (pose.pitLane === true && this.track.pitLane) this.telemetry.pitLane = { laneM: 0, offsetM: 0, inLimitZone: true };
  }

  private spotCar(): SpotCar {
    const ch = this.config.chassis;
    const tyres = this.compoundData;
    return {
      ...this.source.spotCar(),
      collider: this.collider,
      walls: this.walls,
      footprint: () => ({
        halfWidthM: 0.5 * Math.max(ch.trackWidthFront + tyres.front.width, ch.trackWidthRear + tyres.rear.width),
        frontM: ch.wheelbase * (1 - ch.frontWeightFraction),
        rearM: ch.wheelbase * ch.frontWeightFraction,
      }),
    };
  }

  private putOnGrid(flyingStart: boolean, gridSlot: number, fieldSize: number | undefined, raceStart: boolean): void {
    // A point-to-point course is driven from a standing start: its road ends behind the start line
    const pointToPoint = !!this.track.pointToPoint;
    if (pointToPoint) flyingStart = false;
    // Out of the garage at the full realism level (see `F12026CarSim.resetToStartGrid`)
    this.coldStartPlace = !flyingStart && !raceStart && !pointToPoint && !this.aiAutopilot;
    this.speedLimiterMs = undefined;
    this.raceFuelOn = false;
    this.raceFuelLoad = null;
    this.fillFuel();
    this.put(startSpot(this.spotCar(), flyingStart, gridSlot, fieldSize));
    // From a race's standing start ahead of the line (some circuits paint the grid there) the first crossing ends lap 1
    this.lineCrossingStartsLap = !(raceStart && !flyingStart && !pointToPoint && this.s > 0 && this.s < this.track.totalLengthM * 0.5);
    this.simTimeMs = this.lapStartMs = 0;
    this.telemetry.currentLapTimeMs = 0;
  }

  /** On `spot`: the car the field reads is on it, at rest or at its speed, until the sim it follows says otherwise */
  private put(spot: CarSpot): void {
    this.placedOn = { x: spot.x, z: spot.z, yawRad: spot.yawRad, speedMs: spot.speedMs };
    this.hintS = spot.s;
    const c = this.channels;
    c.wallContact = false;
    c.wallContactS = 0;
    c.wallImpact = null;
    c.wallHardHits = 0;
    const t = this.telemetry;
    t.pitLane = null;
    // (the wake as it was at the placement, the damage with it)
    t.aeroWakeDownforceMult = Math.round((withDamage(this.lastWake, this.damage)?.totalDownforceMultiplier ?? 1) * 1000) / 1000;
    t.gear = 1;
    t.rpm = this.config.engine.idleRpm;
    this.followPlacedOn(this.placedOn);
  }

  private followPlacedOn(spot: PlacedSpot): void {
    const nearY = (this.collider ?? this.sampleGround).query(spot.x, spot.z, TOPMOST_PROBE_M, spotHit) ? spotHit.height : 0;
    this.follow(spotPose(spot, this.collider, nearY, this.telemetry.gear, this.telemetry.rpm), 0, true);
  }

  // --- the followed pose ----------------------------------------------------

  /**
   * The car is where the other sim has it, `dtS` after its last pose: its body, speeds, wheels and pedals are that
   * sim's, and its place on the lap is the pose projected onto the circuit's line
   */
  followExternalPose(p: FollowedPose, dtS: number): void {
    this.follow(p, dtS, false);
  }

  private follow(p: FollowedPose, dtS: number, placed: boolean): void {
    const dt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
    const q = this.worldQuaternion.set(p.quat[0], p.quat[1], p.quat[2], p.quat[3]);
    this.worldPosition.set(p.pos[0], p.pos[1], p.pos[2]);
    this.worldVelocity.set(p.vel[0], p.vel[1], p.vel[2]);
    _up.setFromMatrixColumn(_basis.makeRotationFromQuaternion(q), 1);
    this.cg.copy(this.worldPosition).addScaledVector(_up, this.config.chassis.cgHeight);
    const L = this.track.totalLengthM;
    const proj = this.track.projectWorldToTrackInto
      ? this.track.projectWorldToTrackInto(p.pos[0], p.pos[2], _proj, this.hintS)
      : this.track.projectWorldToTrack(p.pos[0], p.pos[2], this.hintS);
    const speedMs = Math.max(0, p.speedKmh / 3.6);
    const prevS = this.s;
    this.s = wrap(proj.s, L);
    this.lateral = proj.lateralOffset;
    this.hintS = this.s;
    const ax = dt > 0 ? (speedMs - this.lastSpeedMs) / dt : 0;
    const ay = speedMs * p.yawRate;
    this.lastSpeedMs = speedMs;
    // + turning right, as the field's spin judge and contacts read it
    this.yawRate = -p.yawRate;
    this.vy = this.worldVelocity.dot(_axis.set(1, 0, 0).applyQuaternion(q));
    const maxSteerRad = this.config.chassis.maxRoadWheelDeg * (Math.PI / 180);
    this.steer = Math.min(1, Math.max(-1, -p.steerAngle / Math.max(1e-3, maxSteerRad)));
    this.followWheels(p, speedMs, placed);

    const t = this.telemetry;
    t.speedMs = speedMs;
    t.speedKmh = speedMs * 3.6;
    t.rpm = this.config.electricDrive?.electricOnly === true ? 0 : Math.round(p.rpm);
    if (Number.isFinite(p.gear)) t.gear = p.gear;
    t.throttle = Math.min(1, Math.max(0, p.throttle));
    t.brake = Math.min(1, Math.max(0, p.brake));
    t.steering = this.steer;
    t.longitudinalG = ax / G;
    t.lateralG = -ay / G;
    // A full store, as a car is put down (NaN: it has none); the sim it follows says better where it can
    const full = this.config.ers.ERS_MAX_CHARGE;
    t.ersBatteryPercent = (full / full) * 100;
    t.fuelKg = Math.round(this.fuelKg * 100) / 100;
    t.trackDistanceM = this.s;
    t.trackProgress = this.s / L;
    t.lateralOffsetM = this.lateral;
    t.aiAutopilot = this.aiAutopilot;
    if (dt > 0) this.runLapClock(prevS, dt);
  }

  private runLapClock(prevS: number, dt: number): void {
    const L = this.track.totalLengthM;
    this.simTimeMs += dt * 1000;
    if (prevS > L * 0.85 && this.s < L * 0.15) {
      if (this.lineCrossingStartsLap) this.lineCrossingStartsLap = false;
      else this.telemetry.lapCount++;
      this.lapStartMs = this.simTimeMs;
    }
    this.telemetry.currentLapTimeMs = this.simTimeMs - this.lapStartMs;
  }

  /**
   * The wheels and the drawn tyres: each hub where the pose has it, the contact under it by the tyre's size. A pose
   * without hubs leaves them where they were on the body; a car just `placed` stands them on the ground under it
   */
  private followWheels(p: FollowedPose, speedMs: number, placed: boolean): void {
    const q = this.worldQuaternion;
    _up.set(0, 1, 0).applyQuaternion(q);
    const upY = Math.max(0.5, _up.y);
    const tyres = this.compoundData;
    for (let k = 0; k < 4; k++) {
      const c = this.corners[k];
      const axle = c.front ? tyres.front : tyres.rear;
      const i = c.front ? 0 : 1;
      c.hardpointWorld.copy(c.hardpoint).applyQuaternion(q).add(this.cg);
      _v.set(c.hardpoint.x, 0, c.hardpoint.z).applyQuaternion(q).add(this.worldPosition);
      const vis = this.tyreVisuals[k];
      const hub = (vis.hubInCar ??= { x: 0, y: 0, z: 0 });
      const defl = this.restDeflM[i];
      const hubY = p.wheelHubY[POSE_WHEEL[k]];
      if (Number.isFinite(hubY)) {
        c.hubY = hubY;
        c.groundY = hubY - (axle.radius - defl);
      } else if (placed) {
        const ground = this.collider ?? this.sampleGround;
        const found = ground.query(c.hardpointWorld.x, c.hardpointWorld.z, c.hardpointWorld.y + WHEEL_PROBE_UP_M, spotHit);
        c.groundY = found ? spotHit.height : this.worldPosition.y;
        c.hubY = c.groundY + (axle.radius - defl);
      } else {
        c.hubY = _v.y + hub.y * upY;
        c.groundY = c.hubY - (axle.radius - defl);
      }
      const wheel = this.wheels[k];
      wheel.worldPos.x = c.hardpointWorld.x;
      wheel.worldPos.y = c.groundY;
      wheel.worldPos.z = c.hardpointWorld.z;
      wheel.zRoad = c.groundY;
      wheel.fzN = this.restLoadN[i];
      wheel.spinVel = speedMs / Math.max(MIN_ROLLING_RADIUS_M, axle.radius - defl / 3);

      vis.verticalDeflectionM = defl;
      // The other sim's tyre size where it has said (V4 runs the car's real tyre), else the data's
      const r0 = this.followedTyreR0(c.front);
      vis.r0M = r0 > 0.05 ? r0 : Number.NaN;
      vis.loadedRadiusM = (r0 > 0.05 ? r0 : axle.radius) - defl;
      const camberDeg = (c.front ? this.config.suspensions.front : this.config.suspensions.rear).staticCamber;
      vis.camberRad = (k % 2 === 1 ? 1 : -1) * camberDeg * (Math.PI / 180);
      hub.x = c.hardpoint.x;
      hub.y = (c.hubY - _v.y) / upY;
      hub.z = c.hardpoint.z;
      const contact = vis.contactInCar!;
      contact.x = c.hardpoint.x;
      contact.y = hub.y - vis.loadedRadiusM;
      contact.z = c.hardpoint.z;
    }
  }

  /**
   * What a standing car puts on a tyre and how far that squashes it (the drawn tyres' squash, which a pose does not
   * send): worked out when the fuel or the compound changes, not every frame
   */
  private weighTyres(): void {
    const ch = this.config.chassis;
    // The fuel's weight acts at the tank: its moment about the centre of gravity moves load between the axles
    const tankShiftN = (this.fuelKg * G * (ch.fuelTank?.z ?? 0)) / ch.wheelbase;
    const sprungKg = this.tyreConditions.totalMassKg - 2 * ch.unsprungMassFront - 2 * ch.unsprungMassRear;
    const runtimes = this.tyreRuntimes();
    const data = this.compoundData;
    for (let i = 0; i < 2; i++) {
      const front = i === 0;
      const sprungN = sprungKg * G * (front ? ch.frontWeightFraction : 1 - ch.frontWeightFraction);
      const loadN = 0.5 * (sprungN + (front ? tankShiftN : -tankShiftN)) + (front ? ch.unsprungMassFront : ch.unsprungMassRear) * G;
      const tyre = runtimes[i];
      const rate = tyre.pressureSpring.evaluate(defaultColdPressurePsi(tyre.data)) * (front ? data.front : data.rear).verticalRateScale;
      this.restLoadN[i] = loadN;
      this.restDeflM[i] = Math.min(MAX_DEFLECTION_M, Math.max(0, loadN / Math.max(1e4, rate)));
    }
  }

  /** The followed car's tyre unloaded radius as the sim it follows runs it (front or rear, m); NaN: the data's */
  protected followedTyreR0(_front: boolean): number {
    return Number.NaN;
  }

  /** The car was moved without a pose (the field's `sMeters` / `lateralOffsetM`): where it is now on the lap */
  private moved(): void {
    this.worldPosition.copy(this.cg).addScaledVector(_up.set(0, 1, 0).applyQuaternion(this.worldQuaternion), -this.config.chassis.cgHeight);
    const p = this.track.projectWorldToTrackInto
      ? this.track.projectWorldToTrackInto(this.worldPosition.x, this.worldPosition.z, _proj, this.hintS)
      : this.track.projectWorldToTrack(this.worldPosition.x, this.worldPosition.z, this.hintS);
    this.hintS = p.s;
    this.s = p.s;
    this.lateral = p.lateralOffset;
  }

  // --- what the session tells it --------------------------------------------

  attachTrackRoot(root: THREE.Object3D): void {
    const wasOn = this.collider !== null;
    const { ground, walls } = trackColliders(root);
    if (!ground) return;
    this.collider = ground;
    this.walls = walls.segments.length > 0 ? walls : null;
    // A car at rest is put on the collider heights where it is
    if (!wasOn && Math.abs(this.vxMs) < 0.5) {
      _axis.set(0, 0, 1).applyQuaternion(this.worldQuaternion);
      this.put({ s: this.s, x: this.cg.x, z: this.cg.z, yawRad: Math.atan2(_axis.x, _axis.z), speedMs: 0 });
    }
  }

  setOvertakingRules(rules: OvertakingRules): void {
    this.rules = rules;
    this.channels.hasDrs = this.profile.hasDrs && rules !== "none";
  }

  /**
   * A race's fuel (race-fuel.ts): the race's load into the car at its grid, burnt from here on whatever the realism
   * says. Null: the garage's load back in, and none burnt (leaving the race)
   */
  setRaceFuel(load: RaceFuelLoad | null): void {
    this.raceFuelLoad = load ? { needKg: load.needKg, ownOffset: load.ownOffset } : null;
    if (!load) {
      if (!this.raceFuelOn) return;
      this.raceFuelOn = false;
      this.fillFuel();
      return;
    }
    this.raceFuelOn = true;
    this.takeFuel(raceStartFuel(load, DEFAULT_CHASSIS_SETUP.fuelDeltaKg, FUEL_LOAD[this.source.setupCar]).kg);
  }

  private fillFuel(): void {
    this.takeFuel(startingFuelKg(this.source.setupCar, DEFAULT_CHASSIS_SETUP));
  }

  private takeFuel(kg: number): void {
    this.fuelKg = kg;
    this.tyreConditions.totalMassKg = this.config.chassis.totalMassKg + (Number.isFinite(kg) ? Math.max(0, kg) : 0);
    this.telemetry.fuelKg = Number(kg.toFixed(2));
    this.weighTyres();
  }

  setSimRealism(flags: SimRealismFlags): void {
    this.tyreConditions.realism = { ...flags };
  }

  setWeatherSample(sample: WeatherContactSample): void {
    if (![sample.waterMm, sample.wetness, sample.ambientC].every(Number.isFinite)) return;
    this.lastWeather = sample;
    const at = this.tyreConditions;
    const water = Math.max(0, sample.waterMm);
    at.waterMm = water;
    // The sample counts its wheels FR, FL, RR, RL; the tyres' conditions front left first
    const wheels = sample.wheelWaterMm;
    for (let i = 0; i < 4; i++) this.wheelWaterMm[i] = wheels ? Math.max(0, wheels[POSE_WHEEL[i]] ?? sample.waterMm) : water;
    at.wetness = Math.min(1, Math.max(0, sample.wetness));
    at.ambientC = sample.ambientC;
  }

  setTrackEvolutionSample(): void {}

  setAeroWakeState(wake: AeroWakeState | null): void {
    this.lastWake = wake;
  }

  setDamageEffects(effects: Readonly<CarDamageEffects> | null): void {
    this.damage = effects;
  }

  /** Contact between cars is the other sim's */
  applyRigidBodyCollision(_posDeltaX: number, _posDeltaZ: number, _velDeltaX: number, _velDeltaZ: number, _yawRateDeltaRadS: number): void {}

  /** None: the tow's drag comes off the car in the other sim, which has no figure yet for what that costs it under braking */
  towBrakeLossMs2(): number {
    return 0;
  }

  // --- what the field's plans and its learner ask, of the source's line and road --------

  aiBaseSpeedProfile(): Float32Array {
    return this.source.aiBaseSpeedProfile();
  }

  lateralRangeAt(s: number): [number, number] {
    return this.source.lateralRangeAt(s);
  }

  aiOwnTargetAt(s: number): number {
    return this.source.aiOwnTargetAt(s, this.aiLineBiasM);
  }

  raceFuelLap(plan: AiDrivePlan): RaceFuelLap | null {
    return this.source.raceFuelLap(plan);
  }
}
