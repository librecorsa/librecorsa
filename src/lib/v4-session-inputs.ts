/**
 * What V4 is told of the session, built from what the session tells the game's own car (the TS car under V4 is told
 * every one of these, and keeps them, so they are read off it: `F12026CarSim.v4SessionState`) and sent to the sim as
 * session-inputs.ts messages, only when they change.
 *
 * - The circuit (`loadCircuit`), once per circuit: the lap's length, the DRS zones and 2026 straights, the distance to
 *   the next braking zone per sample, and the circuit's 2026 energy rules, as the TS car is built with them.
 * - The air at 27 °C (`setAirDensity`): the circuit's altitude, once per circuit.
 * - The realism, once per world: always full (`"full"`). The session's realism setting does not soften V4: the only easing
 *   under V4 is the driver's aids.
 * - Per car (the player's, grid place 0; the AI's in a V4 field: v4-field-link.ts): the overtaking aids, fuel use, a race's fuel load, weather, tyres, aero
 *   package, race session, race control's lock on the aids, Automatic Overtake and damage level. The weather moves every frame: it is sent when it has moved past a step (`WEATHER_STEP`), at most
 *   every `WEATHER_MIN_MS`.
 *
 * The tyres go as one choice (`set_tyres_json` replaces the whole choice, and fits a new set of a compound it names):
 * they are sent only when the compound, cold start, pressures or camber change, so a pressure change in the garage
 * fits a new set of the same compound in V4 (the TS car keeps its set).
 *
 * The world's sky (`setSky`: sunlight, cloud, humidity, air) goes when it has moved past a step (`SKY_STEP`), at most
 * every `SKY_MIN_MS`, once the page gives one. The road's surface goes when the page gives one, in order: the preset and
 * its rate, whether it is even and the rain on it (`setTrackSurface`, again as the rain moves past `RAIN_STEP`), the full-grip hold (`holdFullGrip`), then a restart of the road
 * (`resetTrackEvolution`) on the first collect and whenever the page's road starts over (`roadRestarts`). The sim has no entry point for these
 * yet (session-inputs.ts): until it does, each is told once as missing.
 *
 * Race control's lock and the Automatic Overtake go with the first collect, when either changes, and again after the car
 * is put back at a pose: V4 keeps them for the place (through a respawn, a car change and a restart of the race), and a
 * flashback's snapshot has them as they were then.
 *
 * A race's fuel load goes only to a car on the grid, after its spawn (`spawning()` / `spawned()`): a spawn fills the
 * garage's load, so the race's is sent again after each.
 *
 * `collect` allocates nothing when nothing has changed: the state is compared number by number.
 *
 * No DOM, no three.js.
 */
import type { TireCompound } from "@/types/f1";
import { SURFACE_GRIP_PRESET_RUBBER, type SurfaceGripPresetId } from "./sim/track-evolution";
import type { V4SessionInput } from "./sim/transport/session-inputs";

export type V4OvertakingRules = "none" | "drs-rear" | "straight-mode-2026";
export type V4DamageLevel = "off" | "reduced" | "full";

