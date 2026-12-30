/**
 * Shared shapes for lap recording, ghosts, the lap summary, replays and leaderboards.
 * Plain JSON-friendly data so recordings can be stored (IndexedDB), exported as files and uploaded.
 */
import { TIRE_COMPOUNDS, type AssistPreset, type TireCompound, type VehicleModelId } from "@/types/f1";
import type { SharedCarSetup } from "./setup-share";
import type { WheelFx } from "./tyre-slide-fx";
import { lc26OnRigidBody } from "@/lib/cars/lc26-engine";
import { SIM_REALISM_LEVELS, type SimRealism } from "./sim-realism";
import { USAGE_EXTRAS } from "@/lib/net/usage-modes";
import { CAR_BOARD_RESETS, type CarBoardReset } from "@/lib/car-board-resets";
import { CIRCUIT_BOARD_RESETS, type CircuitBoardReset } from "@/lib/circuit-board-resets";
import { text } from "@/lib/text";

/** What a lap can be driven with: the same four kinds the usage report counts */
export const LAP_INPUTS = USAGE_EXTRAS.input;
export type LapInput = (typeof LAP_INPUTS)[number];
export const isLapInput = (value: unknown): value is LapInput => (LAP_INPUTS as readonly unknown[]).includes(value);

/**
 * What drives the car this frame, for the icon beside the driver's name on the boards (a lap keeps the one used most).
 * Only what is being used counts: on-screen controls touched, the bound wheel (its rim always steers), keys held or the
 * mouse steering, a pad's pedals or stick moved. Null while nothing is, so on-screen controls left showing, or a pad
 * left plugged in, don't count against the keys
 */
export function drivingInputOf(f: {
  /** The on-screen controls' pedals and steering, when they are shown */
  touch: {
    throttle: number;
    brake: number;
    steer: number;
    steerLeft?: boolean;
    steerRight?: boolean;
    throttleBtn?: boolean;
    brakeBtn?: boolean;
  } | null;
  /** The device the pad reader took this frame (`DeviceFrame.source`) */
  source: "wheel" | "controller" | "legacy" | null;
  mouseSteer: boolean;
  /** A steering, throttle or brake key held */
  keys: boolean;
  /** The pad's pedals and steering (stick or axis), after shaping */
  pad: { throttle: number; brake: number; steer: number };
  /** The input chosen in the settings: a pad without the standard layout is a wheel there */
  setting: "keyboard" | "controller" | "wheel";
}): LapInput | null {
  if (
    f.touch &&
    (f.touch.throttle > 0.02 ||
      f.touch.brake > 0.02 ||
      Math.abs(f.touch.steer) > 0.01 ||
      f.touch.steerLeft ||
      f.touch.steerRight ||
      f.touch.throttleBtn ||
      f.touch.brakeBtn)
  ) {
    return "touch";
  }
  if (f.source === "wheel" && !f.mouseSteer) return "wheel";
  if (f.keys || f.mouseSteer) return "keyboard";
  const padUsed = f.pad.throttle > 0.02 || f.pad.brake > 0.02 || Math.abs(f.pad.steer) > 0.05;
  if (!padUsed || f.source === null) return null;
  // A pad without the standard layout is often a wheel nobody has bound yet
  return f.source === "legacy" && f.setting === "wheel" ? "wheel" : "controller";
}

/**
 * Revision of the vehicle physics. Bump it whenever a physics change makes earlier lap times incomparable: laps
 * recorded under another revision then go on another leaderboard.
 */
export const PHYSICS_VERSION = 10;
/** The first physics version driven by V4: from here on a board takes only laps V4 drove (`LapConditions.sim`) */
export const V4_FIRST_PHYSICS = 10;

/**
 * The revision a lap in this car on this circuit is ranked under: the one its current board, ghosts, personal bests,
 * upload queue and weekly challenges go by. The car's revision (`carPhysicsVersion`), plus CIRCUIT_REVISION_STEP for
 * each time the circuit's own boards started again (src/lib/circuit-board-resets.ts).
 */
export function lapPhysicsVersion(vehicle: VehicleModelId | undefined, trackId: string): number {
  return carPhysicsVersion(vehicle) + CIRCUIT_REVISION_STEP * circuitRevision(trackId);
}

