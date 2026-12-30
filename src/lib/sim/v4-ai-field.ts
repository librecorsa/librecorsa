/**
 * An AI race on the V4 physics (`?sim=v4&v4field=1`): the game's field (`AiOpponentField`, its lights, timing,
 * standings, race control, results) run on the page with cars V4 drives (`V4FieldCar`), the player's car included
 * (`V4FieldPlayerCar`, V4's car 0). See v4-field-car.ts and v4-field-link.ts.
 *
 * AI pit stops (the field ABI request's M4): the field's strategy stays its own (the planned laps, the stops for wear,
 * damage and the weather, the compound, the box, the crew's time); V4 drives the stop. Near the lane's turn-off the
 * field asks V4 for it (`ai_pit_request`), follows V4's pit state from then on (in the lane, in the box, leaving), and
 * keeps the pit speed limit and the exit's wait for traffic through the car's speed cap. Where V4 has no pit lane the
 * race runs without the stops and says so once.
 *
 * Flashback rewinds V4's world by its snapshots (the field ABI request's M3) in a tiered ring: one a second for the last
 * minute, then one every 15 s (fewer slots: wider) out to 20 minutes, as far as the TS flashback reaches. A flashback
 * goes back to the newest snapshot at or before the moment chosen (`flashbackRewindS`), and the field's own race state
 * (clock, timing, flags, damage, its pit bookkeeping, kept with each snapshot) goes back to the same moment.
 */
import * as THREE from "three";
import type { BuiltTrackData } from "@/lib/track-data";
import type { CarTelemetry, DnfReason, PlayerDamageStatus, RacingLineId, TireCompound, TrackSamplePoint } from "@/types/f1";
import type { CarDamage, TerminalDamageReason } from "./car-damage";
import type { RaceFuelLap } from "./race-fuel";
import { AiOpponentField, type AiDriverDef, type RoomFieldOptions } from "./ai-opponents";
import type { HazardSpan } from "./ai-racecraft";
import { aiSkillModifiers } from "./ai-tuning";
import { LapClock } from "./race-session";
import { AI_PIT_MOVE_OVER_M, type AiPitOrder } from "./pit/ai-pit";
import { tyreChangeS, repairS } from "./pit/pit-stop";
import { v4LateralSlackM } from "./v4-cap-limits";
import { VSC_PACE_SHARE, vscReferenceSpeedMs } from "./vsc";
import type { FieldCarRestorePose } from "./ai-race";
import type { PlayersLine } from "./player-lines";
import type { FieldSim } from "./simulator-car";
import type { TrackEnvironment } from "./track-environment";
import type { V4FieldCar, V4FieldPlayerCar } from "./v4-field-car";
import { V4DrawnEase } from "./v4-drawn-ease";
import { checkedLapS, v4TableFuelLap } from "./v4-race-fuel";
import { V4_SNAPSHOT_FINE_SLOTS, snapshotDevice, v4SnapshotBudgetMib, v4SnapshotSlots } from "./v4-snapshot-budget";


/** The V4 session's side of the race (v4-field-link.ts `V4FieldLink`) */
export interface V4FieldLinkLike {
  /** Once a frame, before the cars follow: what waits goes to V4 */
  frame(): void;
  /** The pose frames were read again (the draw's late pose): `leadS` is then theirs */
  relead?(): void;
  /** The race is over: V4's AI cars go */
  dispose(): void;
  /** The hold grid place `slot`'s car should be under (1 GRID, 2 PARKED, 0 FREE after `releaseInSteps` fixed steps) */
  setHold(slot: number, mode: 0 | 1 | 2, releaseInSteps?: number): void;
  /** V4's flags for each grid place at its newest field frame (`CAR_STATUS_FLAG`) */
  readonly carFlags: Uint32Array;
  /** Each grid place's fuel at V4's newest field frame (kg), of the same frame as its flags */
  readonly carFuelKg: Float32Array;
  /** Grid place `slot`'s car is out of the race: V4 parks it (no contacts, no wake), once */
  retire(slot: number): void;
  /** Car 0's damage as V4 judges it (refilled in place: read at once); null without a frame of it */
  playerDamage?(): Readonly<PlayerDamageStatus> | null;
  /** Each contact V4 records (car a, car b: 255 a wall, kind 0 car to car, …), once */
  onIncident: ((carA: number, carB: number, kind: number, severity: number, impactMs: number, trackSM: number) => void) | null;
  /** Cars are still on their way into V4 (they go one after another). Absent: never */
  readonly placing?: boolean;
  /** V4's answers so far, to whatever the race asks of it */
  readonly answers?: number;
  /** Grid place `slot`'s car as last placed is in V4 (false: still on its way, or V4 refused it) */
  placed?(slot: number): boolean;
  /** A race starts: V4's cars repaired, their dice from the field's seed and race count, its contact log cleared */
  startRace?(seed: number, raceCount: number): void;
  /** Lights out: syncs V4's lap-1 race clock to the green-flag moment */
  startRaceClock?(): void;
  /** A room's race: which cars pass through which, and which stand aside (v4-room-rules.ts) */
  setContactRules?(rules: Float64Array): void;
  /** This sim has no world call `name`, as it answered when it was called */
  lacksCall?(name: string): boolean;
  /** The race's damage level, for every AI car */
  setDamageLevel?(level: "off" | "reduced" | "full"): void;
  /** Grid place `slot`'s driver for V4: pace (0.5..1.05) and aggression (0..1) */
  setDriver(slot: number, skill: number, aggression: number): void;
  /** Grid place `slot`'s car has V4's driver and no hold on it: the field may stop it and have it put back when stuck */
  recoverable(slot: number): boolean;
  /** The line V4's drivers were given where it isn't the circuit's own (player-lines.ts); null: it is, or none is given yet */
  readonly playersPath?: PlayersLine | null;
  /** How much of the road at lap distance `s` barriers take from each edge (m); null where they take none */
  roadCutAt?(s: number): { left: number; right: number } | null;
  /** V4 has the circuit's pit lane ("sent"), has none ("lacking"), or has not been asked yet */
  readonly pits: "none" | "sent" | "lacking";
  /** Each grid place's pit state at V4's newest field frame: 0 none, 1 asked, 2 in the lane, 3 in the box, 4 leaving */
  readonly carPitState: Uint8Array;
  /** Grid place `slot`'s car takes the next pit entry for box `box` (false: it can't be asked) */
  pitRequest(slot: number, box: number, order: { compound: string; serviceS: number; repair: boolean; fuelKg: number }): boolean;
  /** Grid place `slot`'s stop is off (before it is in the lane) */
  pitCancel(slot: number): void;
  /** Snapshot slots V4 keeps for flashback (0: none, or not known yet) */
  readonly snapshotSlots: number;
  /**
   * A race's ring, before its first save: V4's snapshots of an earlier race dropped and `slots` slots kept
   * (`snapshot_clear`, `snapshot_set_capacity`). Absent: the sim's own count
   */
  prepareSnapshots?(slots: number): void;
  /** Saves V4's world into snapshot slot `slot` */
  snapshotSave(slot: number): void;
  /** V4 has slot `slot`'s newest save */
  snapshotHeld(slot: number): boolean;
  /** Puts V4's world back as slot `slot` has it (false: it can't); places wait until the next frame */
  snapshotRestore(slot: number): boolean;
}

