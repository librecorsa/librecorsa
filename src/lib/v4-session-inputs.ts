/**
 * What V4 is told of the session, built from what the session tells the game's own car (the TS car under V4 is told
 * every one of these, and keeps them, so they are read off it: `F12026CarSim.v4SessionState`) and sent to the sim as
 * session-inputs.ts messages, only when they change.
 *
 * - The circuit (`loadCircuit`), once per circuit: the lap's length, the DRS zones and 2026 straights, the distance to
 *   the next braking zone per sample, and the circuit's 2026 energy rules, as the TS car is built with them.
 * - The air at 27 °C (`setAirDensity`): the circuit's altitude, once per circuit.
 * - The session's realism (every car's): tyre wear, temperature grip and wet severity, as the TS car runs on them.
 * - Per car (grid place 0, the player's): the overtaking aids, fuel use, a race's fuel load, weather, tyres, aero
 *   package, race session and damage level. The weather moves every frame: it is sent when it has moved past a step (`WEATHER_STEP`), at most
 *   every `WEATHER_MIN_MS`.
 *
 * The tyres go as one choice (`set_tyres_json` replaces the whole choice, and fits a new set of a compound it names):
 * they are sent only when the compound, cold start, pressures or camber change, so a pressure change in the garage
 * fits a new set of the same compound in V4 (the TS car keeps its set).
 *
 * A race's fuel load goes only to a car on the grid, after its spawn (`spawning()` / `spawned()`): a spawn fills the
 * garage's load, so the race's is sent again after each.
 *
 * `collect` allocates nothing when nothing has changed: the state is compared number by number.
 *
 * No DOM, no three.js.
 */
import type { TireCompound } from "@/types/f1";
import type { SimRealismFlags } from "./sim/sim-realism";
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
  /** The realism the car runs on (the session's; a time trial's burns no fuel) */
  realism: SimRealismFlags;
  compound: TireCompound;
  /** The realism's cold start for the next start (`coldGarageStart`) */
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
}

export function newV4SessionState(): V4SessionState {
  return {
    rules: "none",
    burnsFuel: false,
    raceFuelNeedKg: NaN,
    raceFuelOwnOffset: false,
    realism: { tyreWearScale: NaN, thermalGripScale: NaN, fuelUse: false, coldGarageStart: false, wetSeverity: NaN },
    compound: "soft",
    coldGarageStart: false,
    coldPsi: [NaN, NaN, NaN, NaN],
    camberDeg: [NaN, NaN],
    aeroPackageDeg: [0, 0],
    inRace: false,
    timeTrial: false,
    hasWeather: false,
    waterMm: 0,
    wetness: 0,
    ambientC: 27,
    wheelWaterMm: [NaN, NaN, NaN, NaN],
    windVxMs: 0,
    windVzMs: 0,
    lowGrip: false,
    trackTempC: NaN,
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
}

const finiteOrNull = (x: number): number | null => (Number.isFinite(x) ? x : null);
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/** The `load_circuit_json` text: only the fields the sim reads, the braking table's Infinity as null */
export function circuitJson(c: V4CircuitRules): string {
  const brake = c.brakeAheadM ? Array.from(c.brakeAheadM, (d) => (Number.isFinite(d) ? Math.max(0, Math.round(d * 10) / 10) : null)) : [];
  return JSON.stringify({
    lapLengthM: c.lapLengthM,
    drsZones: c.drsZones.map((z) => ({ id: z.id, detection: z.detection, start: z.start, end: z.end })),
    straightZones: c.straightZones.map((w) => ({ start: w.start, end: w.end })),
    brakeAheadM: brake,
    ersCircuit: c.ersCircuit ?? null,
  });
}

/** The weather moves this much before it is sent again */
export const WEATHER_STEP = { waterMm: 0.02, wetness: 0.01, ambientC: 0.1, windMs: 0.1 } as const;
/** ...and is sent at most this often (ms) */
export const WEATHER_MIN_MS = 250;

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

/** The `set_sim_realism_json` flags object of a state; null while a scale is not a number (none sent) */
export function realismJson(s: V4SessionState): string | null {
  const r = s.realism;
  if (!Number.isFinite(r.tyreWearScale + r.thermalGripScale + r.wetSeverity)) return null;
  return JSON.stringify({
    tyreWearScale: r4(Math.max(0, r.tyreWearScale)),
    thermalGripScale: r4(Math.min(1, Math.max(0, r.thermalGripScale))),
    fuelUse: r.fuelUse,
    coldGarageStart: r.coldGarageStart,
    wetSeverity: r4(Math.min(1, Math.max(0, r.wetSeverity))),
  });
}

export const aeroJson = (s: V4SessionState): string => JSON.stringify({ packageDeg: [finiteOrNull(s.aeroPackageDeg[0]) ?? 0, finiteOrNull(s.aeroPackageDeg[1]) ?? 0] });
export const raceSessionJson = (s: V4SessionState): string => JSON.stringify({ inRace: s.inRace, timeTrial: s.timeTrial });

/** What was last sent for one car, compared number by number */
class Sent {
  rules: V4OvertakingRules | null = null;
  burnsFuel: boolean | null = null;
  /** The race's load the sim has (NaN: none) */
  raceNeedKg = NaN;
  raceOwnOffset = false;
  wearScale = NaN;
  thermalScale = NaN;
  wetSeverity = NaN;
  realismFuel: boolean | null = null;
  realismCold: boolean | null = null;
  damage: V4DamageLevel | null = null;
  compound: TireCompound | null = null;
  coldGarageStart: boolean | null = null;
  readonly psi = [NaN, NaN, NaN, NaN];
  readonly camber = [NaN, NaN];
  readonly aero = [NaN, NaN];
  inRace: boolean | null = null;
  timeTrial: boolean | null = null;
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

  constructor(private readonly carIdx = 0) {}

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
    const r = s.realism;
    if (
      !same(z.wearScale, r.tyreWearScale) ||
      !same(z.thermalScale, r.thermalGripScale) ||
      !same(z.wetSeverity, r.wetSeverity) ||
      z.realismFuel !== r.fuelUse ||
      z.realismCold !== r.coldGarageStart
    ) {
      const json = realismJson(s);
      if (json !== null) {
        z.wearScale = r.tyreWearScale;
        z.thermalScale = r.thermalGripScale;
        z.wetSeverity = r.wetSeverity;
        z.realismFuel = r.fuelUse;
        z.realismCold = r.coldGarageStart;
        out.push({ type: "setSimRealism", json });
      }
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
    if (s.hasWeather && (!z.hasWeather || nowMs - z.weatherAtMs >= WEATHER_MIN_MS) && this.weatherMoved(s)) {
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