/**
 * The physics revision of a car, whatever the circuit (multiplayer compares it: players on other physics can't race
 * together). The LC26 on the rigid-body engine it ships on (`lc26-engine.ts`) is another car to drive than on its older
 * engine, so its laps have a revision of their own; the older engine's laps (no page drives it any more)
 * stay under `PHYSICS_VERSION`, an older board of that car. A car that alone changes restarts in
 * src/lib/car-board-resets.ts (the two offsets here are from before that list): the other cars keep their boards. A
 * version and a car's additions stay under CIRCUIT_REVISION_STEP.
 */
const LC26_RIGID_BODY_OFFSET = 530;
/**
 * The LC-LMDH's own offset, raised by ten when that car alone changes, as the LC26's is: 10 for its rework on the 963
 * reference, whose lap times are not comparable with the ones before (25 Nov 2026). Its laps from before stay under
 * `PHYSICS_VERSION` itself, off the current boards
 */
const LC_LMDH_OFFSET = 10;
export function carPhysicsVersion(vehicle?: VehicleModelId): number {
  return revisionIn(PHYSICS_VERSION, LC26_RIGID_BODY_OFFSET, LC_LMDH_OFFSET, vehicle);
}

/** Each restart of a car's boards (src/lib/car-board-resets.ts) adds this much to that car's lap revision */
export const CAR_REVISION_STEP = 10;

/** A car's restarts: the list's own entry only, as for circuits */
function carResetsOf(vehicle: string | undefined): readonly CarBoardReset[] {
  return vehicle !== undefined && Object.prototype.hasOwnProperty.call(CAR_BOARD_RESETS, vehicle) ? CAR_BOARD_RESETS[vehicle as VehicleModelId]! : [];
}

/** How many times a car's boards have started again up to physics version `physics` (the one driven now by default) */
export function carRevision(vehicle: VehicleModelId | undefined, physics: number = PHYSICS_VERSION): number {
  return carResetsOf(vehicle).filter((r) => r.physics <= physics).length;
}

/** The most restarts any car has had up to physics version `physics`: what a revision may carry for them */
export function mostCarRevisions(physics: number): number {
  return Math.max(0, ...Object.keys(CAR_BOARD_RESETS).map((v) => carRevision(v as VehicleModelId, physics)));
}

/**
 * Each restart of a circuit's boards adds this much to every lap revision on it. A car's own revision (a physics
 * version, plus the LC26's offset) stays under it, so the two never mix.
 */
export const CIRCUIT_REVISION_STEP = 1000;
/** The largest lap revision a board takes: 998 restarts of one circuit */
export const MAX_LAP_REVISION = 999_999;

/** A circuit's restarts: the map's own entry only (a circuit id from a request can be any word, "constructor" too) */
function resetsOf(trackId: string): readonly CircuitBoardReset[] {
  return Object.prototype.hasOwnProperty.call(CIRCUIT_BOARD_RESETS, trackId) ? CIRCUIT_BOARD_RESETS[trackId] : [];
}

/** How many times a circuit's boards have started again up to physics version `physics` (the one driven now by default) */
export function circuitRevision(trackId: string, physics: number = PHYSICS_VERSION): number {
  return resetsOf(trackId).filter((r) => r.physics <= physics).length;
}

/**
 * A car's revision under a physics version: the version itself, plus CAR_REVISION_STEP for each of the car's own
 * restarts up to it, and for the LC26 and the LC-LMDH, plus their offsets.
 * The LC26's older engine (`?lc26engine=classic`) only tells laps apart before V4: V4 drives the one LC26 whichever a
 * browser has chosen
 */
function revisionIn(physics: number, lc26Offset: number, lmdhOffset: number, vehicle?: VehicleModelId): number {
  const own = physics + CAR_REVISION_STEP * carRevision(vehicle, physics);
  // (the engine choice is read first: reading it is also what keeps an address's choice)
  if (vehicle === "lc26" && (lc26OnRigidBody() || physics >= V4_FIRST_PHYSICS)) return own + lc26Offset;
  return vehicle === "lc-lmdh" ? own + lmdhOffset : own;
}

/**
 * The physics versions the boards are named by, oldest first: the PHYSICS_VERSION each one's laps were driven under,
 * and the LC26's rigid-body offset then. The last is the one driven now, the only one a lap goes up to; the boards of
 * the ones before it stay readable as they were. A new version is one more line here, with PHYSICS_VERSION raised to
 * its number (scripts/verify/verify-leaderboard.ts holds the two together).
 */