/** What the game's car was told of the session, filled in place (`F12026CarSim.v4SessionState`) */
export interface V4SessionState {
  /** The car's aids under its era's rules ("none" for a car without flaps) */
  rules: V4OvertakingRules;
  /** Its fuel burns (the realism's fuel use, or a race's fuel) */
  burnsFuel: boolean;
  /** A race's fuel load (kg the car needs; NaN: none, the garage's load), and whether the garage's change moves it */
  raceFuelNeedKg: number;
  raceFuelOwnOffset: boolean;
  compound: TireCompound;
  /** Full realism's cold start for the next start: a standing start from the garage (`coldGarageStart`) */
  coldGarageStart: boolean;
  /** Cold pressures as the car holds them, after its clamp (psi gauge): fl, fr, rl, rr */
  coldPsi: [number, number, number, number];
  /** Static camber (°): front, rear */
  camberDeg: [number, number];
  /** The aero package on (degrees added to the front and rear wings) */
  aeroPackageDeg: [number, number];
  /** A race is on for the car, and its energy session */
  inRace: boolean;
  timeTrial: boolean;
  /** Race control has closed the overtaking aids to it (a yellow, the virtual safety car, a formation lap) */
  aidsLocked: boolean;
  /**
   * In a race, race control's verdict for a detection point crossed now (the gap, the laps done, a wet track's wait),
   * which V4 takes as its own at its detection points; null outside one, which takes the last verdict back, and V4
   * judges as it did
   */
  detectionOk: boolean | null;
  /** The player's Automatic Overtake is on */
  autoOvertake: boolean;
  /** Times the car has been put back at a pose (`restorePose`): a flashback takes V4's race control back with its world */
  putBack: number;
  /** The weather under the car (`setWeatherSample`'s last; false before the first) */
  hasWeather: boolean;
  waterMm: number;
  wetness: number;
  ambientC: number;
  /** FR, FL, RR, RL (mm); NaN in [0] without per-wheel water */
  wheelWaterMm: [number, number, number, number];
  windVxMs: number;
  windVzMs: number;
  lowGrip: boolean;
  /** The circuit's road temperature (°C; the weather's `trackTempC`, the TS track evolution's base); NaN: not given */
  trackTempC: number;
  /** The sky over the circuit (false: none given, none sent) */
  hasSky: boolean;
  /** Sunlight on level ground after the cloud (W/m²; weather.ts `solarIrradianceWm2`) */
  solarWm2: number;
  /** Cloud cover and the air's relative humidity (0..1) */
  cloud: number;
  humidity: number;
  /** The air's temperature (°C) */
  airC: number;
  /** The road's rubber preset at a start (null: none given, no surface sent) and its evolution rate (× real time) */
  surfacePreset: SurfaceGripPresetId | null;
  surfaceTimeScale: number;
  /** The road leaves V4's tyres all of their grip everywhere on it ({@link evenRoad}) */
  roadEven: boolean;
  /** How hard it rains (0..1): it washes the rubber off V4's road, unless the road is even or held at full grip */
  rain: number;
  /** The road held at full grip (a time trial's) */
  fullGripHeld: boolean;
  /** The page's road restarts so far (`TrackEnvironment.weatherRestarts`): a change starts V4's road over */
  roadRestarts: number;
}

export function newV4SessionState(): V4SessionState {
  return {
    rules: "none",
    burnsFuel: false,
    raceFuelNeedKg: NaN,
    raceFuelOwnOffset: false,
    compound: "soft",
    coldGarageStart: false,
    coldPsi: [NaN, NaN, NaN, NaN],
    camberDeg: [NaN, NaN],
    aeroPackageDeg: [0, 0],
    inRace: false,
    timeTrial: false,
    aidsLocked: false,
    detectionOk: null,
    autoOvertake: true,
    putBack: 0,
    hasWeather: false,
    waterMm: 0,
    wetness: 0,
    ambientC: 27,
    wheelWaterMm: [NaN, NaN, NaN, NaN],
    windVxMs: 0,
    windVzMs: 0,
    lowGrip: false,
    trackTempC: NaN,
    hasSky: false,
    solarWm2: 0,
    cloud: 0,
    humidity: 0,
    airC: 27,
    surfacePreset: null,
    surfaceTimeScale: 1,
    roadEven: false,
    rain: 0,
    fullGripHeld: false,
    roadRestarts: 0,
  };
}

/** The circuit as the TS car is built with it (crates/lc-ai circuit.rs `CircuitRules`) */
export interface V4CircuitRules {
  lapLengthM: number;
  drsZones: ReadonlyArray<{ id: string; detection: number; start: number; end: number }>;
  straightZones: ReadonlyArray<{ start: number; end: number }>;
  /** Per sample (m; Infinity: none ahead) */
  brakeAheadM: ArrayLike<number> | null;
  /** `F1EnergyCircuit`, or null */
  ersCircuit: unknown;
  /** The pit lane's speed limit (km/h), the one the page's own limiter holds; absent or null: the sim's default */
  pitLimitKmh?: number | null;
  /** Where sectors 2 and 3 begin along the lap (m), when 0 < s2 < s3 < lapLengthM; absent or null: unset */
  sectorStartsM?: [number, number] | null;
}

