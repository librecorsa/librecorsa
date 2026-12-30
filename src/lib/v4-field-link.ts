/**
 * The V4 session's side of a race whose AI cars V4 drives (`?sim=v4&v4field=1`): the port the field's cars use
 * (`V4FieldPort`, v4-field-car.ts) on the live V4 session. It
 *
 * - puts each AI car into V4 where the field places it (its config registered once, then `spawn_car` at its pose);
 * - hands the field's cars V4's poses for their grid places from the pose bridge, once V4 has the car where it was
 *   last placed (a pose from before the spawn is not followed);
 * - gives V4 the circuit as its AI track and each car its driver (`load_ai_track_json`, `load_ai_line`,
 *   `enable_ai_driver`: the field ABI request's M1) where the sim has them: without them the cars stand where they
 *   were put, and the race still runs round the player;
 * - tells V4 what the session told each car, as it tells the player's (`tellSession`): its overtaking aids, the weather
 *   on its stretch of road, the race's energy session, its fuel use and the damage level;
 * - keeps V4's cars on the rain tyres the field has them on (`fitTyres`: at the start, off a stop, and where the field
 *   changes them without one), and in a wet race the braking the field plans with as V4's drivers have it on the water;
 * - keeps the field's racecraft for each car (`capMs` / `biasM`), for the sim's per-frame targets once it reads them.
 *
 * World calls by name go through the worker's `fieldCall`: one this sim lacks answers `applied: false`, is noted once
 * and not sent again.
 */
import { planCheckFor, type BuiltTrackData } from "@/lib/track-data";
import { type GoodPlace, V4PlaceDoor } from "@/lib/v4-place-door";
import type { PitLaneModel } from "./sim/pit/pit-lane";
import type { PlayerDamageStatus, RacingLineId, TireCompound, VehicleModelId } from "@/types/f1";
import type { AiErsIntent } from "./sim/ai-racecraft";
import { CONE_LANE_EDGES, coneLaneRangeAt } from "./sim/cone-lanes";
import { DRAWN_ROAD_EDGES, drawnRoadRangeAt } from "./sim/drawn-road-edges";
import { aiLineOffsetM } from "./sim/speed-profile";
import { v4LineMoveAt, v4MovedLine } from "./sim/v4-line-moves";
import { DEFAULT_PLAN_GRIP, OWN_PHYSICS_PLAN_GRIP, v4PlanGrip } from "./sim/v4-plan-grip";
import { isRainCompound } from "./sim/wet-tyres";
import type { PlayerLines, PlayersLine } from "./sim/player-lines";
import type { V4FieldCar, V4FieldPort, V4FieldPose } from "./sim/v4-field-car";
import { createGroundHit } from "./sim/f12026-car/TrackColliderQuery";
import {
  CarStatusEntry,
  CarStatusEntryView,
  FIELD_INCIDENTS,
  FieldCommand,
  FieldFrame,
  FieldFrameView,
  IncidentEntry,
  IncidentEntryView,
  MAX_GRID_CARS,
  type AcquiredSlot,
  type FieldCommandView,
  type SimSharedBufferView,
} from "./sim/transport/abi";
import { isBuiltinVehicleCode, vehicleCodeOf } from "./sim/transport/vehicle-codes";
import { serializeCarConfigEnvelopeJson } from "./v4-aids-serializer";
import { V4OwnCars, type V4CarPlan } from "./v4-own-cars";
import type { CarSimProfile } from "./sim/f12026-car/F12026CarSim";
import { newV4SessionState, V4SessionSync, type V4DamageLevel, type V4SessionState } from "./v4-session-inputs";
import type { V4SessionInput } from "./sim/transport/session-inputs";
import type { V4DriveController } from "./v4-drive-controller";
import type { FieldCallResult } from "./sim/transport/wasm-worker-transport";

/** What the link needs of the V4 session (`V4PlaySession`) */
export interface V4FieldSession {
  readonly controller: V4DriveController;
  /** V4 runs and has car 0 */
  readonly ready: boolean;
  /**
   * How far the poses last read from the pose frames are carried forward to the frame's time (s), worked out at the call
   * (`V4PlaySession.polledLeadS`)
   */
  polledLeadS(): number;
  /** Car 0's pose is the car as last placed (`V4PlaySession.carPoseLive`) */
  readonly carPoseLive: boolean;
  /** What V4's driver plans car 0 on (`V4PlaySession.carPlan`; not given: its model's limits) */
  readonly carPlan?: V4CarPlan;
  /** Car 0's damage as V4 judges it (`V4PlaySession.damageStatus`) */
  damageStatus?(): PlayerDamageStatus | null;
}

/** The spacing of the AI line sent to V4 (m), as the TS AI track's (`AI_TRACK_DS`) */
const LINE_DS_M = 5;
/** The line every AI car drives (`load_ai_line`'s id; 0 is V4's built-in centre line) */
const FIELD_LINE_ID = 1;
/**
 * The line V4's driver takes the player's own car round on (`drivePlayer`): its own, a field or none. Not the one the
 * road's rubber lies along for that car (`PLAYER_LINE_ID`, v4-drive-controller.ts), which stays where it is
 */
const PLAYER_DRIVER_LINE_ID = 3;
/** How long the first car waits for the quickest players' lines (ms): the circuit's own is driven where they aren't in */
const PLAYER_LINES_WAIT_MS = 2000;
/** The player's car's driver: its pace on the Autopilot key, and round to the pits after the flag (the slowest there is) */
const PLAYER_SKILL = 0.97;
const PLAYER_COOL_DOWN_SKILL = 0.85;

/** Bound in `FieldCommand.line_bias_m` (m) */
const MAX_BIAS_M = 6;

/** A contact V4 recorded (`IncidentEntry`), handed on as numbers (no object a contact) */
export type V4IncidentListener = (carA: number, carB: number, kind: number, severity: number, impactMs: number, trackSM: number) => void;

/** An AI car's weather goes to V4 at most this often (ms): a field's worth of cars, each on its own stretch of road */
const FIELD_WEATHER_MIN_MS = 1000;
/** The AI cars' batteries are read once in this many frames (half a second at 60 Hz) */
const BATTERY_FRAMES = 30;
/** A room's contact rules V4 refused are sent this often at most, until they change */
const CONTACT_RULES_TRIES = 3;
/** What an AI car is told of the session. Its tyres are its place's and its stops', its road and sky the world's */
const FIELD_SESSION: ReadonlySet<V4SessionInput["type"]> = new Set(["setOvertakingRules", "setFuelUse", "setRaceSession", "setRaceControl", "setDamageLevel", "setWeather"]);

/** Where the ground under a spot is asked from (m): above any road */
const GROUND_PROBE_M = 1e4;

const NOWHERE: GoodPlace = { x: Number.NaN, y: Number.NaN, z: Number.NaN };

/** A place waiting to go to V4 */
interface PendingPlace {
  car: V4FieldCar;
  vehicle: VehicleModelId;
  /** Its own physics, where it has some (a mod car's), else null: its model's */
  own: CarSimProfile | null;
  x: number;
  y: number;
  z: number;
  yawRad: number;
  speedMs: number;
}

/** `CarStatusEntry.tyre_compound`'s slots, in its order (255: none told, the car's own start) */
const COMPOUND_SLOTS: readonly TireCompound[] = ["supersoft", "soft", "medium", "hard", "intermediate", "wet"];
const NO_COMPOUND = 255;
/** Frames V4's car is on other tyres than the field's before it is given them: a stop's go on a frame or two apart */
const TYRES_OFF_FRAMES = 30;
/** In a wet race, frames between two readings of what V4's drivers plan on, one car after another */
const WET_LIMITS_FRAMES = 30;

/** V4 cuts its drivers' road at points about 2 m apart: how near one of them is the place asked for (m) */
const CUT_POINT_M = 1.1;