export const PHYSICS_VERSIONS = [
  { name: "V1", physics: 7, lc26Offset: 520, lmdhOffset: 0 },
  { name: "V2", physics: 8, lc26Offset: 530, priorLc26Offsets: [520], lmdhOffset: 10, priorLmdhOffsets: [0] },
  { name: "V3", physics: 9, lc26Offset: 530, lmdhOffset: 10 },
  { name: "V4", physics: 10, lc26Offset: 530, lmdhOffset: 10 },
] as const satisfies readonly {
  name: string;
  physics: number;
  lc26Offset: number;
  priorLc26Offsets?: readonly number[];
  lmdhOffset: number;
  priorLmdhOffsets?: readonly number[];
}[];
export type NamedPhysicsVersion = (typeof PHYSICS_VERSIONS)[number];

/** The named version whose PHYSICS_VERSION is `physics`; null for one the boards don't name */
export function namedPhysicsVersion(physics: number): NamedPhysicsVersion | null {
  return PHYSICS_VERSIONS.find((v) => v.physics === physics) ?? null;
}

/** "Physics V2 (New)" for the version driven now, "Physics V1" for an older one, in the player's language */
export function physicsVersionLabel(physics: number, opts: { short?: boolean } = {}): string {
  const version = namedPhysicsVersion(physics)?.name ?? `v${physics}`;
  return text(physics === PHYSICS_VERSION && !opts.short ? "game.board.physicsNew" : "game.board.physics", { version });
}

/**
 * A car's revision in physics version `physics` (a PHYSICS_VERSIONS number), whatever the circuit. For the current
 * version it is `carPhysicsVersion`.
 */
export function boardPhysicsVersion(physics: number, vehicle?: VehicleModelId): number {
  return revisionIn(physics, lc26OffsetIn(physics), lmdhOffsetIn(physics), vehicle);
}

const lc26OffsetIn = (physics: number): number => namedPhysicsVersion(physics)?.lc26Offset ?? LC26_RIGID_BODY_OFFSET;
const lmdhOffsetIn = (physics: number): number => namedPhysicsVersion(physics)?.lmdhOffset ?? LC_LMDH_OFFSET;

/**
 * One board of a circuit the picker offers: a physics version, and the circuit's revision under it. Its `base` is the
 * revision of a car with no offset of its own (what `version=` asks the board API for); a car's revision on it is
 * `revisionOnBoard`.
 */
export interface BoardChoice {
  /** "8" for a version's newest board on the circuit, "8-0" for one it had before the circuit's boards started again */
  id: string;
  physics: number;
  circuit: number;
  base: number;
  /**
   * Only on a board a car's restart closed: how many restarts that car had when laps went on it. Absent on a board
   * with each car's newest revision under the version
   */
  car?: number;
  /** "Physics V2 (New)", "Physics V1", "Physics V2 · Old kerbs", "Physics V4 · Before the new tyres" */
  label: string;
  /** The board laps on this circuit go on now */
  current: boolean;
}

/**
 * The boards a circuit's laps have been ranked on, newest first: each named physics version, and under one, each board
 * the circuit had before its boards started again (src/lib/circuit-board-resets.ts). Without a restart, one board per
 * version. With a `vehicle` (or several), also the boards that car's own restarts closed
 * (src/lib/car-board-resets.ts), each after the circuit's board it was on.
 */
export function boardChoices(trackId: string, vehicle?: VehicleModelId | readonly VehicleModelId[]): BoardChoice[] {
  const resets = resetsOf(trackId);
  const cars = vehicle === undefined ? [] : typeof vehicle === "string" ? [vehicle] : vehicle;
  const versions = [...PHYSICS_VERSIONS].reverse();
  const out: BoardChoice[] = [];
  versions.forEach((v, i) => {
    const before = versions[i + 1]?.physics ?? 0;
    const top = circuitRevision(trackId, v.physics);
    const bottom = circuitRevision(trackId, before);
    const closed = boardsCarsClosed(cars, v.physics, before);
    for (let k = top; k >= bottom; k--) {
      const newest = k === top;
      const version = text("game.board.physics", { version: v.name });
      const choice: BoardChoice = {
        id: newest ? String(v.physics) : `${v.physics}-${k}`,
        physics: v.physics,
        circuit: k,
        base: v.physics + CIRCUIT_REVISION_STEP * k,
        label: newest
          ? physicsVersionLabel(v.physics)
          : resets[k]?.oldBoard
            ? `${version} · ${oldBoardWords(resets[k])}`
            : text("game.board.physicsOlderLaps", { version: v.name }),
        current: newest && v.physics === PHYSICS_VERSION,
      };
      out.push(choice);
      for (const [car, reset] of closed) {
        out.push({ ...choice, id: `${choice.id}-car${car}`, car, label: `${newest ? version : choice.label} · ${oldBoardWords(reset)}`, current: false });
      }
    }
  });
  return out;
}