const finiteOrNull = (x: number): number | null => (Number.isFinite(x) ? x : null);
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/** The `load_circuit_json` text: only the fields the sim reads, the braking table's Infinity as null */
export function circuitJson(c: V4CircuitRules): string {
  const brake = c.brakeAheadM ? Array.from(c.brakeAheadM, (d) => (Number.isFinite(d) ? Math.max(0, Math.round(d * 10) / 10) : null)) : [];
  const rawSectors = c.sectorStartsM;
  const sectorStartsM =
    rawSectors &&
    rawSectors.length === 2 &&
    Number.isFinite(rawSectors[0]) &&
    Number.isFinite(rawSectors[1]) &&
    rawSectors[0] > 0 &&
    rawSectors[0] < rawSectors[1] &&
    rawSectors[1] < c.lapLengthM
      ? [rawSectors[0], rawSectors[1]]
      : null;
  return JSON.stringify({
    lapLengthM: c.lapLengthM,
    drsZones: c.drsZones.map((z) => ({ id: z.id, detection: z.detection, start: z.start, end: z.end })),
    straightZones: c.straightZones.map((w) => ({ start: w.start, end: w.end })),
    brakeAheadM: brake,
    ersCircuit: c.ersCircuit ?? null,
    // The sim takes (0, 400] km/h or null
    pitLimitKmh: c.pitLimitKmh != null && Number.isFinite(c.pitLimitKmh) && c.pitLimitKmh > 0 && c.pitLimitKmh <= 400 ? c.pitLimitKmh : null,
    ...(sectorStartsM ? { sectorStartsM } : {}),
  });
}

/** The weather moves this much before it is sent again */
export const WEATHER_STEP = { waterMm: 0.02, wetness: 0.01, ambientC: 0.1, windMs: 0.1 } as const;
/** ...and is sent at most this often (ms) */
export const WEATHER_MIN_MS = 250;

/** The sky moves this much before it is sent again */
export const SKY_STEP = { solarWm2: 10, cloud: 0.01, humidity: 0.01, airC: 0.1 } as const;
/** ...and is sent at most this often (ms) */
export const SKY_MIN_MS = 1000;

/**
 * Whether a drive's road is even: V4's tyres have all of their grip everywhere on it, as on a time trial's. A practice's
 * is (`practice`: no race and no qualifying with the AI), since its laps go on the boards with the time trial's, unless
 * the player has picked a road with less rubber than the usual one. One with more is no faster: that grip is all a tyre
 * has.
 */
export function evenRoad(practice: boolean, preset: SurfaceGripPresetId): boolean {
  return practice && SURFACE_GRIP_PRESET_RUBBER[preset] >= SURFACE_GRIP_PRESET_RUBBER.natural;
}

/** The rain moves this much before the road's surface is sent again (and whenever it starts or stops) */
export const RAIN_STEP = 0.02;

/** The rain that washes a state's road (0..1): none on an even road or one held at full grip */
function rainOnRoad(s: V4SessionState): number {
  return s.roadEven || s.fullGripHeld || !Number.isFinite(s.rain) ? 0 : r4(Math.min(1, Math.max(0, s.rain)));
}

/** The `set_track_surface_json` text of a state (null without a surface) */
export function trackSurfaceJson(s: V4SessionState): string | null {
  if (s.surfacePreset === null) return null;
  const timeScale = Number.isFinite(s.surfaceTimeScale) ? Math.max(0, s.surfaceTimeScale) : 1;
  const rain = rainOnRoad(s);
  return JSON.stringify({ preset: s.surfacePreset, timeScale, ...(s.roadEven ? { even: true } : {}), ...(rain > 0 ? { rain } : {}) });
}