/** One snapshot a second for this many (s) */
const FINE_SNAPSHOTS = V4_SNAPSHOT_FINE_SLOTS;
/** The older snapshots, one every this long (s) */
const COARSE_EVERY_S = 15;

/**
 * The snapshot ring for `slots` slots: `fine` slots of one a second, then `coarse` of one every 15 s (80 of them reach
 * 20 minutes, the TS field's flashback window; fewer, where the memory budget cuts the ring, reach less: v4-snapshot-budget.ts). A
 * second that is a multiple of `everyS` goes into the coarse ring only
 */
export function snapshotTiers(slots: number): { fine: number; coarse: number; everyS: number } {
  const fine = Math.min(FINE_SNAPSHOTS, Math.max(0, Math.floor(slots)));
  const coarse = Math.max(0, Math.floor(slots) - fine);
  return { fine, coarse, everyS: coarse > 0 ? COARSE_EVERY_S : 0 };
}

/** The slot race second `sec`'s snapshot goes into (null: none) */
export function snapshotSlotFor(sec: number, t: { fine: number; coarse: number; everyS: number }): number | null {
  if (t.coarse > 0 && sec % t.everyS === 0) return t.fine + ((sec / t.everyS) % t.coarse);
  return t.fine > 0 ? sec % t.fine : null;
}

/** A car's pit bookkeeping on the page (`FieldCar`), kept with each snapshot */
interface PitBook {
  pitStops: number;
  compounds: TireCompound[];
  pitLaps: number[];
  stintStartLap: number;
}

/** A stop asked of V4, not yet in the lane */
interface V4PitAsk {
  order: AiPitOrder;
  serviceS: number;
  atS: number;
}

/** A stop V4 is driving: what the field's own pit run shows (`AiPitRun`'s phase and crew clock) */
interface V4PitRun {
  phase: "in" | "service" | "out";
  order: AiPitOrder;
  serviceTotalS: number;
  serviceLeftS: number;
  /** In the box at some point (a stop V4 gave up before it is not one made) */
  boxed: boolean;
  /** How long it has waited at the exit for traffic (s) */
  holdS: number;
}

/** What the field's pit stops on V4 read and set of its own cars (`FieldCar`) */
interface V4PitCar extends FieldCarView {
  pitWant: AiPitOrder | null;
  pitRun: unknown;
  pitBox: number;
  rng: () => number;
  clock: { lapsDone: number };
  learner: { interrupt(): void } | null;
  biasM: number;
  biasVelMs: number;
  stuckS: number;
  prevVx: number;
  v4PitAsk?: V4PitAsk | null;
}

/** The longest a car waits at the pit exit for traffic (s), as the field's own pit run */
const PIT_EXIT_HOLD_S = 8;
/** Asked again when V4 has not taken the stop this far past the turn-off (m) */
const PIT_MISSED_M = 250;

interface V4Snapshot {
  slot: number;
  /** The field's race clock when it was saved (s) */
  raceTimeS: number;
  pit: PitBook[];
}

const NO_INPUT = {};
/** The player's car as drawn, for the AI cars' easing (scratch) */
const _mePos = new THREE.Vector3();
const _meQuat = new THREE.Quaternion();
const _meVel = new THREE.Vector3();
/** V4's fixed step (s): a launch reaction is counted in its steps */
const V4_STEP_S = 0.002;

/** `CAR_STATUS_FLAG.TERMINAL_DAMAGE`, and it | `RETIRED` (abi.ts; not imported, so the sim takes nothing of the transport) */
const V4_WRECKED = 1 << 5;
const V4_OUT_OF_RACE = (1 << 4) | V4_WRECKED;
/** In V4's incidents another player's car online is this plus its slot (v4-remote-cars.ts `REMOTE_INCIDENT_BASE`), a wall 255 */
const V4_REMOTE_FROM = 32;
const V4_WALL = 255;

/** The smallest change of pace worth telling V4's driver */
const PACE_STEP = 0.002;

/**
 * Whether the page slows V4's drivers for the wet itself (the TS field's `weatherPaceScale`). Off: V4's own plan is for
 * the grip of the road and tyres it has, and the two together would slow them twice
 */
const PAGE_WET_PACE: boolean = false;

/** A race's start waits for its cars no longer than this without an answer from V4 (s, of the page's driven frames) */
const START_SILENT_S = 10;

/** The world calls a room's race can't do without */
const V4_ROOM_NEEDS = ["load_ai_track_json", "enable_ai_driver", "set_contact_rules"] as const;