/**
 * The boards these cars' restarts closed under physics version `physics` (the one before it being `before`), newest
 * first: the restarts each board's laps were driven after, and the restart that closed it
 */
function boardsCarsClosed(cars: readonly VehicleModelId[], physics: number, before: number): [number, CarBoardReset][] {
  const out = new Map<number, CarBoardReset>();
  for (const v of cars) {
    for (let n = carRevision(v, physics) - 1; n >= carRevision(v, before); n--) if (!out.has(n)) out.set(n, carResetsOf(v)[n]);
  }
  return [...out].sort((a, b) => b[0] - a[0]);
}

/** What the picker calls a board a restart closed, in the player's language where it has the words */
const oldBoardWords = (r: CircuitBoardReset | CarBoardReset): string => (r.oldBoardMessage ? text(r.oldBoardMessage) : r.oldBoard);

/**
 * The board picked as `id` on this circuit (with `vehicle`'s closed boards, as `boardChoices`): one it doesn't have
 * falls back to the circuit board it was on, then its version's newest, then the current one
 */
export function boardChoiceOf(trackId: string, id: string | null | undefined, vehicle?: VehicleModelId | readonly VehicleModelId[]): BoardChoice {
  const all = boardChoices(trackId, vehicle);
  const circuitId = id?.replace(/-car\d+$/, "");
  return (
    all.find((c) => c.id === id) ??
    all.find((c) => c.id === circuitId) ??
    all.find((c) => c.id === id?.split("-")[0]) ??
    all.find((c) => c.current) ??
    all[0]
  );
}

/** The base revision of the board laps on this circuit go on now */
export function currentBoardBase(trackId: string): number {
  return PHYSICS_VERSION + CIRCUIT_REVISION_STEP * circuitRevision(trackId);
}

/** A car's revision on the board of base revision `base` (a physics version, plus the circuit's steps) */
export function revisionOnBoard(base: number, vehicle?: VehicleModelId): number {
  const physics = base % CIRCUIT_REVISION_STEP;
  return boardPhysicsVersion(physics, vehicle) + (base - physics);
}

/** A car's revision on a board of the picker: an earlier one than `revisionOnBoard` on a board its restart closed */
export function revisionOnChoice(choice: Pick<BoardChoice, "physics" | "base" | "car">, vehicle?: VehicleModelId): number {
  const newest = revisionOnBoard(choice.base, vehicle);
  return choice.car === undefined ? newest : newest - CAR_REVISION_STEP * Math.max(0, carRevision(vehicle, choice.physics) - choice.car);
}

/**
 * The board (`BoardChoice.id`) a lap of this revision on this circuit was ranked on, the LC26's on either engine; null
 * for one older than every board the picker names (an LC-LMDH lap from before its own offset was raised)
 */
export function boardChoiceOfLap(trackId: string, vehicle: VehicleModelId, revision: number): string | null {
  const on = boardChoices(trackId, vehicle).find((c) => {
    // Without the LC26's or the LC-LMDH's offset
    const own = c.base + CAR_REVISION_STEP * (c.car ?? carRevision(vehicle, c.physics));
    return vehicle === "lc-lmdh"
      ? revision === own + lmdhOffsetIn(c.physics)
      : revision === own || (vehicle === "lc26" && revision === own + lc26OffsetIn(c.physics));
  });
  return on?.id ?? null;
}

/**
 * The primary shipping physics revision for a car on a circuit: always uses the LC26's shipping rigid-body engine,
 * whichever a script is on (`setLc26OnRigidBody`). Used by Fastest Lap awards and record holders so the
 * hidden legacy LC26 engine never double-counts records on the same circuit.
 */
export function shippingLapPhysicsVersion(vehicle: VehicleModelId, trackId: string): number {
  const own = currentBoardBase(trackId) + CAR_REVISION_STEP * carRevision(vehicle);
  return vehicle === "lc26" ? own + LC26_RIGID_BODY_OFFSET : vehicle === "lc-lmdh" ? own + LC_LMDH_OFFSET : own;
}