export class V4FieldLink implements V4FieldPort {
  /** Where barriers take part of the road V4's drivers have: lap distance, m off the left edge, m off the right */
  private barrierCuts: Float64Array = new Float64Array();
  readonly capMs = new Float64Array(MAX_GRID_CARS).fill(NaN);
  readonly biasM = new Float64Array(MAX_GRID_CARS).fill(NaN);
  /** What happened, for a headless check */
  readonly stats = { spawns: 0, drivers: 0, pageRacecraft: 0, placeFailures: 0, lacking: [] as string[], commands: 0, fieldFrames: 0, incidents: 0, incidentsMissed: 0, retired: 0 };
  /** V4's race state of each grid place at its newest `FieldFrame` (`CarStatusEntry`): flags, damage 0..1, laps */
  readonly carFlags = new Uint32Array(MAX_GRID_CARS);
  readonly carDamage = new Float32Array(MAX_GRID_CARS);
  readonly carLaps = new Uint16Array(MAX_GRID_CARS);
  /**
   * Each place's lap times by V4's own lap clock (s): the last lap, the best (0: none yet) and the lap so far
   * (`CarStatusEntry` `last_lap_s`, `best_lap_s`, `current_lap_s`)
   */
  readonly carLastLapS = new Float32Array(MAX_GRID_CARS);
  readonly carBestLapS = new Float32Array(MAX_GRID_CARS);
  readonly carCurrentLapS = new Float32Array(MAX_GRID_CARS);
  /** Pit state (0 none, 1 asked, 2 in the lane, 3 in the box, 4 leaving), fuel (kg), tread gone FL FR RL RR (0..255) */
  readonly carPitState = new Uint8Array(MAX_GRID_CARS);
  readonly carFuelKg = new Float32Array(MAX_GRID_CARS);
  readonly carTyreWear = new Uint8Array(MAX_GRID_CARS * 4);
  /** The compound V4 was told for each grid place (`CarStatusEntry.tyre_compound`'s slot; 255: none, its own start) */
  readonly carCompound = new Uint8Array(MAX_GRID_CARS).fill(NO_COMPOUND);
  /**
   * The limits each grid place's V4 driver plans on (`ai_plan_limits`, read once its driver is on after each spawn, and
   * now and then in a wet race, where they are what the water leaves of its tyres' grip): grip, rows, then per row speed (m/s), cornering, braking and full-throttle acceleration (g). Null: none (no driver yet,
   * or a sim without the call)
   */
  readonly planLimits: (Float32Array | null)[] = new Array(MAX_GRID_CARS).fill(null);
  /** Each grid place's tyres' unloaded radius as V4 runs them (`tyre_radii_m`: front, rear, m; read after each spawn). Null: not known */
  readonly tyreR0: (Float64Array | null)[] = new Array(MAX_GRID_CARS).fill(null);
  /** How full each grid place's battery is on V4 (`battery_shares`, a share of its store; −1: none, or not known) */
  readonly battery = new Float32Array(MAX_GRID_CARS).fill(-1);
  /** An AI car here has a battery to look after, and the frames until its store is read again */
  private hybrids = false;
  private batteryIn = 0;
  /** V4 has the circuit's pit lane (`load_pit_lane_json`, the field ABI request's M4): "lacking" where the sim has none */
  pits: "none" | "sent" | "lacking" = "none";
  /** Each contact V4 records, once, oldest first */
  onIncident: V4IncidentListener | null = null;
  /** Snapshot slots V4 keeps for flashback (`snapshot_capacity`, the field ABI request's M3): 0 until known, or none */
  snapshotSlots = 0;

  /** Each grid place's next place for V4 (the newest wins; null: none waiting) */
  private readonly pending: (PendingPlace | null)[] = new Array(MAX_GRID_CARS).fill(null);
  private readonly groundHit = createGroundHit();
  /** The places `settle_ahead` was asked for ({@link settleWaiting}) */
  private readonly settledAhead = new WeakSet<PendingPlace>();
  /** The pose sequence after which a grid place's pose is the spawned car's (-1: not followed) */
  private readonly followFrom = new Float64Array(MAX_GRID_CARS).fill(-1);
  /** Grid places that have a car in V4 (spawned by this link) */
  private readonly spawned = new Uint8Array(MAX_GRID_CARS);
  /** Grid places whose car V4's driver drives (since its last spawn) */
  private readonly driven = new Uint8Array(MAX_GRID_CARS);
  /** Grid places V4 holds (`set_car_hold` GRID or PARKED, until FREE) */
  private readonly held = new Uint8Array(MAX_GRID_CARS);
  /** The hold each grid place's car should be under (-1: none asked), and the steps a FREE waits, sent once it is in V4 */
  private readonly wantHold = new Int8Array(MAX_GRID_CARS).fill(-1);
  private readonly wantReleaseSteps = new Uint32Array(MAX_GRID_CARS);
  /**
   * Each grid place's race fuel for V4 (kg; NaN: none asked): the load asked for, then what its car has left of it, as
   * V4's frames have it. `fuelOff`: a race's fuel taken out, the load the garage's again and burning none, until V4 is told
   */
  private readonly wantFuelKg = new Float64Array(MAX_GRID_CARS).fill(NaN);
  private readonly fuelOff = new Uint8Array(MAX_GRID_CARS);
  /**
   * The field frame after which a grid place's fuel is what its car has left (Infinity: none yet). A spawn puts a new car
   * there on its garage's load, and V4 steps on and shows it so while the page waits for the spawn's answer: such a frame
   * says nothing of the race's fuel. Counted from V4's answer that the load is in this car
   */
  private readonly fuelFrom = new Float64Array(MAX_GRID_CARS).fill(Infinity);
  /**
   * The field frame after which a grid place's flags are its car's (Infinity: its new car is not in V4 yet). Until then
   * they are the car's before it, and one the last race had out would be out of the new one from its first frame
   */
  private readonly flagsFrom = new Float64Array(MAX_GRID_CARS).fill(-1);
  /** The loads sent to each grid place and the cars spawned there, so that a late answer about an earlier car is known */
  private readonly fuelSends = new Uint32Array(MAX_GRID_CARS);
  /** The grid place whose new car V4 has been asked for and has not answered yet (-1: none) */
  private spawning = -1;
  /** The grid place on its way into V4: from its place taken up to its driver and hold on (-1: none) */
  private placingSlot = -1;
  /** Grid places whose fuel has been reported by a live `FieldFrame` (`cars_live & (1 << i)`) since last reset/set */
  private readonly hasFieldStatus = new Uint8Array(MAX_GRID_CARS);
  private readonly registered = new Set<number>();
  /** World calls this sim lacks (not sent again) */
  private readonly lacks = new Set<string>();
  private busy = false;
  /** Grid places whose newest place V4 refused: no car of it there, or one with no driver */
  private readonly refused = new Uint8Array(MAX_GRID_CARS);
  /** V4's answers so far: a race's start waits for its cars for as long as they come (`V4AiField.startWaits`) */
  answers = 0;
  private aiTrack: "none" | "sent" | "lacking" = "none";
  private aiTrackSent: Promise<void> | null = null;
  /** The line the field drives: its first car's class line (a field is one class), or `line`'s */
  private lineId: RacingLineId | null = null;
  /** That car (null: on physics of its own), whose line out of the quickest players' laps the field drives where it has one */
  private lineCar: VehicleModelId | null = null;
  /** The quickest players' lines, once in */
  private playerLinesIn: PlayerLines | null = null;
  /** The line V4 has of those for the field; null: the circuit's own, or none yet */
  playersPath: PlayersLine | null = null;
  private disposed = false;
  /** Each grid place's driver for V4 (`enable_ai_driver`'s json): pace 0.5..1.05, aggression 0..1 */
  private readonly driverSkill = new Float64Array(MAX_GRID_CARS).fill(0.97);
  private readonly driverAggression = new Float64Array(MAX_GRID_CARS).fill(0.5);
  /** Grid places V4 was told a compound for (a stop's, rain tyres): it keeps it for the place, so a spawn says its own */
  private readonly compoundTold = new Uint8Array(MAX_GRID_CARS);
  /** Frames each grid place's car has been on other tyres in V4 than in the field ({@link fitTyres}) */
  private readonly tyresOffFrames = new Uint8Array(MAX_GRID_CARS);
  /** The race has been wet: V4's drivers' limits are read again as it goes, and the frame and place of the last reading */
  private wetRace = false;
  private limitsFrame = 0;
  private limitsSlot = 0;
  /** What each place's driver was last told to do with its battery; null: nothing since it went on */
  private readonly ersIntentTold: (AiErsIntent | null)[] = new Array<AiErsIntent | null>(MAX_GRID_CARS).fill(null);
  /** What each grid place's car was last told of the session, and the damage level the race runs */
  private readonly told: (V4SessionSync | null)[] = new Array(MAX_GRID_CARS).fill(null);
  private readonly toldState: V4SessionState = newV4SessionState();
  private readonly toTell: V4SessionInput[] = [];
  private damage: V4DamageLevel = "reduced";
  /** Session inputs this sim lacks or refused, said once */
  private readonly sessionLacks = new Set<string>();
  /** A room's contact rules as last sent (`setContactRules`); null: none, every pair solid */
  private contactRules: Float64Array | null = null;
  /** V4 refused them: to be sent once more, and how often it has refused these */
  private contactRulesAgain = false;
  private contactRulesFailed = 0;
  /** Grid places taken out of V4 (`retire_car` sent) */
  private readonly retiredSent = new Uint8Array(MAX_GRID_CARS);
  /** The field frame last read, and the contacts handed on (−1: none read yet) */
  private readonly fieldSlot: AcquiredSlot = { slot: 0, seq: 0 };
  private lastFieldSeq = 0;
  private incidentsRead = -1;
  private fieldView: FieldFrameView | null = null;
  private statusView: CarStatusEntryView | null = null;
  private incidentView: IncidentEntryView | null = null;
  private snapshotsAsked = false;
  /** The race's ring was set (`prepareSnapshots`): the sim's own count no longer read */
  private snapshotsPrepared = false;
  /** Each snapshot slot's save: its generation (a newer save into the slot supersedes it), and whether V4 has it */
  private readonly snapGen: number[] = [];
  private readonly snapHeld: boolean[] = [];
  /** A restore was sent: no place goes to V4 until the next frame (the field's rewind puts its TS cars where V4's are) */
  private restoring = false;
  /**
   * A restore under way (Infinity) or done at this pose publish: a field frame is read only once it goes with a later
   * pose publish (one from before is of the race that no longer happened); -1 none
   */
  private fieldFrom = -1;
  /** The field's poses' lead this frame (`leadS`) */
  private leadNow = 0;
  /** The player's car's pace cap while V4's driver has it (m/s; NaN: none) */
  private playerCapMs = NaN;
  /** V4's driver is to have the player's car (`drivePlayer`) */
  private playerWanted = false;
  /** The spawn of the player's car V4's driver was put in (`drivePlayer`'s `spawn`; -1: the player drives), and one refused */
  private playerDriven = -1;
  private playerRefused = -1;
  private playerCoolDown = false;
  private playerBusy = false;
  private readonly writeTargets = (c: FieldCommandView): void => {
    for (let i = 0; i < MAX_GRID_CARS; i++) {
      // (the player's place has targets only while V4's driver has it: the lower of the field's cap and the cool-down's)
      const mine = i === 0;
      const field = mine && !this.playerWanted ? NaN : this.capMs[i];
      const cap = mine && Number.isFinite(this.playerCapMs) ? Math.min(this.playerCapMs, Number.isFinite(field) ? field : Infinity) : field;
      const bias = mine && !this.playerWanted ? NaN : this.biasM[i];
      // No cap (Infinity, NaN) is NaN to V4; a stop is ≤ 0 as the field writes it
      c.set(FieldCommand.f.cap_ms, Number.isFinite(cap) ? cap : NaN, i);
      c.set(FieldCommand.f.line_bias_m, Number.isFinite(bias) ? Math.max(-MAX_BIAS_M, Math.min(MAX_BIAS_M, bias)) : NaN, i);
    }
  };