/** The `set_weather_json` text of a state (null before the car has had any weather) */
export function weatherJson(s: V4SessionState): string | null {
  if (!s.hasWeather || !Number.isFinite(s.waterMm + s.wetness + s.ambientC)) return null;
  const w = s.wheelWaterMm;
  const wheels = w.every((x) => Number.isFinite(x) && x >= 0) ? w.map((x) => r4(x)) : undefined;
  return JSON.stringify({
    waterMm: r4(Math.max(0, s.waterMm)),
    wetness: r4(Math.min(1, Math.max(0, s.wetness))),
    ambientC: r4(s.ambientC),
    ...(wheels ? { wheelWaterMm: wheels } : {}),
    windVxMs: r4(Number.isFinite(s.windVxMs) ? s.windVxMs : 0),
    windVzMs: r4(Number.isFinite(s.windVzMs) ? s.windVzMs : 0),
    lowGrip: s.lowGrip,
    ...(Number.isFinite(s.trackTempC) ? { trackTempC: r4(s.trackTempC) } : {}),
  });
}

/** The `set_tyres_json` text of a state */
export function tyresJson(s: V4SessionState): string {
  const [fl, fr, rl, rr] = s.coldPsi;
  const psi = [fl, fr, rl, rr].every((x) => Number.isFinite(x) && x > 0) ? { coldPressurePsi: { fl: r4(fl), fr: r4(fr), rl: r4(rl), rr: r4(rr) } } : {};
  const [front, rear] = s.camberDeg;
  const camber = Number.isFinite(front) && Number.isFinite(rear) ? { camberDeg: { front: r4(front), rear: r4(rear) } } : {};
  return JSON.stringify({ compound: s.compound, coldGarageStart: s.coldGarageStart, ...psi, ...camber });
}

/** The realism V4 runs on, whatever the session's setting (`set_sim_realism_json`) */
export const V4_REALISM_JSON = JSON.stringify("full");

export const aeroJson = (s: V4SessionState): string => JSON.stringify({ packageDeg: [finiteOrNull(s.aeroPackageDeg[0]) ?? 0, finiteOrNull(s.aeroPackageDeg[1]) ?? 0] });
export const raceSessionJson = (s: V4SessionState): string => JSON.stringify({ inRace: s.inRace, timeTrial: s.timeTrial });
export const raceControlJson = (s: V4SessionState): string =>
  JSON.stringify({ aidsLocked: s.aidsLocked, autoOvertake: s.autoOvertake, detectionOk: s.detectionOk });

/** What was last sent for one car, compared number by number */
class Sent {
  rules: V4OvertakingRules | null = null;
  burnsFuel: boolean | null = null;
  /** The race's load the sim has (NaN: none) */
  raceNeedKg = NaN;
  raceOwnOffset = false;
  realism = false;
  damage: V4DamageLevel | null = null;
  compound: TireCompound | null = null;
  coldGarageStart: boolean | null = null;
  readonly psi = [NaN, NaN, NaN, NaN];
  readonly camber = [NaN, NaN];
  readonly aero = [NaN, NaN];
  inRace: boolean | null = null;
  timeTrial: boolean | null = null;
  /** (never taken as V4's own: V4 keeps race control for the place, so one from the race before may be on it) */
  aidsLocked: boolean | null = null;
  detectionOk: boolean | null = null;
  autoOvertake: boolean | null = null;
  putBack = NaN;
  weatherAtMs = -Infinity;
  hasWeather = false;
  waterMm = NaN;
  wetness = NaN;
  ambientC = NaN;
  readonly wheel = [NaN, NaN, NaN, NaN];
  windX = NaN;
  windZ = NaN;
  lowGrip: boolean | null = null;
  trackTempC = NaN;
  skyAtMs = -Infinity;
  hasSky = false;
  solarWm2 = NaN;
  cloud = NaN;
  humidity = NaN;
  airC = NaN;
  surfacePreset: SurfaceGripPresetId | null = null;
  surfaceTimeScale = NaN;
  roadEven: boolean | null = null;
  rain = 0;
  fullGripHeld: boolean | null = null;
  /** The road restarts V4's road was last started over for (NaN: never, so the first surface starts it over) */
  roadRestarts = NaN;
}

const same = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b));
const moved = (a: number, b: number, step: number): boolean => !(Math.abs(a - b) < step) && !(Number.isNaN(a) && Number.isNaN(b));

/**
 * The inputs for one car that changed since they were last sent (`reset()` after a new world or a failed send: all
 * of them again). The caller sends them in order
 */