/**
 * True when a lap of this revision on this circuit may go on a board now: the current physics version and the
 * circuit's and the car's current revision only, the LC26's on either engine, the LC-LMDH's on its own offset
 */
export function isCurrentLapPhysics(vehicle: VehicleModelId, revision: number, trackId: string): boolean {
  const own = currentBoardBase(trackId) + CAR_REVISION_STEP * carRevision(vehicle);
  if (vehicle === "lc-lmdh") return revision === own + LC_LMDH_OFFSET;
  return revision === own || (vehicle === "lc26" && revision === own + LC26_RIGID_BODY_OFFSET);
}

/** A lap of the physics its car and circuit are on now: not one of an earlier version, nor one that names none */
export const isLapOfCurrentPhysics = (rec: Pick<LapRecording, "trackId" | "vehicle" | "conditions">): boolean =>
  rec.conditions !== undefined && isCurrentLapPhysics(rec.vehicle, rec.conditions.physicsVersion, rec.trackId);

/** What a lap was driven with. Laps are only ranked against laps driven under the same class (`lapBoardClass`) */
export interface LapConditions {
  /** The most-aided assist preset in force at any point of the lap */
  assists: AssistPreset;
  /** Tyre compound at the line */
  compound: TireCompound;
  /** "wet" when the racing line held standing water at any point of the lap */
  surface: "dry" | "wet";
  /** The least realistic simulation level in force at any point of the lap (Casual forgives tyre temperatures) */
  realism: SimRealism;
  /** The revision the lap is ranked under (`lapPhysicsVersion`): its physics version and its circuit's revision */
  physicsVersion: number;
  /**
   * What drove most of the lap (keyboard, controller, wheel or touch), shown beside the driver's name. Not part of the
   * board class: every device ranks on the same board. Absent on laps recorded before it was kept
   */
  input?: LapInput;
  /**
   * The whole lap ran a fixed-setup week's terms (a weekly challenge from 2026-W50, `WeeklyChallenge.fixedSetup`): the
   * car's own chassis setup, tyre pressures and aero package, having started on its own electronics (the driver may
   * change those from the car), at the week's time of day with the clock stood still. Not part of the board class: the
   * week's board takes only laps with it. Absent on any other lap
   */
  fixedSetup?: true;
  /**
   * Car damage was judged for the whole lap (Practice damage on Reduced or Full, where it applies: practice and time
   * trials driven alone): true; off at any point of it: false. Shown with the lap on the boards, which can be narrowed to
   * laps with damage on. Not part of the board class. Absent on laps recorded before it was kept: unknown, never "on"
   */
  damage?: boolean;
  /**
   * Driven on the V4 physics from its first moment to its last. From `V4_FIRST_PHYSICS` on, a board takes no other lap
   * (`lapGoesOnBoards`, cloudflare/api/lap-check.ts). Absent on laps from before V4
   */
  sim?: "v4";
  /**
   * The V4 build's own physics revision the lap was driven on (`v4_physics_revision()`), kept so a later change to one
   * car or circuit can tell its laps apart. Absent on laps from before V4
   */
  simRev?: number;
}

/** Mean water on the racing line (mm) from which a lap counts as wet */
export const WET_LAP_WATER_MM = 0.05;

/** The board a lap driven right now would be ranked on: the one place the surface is decided */
export function lapConditionsNow(c: {
  assists: AssistPreset;
  compound: TireCompound;
  lineWaterMm: number;
  realism: SimRealism;
  /** The car driven and the circuit: they decide the revision (`lapPhysicsVersion`) */
  vehicle?: VehicleModelId;
  trackId: string;
  /** A fixed-setup week's terms hold right now: its setup, aero package and time of day (`LapConditions.fixedSetup`) */
  fixedSetup?: boolean;
  /** Car damage is judged right now (`LapConditions.damage`); absent: not known */
  damage?: boolean;
  /** The V4 physics drives the car (`LapConditions.sim`), and on which revision (`LapConditions.simRev`) */
  sim?: "v4";
  simRev?: number;
}): LapConditions {
  return {
    assists: c.assists,
    compound: c.compound,
    surface: c.lineWaterMm >= WET_LAP_WATER_MM ? "wet" : "dry",
    realism: c.realism,
    physicsVersion: lapPhysicsVersion(c.vehicle, c.trackId),
    ...(c.fixedSetup ? { fixedSetup: true as const } : {}),
    ...(c.damage !== undefined ? { damage: c.damage } : {}),
    ...(c.sim === "v4" ? { sim: "v4" as const, ...(c.simRev !== undefined ? { simRev: c.simRev } : {}) } : {}),
  };
}