  /** Where each car last was in V4 or was put, and the door their places go through (v4-place-door.ts) */
  private readonly goodPlaces = new Map<number, GoodPlace>();
  private readonly door: V4PlaceDoor;

  constructor(
    private readonly session: () => V4FieldSession | null,
    private readonly track: BuiltTrackData,
    private readonly log: Pick<Console, "info" | "warn"> = console,
    /** The circuit's lines out of the quickest players' laps (player-lines.ts), once their file is in */
    private readonly playerLines: Promise<PlayerLines | null> | null = null,
    /**
     * The car whose line the whole field drives, in a field of several cars of a class: one line, as the racecraft has
     * them side by side on it. Not given: the first car placed
     */
    line: Pick<V4FieldCar, "vehicleId" | "racingLineId" | "ownPhysics"> | null = null,
    /** ... and that field's cars (`sharesPlayersLine`) */
    private readonly models: readonly VehicleModelId[] = []
  ) {
    this.door = new V4PlaceDoor(log);
    if (line?.vehicleId) this.takeLineOf(line, line.vehicleId);
  }

  private takeLineOf(car: Pick<V4FieldCar, "racingLineId" | "ownPhysics">, vehicle: VehicleModelId): void {
    this.lineId = car.racingLineId;
    this.lineCar = car.ownPhysics ? null : vehicle;
  }

  /**
   * How far the field's poses are carried forward to the frame's time (s): taken in `frame()`, after the frame's command
   * went and before the field's cars read the poses, so it is the lead of the poses they draw. (Not car 0's drawn lead:
   * that is of the last draw's pose to the last draw's time, which put every field car a frame behind)
   */
  get leadS(): number {
    return this.leadNow;
  }

  /** `leadS` for the poses last read from the pose frames: in `frame()`, and again when the draw reads them late */
  relead(): void {
    const play = this.session();
    this.leadNow = play?.ready ? play.polledLeadS() : 0;
  }

  pose(slot: number): V4FieldPose | null {
    // The player's car (grid place 0) is the session's: followed once its last placement is in the pose frames
    if (slot === 0) {
      const play = this.session();
      const p = play?.carPoseLive ? play.controller.coordinator?.bridge.poses[0] : undefined;
      return p?.valid ? p : null;
    }
    const from = this.followFrom[slot];
    if (from < 0) return null;
    const play = this.session();
    const bridge = play?.controller.coordinator?.bridge;
    if (!bridge || bridge.poseSeq <= from) return null;
    const p = bridge.poses[slot];
    return p.valid ? p : null;
  }

  place(slot: number, car: V4FieldCar): void {
    if (this.disposed || this.restoring || slot <= 0 || slot >= MAX_GRID_CARS) return;
    const vehicle = car.vehicleId;
    if (!vehicle) return;
    if (this.lineId === null) this.takeLineOf(car, vehicle);
    this.refused[slot] = 0;
    // (where V4 has it now, for a place that is not a number: v4-place-door.ts)
    const was = this.pose(slot);
    if (was) this.goodPlaces.set(slot, { x: was.pos[0], y: was.pos[1], z: was.pos[2] });
    const spot = this.spotOf(car, vehicle);
    const to = this.door.through(spot, this.goodPlaces.get(slot) ?? NOWHERE, this.track);
    this.goodPlaces.set(slot, { x: to.x, y: to.y, z: to.z });
    this.pending[slot] = { ...spot, ...to };
    // Not followed until V4 has it there, and driven only once its driver is on again
    this.followFrom[slot] = -1;
    this.driven[slot] = 0;
    this.carFlags[slot] = 0;
    this.flagsFrom[slot] = Infinity;
    this.pump();
  }