/** What V4AiField reads and sets of the field's own cars (`FieldCar`, private to it) */
interface FieldCarView {
  code: string;
  isPlayer: boolean;
  sim: { sMeters: number };
  ai: { slot?: number; sMeters: number } | null;
  pitWant: unknown;
  pitStops: number;
  compoundsUsed: Set<TireCompound>;
  pitLaps: number[];
  stintStartLap: number;
  launchReactS: number;
  /** Driver × skill × tuning: the share of the car's limit it races at */
  basePace: number;
  /** ... and this lap's, its form and form of the day in it */
  pace: number;
  retired: boolean;
  retiredAtS: number | null;
  retiredReason: DnfReason | null;
  removed: boolean;
  finishTimeS: number | null;
  control: { retire(): void; reset(): void; mode: string } | null;
  damage: CarDamage;
}

/** A knock between cars this close before the damage showed is what did it, not a barrier (s of race time) */
const CAR_KNOCK_S = 1;
/** Rises of the player's damage this close together are one hit on the incident feed (s of race time) */
const HIT_BURST_S = 1;
/** ... told again when they add up to this: what race control counts as a consequence (race-incidents.ts) */
const HIT_TOLD_AGAIN = 0.15;
/** After a repair or a flashback V4's verdict is taken again, changed or not, once its frames have caught up (s) */
const DAMAGE_RESYNC_S = 1;

/** The verdict's figures in one order, to tell a new one from the one already taken (all 0: as new) */
function damageFigures(v: Readonly<PlayerDamageStatus>, out: Float64Array): Float64Array {
  out[0] = v.front;
  out[1] = v.rear;
  out[2] = v.left;
  out[3] = v.right;
  for (let i = 0; i < 4; i++) {
    out[4 + i] = v.suspension[i];
    out[8 + i] = v.punctured[i] ? 1 : 0;
  }
  out[12] = v.terminal ? 1 : 0;
  out[13] = v.steerPull === "left" ? 1 : v.steerPull === "right" ? -1 : 0;
  return out;
}

export class V4AiField extends AiOpponentField<FieldSim> {
  /** What the V4 race left out at its last start (a test, the log) */
  readonly guarded: string[] = [];
  /**
   * Car-to-car contacts as V4 recorded them, as this field's own pass found them on V4's poses (few: V4 has pushed the
   * cars apart by then), and those of V4's told to race control (`told`)
   */
  readonly contactCheck = { v4: 0, v4Walls: 0, field: 0, told: 0 };
  /** The cars are on V4's hold until the race goes (a standing start, and any start of a room's race) */
  private heldStart = false;
  /** The pace each V4 driver was last given, by grid place */
  private readonly paceSent: number[] = [];
  private lastPhase = "";
  /** The link's `playersPath` as of this frame */
  private path: PlayersLine | null = null;
  /** V4's car-to-car contacts since the field last told race control (grid places a, b and the closing speed) */
  private readonly v4Contacts: number[] = [];
  /** V4's verdict on the player's car as last taken into its record (`damageFigures`); NaN: take the next one */
  private readonly damageTaken = new Float64Array(14).fill(Number.NaN);
  private readonly damageRead = new Float64Array(14);
  /** V4 has shown car 0 as new since this race's start: a damaged readout before that is from before the start */
  private damageArmed = false;
  private damageResyncAtS = Infinity;
  /** Race time of V4's last contact between the player's car and another (1 m/s or more) */
  private playerKnockedAtS = -Infinity;
  /** The hit the player's damage is rising with: its last rise (race time) and the rises added up */
  private hitAtS = -Infinity;
  private hitRise = 0;
  /** The snapshots V4 holds for flashback, by slot, and the next race second to save */
  private readonly snapshots: (V4Snapshot | null)[] = [];
  private nextSnapshotS = 0;
  /** A flashback brings back V4's world, the player's car 0 included: the session doesn't put car 0 back itself */
  readonly restoresV4World = true;
  /** A race's start waits for its cars (`startWaits`): for how long so far, and since V4's last answer (s) */
  private startWaiting = false;
  private startWaitedS = 0;
  private startSilentS = 0;
  private startAnswers = 0;
  /** Cars that did not get into V4 for this race */
  private leftOut = 0;
  /** The race's pit stops were dropped (V4 has no pit lane), once */
  private pitsDropped = false;
  /** The page's time of the drawn frame, set before `update` (drive-session.ts), for the drawn cars' easing; NaN: none */
  drawnFrameMs = NaN;
  private readonly drawnEase = new V4DrawnEase();
  /**
   * A room's race: a contact V4 recorded between the AI car at grid place `slot` and the other player's car in remote
   * slot `remote` (v4-remote-cars.ts)
   */
  onRemoteContact: ((slot: number, remote: number, impactMs: number) => void) | null = null;

  /** The player's car-to-car contact counter in this field (V4's contacts of car 0, and the field's own), as the TS car's */
  get playerCarContact(): CarTelemetry["carContact"] {
    return this.v4Player.telemetry.carContact;
  }

  constructor(
    private readonly link: V4FieldLinkLike,
    private readonly v4Track: BuiltTrackData,
    private readonly v4Player: V4FieldPlayerCar,
    drivers: AiDriverDef[],
    private readonly v4Environment: TrackEnvironment,
    cars: readonly V4FieldCar[],
    skill: number,
    private readonly log: Pick<Console, "info"> = console,
    /** The field's seed (its grid, its dice: `AiOpponentFieldOptions.seed`); unset, it draws one */
    seed?: number
  ) {
    super(v4Track, v4Player, drivers, v4Environment, { skill, peers: cars, ...(seed !== undefined ? { seed } : {}) });
    this.sendDrivers();
    link.onIncident = (a, b, kind, _severity, impactMs) => {
      if (kind === 0 && b >= V4_REMOTE_FROM && b !== V4_WALL) this.onRemoteContact?.(a, b - V4_REMOTE_FROM, impactMs);
      else if (kind === 0 && b !== V4_WALL) {
        this.contactCheck.v4++;
        if (this.v4Contacts.length < 3 * 64) this.v4Contacts.push(a, b, impactMs);
      } else this.contactCheck.v4Walls++;
    };
  }