/** Assist presets from the least to the most aided */
export const ASSIST_PRESETS: readonly AssistPreset[] = ["pro", "semi_pro", "assisted"];
/** The compounds a lap may be driven on (the super soft only on a car that has one) */
export const TYRE_COMPOUNDS: readonly TireCompound[] = TIRE_COMPOUNDS;

/**
 * Board a lap is ranked on (with its circuit and car): physics revision, assists, realism and surface, e.g.
 * "p2-pro-full-dry"
 */
export function lapBoardClass(c: LapConditions): string {
  return `p${c.physicsVersion}-${c.assists}-${c.realism}-${c.surface}`;
}

/** The largest V4 revision a lap may name */
const MAX_SIM_REVISION = 999_999;

/** Validates untrusted conditions; null when absent or malformed */
export function parseLapConditions(raw: unknown): LapConditions | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!ASSIST_PRESETS.includes(r.assists as AssistPreset)) return null;
  if (!TYRE_COMPOUNDS.includes(r.compound as TireCompound)) return null;
  if (r.surface !== "dry" && r.surface !== "wet") return null;
  if (!SIM_REALISM_LEVELS.includes(r.realism as SimRealism)) return null;
  const v = r.physicsVersion;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_LAP_REVISION) return null;
  const out: LapConditions = { assists: r.assists as AssistPreset, compound: r.compound as TireCompound, surface: r.surface, realism: r.realism as SimRealism, physicsVersion: v };
  // Optional: a lap without it (or with a kind this build doesn't know) is still a lap, only without the icon
  if (isLapInput(r.input)) out.input = r.input;
  if (r.fixedSetup === true) out.fixedSetup = true;
  // Optional too: anything but a plain true or false reads as not known
  if (typeof r.damage === "boolean") out.damage = r.damage;
  // Kept wherever the lap goes (a saved best, an exported file): a board takes a lap only with it
  if (r.sim === "v4") {
    out.sim = "v4";
    if (typeof r.simRev === "number" && Number.isInteger(r.simRev) && r.simRev >= 1 && r.simRev <= MAX_SIM_REVISION) out.simRev = r.simRev;
  }
  return out;
}

/** Fields of one recorded sample, in order; a recording stores samples flattened with this stride */
export const LAP_SAMPLE_FIELDS = [
  "t", // time since the lap started (s)
  "s", // track distance (m)
  "x",
  "y",
  "z", // world position (m)
  "qx",
  "qy",
  "qz",
  "qw", // world orientation quaternion
  "speedKmh",
  "throttle", // 0..1
  "brake", // 0..1
  "steer", // -1..1, + = right
  "gear",
] as const;
export const LAP_SAMPLE_STRIDE = LAP_SAMPLE_FIELDS.length;

export interface LapSample {
  t: number;
  s: number;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speedKmh: number;
  throttle: number;
  brake: number;
  steer: number;
  gear: number;
}

/** One complete lap: enough to replay it as a ghost and to check it on a leaderboard */
export interface LapRecording {
  version: 1;
  trackId: string;
  vehicle: VehicleModelId;
  driverName: string;
  driverCode: string;
  lapTimeMs: number;
  sectorTimesMs: [number, number, number];
  /** Epoch milliseconds */
  recordedAt: number;
  /** Samples per second */
  sampleHz: number;
  /** Flattened samples, LAP_SAMPLE_STRIDE numbers each, in LAP_SAMPLE_FIELDS order */
  data: number[];
  /** Assists, tyre, surface and physics revision; absent on laps recorded before they were kept */
  conditions?: LapConditions;
  /**
   * Fingerprint of the circuit geometry the lap was driven on (`trackGeometryKey`) and its lap length (m), so a ghost
   * from another version of the circuit can be moved onto this one (`alignGhostToTrack`); absent on older laps.
   * Kept locally: the leaderboard's wire form leaves them out
   */
  trackGeometry?: string;
  trackLengthM?: number;
  /** Optional car setup used to drive this lap (stored in local IDB and R2 ghost JSON for "Apply setup") */
  setup?: SharedCarSetup;
  /**
   * Driven with a mod package's car or on its circuit (src/lib/mods): kept as a local best and ghost like any lap, never
   * sent to a board (`lapGoesOnBoards`). The wire form leaves it out
   */
  mod?: true;
  /**
   * The mod package's car it was driven in (`mod:<package>/<car>`), on a lap marked `mod`: a mod car shares its vehicle
   * model's id, so this keeps its bests, latest lap and ghost apart from the model's own cars' (ghost-store.ts). Absent
   * for the game's own cars, and on laps saved before laps named their mod car (`lapModCar`). The wire form leaves it out
   */
  modCar?: string;
  /**
   * The car hit a barrier hard during the lap (wall-hit.ts): kept as a local best and ghost like any lap, never sent to a
   * board (`lapGoesOnBoards`), whatever the damage setting. The wire form leaves it out, and the boards refuse a lap
   * that says it (cloudflare/api/lap-check.ts)
   */
  wallHit?: true;
  /**
   * The sim ran behind the real clock during the lap (a device that can't keep up drives in slow motion, which makes the
   * lap easier): kept as a local best and ghost like any lap, never sent to a board or the weekly challenge
   * (`lapGoesOnBoards`); the boards refuse a lap that says it (cloudflare/api/lap-check.ts). Absent: it kept up, or the
   * build didn't measure it
   */
  slowSim?: true;
}