  /**
   * Where V4 is to put `car`: the spot it was put on (its grid slot, a recovery's place), which V4 seats it on and
   * settles it at itself; not where the TS car came to rest after, which had crept up to 5 cm down a slope. The height is
   * that of the ground there (V4 takes the ground's whatever it is told). A car that says no spot goes where it is
   */
  private spotOf(car: V4FieldCar, vehicle: VehicleModelId): PendingPlace {
    const on = car.placedOn;
    const p = car.worldPosition;
    const own = car.ownPhysics ?? null;
    if (on) {
      const y = car.groundQuery?.query(on.x, on.z, GROUND_PROBE_M, this.groundHit) ? this.groundHit.height : p.y;
      return { car, vehicle, own, x: on.x, y, z: on.z, yawRad: on.yawRad, speedMs: on.speedMs };
    }
    const q = car.worldQuaternion;
    // Heading about world up from the quaternion: the model's nose is +Z
    const yawRad = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x));
    return { car, vehicle, own, x: p.x, y: p.y, z: p.z, yawRad, speedMs: Math.max(0, car.vxMs) };
  }

  /** Cars are still on their way into V4: a place waiting, or one V4 has not finished with */
  get placing(): boolean {
    return !this.disposed && (this.busy || this.pending.some((p) => p !== null));
  }

  /** Grid place `slot`'s car as last placed is in V4 (false: still on its way, or refused) */
  placed(slot: number): boolean {
    return this.spawned[slot] === 1 && this.pending[slot] === null && this.placingSlot !== slot && this.refused[slot] === 0;
  }

  recoverable(slot: number): boolean {
    return this.driven[slot] === 1 && this.held[slot] === 0;
  }

  /**
   * Holds grid place `slot`'s car (`set_car_hold`: 1 GRID, 2 PARKED) or lets it go (0 FREE, after `releaseInSteps`
   * fixed steps). False where the sim has no holds yet
   */
  async hold(slot: number, mode: 0 | 1 | 2, releaseInSteps = 0): Promise<boolean> {
    const play = this.session();
    if (this.disposed || !play?.ready || !this.spawned[slot]) return false;
    const applied = await this.call(play.controller, "set_car_hold", [slot, mode, releaseInSteps]);
    if (applied) this.held[slot] = mode === 0 ? 0 : 1;
    return applied;
  }

  /**
   * The hold grid place `slot`'s car should be under (`set_car_hold` modes, a FREE after `releaseInSteps` fixed steps):
   * sent now when the car is in V4, else right after its spawn
   */
  setHold(slot: number, mode: 0 | 1 | 2, releaseInSteps = 0): void {
    if (this.disposed || slot <= 0 || slot >= MAX_GRID_CARS) return;
    this.wantHold[slot] = mode;
    this.wantReleaseSteps[slot] = releaseInSteps;
    if (this.spawned[slot] && this.pending[slot] === null) void this.sendHold(slot);
  }

  private async sendHold(slot: number): Promise<void> {
    const mode = this.wantHold[slot];
    if (mode < 0) return;
    await this.hold(slot, mode as 0 | 1 | 2, this.wantReleaseSteps[slot]).catch((err: unknown) => this.log.warn(`[sim] V4 field: car ${slot}'s hold was refused:`, err));
  }

  /**
   * Once a frame, after the field's cars stepped: sends what waits (a place, the AI track), the field's targets for
   * V4's drivers (`FieldCommand`), and reads V4's newest race state (`FieldFrame`)
   */
  frame(): void {
    this.restoring = false;
    this.pump();
    if (this.disposed) return;
    this.relead();
    const play = this.session();
    const t = play?.ready ? play.controller.transport : null;
    if (!t) return;
    if (!this.snapshotsAsked && !this.snapshotsPrepared) {
      this.snapshotsAsked = true;
      void this.callFor(play!.controller, "snapshot_capacity", []).then(
        (n) => {
          if (!this.snapshotsPrepared) this.snapshotSlots = typeof n === "number" && n > 0 ? Math.floor(n) : 0;
        },
        () => undefined
      );
    }
    if (this.wetRace) this.readWetLimits(play!.controller);
    if (t.writeFieldCommand && this.stats.spawns > 0 && t.writeFieldCommand(this.writeTargets)) this.stats.commands++;
    this.readField(t.view);
    if (this.hybrids && --this.batteryIn <= 0) {
      this.batteryIn = BATTERY_FRAMES;
      void this.callFor(play!.controller, "battery_shares", []).then(
        (b) => {
          if (b instanceof Float32Array && b.length === MAX_GRID_CARS) this.battery.set(b);
        },
        () => undefined
      );
    }
  }

  playerDamage(): PlayerDamageStatus | null {
    return this.session()?.damageStatus?.() ?? null;
  }

  /** The race's damage level, for every AI car (told with the rest of its session) */
  setDamageLevel(level: V4DamageLevel): void {
    this.damage = level;
  }

  /**
   * What the session has told grid place `slot`'s car since V4 was last told, sent to V4 (each frame, by the car's step;
   * before its spawn as well, which takes the rules and the race). V4 keeps it all for the place, so a car placed again
   * has it
   */
  tellSession(slot: number, car: V4FieldCar): void {
    const play = this.session();
    if (this.disposed || !play?.ready || !this.spawned[slot]) return;
    void this.sendSession(play.controller, slot, car);
    this.fitTyres(play.controller, slot, car);
  }

  /**
   * V4's car on the tyres the field has `car` on, where one of them is a rain tyre: the field puts those on at once at a
   * wet race's start and where there is no pit lane, with no stop V4 would hear of. Not on its way through a stop (V4 fits
   * the stop's own), nor before the difference has lasted {@link TYRES_OFF_FRAMES}. Slicks stay as V4 has them
   */
  private fitTyres(drive: V4DriveController, slot: number, car: V4FieldCar): void {
    const want = car.tireCompound;
    const has = COMPOUND_SLOTS[this.carCompound[slot]];
    const rain = isRainCompound(want) || (has !== undefined && isRainCompound(has));
    if (!rain || want === has || !this.hasFieldStatus[slot] || this.carPitState[slot] > 1 || this.pending[slot] !== null || this.retiredSent[slot]) {
      this.tyresOffFrames[slot] = 0;
      return;
    }
    if (++this.tyresOffFrames[slot] < TYRES_OFF_FRAMES) return;
    this.tyresOffFrames[slot] = 0;
    void this.tellCompound(drive, slot, want).catch(() => undefined);
  }

  private tellCompound(drive: V4DriveController, slot: number, compound: TireCompound): Promise<boolean> {
    this.compoundTold[slot] = 1;
    return this.call(drive, "set_tyres_json", [slot, JSON.stringify({ compound })]);
  }

  /** What one more car's V4 driver plans on now ({@link planLimits}), a car every {@link WET_LIMITS_FRAMES} */
  private readWetLimits(drive: V4DriveController): void {
    if (++this.limitsFrame < WET_LIMITS_FRAMES) return;
    this.limitsFrame = 0;
    for (let i = 0; i < MAX_GRID_CARS; i++) {
      this.limitsSlot = (this.limitsSlot + 1) % MAX_GRID_CARS;
      if (this.driven[this.limitsSlot] && this.pending[this.limitsSlot] === null) break;
    }
    if (this.driven[this.limitsSlot]) void this.readLimits(drive, this.limitsSlot);
  }

  private async readLimits(drive: V4DriveController, slot: number): Promise<void> {
    const limits = await this.callFor(drive, "ai_plan_limits", [slot]).catch(() => undefined);
    if (limits instanceof Float32Array && limits.length >= 2 + 4 * Math.max(1, limits[1])) this.planLimits[slot] = limits;
  }

  private async sendSession(drive: V4DriveController, slot: number, car: V4FieldCar): Promise<void> {
    if (typeof drive.sessionInput !== "function" || typeof car.v4SessionState !== "function") return;
    const sync = (this.told[slot] ??= new V4SessionSync(slot, FIELD_WEATHER_MIN_MS));
    const out = this.toTell;
    out.length = 0;
    car.v4SessionState(this.toldState);
    if (this.toldState.waterMm > 0) this.wetRace = true;
    sync.collect(this.toldState, this.damage, performance.now(), out);
    if (out.length === 0) return;
    // (posted in order, and copied, before the first wait: the next car's go into the same list)
    const sent: Promise<void>[] = [];
    for (const input of out) {
      if (!FIELD_SESSION.has(input.type) || this.sessionLacks.has(input.type)) continue;
      const noted = (why: unknown): void => {
        if (this.sessionLacks.has(input.type) || this.disposed) return;
        this.sessionLacks.add(input.type);
        this.log.warn(`[sim] V4 field: ${input.type} is not in V4 for the AI cars:`, why);
      };
      sent.push(drive.sessionInput(input).then((ok) => (ok ? undefined : noted("this sim has none")), noted));
    }
    await Promise.all(sent);
  }

  /**
   * Grid place `slot`'s driver: its pace (the share of its plan's speeds it carries) and aggression (0..1). Given to V4
   * when the car's driver goes on, and at once to a driver already driving (`set_ai_driver_json`)
   */
  setDriver(slot: number, skill: number, aggression: number): void {
    if (slot <= 0 || slot >= MAX_GRID_CARS) return;
    this.driverSkill[slot] = Math.max(0.5, Math.min(1.05, skill));
    this.driverAggression[slot] = Math.max(0, Math.min(1, aggression));
    const play = this.session();
    if (this.disposed || !play?.ready || !this.driven[slot]) return;
    void this.call(play.controller, "set_ai_driver_json", [slot, this.driverJson(slot)]).catch(() => undefined);
  }

  /**
   * What the field's racecraft asks of the battery of grid place `slot`'s car (`FieldCar.craft`: attack in a battle, save
   * under a yellow): told when it changes, and to a driver new to its car. V4 keeps a low battery for itself
   */
  setErsIntent(slot: number, intent: AiErsIntent | null): void {
    this.hybrids = true;
    if (intent === null || slot <= 0 || slot >= MAX_GRID_CARS || this.ersIntentTold[slot] === intent) return;
    const play = this.session();
    if (this.disposed || !play?.ready || !this.driven[slot]) return;
    this.ersIntentTold[slot] = intent;
    void this.call(play.controller, "set_ai_driver_json", [slot, JSON.stringify({ ersIntent: intent })]).catch(() => undefined);
  }

  private driverJson(slot: number): string {
    return JSON.stringify({ skill: this.driverSkill[slot], aggression: this.driverAggression[slot] });
  }

  /**
   * `enable_ai_driver`'s json: the driver, and the grip share its plan takes of the car's limits (`gripScale`): the
   * plan check's on this circuit for the car and line, as the TS field's ceiling (`AiOpponentField.refreshPlan`), else
   * V4's default (0.97, the TS field's `PLAN_GRIP`), and no more than the car holds on V4 (v4-plan-grip.ts). On the
   * players' line it is the share the car was driven at there instead (`PlayersLine.aiGrip`). Those are figures of the
   * model: a car on physics of its own (`measured`) is driven at a careful share of what V4 measured of it
   */
  private enableJson(slot: number, vehicle: VehicleModelId, measured: boolean): string {
    const grip = measured ? OWN_PHYSICS_PLAN_GRIP : this.planGrip(vehicle, this.lineId ?? "f1", this.playersPath);
    return JSON.stringify({ skill: this.driverSkill[slot], aggression: this.driverAggression[slot], ...(grip !== undefined ? { gripScale: grip } : {}) });
  }

  /**
   * ... on the circuit's line, or on `path`, the players'. In a field of several cars that is one car's line for all: a
   * car whose AI is better on the circuit's own has no share of its own on it, and takes the lower of the two
   */
  private planGrip(vehicle: VehicleModelId, line: RacingLineId, path: PlayersLine | null): number | undefined {
    const circuit = v4PlanGrip(vehicle, this.track.id, planCheckFor(vehicle, line));
    if (!path) return circuit;
    const own = this.playerLinesIn?.lineFor(vehicle, line)?.aiGrip ?? null;
    return own ?? (path.aiGrip === null ? circuit : Math.min(path.aiGrip, circuit ?? DEFAULT_PLAN_GRIP));
  }

  /**
   * Whether a field of several cars drives `path`, the players' line for the car whose line it takes: where V4's AI is
   * better on it in every one of them, or that car has at least V4's usual share of its grip there. On a lower share the
   * others are quicker on the circuit's: 2 to 4 s a lap for the GT3s at Monaco and VIR
   */
  private sharesPlayersLine(path: PlayersLine, line: RacingLineId): boolean {
    return (path.aiGrip ?? 0) >= DEFAULT_PLAN_GRIP || this.models.every((m) => (this.playerLinesIn?.lineFor(m, line)?.aiGrip ?? null) !== null);
  }

  /**
   * A race starts (`start_race`): V4's cars repaired, their dice from the field's seed and race count, the contact log
   * cleared (a car spawned after it starts new)
   */
  startRace(seed: number, raceCount: number): void {
    const play = this.session();
    if (this.disposed || !play?.ready) return;
    void this.call(play.controller, "start_race", [seed >>> 0, raceCount >>> 0]).catch(() => undefined);
  }

  /** Lights out: syncs Rust's lap-1 race clock to the green-flag moment (`start_race_clock`) */
  startRaceClock(): void {
    const play = this.session();
    if (this.disposed || !play?.ready) return;
    void this.call(play.controller, "start_race_clock", []).catch(() => undefined);
  }

  /**
   * A private room's race: which cars pass through which, and which stand aside (`set_contact_rules`, crates/lc-ai
   * `world/rules.rs`), sent when it changes. Before the frame's `setRemoteCars`, whose bodies it names by their slots
   */
  setContactRules(rules: Float64Array): void {
    const play = this.session();
    if (this.disposed || !play?.ready) return;
    const last = this.contactRules;
    const same = last !== null && last.length === rules.length && last.every((x, i) => x === rules[i]);
    if (same && !this.contactRulesAgain) return;
    if (!same) this.contactRulesFailed = 0;
    const sent = (this.contactRules = rules.slice());
    this.contactRulesAgain = false;
    void this.call(play.controller, "set_contact_rules", [sent.slice()]).catch(() => {
      // V4 still has the ones before: sent again, unless others went since (a few times: each refusal is in the log)
      if (this.contactRules === sent && ++this.contactRulesFailed < CONTACT_RULES_TRIES) this.contactRulesAgain = true;
    });
  }

  /** This sim has no `name`, as it answered when it was called */
  lacksCall(name: string): boolean {
    return this.lacks.has(name);
  }

  /** Grid place `slot`'s car is out of the race: V4 parks it (no contacts, no wake), once */
  retire(slot: number): void {
    if (this.disposed || slot <= 0 || slot >= MAX_GRID_CARS) return;
    // (nor does it go in any more, where it had yet to)
    this.pending[slot] = null;
    if (this.retiredSent[slot] || !this.spawned[slot]) return;
    const play = this.session();
    if (!play?.ready) return;
    this.retiredSent[slot] = 1;
    this.stats.retired++;
    void this.call(play.controller, "retire_car", [slot]).catch(() => undefined);
  }

  /**
   * Saves the V4 world into snapshot slot `slot` (`snapshot_save`, between step batches), superseding what the slot
   * held. `snapshotHeld(slot)` once V4 has it
   */
  snapshotSave(slot: number): void {
    const play = this.session();
    if (this.disposed || !play?.ready || slot < 0 || slot >= this.snapshotSlots) return;
    const gen = (this.snapGen[slot] = (this.snapGen[slot] ?? 0) + 1);
    this.snapHeld[slot] = false;
    void this.call(play.controller, "snapshot_save", [slot]).then(
      (applied) => {
        if (this.snapGen[slot] === gen) this.snapHeld[slot] = applied;
      },
      () => undefined
    );
  }

  /**
   * A race's ring, before its first save: what V4 held of an earlier race is dropped (`snapshot_clear`) and `slots` kept
   * (`snapshot_set_capacity`, at most 1024). The calls go in order with the saves after them. A sim without them keeps
   * its own count (asked with `snapshot_capacity`)
   */
  prepareSnapshots(slots: number): void {
    const play = this.session();
    const n = Math.max(0, Math.min(1024, Math.floor(slots)));
    if (this.disposed || !play?.ready || n <= 0) return;
    for (let i = 0; i < this.snapHeld.length; i++) {
      this.snapHeld[i] = false;
      this.snapGen[i] = (this.snapGen[i] ?? 0) + 1;
    }
    const drive = play.controller;
    void this.call(drive, "snapshot_clear", []).catch(() => undefined);
    this.snapshotsPrepared = true;
    this.snapshotSlots = n;
    void this.call(drive, "snapshot_set_capacity", [n]).then(
      (applied) => {
        if (!applied) {
          // (a sim without it: its own count, as asked)
          this.snapshotsPrepared = false;
          this.snapshotsAsked = false;
          this.snapshotSlots = 0;
        }
      },
      () => {
        this.snapshotsPrepared = false;
        this.snapshotsAsked = false;
        this.snapshotSlots = 0;
      }
    );
  }

  snapshotHeld(slot: number): boolean {
    return this.snapHeld[slot] === true;
  }

  /**
   * Puts the V4 world back as snapshot slot `slot` has it (`snapshot_restore`): every car, the player's car 0 too. Places
   * waiting are dropped, and none goes until the next frame (the field's rewind moves its TS cars to the same moment);
   * each car is followed again from the first poses after the restore, and taken out again if it is still out
   */
  snapshotRestore(slot: number): boolean {
    const play = this.session();
    if (this.disposed || !play?.ready || !this.snapshotHeld(slot)) return false;
    this.restoring = true;
    this.pending.fill(null);
    this.followFrom.fill(-1);
    this.retiredSent.fill(0);
    // Each place's status is of the newest field frame, of a race that no longer happened: none until V4's first after
    // the restore (else a car out of the race after the moment would be taken out again, back in it as it is)
    this.fieldFrom = Infinity;
    this.carFlags.fill(0);
    // (the places that were waiting are dropped: each has the snapshot's car)
    this.flagsFrom.fill(-1);
    this.carPitState.fill(0);
    this.carFuelKg.fill(0);
    this.hasFieldStatus.fill(0);
    const drive = play.controller;
    void this.call(drive, "snapshot_restore", [slot]).then(
      () => {
        const seq = drive.transport?.view.load("pose_seq") ?? 0;
        this.fieldFrom = seq;
        for (let i = 1; i < MAX_GRID_CARS; i++) if (this.spawned[i] && this.pending[i] === null) this.followFrom[i] = seq;
        // (the snapshot keeps each car's racecraft, said again all the same: the page's for every car it drives)
        for (let i = 1; i < MAX_GRID_CARS; i++) if (this.spawned[i] && this.driven[i]) void this.call(drive, "set_page_racecraft", [i, 1]).catch(() => undefined);
      },
      // (refused: V4's world is as it was, its frames read again)
      () => {
        this.fieldFrom = -1;
      }
    );
    return true;
  }

  /** V4's newest `FieldFrame`: each place's status, and the contacts since the last one read */
  private readField(view: SimSharedBufferView): void {
    if (!view.acquire("field", this.fieldSlot) || this.fieldSlot.seq === this.lastFieldSeq) return;
    const base = view.fieldOffset(this.fieldSlot.slot);
    const f = (this.fieldView ??= new FieldFrameView(view.view, base));
    f.base = base;
    if (this.fieldFrom >= 0) {
      if (!(f.get(FieldFrame.f.pose_seq) > this.fieldFrom)) return;
      this.fieldFrom = -1;
    }
    this.lastFieldSeq = this.fieldSlot.seq;
    this.stats.fieldFrames++;
    const carsLive = f.get(FieldFrame.f.cars_live);
    const st = (this.statusView ??= new CarStatusEntryView(view.view, base));
    for (let i = 0; i < MAX_GRID_CARS; i++) {
      st.base = f.carOffset(i);
      if (this.lastFieldSeq > this.flagsFrom[i]) this.carFlags[i] = st.get(CarStatusEntry.f.flags);
      this.carDamage[i] = st.get(CarStatusEntry.f.damage_overall);
      this.carLaps[i] = st.get(CarStatusEntry.f.laps);
      this.carLastLapS[i] = st.get(CarStatusEntry.f.last_lap_s);
      this.carBestLapS[i] = st.get(CarStatusEntry.f.best_lap_s);
      this.carCurrentLapS[i] = st.get(CarStatusEntry.f.current_lap_s);
      this.carPitState[i] = st.get(CarStatusEntry.f.pit_state);
      if ((carsLive & (1 << i)) !== 0) {
        this.carFuelKg[i] = st.get(CarStatusEntry.f.fuel_kg);
        if (this.lastFieldSeq > this.fuelFrom[i]) this.wantFuelKg[i] = this.carFuelKg[i];
        this.carCompound[i] = st.get(CarStatusEntry.f.tyre_compound);
        this.hasFieldStatus[i] = 1;
      }
      for (let w = 0; w < 4; w++) this.carTyreWear[i * 4 + w] = st.get(CarStatusEntry.f.tyre_wear, w);
    }
    const total = f.get(FieldFrame.f.incident_total);
    // Fewer than read: the world went back (a restore, a new race); the ring's newest are new from there
    if (this.incidentsRead < 0 || total < this.incidentsRead) this.incidentsRead = Math.max(0, total - FIELD_INCIDENTS);
    const from = Math.max(this.incidentsRead, total - FIELD_INCIDENTS);
    this.stats.incidentsMissed += from - this.incidentsRead;
    const inc = (this.incidentView ??= new IncidentEntryView(view.view, base));
    for (let k = from; k < total; k++) {
      inc.base = f.incidentOffset(k);
      this.stats.incidents++;
      this.onIncident?.(
        inc.get(IncidentEntry.f.car_a),
        inc.get(IncidentEntry.f.car_b),
        inc.get(IncidentEntry.f.kind),
        inc.get(IncidentEntry.f.severity),
        inc.get(IncidentEntry.f.impact_ms),
        inc.get(IncidentEntry.f.track_s_m)
      );
    }
    this.incidentsRead = total;
  }

  /** The race is over: V4's AI cars leave the world (where the sim can take them out) */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pending.fill(null);
    this.followFrom.fill(-1);
    this.hasFieldStatus.fill(0);
    const play = this.session();
    if (!play) return;
    // (V4 keeps them until told: the player's car would stay aside, or pass through the next race's cars)
    if (this.contactRules !== null) void this.call(play.controller, "set_contact_rules", [new Float64Array()]).catch(() => undefined);
    for (let slot = 1; slot < MAX_GRID_CARS; slot++) {
      if (!this.spawned[slot] || this.retiredSent[slot]) continue;
      void this.takeOut(play.controller, slot).then(
        (applied) => {
          if (!applied) this.log.warn(`[sim] V4 field: this sim cannot take car ${slot} out; it stays where it was`);
        },
        (err: unknown) => this.log.warn(`[sim] V4 field: car ${slot} could not be taken out:`, err)
      );
    }
  }

  /**
   * Grid place `slot`'s car out of a race that is over. `withdraw_car` does it without seating a car nobody sees again;
   * `retire_car`, for a sim without that one, does nothing after it. Both go now, in this order: the next race may put
   * its own car there before either has answered
   */
  private async takeOut(drive: V4DriveController, slot: number): Promise<boolean> {
    const [withdrawn, retired] = await Promise.all([this.call(drive, "withdraw_car", [slot]), this.call(drive, "retire_car", [slot])]);
    return withdrawn || retired;
  }

  private pump(): void {
    if (this.busy || this.disposed) return;
    const play = this.session();
    if (!play?.ready) return;
    const slot = this.pending.findIndex((p) => p !== null);
    if (slot < 0) return;
    const p = this.pending[slot]!;
    this.pending[slot] = null;
    this.busy = true;
    this.placingSlot = slot;
    void this.spawn(play.controller, slot, p)
      .catch((err: unknown) => {
        this.stats.placeFailures++;
        if (this.pending[slot] === null) this.refused[slot] = 1;
        this.log.warn(`[sim] V4 field: car ${slot} could not be placed:`, err);
      })
      .finally(() => {
        this.busy = false;
        this.placingSlot = -1;
        // (also where it could not be placed: its flags are then of the car still there)
        if (this.pending[slot] === null) this.flagsFrom[slot] = play.controller.transport?.view.load("field_seq") ?? -1;
        this.pump();
      });
  }

  /**
   * The cars waiting to go in, `p` first, let down onto their springs all at once on the sim's threads (`settle_ahead`):
   * nearly all of a spawn is that, and one after another a full grid's took over a second. Each is first told what its
   * own spawn tells it, as the car at rest comes from that. Nothing rests on it: a spawn that finds no such car settles
   * its own, so a car left out here, or placed again meanwhile, only takes as long as it did
   */
  private async settleWaiting(drive: V4DriveController, slot: number, p: PendingPlace): Promise<void> {
    const backend = drive.transport?.backend;
    if ((backend !== "wasm-mt" && backend !== "native-sidecar") || this.settledAhead.has(p)) return;
    const waiting: [number, PendingPlace][] = [[slot, p]];
    this.pending.forEach((q, k) => q && waiting.push([k, q]));
    if (waiting.length < 2) return;
    const places: number[] = [];
    for (const [k, q] of waiting) {
      this.settledAhead.add(q);
      let code: number;
      try {
        const as = await this.carOf(drive, q);
        code = as.code;
        if (k !== slot) await this.tellBeforeSpawn(drive, k, q, code, as.measured);
      } catch {
        // (its own spawn says why)
        continue;
      }
      places.push(k, code, q.x, q.z, q.yawRad, q.speedMs);
    }
    // One car a thread at a time, so V4 is never away much longer than for one car's own spawn
    const at = new Float64Array(places);
    for (let i = 0; i < waiting.length && !this.disposed; i++) {
      const left = await this.callFor(drive, "settle_ahead", [at]).catch(() => 0);
      if (typeof left !== "number" || left <= 0) return;
    }
  }

  /**
   * What `p`'s car goes into V4 as: its own physics where it has some, V4 takes them and has measured them, else its
   * model. (A driver without limits of the car it drives would take an F1 car's to the first corner)
   */
  private async carOf(drive: V4DriveController, p: PendingPlace): Promise<{ code: number; measured: boolean }> {
    const own = p.own ? await V4OwnCars.of(drive, this.log).register(p.vehicle, p.own) : null;
    return own?.planned ? { code: own.code, measured: true } : { code: vehicleCodeOf(p.vehicle), measured: false };
  }

  /** What V4 has to know of grid place `slot`'s car (`code`) before it is put there */
  private async tellBeforeSpawn(drive: V4DriveController, slot: number, p: PendingPlace, code: number, measured: boolean): Promise<void> {
    if (!measured && !isBuiltinVehicleCode(code) && !this.registered.has(code)) {
      await drive.registerCarConfigJson(code, serializeCarConfigEnvelopeJson(p.vehicle)).catch((err: unknown) => {
        throw new Error(`register_car_config_json(${code}): ${err instanceof Error ? err.message : String(err)}`);
      });
      this.registered.add(code);
    }
    await this.sendAiTrack(drive);
    await this.sendSession(drive, slot, p.car);
    // (V4 starts it on its own slicks unless told: rain tyres, and the field's own where the place was told others)
    const tyres = p.car.tireCompound;
    if (tyres && (this.compoundTold[slot] || isRainCompound(tyres))) await this.tellCompound(drive, slot, tyres);
  }

  private async spawn(drive: V4DriveController, slot: number, p: PendingPlace): Promise<void> {
    const { code, measured } = await this.carOf(drive, p);
    await this.tellBeforeSpawn(drive, slot, p, code, measured);
    await this.settleWaiting(drive, slot, p);
    // The race is over since: no car of it goes in
    if (this.disposed) return;
    const view = drive.transport?.view;
    const seq = view ? view.load("pose_seq") : 0;
    // (from here a frame can show the new car: what the old one had left is what the last frame before said)
    this.fuelFrom[slot] = Infinity;
    this.fuelSends[slot]++;
    this.spawning = slot;
    try {
      await drive.spawnCar(slot, code, { x: p.x, y: p.y, z: p.z, yawRad: p.yawRad, speedMs: p.speedMs }).catch((err: unknown) => {
        throw new Error(`spawn_car(${slot}, ${code}): ${err instanceof Error ? err.message : String(err)}`);
      });
      this.spawned[slot] = 1;
      this.answers++;
    } finally {
      this.spawning = -1;
      // The race's fuel, or what a car put back had left of it, before anything else (refused: into the car still there)
      if (this.spawned[slot]) this.sendFuel(slot);
    }
    // (over while it went in: `dispose` has taken out the cars there before it, not this one)
    if (this.disposed) {
      await this.takeOut(drive, slot);
      return;
    }
    // (a new car: its driver's limits are read again once it has one)
    this.planLimits[slot] = null;
    // Its tyres' size as V4 runs them, for the drawn wheels (V4's real tyre where the car's data has another)
    this.tyreR0[slot] = null;
    const r0 = await this.callFor(drive, "tyre_radii_m", [slot]).catch(() => undefined);
    this.tyreR0[slot] = r0 instanceof Float64Array && r0.length >= 2 && r0[0] > 0.05 && r0[1] > 0.05 ? r0 : null;
    // A spawn puts a new car there: no hold on it, in the race
    this.held[slot] = 0;
    this.retiredSent[slot] = 0;
    this.stats.spawns++;
    // Placed again meanwhile: that place goes next, and this one is not followed
    if (this.pending[slot] === null) this.followFrom[slot] = seq;
    if (this.aiTrack === "sent") {
      const as = this.driverJson(slot);
      if (await this.call(drive, "enable_ai_driver", [slot, FIELD_LINE_ID, this.enableJson(slot, p.vehicle, measured)])) {
        this.stats.drivers++;
        // The page's racecraft alone (its cap and bias as sent, as a TS field car drives), not the driver's own on top:
        // a spawn turns it off, so it is set after each one rather than left to the first command
        if (await this.call(drive, "set_page_racecraft", [slot, 1])) this.stats.pageRacecraft++;
        // What the driver plans on, so the field's caps for the car read the same numbers
        this.planLimits[slot] = null;
        await this.readLimits(drive, slot);
        // (placed again meanwhile: driven once that place's driver is on)
        if (this.pending[slot] === null) {
          this.driven[slot] = 1;
          this.ersIntentTold[slot] = null;
          // (its pace changed while it went on)
          if (this.driverJson(slot) !== as) void this.call(drive, "set_ai_driver_json", [slot, this.driverJson(slot)]).catch(() => undefined);
        }
      }
    }
    // The hold the race wants it under (the grid's, until the lights)
    if (this.pending[slot] === null) await this.sendHold(slot);
  }

  /** The race this link served is over, and it with it (`dispose`) */
  get over(): boolean {
    return this.disposed;
  }

  /**
   * The player's car (grid place 0) driven by V4's own driver, on the Autopilot key, the cool-down after the flag or a
   * lead-in's run-up (which goes no faster than `capMs`), or given back to the player's commands (`want` null). Called every frame: V4 is told on a change, and again once
   * it has a new car there (`spawn`: the session's count of them; a spawned car has no driver). Without a race this link
   * needs no `frame()`
   */
  drivePlayer(want: { vehicle: VehicleModelId; line: RacingLineId; coolDownCapMs: number | null; capMs?: number } | null, spawn: number): void {
    const play = this.session();
    if (this.disposed || !play?.ready) return;
    this.playerCapMs = want?.coolDownCapMs ?? want?.capMs ?? NaN;
    this.playerWanted = want !== null;
    // (with a race on, `frame()` sends the cap with the field's)
    if (this.stats.spawns === 0 && this.playerDriven >= 0) play.controller.transport?.writeFieldCommand?.(this.writeTargets);
    if (this.playerBusy) return;
    const drive = play.controller;
    let change: Promise<unknown> | null = null;
    if (want !== null) {
      const coolDown = want.coolDownCapMs !== null;
      if (this.playerDriven === spawn ? this.playerCoolDown !== coolDown : this.playerRefused !== spawn) change = this.takePlayer(drive, want, spawn, coolDown);
    } else if (this.playerDriven >= 0) {
      this.playerDriven = -1;
      change = this.call(drive, "disable_ai_driver", [0]);
    } else this.playerRefused = -1;
    if (!change) return;
    this.playerBusy = true;
    void change
      .catch(() => {
        // (named by `callFor`) Not asked again for this car until the player asks again
        this.playerRefused = spawn;
      })
      .finally(() => {
        this.playerBusy = false;
      });
  }

  /** V4's driver has the player's car as spawned `spawn` */
  drivesPlayer(spawn: number): boolean {
    return this.playerDriven >= 0 && this.playerDriven === spawn;
  }

  /** V4's driver could not be put on the player's car as spawned `spawn` */
  refusesPlayer(spawn: number): boolean {
    return this.playerRefused === spawn;
  }

  private async takePlayer(drive: V4DriveController, want: { vehicle: VehicleModelId; line: RacingLineId }, spawn: number, coolDown: boolean): Promise<void> {
    const skill = coolDown ? PLAYER_COOL_DOWN_SKILL : PLAYER_SKILL;
    if (this.playerDriven === spawn) {
      if (await this.call(drive, "set_ai_driver_json", [0, JSON.stringify({ skill })])) this.playerCoolDown = coolDown;
      return;
    }
    // A converted car V4 has no limits of would be planned on an F1 car's: the player keeps it
    const plan = this.session()?.carPlan ?? "model";
    if (plan === "none") {
      this.playerRefused = spawn;
      return;
    }
    await this.sendAiTrack(drive);
    // (its line again each time: a race since may have given V4 the circuit anew, without it)
    const path = await this.playersLine(plan === "measured" ? null : want.vehicle, want.line);
    const line = this.aiTrack === "sent" && (await this.call(drive, "load_ai_line", [PLAYER_DRIVER_LINE_ID, fieldLine(this.track, want.line, path)]));
    // (a model's figures say nothing of a converted car: a careful share, on what V4 measured of it)
    const gripScale = plan === "measured" ? OWN_PHYSICS_PLAN_GRIP : this.planGrip(want.vehicle, want.line, path);
    const json = JSON.stringify({ skill, aggression: 0.5, ...(gripScale !== undefined ? { gripScale } : {}) });
    if (line && (await this.call(drive, "enable_ai_driver", [0, PLAYER_DRIVER_LINE_ID, json]))) {
      this.playerDriven = spawn;
      this.playerCoolDown = coolDown;
    } else this.playerRefused = spawn;
  }

  /** The line of `car` out of the quickest players' laps where V4's AI is better on it; null too while it isn't in */
  private async playersLine(car: VehicleModelId | null, line: RacingLineId): Promise<PlayersLine | null> {
    if (!this.playerLines) return null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), PLAYER_LINES_WAIT_MS);
    });
    const lines = await Promise.race([this.playerLines, late]);
    clearTimeout(timer);
    this.playerLinesIn = lines;
    const path = lines?.lineFor(car, line);
    return path && path.aiGrip !== null ? path : null;
  }

  /** The circuit as V4's AI track and the field's line on it, once (where the sim has them) */
  private sendAiTrack(drive: V4DriveController): Promise<void> {
    // (one send: every car's spawn waits on it)
    return (this.aiTrackSent ??= this.sendAiTrackOnce(drive));
  }

  private async sendAiTrackOnce(drive: V4DriveController): Promise<void> {
    this.aiTrack = "lacking";
    const cuts = await this.callFor(drive, "load_ai_track_json", [fieldTrackJson(this.track)]);
    if (cuts === undefined) return;
    this.barrierCuts = cuts instanceof Float64Array ? cuts : new Float64Array();
    const lineId = this.lineId ?? "f1";
    const players = await this.playersLine(this.lineCar, lineId);
    const path = players && this.sharesPlayersLine(players, lineId) ? players : null;
    if (!(await this.call(drive, "load_ai_line", [FIELD_LINE_ID, fieldLine(this.track, lineId, path)]))) return;
    this.playersPath = path;
    this.aiTrack = "sent";
    const lane = this.track.pitLane;
    if (lane) this.pits = (await this.call(drive, "load_pit_lane_json", [pitLaneJson(lane)])) ? "sent" : "lacking";
    else this.pits = "lacking";
  }

  /**
   * Grid place `slot`'s car takes the next pit entry and stops in box `box` (`ai_pit_request`): `serviceS` in the box,
   * then fresh `compound` tyres, the damage repaired if `repair`, `fuelKg` added. False where it can't be asked
   */
  pitRequest(slot: number, box: number, order: { compound: string; serviceS: number; repair: boolean; fuelKg: number }): boolean {
    const play = this.session();
    if (this.disposed || !play?.ready || this.pits !== "sent" || !this.spawned[slot] || slot <= 0) return false;
    this.compoundTold[slot] = 1;
    void this.call(play.controller, "ai_pit_request", [slot, Math.max(0, box), JSON.stringify(order)]).catch(() => undefined);
    return true;
  }

  /** Grid place `slot`'s stop is off (before it is in the lane) */
  pitCancel(slot: number): void {
    const play = this.session();
    if (this.disposed || !play?.ready || this.pits !== "sent" || !this.spawned[slot]) return;
    void this.call(play.controller, "ai_pit_cancel", [slot]).catch(() => undefined);
  }

  /**
   * Grid place `slot`'s race fuel (kg, burnt as it drives: `set_car_fuel`), sent once its car is in V4 (and again to a
   * car put back on the road, at what it had left). `burns` false: a race's fuel taken out, `kg` its fixed load again
   * (nothing to do for a car that was never given one: a spawn has its garage's load and burns none). The newest wins,
   * also over a spawn under way
   */
  setCarFuel(slot: number, kg: number, burns = true): void {
    if (this.disposed || slot <= 0 || slot >= MAX_GRID_CARS || !(kg >= 0)) return;
    if (!burns && Number.isNaN(this.wantFuelKg[slot])) return;
    this.wantFuelKg[slot] = kg;
    this.fuelOff[slot] = burns ? 0 : 1;
    this.fuelFrom[slot] = Infinity;
    this.hasFieldStatus[slot] = 0;
    // (a car waiting for its place, or being spawned, is given it with the new car)
    if (!this.spawned[slot] || this.pending[slot] !== null || this.spawning === slot) return;
    this.sendFuel(slot);
  }

  private sendFuel(slot: number): void {
    const kg = this.wantFuelKg[slot];
    const play = this.session();
    if (this.disposed || Number.isNaN(kg) || !play?.ready) return;
    const send = ++this.fuelSends[slot];
    const drive = play.controller;
    if (this.fuelOff[slot]) {
      this.wantFuelKg[slot] = NaN;
      void this.call(drive, "set_car_fuel", [slot, kg, 0]).catch(() => undefined);
      return;
    }
    void this.call(drive, "set_car_fuel", [slot, kg, 1]).then(
      (applied) => {
        if (applied && send === this.fuelSends[slot]) this.fuelFrom[slot] = drive.transport?.view.load("field_seq") ?? Infinity;
      },
      () => undefined
    );
  }

  /** How much of the road at lap distance `s` barriers take from each edge (m); null where they take none */
  roadCutAt(s: number): { left: number; right: number } | null {
    const c = this.barrierCuts;
    for (let i = 0; i + 2 < c.length; i += 3) if (Math.abs(c[i] - s) <= CUT_POINT_M) return { left: c[i + 1], right: c[i + 2] };
    return null;
  }

  /** A world call by name: false when the sim lacks it (told once, not sent again) */
  private async call(drive: V4DriveController, name: string, args: readonly (number | string | Float64Array)[]): Promise<boolean> {
    return (await this.callFor(drive, name, args)) !== undefined;
  }

  /** A world call by name and what it returned: undefined when the sim lacks it (told once, not sent again) */
  private async callFor(drive: V4DriveController, name: string, args: readonly (number | string | Float64Array)[]): Promise<FieldCallResult | undefined> {
    if (this.lacks.has(name)) return undefined;
    let r: { applied: boolean; result: FieldCallResult };
    try {
      r = await drive.fieldCall(name, args);
    } catch (err) {
      // A call the sim has but refused (or that trapped): named here, so a failure says which call it was
      this.log.warn(`[sim] V4 field: ${name}(${args.filter((a) => typeof a === "number").join(", ")}) failed: ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
    this.answers++;
    if (r.applied) return r.result;
    this.lacks.add(name);
    this.stats.lacking.push(name);
    this.log.info(`[sim] V4 field: this sim has no ${name} yet`);
    return undefined;
  }
}

/**
 * The circuit's pit lane for V4 (`load_pit_lane_json`): where it leaves and rejoins the lap (track s), its speed limit
 * and where along the lane that holds, its path (lane distance and position) and the boxes
 */
export function pitLaneJson(lane: PitLaneModel): string {
  const path: { m: number; x: number; y: number; z: number }[] = [];
  for (let i = 0; i < lane.cum.length; i++) path.push({ m: lane.cum[i], x: lane.px[i], y: lane.py[i], z: lane.pz[i] });
  return JSON.stringify({
    entryS: lane.leaveTrackS,
    exitS: lane.rejoinTrackS,
    leaveM: lane.leaveM,
    rejoinM: lane.rejoinM,
    limitKmh: lane.limitKmh,
    limitStartM: lane.limitStartM,
    limitEndM: lane.limitEndM,
    path,
    boxes: lane.boxes.map((b) => ({ x: b.x, y: b.y, z: b.z, yawRad: b.yawRad, laneM: b.laneM, offsetM: b.offsetM })),
  });
}

/**
 * V4's driver has one width a sample, half each side of its centre, and keeps a car's middle 1.1 m inside it
 * (lc-ai driver.rs `EDGE_MARGIN_M`). Where a circuit's track data reaches past its drawn road (drawn-road-edges.ts),
 * it is given a road ending this far inside the drawn edge, so that middle stays half a car and a little room inside it
 */
const DRAWN_EDGE_ROOM_M = 0.5;
const DRIVER_EDGE_MARGIN_M = 1.1;
/** The drawn edge is eased over this many samples either side */
const EASE_SAMPLES = 8;
/** The line's move off the drawn edge dies away over about this many samples; sweeps that solve it */
const MOVE_EASE_SAMPLES = 6;
const MOVE_SWEEPS = 4000;

/** `v` round the lap, eased: a raised-cosine average of its running maximum, nowhere below `v`, 0 far from it */
function easedOver(v: Float64Array): Float64Array {
  const n = v.length;
  const peak = v.map((_, i) => {
    let m = 0;
    for (let j = -EASE_SAMPLES; j <= EASE_SAMPLES; j++) m = Math.max(m, v[(i + j + n) % n]);
    return m;
  });
  return v.map((_, i) => {
    let sum = 0;
    let weights = 0;
    for (let j = -EASE_SAMPLES; j <= EASE_SAMPLES; j++) {
      const w = 1 + Math.cos((Math.PI * j) / (EASE_SAMPLES + 1));
      sum += w * peak[(i + j + n) % n];
      weights += w;
    }
    return sum / weights;
  });
}

/**
 * The smallest, smoothest move of a lap's line within [lo, hi] at every sample: the least sum of squared second
 * differences, plus a little of the move itself so that it dies away (projected Gauss-Seidel). Exactly 0 where no
 * sample asks for a move
 */
function smoothestMove(lo: Float64Array, hi: Float64Array): Float64Array {
  const n = lo.length;
  const move = new Float64Array(n);
  const stiffness = 6 + MOVE_EASE_SAMPLES ** -4;
  for (let sweep = 0; sweep < MOVE_SWEEPS; sweep++) {
    for (let i = 0; i < n; i++) {
      const near = move[(i + n - 1) % n] + move[(i + 1) % n];
      const far = move[(i + n - 2) % n] + move[(i + 2) % n];
      move[i] = Math.min(hi[i], Math.max(lo[i], (4 * near - far) / stiffness));
    }
  }
  return move;
}

/**
 * The road V4 gets at its `n` samples where the circuit's drawn road ends short of the track data's, or (for its drivers:
 * `lanes`) the course is the lane between cones (cone-lanes.ts): how far each side is cut in from the track data's edge
 * (m, 0 where it isn't); null on every other circuit
 */
function roadCuts(track: BuiltTrackData, n: number, lanes: boolean): { left: Float64Array; right: Float64Array } | null {
  const cones = lanes && Object.hasOwn(CONE_LANE_EDGES, track.id ?? "");
  if (!cones && !Object.hasOwn(DRAWN_ROAD_EDGES, track.id ?? "")) return null;
  const L = track.totalLengthM;
  const left = new Float64Array(n);
  const right = new Float64Array(n);
  const room = cones ? 0 : DRAWN_EDGE_ROOM_M;
  for (let i = 0; i < n; i++) {
    // (the deepest cut within half a sample: the edge is finer than V4's samples)
    for (const d of [-0.5, 0, 0.5]) {
      const s = (((i + d) * L) / n + L) % L;
      const half = track.getSampleAtDistance(s).width / 2;
      const range = cones ? coneLaneRangeAt(track.id, s, L) : drawnRoadRangeAt(track.id, s, L, half);
      if (!range) continue;
      if (range[0] > -half) left[i] = Math.max(left[i], range[0] + half + room);
      if (range[1] < half) right[i] = Math.max(right[i], half - range[1] + room);
    }
  }
  // (a lane winds from side to side with its cones: eased over 40 m, it would close)
  return cones ? { left, right } : { left: easedOver(left), right: easedOver(right) };
}

/**
 * The circuit as V4's AI track (`load_ai_track_json`, lc-ai `AiTrack::from_track_data_json`): its length and evenly
 * spaced centre-line samples (position, width, banking, kerbs), as the TS AI track samples it (ai-track.ts). Where the
 * drawn road ends short of the track data's (`roadCuts`), the sample is the middle of the road left, at its width, with
 * no kerb on the cut side
 */
export function aiTrackJson(track: BuiltTrackData): string {
  return trackJson(track, false);
}

/**
 * `aiTrackJson` for V4's drivers, on `fieldLine`: between cones their road is the lane. A player's car alone is placed on
 * the whole road there (`lapTrack`): from the lane's middle it would read the road's rubber elsewhere, and grip by it
 */
export function fieldTrackJson(track: BuiltTrackData): string {
  return trackJson(track, true);
}

function trackJson(track: BuiltTrackData, lanes: boolean): string {
  const L = track.totalLengthM;
  const n = Math.max(16, Math.round(L / LINE_DS_M));
  const cuts = roadCuts(track, n, lanes);
  const samples: { p: [number, number, number]; w: number; b: number; kL?: 1; kR?: 1 }[] = [];
  for (let i = 0; i < n; i++) {
    const s = track.getSampleAtDistance((i * L) / n);
    const left = cuts?.left[i] ?? 0;
    const right = cuts?.right[i] ?? 0;
    // (m right of the track data's centre)
    const mid = 0.5 * (left - right);
    samples.push({
      p: [s.position.x + s.binormal.x * mid, s.position.y + s.binormal.y * mid, s.position.z + s.binormal.z * mid],
      w: s.width - left - right,
      b: s.bankingRad,
      ...(s.kerbLeft && left === 0 ? { kL: 1 as const } : {}),
      ...(s.kerbRight && right === 0 ? { kR: 1 as const } : {}),
    });
  }
  return JSON.stringify({ metadata: { lengthMeters: L }, samples });
}

/**
 * The field's racing line for V4's driver (`load_ai_line`): `[s0, n0, s1, n1, …]`, m along the lap and m right of the
 * centre of V4's AI track (`fieldTrackJson`). It is `path`, the car's out of the quickest players' laps, or without one
 * the circuit's: where that asks too much of a car on V4, it is moved (v4-line-moves.ts). Where the drawn road is cut
 * short, either is moved inside it, the move eased in and out.
 * Worked out once for each circuit and line (a cut road takes tens of milliseconds): the
 * same array each time, to be read only
 */
export function fieldLine(track: BuiltTrackData, line: RacingLineId, path: PlayersLine | null = null): Float64Array {
  let lines = fieldLines.get(track);
  if (!lines) fieldLines.set(track, (lines = new Map()));
  let out = lines.get(path ?? line);
  if (!out) lines.set(path ?? line, (out = workOutFieldLine(track, line, path)));
  return out;
}

const fieldLines = new WeakMap<BuiltTrackData, Map<RacingLineId | PlayersLine, Float64Array>>();

function workOutFieldLine(track: BuiltTrackData, line: RacingLineId, path: PlayersLine | null): Float64Array {
  const L = track.totalLengthM;
  const n = Math.max(16, Math.round(L / LINE_DS_M));
  const cuts = roadCuts(track, n, true);
  const out = new Float64Array(n * 2);
  // The move the line may make at each sample: enough to be inside a cut side, never nearer an uncut one than the line
  // was or the margin allows
  const lo = new Float64Array(n);
  const hi = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const s = (i * L) / n;
    const sample = track.getSampleAtDistance(s);
    const offset = path ? path.offsetM({ s }) : aiLineOffsetM(sample, line) + v4LineMoveAt(track.id, v4MovedLine(sample, line), s);
    out[i * 2] = s;
    out[i * 2 + 1] = offset;
    if (!cuts) continue;
    const half = sample.width / 2;
    const room = half - DRIVER_EDGE_MARGIN_M - DRAWN_EDGE_ROOM_M;
    const left = cuts.left[i] > 0 ? -half + cuts.left[i] + DRIVER_EDGE_MARGIN_M : Math.min(offset, -room);
    const right = cuts.right[i] > 0 ? half - cuts.right[i] - DRIVER_EDGE_MARGIN_M : Math.max(offset, room);
    // (a road cut narrower than the two margins: its middle)
    const mid = 0.5 * (cuts.left[i] - cuts.right[i]);
    lo[i] = (left <= right ? left : mid) - offset;
    hi[i] = (left <= right ? right : mid) - offset;
  }
  if (!cuts) return out;
  const move = smoothestMove(lo, hi);
  for (let i = 0; i < n; i++) out[i * 2 + 1] += move[i] - 0.5 * (cuts.left[i] - cuts.right[i]);
  return out;
}