  /** The session's car asks race control about itself (drive-session.ts); the field runs V4's stand-in for it */
  protected override fieldSimOf(sim: FieldSim): FieldSim {
    return this.v4Player.standsFor(sim) ? this.v4Player : sim;
  }

  /** The difficulty changed: each V4 driver's pace follows */
  override setSkill(skill: number): void {
    super.setSkill(skill);
    this.sendDrivers();
  }

  /** Each AI car's driver to V4: the field's pace for it and its temperament in this race (−1..1 to 0..1) */
  private sendDrivers(): void {
    // (from the base constructor's own setSkill, before this field has its link)
    if (!this.link) return;
    for (const c of this.fieldCars) this.sendDriver(c, c.basePace, 0);
  }

  /** ... at `pace`, when that is at least `step` from what it was last given */
  private sendDriver(c: FieldCarView, pace: number, step: number): void {
    const slot = c.ai?.slot;
    if (slot === undefined) return;
    // The easy levels take their corners slower too (the TS field's limit profile has it; V4's plan is the car's own)
    const easy = Math.min(1, aiSkillModifiers(this.skill).apexMult);
    const skill = Math.max(0.5, Math.min(1.05, pace * easy));
    if (Math.abs(skill - (this.paceSent[slot] ?? Infinity)) < step) return;
    this.paceSent[slot] = skill;
    this.link.setDriver(slot, skill, ((this as unknown as { aggressionOf(c: FieldCarView): number }).aggressionOf(c) + 1) / 2);
  }

  /**
   * V4's driver runs at the pace the field gives it this moment (its lap's, a push to finish a pass, a mistake, a flag's
   * lift), told when it changes: V4 reads no `aiPaceScale`, so each of them ran every lap at its one base pace
   */
  protected override driverPaceNow(carIn: object, share: number): void {
    const car = carIn as FieldCarView & { sim: Parameters<TrackEnvironment["weatherPaceScale"]>[0] };
    const wet = PAGE_WET_PACE ? this.v4Environment.weatherPaceScale(car.sim) : 1;
    this.sendDriver(car, car.pace * share * wet, PACE_STEP);
  }

  override startRace(standing: boolean): void {
    this.beforeStart();
    super.startRace(standing);
    // A standing start: each AI car on V4's grid hold (stationary, first gear, revs in the launch window) until the
    // lights; a rolling one: free, the formation's pace caps hold it
    this.afterStart(standing);
    // The ring for this grid on this device, before the first save (wasm memory never shrinks: never filled and cut)
    this.link.prepareSnapshots?.(v4SnapshotSlots(this.fieldCars.length, v4SnapshotBudgetMib(snapshotDevice())));
  }

  /**
   * A room's race: V4's cars held on the grid until the room race goes (`roomGo`), a rolling start's in formation as
   * every player's car is. Nothing goes back in a room, so V4 keeps no snapshots of it. The field is made anew for each
   * race (room-ai.ts)
   */
  override startRoomRace(opts: RoomFieldOptions): void {
    this.beforeStart();
    super.startRoomRace(opts);
    this.afterStart(true);
  }

  /** Which of a room's cars pass through which in V4, and which stand aside (v4-room-rules.ts) */
  setRoomRules(rules: Float64Array): void {
    this.link.setContactRules?.(rules);
  }

  /**
   * A room's race can't be run on this V4: none of its cars got in, or the sim lacks its drivers or the room's contact
   * rules (without them the cars of a ghost room would hit each other)
   */
  get roomLost(): boolean {
    if (!this.inRoom) return false;
    return (!this.startWaiting && this.leftOut > 0 && this.leftOut === this.aiSlots().length) || V4_ROOM_NEEDS.some((name) => this.link.lacksCall?.(name) === true);
  }

  private beforeStart(): void {
    this.guarded.length = 0;
    this.pitsDropped = false;
    this.damageTaken.fill(Number.NaN);
    this.damageArmed = false;
    this.damageResyncAtS = Infinity;
    this.playerKnockedAtS = this.hitAtS = -Infinity;
    this.link.setDamageLevel?.(this.damageLevel);
  }

  private afterStart(held: boolean): void {
    for (const c of this.pitCars) c.v4PitAsk = null;
    const dice = this as unknown as { seed: number; raceCount: number };
    this.link.startRace?.(dice.seed, dice.raceCount);
    // (the race setup's aggression is the race's)
    this.sendDrivers();
    this.heldStart = held;
    this.lastPhase = this.phaseNow;
    this.snapshots.length = 0;
    this.nextSnapshotS = 0;
    for (const c of this.fieldCars) if (c.ai?.slot !== undefined) this.link.setHold(c.ai.slot, held ? 1 : 0);
    this.startWaiting = true;
    this.startWaitedS = this.startSilentS = 0;
    this.leftOut = 0;
  }

  /**
   * A race's start waits until its cars are in V4: they go in one after another, each let down onto its springs first
   * (some 0.1 s of the worker's time on a fast laptop, a second on a slow phone). The session lets no V4 time pass while
   * this is true, for the lights (they run on V4's time, and would go out on a slow device with cars still missing) and
   * for every car: in a race started again the first ones in would stand among the last race's, still driving.
   *
   * Asked each driven frame with the page's time since the last. False for good once every car is in, or once V4 has
   * answered nothing for {@link START_SILENT_S}: a car not in by then, or one V4 refused, is out of this race
   */
  startWaits(dtS: number): boolean {
    if (!this.startWaiting) return false;
    this.startWaitedS += dtS;
    const answers = this.link.answers ?? 0;
    this.startSilentS = answers === this.startAnswers ? this.startSilentS + dtS : 0;
    this.startAnswers = answers;
    if (this.link.placing === true && this.startSilentS < START_SILENT_S) return true;
    this.startWaiting = false;
    for (const c of this.fieldCars) {
      const slot = c.ai?.slot;
      if (slot === undefined || this.link.placed?.(slot) !== false) continue;
      c.retired = c.removed = true;
      c.retiredAtS = this.raceClockS;
      c.control?.retire();
      this.leftOut++;
      this.log.info(`[sim] V4 race: car ${slot} did not get into V4; the race starts without it`);
    }
    return false;
  }