/**
 * Vehicle models with no online board: a preview car's (`CarDefinition.preview`), driven only by its link while it is
 * being built. Its laps stay the player's own, as a mod car's do, and the board's lap check refuses them too
 * (cloudflare/api/lap-check.ts). Kept here, not read from the car registry, because the Worker imports this file
 */
export const OFF_BOARD_VEHICLES: ReadonlySet<VehicleModelId> = new Set<VehicleModelId>(["ka100"]);

/** A lap driven with a mod package's car or on its circuit */
export const lapHasModContent = (rec: Pick<LapRecording, "trackId" | "mod">): boolean => rec.mod === true || rec.trackId.startsWith("mod:");

/** A package car's id as a lap keeps it (`LapRecording.modCar`): `mod:<package>/<car>`, with nothing a store key splits on */
export const isLapModCarId = (v: unknown): v is string =>
  typeof v === "string" && /^mod:[a-z0-9][a-z0-9_-]{0,15}\.[a-z0-9][a-z0-9_-]{0,23}\/[a-z0-9][a-z0-9_-]{0,15}$/.test(v);

/**
 * The mod car of a lap saved before laps named theirs: one marked `mod` on one of the game's own circuits was driven in
 * some mod car, which one is not known. Never a package car's id (`isLapModCarId`)
 */
export const UNNAMED_MOD_CAR = "mod:?";

/**
 * The car a lap's bests and ghost are kept under, beside its vehicle model: its mod car's id, `UNNAMED_MOD_CAR` for a lap
 * marked `mod` on one of the game's own circuits that names none (saved before laps named their mod car), else null
 * (one of the game's own cars). On a mod circuit every lap is marked `mod`, so an older one there that names no mod car
 * can't be told apart and counts as the game's own car's
 */
export const lapModCar = (rec: Pick<LapRecording, "trackId" | "mod" | "modCar">): string | null =>
  rec.modCar ?? (rec.mod === true && !rec.trackId.startsWith("mod:") ? UNNAMED_MOD_CAR : null);

/**
 * Whether a lap may go on the online boards and the weekly challenge: never one with mod content in it, nor one in a car
 * with no board (`OFF_BOARD_VEHICLES`), nor one with a hard barrier hit (`LapRecording.wallHit`), nor one driven in slow
 * motion (`LapRecording.slowSim`), nor one under today's
 * revision that V4 did not drive (`lapOffPhysics`). `submitLap` and `postLap` (leaderboard.ts, board-queue.ts), the only
 * ways a lap goes up, refuse a lap this says no to
 */
export const lapGoesOnBoards = (rec: Pick<LapRecording, "trackId" | "mod" | "vehicle" | "wallHit" | "slowSim" | "conditions">): boolean =>
  !lapHasModContent(rec) && !OFF_BOARD_VEHICLES.has(rec.vehicle) && rec.wallHit !== true && rec.slowSim !== true && !lapOffPhysics(rec);

/**
 * A lap under the revision its board takes now that does not say V4 drove it: the old physics under today's number. A
 * lap of an older revision is not one (`isCurrentLapPhysics` turns it down with its own words)
 */
export const lapOffPhysics = (rec: Pick<LapRecording, "trackId" | "vehicle" | "conditions">): boolean =>
  rec.conditions?.sim !== "v4" && isLapOfCurrentPhysics(rec);