export class V4SessionSync {
  private sent = new Sent();
  /** The car is on the grid (spawned and acknowledged): a race's fuel load may go to it */
  private onGrid = false;

  constructor(
    private readonly carIdx = 0,
    /** Its weather is sent at most this often (ms) */
    private readonly weatherMinMs: number = WEATHER_MIN_MS
  ) {}

  /** Everything is sent again on the next `collect` */
  reset(): void {
    this.sent = new Sent();
    this.onGrid = false;
  }

  /** A spawn is on its way: no race fuel load until it is acknowledged */
  spawning(): void {
    this.onGrid = false;
  }

  /** The spawn is acknowledged: the car has the garage's load, so a race's load is sent again on the next `collect` */
  spawned(): void {
    this.onGrid = true;
    this.sent.raceNeedKg = NaN;
    this.sent.raceOwnOffset = false;
  }

  collect(s: V4SessionState, damage: V4DamageLevel, nowMs: number, out: V4SessionInput[]): void {
    const z = this.sent;
    const car = this.carIdx;
    if (!z.realism) {
      z.realism = true;
      out.push({ type: "setSimRealism", json: V4_REALISM_JSON });
    }
    if (z.rules !== s.rules) {
      z.rules = s.rules;
      out.push({ type: "setOvertakingRules", carIdx: car, rules: s.rules });
    }
    if (z.burnsFuel !== s.burnsFuel) {
      z.burnsFuel = s.burnsFuel;
      out.push({ type: "setFuelUse", carIdx: car, on: s.burnsFuel });
    }
    const need = Number.isFinite(s.raceFuelNeedKg) && s.raceFuelNeedKg >= 0 ? s.raceFuelNeedKg : NaN;
    if (this.onGrid && (!same(z.raceNeedKg, need) || (!Number.isNaN(need) && z.raceOwnOffset !== s.raceFuelOwnOffset))) {
      z.raceNeedKg = need;
      z.raceOwnOffset = s.raceFuelOwnOffset;
      out.push({ type: "setRaceFuel", carIdx: car, needKg: Number.isNaN(need) ? null : need, ownOffset: s.raceFuelOwnOffset });
    }
    if (z.damage !== damage) {
      z.damage = damage;
      out.push({ type: "setDamageLevel", carIdx: car, level: damage });
    }
    if (
      z.compound !== s.compound ||
      z.coldGarageStart !== s.coldGarageStart ||
      !same(z.psi[0], s.coldPsi[0]) ||
      !same(z.psi[1], s.coldPsi[1]) ||
      !same(z.psi[2], s.coldPsi[2]) ||
      !same(z.psi[3], s.coldPsi[3]) ||
      !same(z.camber[0], s.camberDeg[0]) ||
      !same(z.camber[1], s.camberDeg[1])
    ) {
      z.compound = s.compound;
      z.coldGarageStart = s.coldGarageStart;
      for (let i = 0; i < 4; i++) z.psi[i] = s.coldPsi[i];
      z.camber[0] = s.camberDeg[0];
      z.camber[1] = s.camberDeg[1];
      out.push({ type: "setTyres", carIdx: car, json: tyresJson(s) });
    }
    if (!same(z.aero[0], s.aeroPackageDeg[0]) || !same(z.aero[1], s.aeroPackageDeg[1])) {
      z.aero[0] = s.aeroPackageDeg[0];
      z.aero[1] = s.aeroPackageDeg[1];
      out.push({ type: "setAero", carIdx: car, json: aeroJson(s) });
    }
    if (z.inRace !== s.inRace || z.timeTrial !== s.timeTrial) {
      z.inRace = s.inRace;
      z.timeTrial = s.timeTrial;
      out.push({ type: "setRaceSession", carIdx: car, json: raceSessionJson(s) });
    }
    if (z.aidsLocked !== s.aidsLocked || z.detectionOk !== s.detectionOk || z.autoOvertake !== s.autoOvertake || z.putBack !== s.putBack) {
      z.aidsLocked = s.aidsLocked;
      z.detectionOk = s.detectionOk;
      z.autoOvertake = s.autoOvertake;
      z.putBack = s.putBack;
      out.push({ type: "setRaceControl", carIdx: car, json: raceControlJson(s) });
    }
    if (s.hasWeather && (!z.hasWeather || nowMs - z.weatherAtMs >= this.weatherMinMs) && this.weatherMoved(s)) {
      const json = weatherJson(s);
      if (json !== null) {
        z.weatherAtMs = nowMs;
        z.hasWeather = true;
        z.waterMm = s.waterMm;
        z.wetness = s.wetness;
        z.ambientC = s.ambientC;
        for (let i = 0; i < 4; i++) z.wheel[i] = s.wheelWaterMm[i];
        z.windX = s.windVxMs;
        z.windZ = s.windVzMs;
        z.lowGrip = s.lowGrip;
        z.trackTempC = s.trackTempC;
        out.push({ type: "setWeather", carIdx: car, json });
      }
    }
    if (s.hasSky && (!z.hasSky || nowMs - z.skyAtMs >= SKY_MIN_MS) && this.skyMoved(s)) {
      const unit = (x: number): number => (Number.isFinite(x) ? r4(Math.min(1, Math.max(0, x))) : 0);
      const solarWm2 = Number.isFinite(s.solarWm2) ? Math.max(0, Math.round(s.solarWm2 * 10) / 10) : 0;
      if (Number.isFinite(s.airC)) {
        z.skyAtMs = nowMs;
        z.hasSky = true;
        z.solarWm2 = s.solarWm2;
        z.cloud = s.cloud;
        z.humidity = s.humidity;
        z.airC = s.airC;
        out.push({ type: "setSky", solarWm2, cloud: unit(s.cloud), humidity: unit(s.humidity), airC: r4(s.airC) });
      }
    }
    if (s.surfacePreset !== null) {
      const rain = rainOnRoad(s);
      const rainMoved = moved(z.rain, rain, RAIN_STEP) || z.rain > 0 !== rain > 0;
      if (z.surfacePreset !== s.surfacePreset || !same(z.surfaceTimeScale, s.surfaceTimeScale) || z.roadEven !== s.roadEven || rainMoved) {
        z.surfacePreset = s.surfacePreset;
        z.surfaceTimeScale = s.surfaceTimeScale;
        z.roadEven = s.roadEven;
        z.rain = rain;
        out.push({ type: "setTrackSurface", json: trackSurfaceJson(s)! });
      }
      if (z.fullGripHeld !== s.fullGripHeld) {
        z.fullGripHeld = s.fullGripHeld;
        out.push({ type: "holdFullGrip", on: s.fullGripHeld });
      }
      if (!same(z.roadRestarts, s.roadRestarts)) {
        z.roadRestarts = s.roadRestarts;
        out.push({ type: "resetTrackEvolution" });
      }
    }
  }