  /** How long the race's start has waited for its cars (s; 0: it doesn't) */
  get startWaitS(): number {
    return this.startWaiting ? this.startWaitedS : 0;
  }

  /**
   * A car's lap of fuel for the race's loads: V4's table of what the car burns a kilometre (v4-race-fuel.ts), the same
   * on every device and in the wet; never the TS car's lap, another engine's burn. In 2.5 mm of water at RISE eight of
   * nine cars measured burn 8 to 44 % less than their row, the CAT04 14 % more, which the margin and the lap in hand
   * cover for some 25 laps. V4 is asked for no lap of its own (`measure_lap`): it drives one in the worker that steps
   * the race, which stood still for it, 4 s and more on a fast laptop. A car on physics of its own (a mod's) has no row
   * there: its measured lap goes, which burns by the file's own fuel flow, the one V4 has of it
   */
  protected override raceFuelLapOf(sim: FieldSim): RaceFuelLap | null {
    if (sim.ownPhysics) return super.raceFuelLapOf(sim);
    const lapM = this.v4Track.totalLengthM;
    return v4TableFuelLap(sim.vehicleId, lapM, checkedLapS(sim.vehicleId, lapM));
  }

  private get pitCars(): readonly V4PitCar[] {
    return (this as unknown as { cars: V4PitCar[] }).cars;
  }

  /** V4 has no pit lane: the race runs without its stops (none asked for, none missed at the flag), said once */
  private dropPits(): void {
    for (const c of this.pitCars) c.pitWant = null;
    if (this.pitsDropped) return;
    this.pitsDropped = true;
    if (this.pitStopsRequired > 0) {
      this.guarded.push(`${this.pitStopsRequired} pit stop(s)`);
      this.log.info(`[sim] V4 race: run without ${this.pitStopsRequired} pit stop(s) (V4 has no pit lane)`);
    }
    this.pitStopsRequired = 0;
    for (const c of this.pitCars) c.pitLaps = [];
  }

  /**
   * A car that means to stop: V4 is asked for it near the lane's turn-off (one car at a time into the lane, as the
   * field's own stops), and the stop is the field's to follow (`stepPit`) once V4 has the car in the lane
   */
  protected override turnIntoPits(carIn: object): boolean {
    const car = carIn as V4PitCar;
    const lane = this.pitLane;
    const sim = car.ai;
    const slot = sim?.slot;
    if (!lane || !sim || slot === undefined || this.link.pits !== "sent") return false;
    const state = this.link.carPitState[slot];
    const L = this.v4Track.totalLengthM;
    const ask = car.v4PitAsk;
    const raceS = this.raceClockS;
    if (ask) {
      if (state >= 2) {
        const run: V4PitRun = { phase: "in", order: ask.order, serviceTotalS: ask.serviceS, serviceLeftS: ask.serviceS, boxed: false, holdS: 0 };
        car.pitRun = run;
        car.pitWant = null;
        car.v4PitAsk = null;
        car.learner?.interrupt();
        return true;
      }
      // The call is off (the weather's changed its mind; the race is done for it)
      if (!car.pitWant || car.retired || car.finishTimeS !== null) {
        this.link.pitCancel(slot);
        car.v4PitAsk = null;
        return false;
      }
      // Past the turn-off and not in the lane: V4 did not take it; asked again on the way round
      const past = ((sim.sMeters - lane.leaveTrackS) % L + L) % L;
      if (state === 0 && raceS - ask.atS > 2 && past > PIT_MISSED_M && past < L / 2) car.v4PitAsk = null;
      return false;
    }
    if (!car.pitWant || this.phaseNow === "lights" || car.finishTimeS !== null || car.retired || car.control?.mode !== "racing") return false;
    if (this.stopLapsLeft(car as never) < 1) {
      car.pitWant = null;
      return false;
    }
    const toTurn = ((lane.leaveTrackS - sim.sMeters) % L + L) % L;
    if (toTurn > AI_PIT_MOVE_OVER_M || toTurn < 30) return false;
    const vx = Math.max(10, (sim as unknown as { vxMs: number }).vxMs);
    if (!this.weatherTyres.entryOpen(car.code, raceS + toTurn / vx, this.stopLapsLeft(car as never) <= 1)) {
      this.weatherTyres.turnedAway(car.code, raceS);
      return false;
    }
    const order = car.pitWant;
    // The crew repairs the damage the car comes in with, whatever the stop was called for (as the field's own stops)
    if (order.repairS <= 0 && !car.damage.pristine) order.repairS = repairS(car.damage.overall, 0);
    const serviceS = Math.max(tyreChangeS(car.rng), order.repairS);
    if (!this.link.pitRequest(slot, car.pitBox, { compound: order.compound, serviceS, repair: order.repairS > 0, fuelKg: 0 })) return false;
    this.weatherTyres.noteEntry(car.code, raceS);
    car.v4PitAsk = { order, serviceS, atS: raceS };
    return false;
  }