/** A corner of the lap: the lowest speed through it, and the best seen on earlier laps */
export interface CornerStat {
  turnNumber: number;
  name: string;
  minSpeedKmh: number;
  /** Best (highest) minimum speed on an earlier lap of this session; null on the first lap */
  bestMinSpeedKmh: number | null;
}

/** Shown on the lap summary card after a lap */
export interface LapSummaryData {
  lapNumber: number;
  lapTimeMs: number;
  /** False when the lap left the track limits */
  valid: boolean;
  /** The lap was deleted for barrier contact (riding the wall; on a hill climb, any touch): the card says so */
  wallContact?: boolean;
  /** An event's run whose car a flashback took back (solo-run.ts): the event says so */
  rewound?: boolean;
  /** A hill climb's run that crossed the start line without a standing start (run-start.ts): the card says so */
  rollingStart?: boolean;
  /**
   * The car hit a barrier hard during the lap (`LapRecording.wallHit`): still valid here (a best, a ghost), never sent
   * to a board; the card says so
   */
  wallHit?: boolean;
  /** The racing-line autopilot drove at some point: the card shows it, but it is never a best, a ghost or uploaded */
  autopilot: boolean;
  /** Against the personal best before this lap (ms, negative = faster); null without one */
  deltaToBestMs: number | null;
  isPersonalBest: boolean;
  sectorTimesMs: [number, number, number];
  /** Session-best sectors before this lap (null when not yet set) */
  bestSectorTimesMs: [number | null, number | null, number | null];
  /** Sum of the best sectors, this lap included; null until all three exist */
  theoreticalBestMs: number | null;
  topSpeedKmh: number;
  avgSpeedKmh: number;
  /** Share of the lap at > 98 % throttle / on the brakes (> 5 %), 0..100 */
  fullThrottlePct: number;
  brakingPct: number;
  corners: CornerStat[];
}

export interface LeaderboardEntry {
  name: string;
  code: string;
  lapTimeMs: number;
  sectorTimesMs: [number, number, number];
  vehicle: VehicleModelId;
  trackId: string;
  recordedAt: number;
  source: "local" | "remote";
  conditions?: LapConditions;
  /** Remote entries can carry an id to download their ghost */
  id?: string;
  /** True when the lap carries a saved car setup that other drivers can apply */
  hasSetup?: boolean;
  /** Inline setup on locally loaded entries (remote entries load theirs on demand via `/api/laps/<id>`) */
  setup?: SharedCarSetup;
  /** A local best with a hard barrier hit (`LapRecording.wallHit`): it never goes on a board */
  wallHit?: true;
  /** A local best driven in slow motion (`LapRecording.slowSim`): it never goes on a board */
  slowSim?: true;
  /** A local best with mod content (`LapRecording.mod`): it never goes on a board */
  mod?: true;
  /** The mod car of a local best driven in one (`LapRecording.modCar`): listed as that car, not its vehicle model */
  modCar?: string;
}

/** One car's pose in a replay frame */
export interface ReplayCarState {
  id: string;
  x: number;
  y: number;
  z: number;
  qx: number;
  qy: number;
  qz: number;
  qw: number;
  speedKmh: number;
  steer: number;
  throttle: number;
  brake: number;
  gear: number;
  rpm: number;
  /** Distance along the lap (m), the track projection's hint when a flashback puts the car back here */
  s?: number;
  /** The player's lap count here */
  lap?: number;
  /** True while on the out-lap before the first timing-line crossing */
  outLap?: boolean;
  /**
   * Cumulative race distance (m) in a race (an AI race's, so flashback rewinds lap clocks cleanly; an online race's, as
   * the cars were drawn): the replay's positions and overtakes
   */
  distM?: number;
  /** In the pit lane here: a flashback puts the car back in it (a car beside the lane, off the road, is not) */
  pit?: boolean;
  /** The gear (and rpm) are guessed from the speed: a remote player's packets carry neither */
  gearEstimated?: boolean;
  /** Every wheel off the track here */
  offTrack?: boolean;
  /** What its wheels left behind them here (tyre-slide-fx.ts); absent: they rolled cleanly on the road */
  wheelFx?: WheelFx;
  /** Its plank struck sparks off the road here */
  sparks?: boolean;
}

export interface ReplayFrame {
  /** Session time (s) */
  t: number;
  cars: ReplayCarState[];
}