  private skyMoved(s: V4SessionState): boolean {
    const z = this.sent;
    if (!z.hasSky) return true;
    return (
      moved(z.solarWm2, s.solarWm2, SKY_STEP.solarWm2) ||
      moved(z.cloud, s.cloud, SKY_STEP.cloud) ||
      moved(z.humidity, s.humidity, SKY_STEP.humidity) ||
      moved(z.airC, s.airC, SKY_STEP.airC)
    );
  }

  private weatherMoved(s: V4SessionState): boolean {
    const z = this.sent;
    if (!z.hasWeather || z.lowGrip !== s.lowGrip) return true;
    if (moved(z.waterMm, s.waterMm, WEATHER_STEP.waterMm) || moved(z.wetness, s.wetness, WEATHER_STEP.wetness)) return true;
    if (moved(z.ambientC, s.ambientC, WEATHER_STEP.ambientC) || moved(z.trackTempC, s.trackTempC, WEATHER_STEP.ambientC)) return true;
    if (moved(z.windX, s.windVxMs, WEATHER_STEP.windMs) || moved(z.windZ, s.windVzMs, WEATHER_STEP.windMs)) return true;
    for (let i = 0; i < 4; i++) if (moved(z.wheel[i], s.wheelWaterMm[i], WEATHER_STEP.waterMm)) return true;
    return false;
  }
}