  /**
   * A stop V4 drives: the car follows V4 (its pose, the lane's speed limit and the exit's wait as its speed cap); the
   * crew's clock runs while it is in the box; serviced as it leaves (the field's tyres, repairs and count, as its own
   * stops); back to racing once V4 has it on the lap again
   */
  protected override stepPit(carIn: object, dt: number): void {
    const car = carIn as V4PitCar;
    const run = car.pitRun as V4PitRun | null;
    const sim = car.ai as unknown as (FieldSim & { slot: number; aiSpeedCapMs: number; aiLineBiasM: number; worldPosition: { x: number; z: number }; tireCompound: string; vxMs: number; lateralOffsetM: number; racingLineId: string }) | null;
    const lane = this.pitLane;
    if (!run || !sim || !lane) return;
    const state = this.link.carPitState[sim.slot];
    const laneM = lane.nearestLaneM(sim.worldPosition.x, sim.worldPosition.z).laneM;
    let cap = laneM >= lane.limitStartM - 60 && laneM <= lane.limitEndM ? (lane.limitKmh / 3.6) * 0.97 : Infinity;
    if (state === 4 && laneM >= lane.limitEndM - 8 && laneM <= lane.limitEndM + 12 && run.holdS < PIT_EXIT_HOLD_S && !this.pitExitClear(car as never)) {
      run.holdS += dt;
      cap = 0;
    }
    sim.aiSpeedCapMs = cap;
    sim.aiLineBiasM = 0;
    sim.step(dt, NO_INPUT);
    if (state === 3) {
      run.boxed = true;
      if (run.phase === "in") run.phase = "service";
      run.serviceLeftS = Math.max(0, run.serviceLeftS - dt);
    }
    if ((state === 4 || state === 0) && run.phase !== "out" && run.boxed) {
      run.phase = "out";
      sim.tireCompound = run.order.compound;
      if (run.order.repairS > 0) {
        car.damage.reset();
        (sim as { setDamageEffects?: (e: null) => void }).setDamageEffects?.(null);
      }
      car.pitStops++;
      car.compoundsUsed.add(run.order.compound);
      if (run.order.weather) car.pitLaps.shift();
      this.weatherTyres.noteStop(car.code, this.raceClockS, car.clock.lapsDone, run.order.compound);
    }
    if (state !== 0) return;
    // Back on the lap (or V4 gave the stop up before the box: the call stands, asked again on the way round)
    if (!run.boxed) car.pitWant = run.order;
    car.pitRun = null;
    if (run.boxed) car.stintStartLap = car.clock.lapsDone;
    sim.aiSpeedCapMs = Infinity;
    car.control?.reset();
    const line = this.lineM(this.v4Track.getSampleAtDistance(sim.sMeters), sim.racingLineId as never);
    car.biasM = Math.max(-8, Math.min(8, sim.lateralOffsetM - line));
    car.biasVelMs = 0;
    sim.aiLineBiasM = car.biasM;
    car.stuckS = 0;
    car.prevVx = sim.vxMs;
    this.refreshPlan(car as never);
  }

  private get fieldCars(): readonly FieldCarView[] {
    return (this as unknown as { cars: FieldCarView[] }).cars;
  }

  private get phaseNow(): string {
    return (this as unknown as { phase: string }).phase;
  }

  /**
   * Each car's laps end where it crossed the line: the field's frames stand for V4's time and come as V4 steps
   * (v4-sim-clock.ts), so a lap timed at the frame would depend on how often V4 got to step
   */
  protected override newLapClock(lapLengthM: number): LapClock {
    return new LapClock(lapLengthM, { interpolate: true });
  }

  /**
   * The line V4's drivers drive: the racecraft places each car beside it, and hands V4 how far off it to go. (No link yet
   * in the base constructor)
   */
  protected override lineM(sample: TrackSamplePoint, line?: RacingLineId): number {
    return this.path?.offsetM(sample) ?? super.lineM(sample, line);
  }

  /** After the player's step: V4's places and poses, the player's stand-in on V4's car 0, then the field's cars */
  override update(dt: number): void {
    this.link.frame();
    const path = this.link.playersPath ?? null;
    if (path !== this.path) {
      this.path = path;
      this.lineChanged();
    }
    this.v4Player.step(dt, NO_INPUT);
    if (this.link.pits === "lacking") this.dropPits();
    super.update(dt);
    // Lights out: sync Rust's lap-1 race clock, and on a standing start let every AI car go after its own reaction
    // (in V4 steps, so the start is the same from the lights-out step on)
    const phase = this.phaseNow;
    if (this.lastPhase === "lights" && phase === "racing") {
      this.link.startRaceClock?.();
      if (this.heldStart) {
        for (const c of this.fieldCars) {
          if (c.ai?.slot !== undefined) this.link.setHold(c.ai.slot, 0, Math.max(0, Math.round(c.launchReactS / V4_STEP_S)));
        }
      }
    }
    this.lastPhase = phase;
    this.retireInV4();
    if (phase === "racing" && !this.inRoom) this.saveSnapshot();
    this.drawnEase.begin(this.drawnFrameMs);
    this.placeDrawn();
  }

  /**
   * The draw read the poses again (the player's late pose, drive-session.ts): the AI cars are placed from the same ones,
   * so all are drawn at one time
   */
  redrawLate(): void {
    this.link.relead?.();
    this.placeDrawn();
  }

  /**
   * Every AI car's peer where the newest pose puts it at the frame's time: also on a frame V4 has not stepped in (no
   * race time passes then, and the field's update leaves every car be), so no car stands on screen while the player's
   * own moves on. A car's own jump is eased (v4-drawn-ease.ts)
   */
  private placeDrawn(): void {
    const ease = this.drawnEase;
    ease.clock(this.v4Player.drawnAt(_mePos, _meQuat, _meVel) ? _mePos : null, _meVel);
    for (const c of this.aiSlots()) {
      if (c.removed) continue;
      const sim = c.sim as V4FieldCar;
      const peer = c.peer;
      if (sim.drawnAt(peer.position, peer.quaternion, peer.linearVelocity)) ease.ease(sim.slot, peer.position, peer.linearVelocity, sim.placements);
    }
  }

  private get raceClockS(): number {
    return (this as unknown as { raceTimeS: number }).raceTimeS;
  }

  /** Each new race second: V4's world into its slot of the ring, the field's pit bookkeeping with it */
  private saveSnapshot(): void {
    const sec = Math.floor(this.raceClockS);
    if (sec < this.nextSnapshotS || this.link.snapshotSlots <= 0) return;
    this.nextSnapshotS = sec + 1;
    const slot = snapshotSlotFor(sec, snapshotTiers(this.link.snapshotSlots));
    if (slot === null) return;
    this.link.snapshotSave(slot);
    this.snapshots[slot] = {
      slot,
      raceTimeS: this.raceClockS,
      pit: this.fieldCars.map((c) => ({ pitStops: c.pitStops, compounds: [...c.compoundsUsed], pitLaps: c.pitLaps.slice(), stintStartLap: c.stintStartLap })),
    };
  }

  /** The newest snapshot V4 holds at or before race time `t` (s) */
  private snapshotAtOrBefore(t: number): V4Snapshot | null {
    let best: V4Snapshot | null = null;
    for (const s of this.snapshots) {
      if (s && s.raceTimeS <= t + 1e-6 && this.link.snapshotHeld(s.slot) && (!best || s.raceTimeS > best.raceTimeS)) best = s;
    }
    return best;
  }

  /**
   * The rewind a flashback of `rewindS` (s) makes on V4: back to the newest snapshot at or before then (so a little
   * further); null when none is kept that far back (or V4 keeps none)
   */
  flashbackRewindS(rewindS: number): number | null {
    if (this.phaseNow !== "racing") return null;
    const s = this.snapshotAtOrBefore(this.raceClockS - Math.max(0, rewindS));
    return s ? Math.max(0, this.raceClockS - s.raceTimeS) : null;
  }

  /**
   * How far back a flashback reaches now (s), to the oldest snapshot V4 holds, where that is not the race's first
   * seconds (null: back to the start); 0 when V4 keeps none
   */
  get flashbackReachS(): number | null {
    if (this.phaseNow !== "racing") return null;
    if (this.link.snapshotSlots <= 0) return 0;
    let oldest = Infinity;
    for (const s of this.snapshots) if (s && this.link.snapshotHeld(s.slot)) oldest = Math.min(oldest, s.raceTimeS);
    if (!Number.isFinite(oldest)) return this.raceClockS < 2 ? null : 0;
    return oldest <= 1 ? null : Math.max(0, this.raceClockS - oldest);
  }

  /**
   * Flashback: V4's world goes back to the snapshot at or before the moment (`flashbackRewindS` gave the session the
   * rewind to it), the field's race state with it; the field's TS cars go to the replay's poses of then, which V4's cars
   * are at (no place goes to V4 for them). Snapshots after the moment are of a race that no longer happened
   */
  override restoreField(poses: readonly FieldCarRestorePose[], rewindS: number): void {
    if (this.phaseNow !== "racing") return;
    const snap = this.snapshotAtOrBefore(this.raceClockS - Math.max(0, rewindS));
    if (!snap || !this.link.snapshotRestore(snap.slot)) return;
    super.restoreField(poses, this.raceClockS - snap.raceTimeS);
    // (a stop asked of V4 after the moment was not asked: V4's world has the asks of then, and a want still standing is
    // asked again)
    for (const c of this.pitCars) c.v4PitAsk = null;
    const cars = this.fieldCars;
    snap.pit.forEach((b, i) => {
      const c = cars[i];
      if (!c) return;
      c.pitStops = b.pitStops;
      c.compoundsUsed.clear();
      for (const x of b.compounds) c.compoundsUsed.add(x);
      c.pitLaps = b.pitLaps.slice();
      c.stintStartLap = b.stintStartLap;
    });
    for (let i = 0; i < this.snapshots.length; i++) {
      const s = this.snapshots[i];
      if (s && s.raceTimeS > snap.raceTimeS + 1e-6) this.snapshots[i] = null;
    }
    this.nextSnapshotS = Math.floor(snap.raceTimeS) + 1;
    // (V4's world has the damage of then too; the field's own history gave the record)
    this.damageResyncAtS = this.raceClockS + DAMAGE_RESYNC_S;
    this.playerKnockedAtS = this.hitAtS = -Infinity;
  }

  /** The crew's repair: V4's car has the same stop (`servicePit`), and its verdict is taken again after it */
  override repairPlayerDamage(): void {
    super.repairPlayerDamage();
    this.damageResyncAtS = this.raceClockS + DAMAGE_RESYNC_S;
  }

  /** V4 judges the player's car: what the field's own contact pass or the stand-in would add is not on the car */
  protected override judgesDamageOf(car: { isPlayer: boolean }): boolean {
    return !car.isPlayer || !this.link.playerDamage;
  }

  /**
   * V4's verdict on car 0 into the field's record of the player's damage: the readout, the pit stop's repair, the
   * retirement and the results read that record. A car past the flag keeps the record it took the flag with
   */
  private takeV4PlayerDamage(): void {
    const verdict = this.inRoom ? null : this.link.playerDamage?.();
    const me = this.fieldCars.find((c) => c.isPlayer);
    if (!verdict || !me || me.finishTimeS !== null) return;
    const read = damageFigures(verdict, this.damageRead);
    if (!this.damageArmed) {
      if (read.some((x) => x !== 0)) return;
      this.damageArmed = true;
    }
    if (this.raceClockS >= this.damageResyncAtS) {
      this.damageTaken.fill(Number.NaN);
      this.damageResyncAtS = Infinity;
    }
    if (read.every((x, i) => x === this.damageTaken[i])) return;
    this.damageTaken.set(read);
    const byCar = this.raceClockS - this.playerKnockedAtS < CAR_KNOCK_S;
    // (V4 gives no reason: a wheel torn off reads in the figures, else what hit it)
    const reason: TerminalDamageReason = verdict.suspension.some((s) => s >= 1) ? "suspension" : byCar ? "collision" : "wall_impact";
    const report = me.damage.take(verdict, reason);
    if (!report) return;
    // (a scrape raises it frame after frame: one hit, not one a frame)
    const fresh = this.raceClockS - this.hitAtS >= HIT_BURST_S;
    const before = fresh ? 0 : this.hitRise;
    this.hitAtS = this.raceClockS;
    this.hitRise = before + report.severity;
    if (!fresh && !report.terminal && !report.puncture && !(before < HIT_TOLD_AGAIN && this.hitRise >= HIT_TOLD_AGAIN)) return;
    this.incidents.push({ kind: "damage", code: me.code, isPlayer: true, report: { ...report, severity: this.hitRise }, source: byCar ? "car" : "wall" });
  }

  /**
   * A car V4 has out of the race (wrecked, or taken out) is out of the field's too, a DNF in its results: out of fuel when
   * it stands on an empty tank and is no wreck (V4 stops such a car, and gives no reason of its own). One V4 has out after
   * it took the flag (dry on its laps past it: its fuel was one lap over the distance) keeps its result, off the road
   */
  private takeV4Retirements(): void {
    const flags = this.link.carFlags;
    const self = this as unknown as { raceTimeS: number; incidents: { kind: "retired"; code: string; isPlayer: boolean; s: number; reason: DnfReason }[] };
    for (const c of this.fieldCars) {
      const slot = c.ai?.slot;
      if (slot === undefined || c.retired || (flags[slot] & V4_OUT_OF_RACE) === 0) continue;
      if (c.finishTimeS !== null) {
        c.removed = true;
        continue;
      }
      c.retired = true;
      c.retiredAtS = self.raceTimeS;
      c.retiredReason = (flags[slot] & V4_WRECKED) === 0 && this.link.carFuelKg[slot] <= 0 ? "fuel" : "damage";
      c.control?.retire();
      self.incidents.push({ kind: "retired", code: c.code, isPlayer: false, s: c.sim.sMeters, reason: c.retiredReason });
    }
  }

  /** A car out of the field's race (its own damage judgement, a stop it cannot recover from) is taken out of V4's world */
  private retireInV4(): void {
    for (const c of this.fieldCars) if (c.ai?.slot !== undefined && (c.retired || c.removed)) this.link.retire(c.ai.slot);
  }

  /**
   * After the field's own contact pass (which finds few: V4 has pushed its cars apart before their poses reach the
   * page): V4's retirements and contacts go to race control and the incident feed as the field's own, which reads the
   * frame's incidents right after this and drops them at the next frame
   */
  protected override outsideContacts(): void {
    this.takeV4Retirements();
    for (const e of this.incidents) if (e.kind === "contact") this.contactCheck.field++;
    this.tellV4Contacts();
    // (after the contacts: a knock this frame is why the damage is there. `observeDamage` retires the car next)
    this.takeV4PlayerDamage();
  }

  private tellV4Contacts(): void {
    const q = this.v4Contacts;
    if (q.length === 0) return;
    const cars = this.fieldCars;
    const indexOf = (slot: number) => cars.findIndex((c) => (slot === 0 ? c.isPlayer : c.ai?.slot === slot));
    for (let i = 0; i + 2 < q.length; i += 3) {
      const a = indexOf(q[i]);
      const b = indexOf(q[i + 1]);
      if (a < 0 || b < 0) continue;
      if ((cars[a].isPlayer || cars[b].isPlayer) && q[i + 2] >= 1) this.playerKnockedAtS = this.raceClockS;
      this.reportOutsideContact(a, b, q[i + 2]);
      this.contactCheck.told++;
    }
    q.length = 0;
  }

  /** V4's driver holds the line the field asks for less tightly than the game's own: more room beside and ahead of it */
  protected override lateralSlackM(sim: FieldSim): number {
    return v4LateralSlackM(sim.vehicleId);
  }

  /**
   * Under the VSC, V4's AI driver follows `FieldCommand.cap_ms` only (not `aiPaceScale`): cap it to `VSC_PACE_SHARE`
   * of its own racing speed even through slow corners below `VSC_MIN_SPEED_MS`, floored strictly positive so
   * `cap_ms <= 0` stays reserved for pit-exit / stop holds
   */
  protected override vscPaceCapMs(ownMs: number): number {
    return Math.min(vscReferenceSpeedMs(ownMs * 3.6), Math.max(6, ownMs * VSC_PACE_SHARE));
  }

  /**
   * The braking the follow rule takes for a V4 car: what its V4 driver plans on (`ai_plan_limits`), not the TS tables
   * (V4's braking sits below them for most cars), at the speed the TS rule reads (≥ 15 m/s); the class's figure held
   * as a ceiling, so a V4 car never plans on more than the game's own field does. Without V4's limits, the TS figures
   */
  protected override classDecelOf(sim: FieldSim): number {
    const own = super.classDecelOf(sim);
    const v4 = this.v4BrakingOf(sim);
    return v4 === null ? own : Math.min(own, v4);
  }

  protected override followCapDecelOf(sim: FieldSim): number {
    return this.v4BrakingOf(sim) ?? super.followCapDecelOf(sim);
  }

  private v4BrakingOf(sim: FieldSim): number | null {
    const b = (sim as Partial<V4FieldCar>).planBrakingMs2;
    return typeof b === "function" ? b.call(sim, Math.max(15, sim.vxMs)) : null;
  }

  /**
   * A V4 car stalls on the grid while held, stands still with no driver, or is out of the race: none is stuck, so none
   * is put back
   */
  protected override canRecover(sim: FieldSim): boolean {
    const slot = (sim as { slot?: number }).slot;
    return slot === undefined || ((this.link.carFlags[slot] & V4_OUT_OF_RACE) === 0 && this.link.recoverable(slot));
  }

  protected override barriersInRoad(s: number): readonly HazardSpan[] {
    const cut = this.link.roadCutAt?.(s);
    if (!cut) return [];
    const half = this.v4Track.getSampleAtDistance(s).width / 2;
    const span = (m: number, side: number): HazardSpan[] => (m > 0 ? [{ latM: side * (half - m / 2), halfM: m / 2 }] : []);
    return [...span(cut.left, -1), ...span(cut.right, 1)];
  }

  /** The session has left the race: V4's AI cars go with it */
  dispose(): void {
    this.link.dispose();
  }
}
