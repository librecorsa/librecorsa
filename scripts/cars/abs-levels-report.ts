/**
 * What each ABS level does on every car: four stops on a flat pad at ABS 0, 1, 3, 6, 9 and 12, dry on the car's dry
 * tyre and in heavy rain (2 mm of water) on its wettest tyre. The levels are the driver's, on the one scale every car
 * shares (src/lib/sim/abs-levels.ts): each a share of the tyre's live peak brake slip.
 *
 *   npx tsx scripts/cars/abs-levels-report.ts                         (every car)
 *   npx tsx scripts/cars/abs-levels-report.ts amg-gt3 bmw-m6-gt3      (some cars)
 *   ABS_REPORT_JSON=out.json npx tsx scripts/cars/abs-levels-report.ts    (also writes the numbers as JSON)
 *   ABS_REPORT_LEVELS=0,1,2,3,4 npx tsx scripts/cars/abs-levels-report.ts (other levels)
 *   ABS_REPORT_BUMP=0.5 npx tsx scripts/cars/abs-levels-report.ts         (ripples at half the height)
 *
 * - high     a straight stop from the class's top braking speed (F1 250, GT3, Hypercar and prototype 220, classic 200, road 150,
 *            kart 90 km/h) to 5 km/h, brake pedal fully down, steering straight
 * - low      the same from 100 km/h (road 80, kart 50)
 * - trail    through the class's fast corner at 60 % of the car's grip, then the pedal fully down for 1.2 s with the
 *            steering held: braking into a corner
 * - bumpy    the high-speed stop over a rippled braking zone (12 mm over 3.2 m and 6 mm over 1.1 m)
 * In the rain the corner is taken at 75 % of its dry speed.
 *
 * Per drive: `dist` the stopping distance (m; for the trail drive the speed lost, km/h), `abs` the share of the time
 * any wheel's ABS valve holds or dumps pressure, `lock` the share of wheel-time a wheel turns at under half the road's
 * speed (slip under −0.5), `F/R` the front and the rear axle's mean braking slip over the tyre's live peak brake slip
 * (1 = the peak; above 15 km/h) and, for the trail drive, `β` the most body slip (deg). TC is off throughout and the
 * brake bias is the car's own.
 */
import { writeFileSync } from "node:fs";
import { createFlatTestTrack } from "../lib/flat-track";
import { VEHICLE_CLASS_OF } from "../../src/lib/cars/vehicle-class";
import type { TireCompound, VehicleModelId } from "../../src/types/f1";
import type { BuiltTrackData } from "../../src/lib/track-data";
import type { CarElectronicsProfile, F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { wetnessFromWater } from "../../src/lib/sim/wet-tyres";
import { cornersOf, steerForGrip, TC_CARS } from "./tc-levels-report";
import { ABS_LEVEL_PEAK_SHARE } from "../../src/lib/sim/abs-levels";

const DT = 1 / 120;
const flat = createFlatTestTrack(30_000, 3000);

/** The flat pad with ripples along it: a braking zone the cars have worn */
function rippled(track: BuiltTrackData, scale = 1): BuiltTrackData {
  const [a, b] = [0.012 * scale, 0.006 * scale];
  const h = (s: number) => a * Math.sin((2 * Math.PI * s) / 3.2) + b * Math.sin((2 * Math.PI * s) / 1.1 + 1);
  const dh = (s: number) => ((a * 2 * Math.PI) / 3.2) * Math.cos((2 * Math.PI * s) / 3.2) + ((b * 2 * Math.PI) / 1.1) * Math.cos((2 * Math.PI * s) / 1.1 + 1);
  const bump = <T extends { s: number; position: { y: number }; slopeSin: number }>(sample: T): T => {
    sample.position.y = h(sample.s);
    const g = dh(sample.s);
    sample.slopeSin = g / Math.sqrt(1 + g * g);
    return sample;
  };
  return {
    ...track,
    getSampleAtDistance: (s: number) => bump(track.getSampleAtDistance(s)),
    projectWorldToTrack: (x: number, z: number, hint?: number) => {
      const p = track.projectWorldToTrack(x, z, hint);
      return { ...p, sample: bump(p.sample) };
    },
  };
}
const bumpy = rippled(createFlatTestTrack(30_000, 3000), Number(process.env.ABS_REPORT_BUMP ?? 1));

/** Top braking speed and the low one (km/h) per class */
const STOPS: Record<string, [number, number]> = { f1: [250, 100], gt3: [220, 100], hypercar: [220, 100], proto: [220, 100], classic: [200, 100], road: [150, 80] };
export const stopsOf = (id: VehicleModelId): [number, number] => (id === "ka100" ? [90, 50] : STOPS[VEHICLE_CLASS_OF[id]]);

/** The sim's state the report reads */
interface Inside {
  absWheelCut: readonly number[];
  vehicle: { wheels: { slipRatio: number; peakBrakeSlipRatio: number; nominalPeakBrakeSlip: number }[]; speedMs: number };
  profile: { electronics?: CarElectronicsProfile; enduranceAbsMaps?: boolean };
}
const inside = (sim: F12026CarSim) => sim as unknown as Inside;

const HEAVY_RAIN_MM = 2;
const rain = { waterMm: HEAVY_RAIN_MM, wetness: wetnessFromWater(HEAVY_RAIN_MM), ambientC: 15, rain: 0.85 };

function wettest(sim: F12026CarSim): TireCompound | null {
  const have = sim.tyreCompounds;
  return (["wet", "intermediate"] as const).find((c) => have.includes(c)) ?? null;
}

/** The car on a pad at `vMs`, the given ABS level, TC off */
function start(id: VehicleModelId, track: BuiltTrackData, wet: boolean, vMs: number, level: number): F12026CarSim {
  const sim = TC_CARS[id](track);
  sim.assistPreset = level > 0 ? "semi_pro" : "pro";
  sim.setLiveTuner({ tcLevel: 0, absLevel: level });
  if (wet) {
    const c = wettest(sim);
    if (c) sim.tireCompound = c;
  }
  sim.teleportToDistance(1500, vMs, 0);
  if (wet) sim.setWeatherSample(rain);
  return sim;
}

const step = (sim: F12026CarSim, wet: boolean, inp: { throttle: number; brake: number; analogSteer?: number }) => {
  if (wet) sim.setWeatherSample(rain);
  sim.step(DT, { throttle: inp.throttle, brake: inp.brake, analogSteer: inp.analogSteer ?? 0, steerRim: true });
};

const bodySlip = (sim: F12026CarSim) => Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs))));

/** Throttle that holds a speed (PI on the speed error) */
function speedHold(vTarget: number) {
  let integ = 0.3;
  return (sim: F12026CarSim) => {
    const e = vTarget - sim.vxMs;
    integ = Math.min(1, Math.max(0, integ + 0.4 * e * DT));
    return Math.min(1, Math.max(0, integ + 0.6 * e));
  };
}

export interface Stop {
  /** Stopping distance (m), or for the trail drive the speed lost (km/h) */
  dist: number;
  abs: number;
  lock: number;
  front: number;
  rear: number;
  beta: number;
}

/** Brakes with the pedal fully down until 5 km/h (or for `seconds`), logging the ABS */
function brake(sim: F12026CarSim, wet: boolean, steer: number, seconds?: number): Stop {
  const c = inside(sim);
  const W = c.vehicle.wheels;
  const v0 = sim.telemetry.speedKmh;
  let dist = 0;
  let abs = 0;
  let lock = 0;
  let front = 0;
  let rear = 0;
  let beta = 0;
  let n = 0;
  let nSlip = 0;
  for (let t = 0; seconds !== undefined ? t < seconds : sim.telemetry.speedKmh > 5 && t < 30; t += DT) {
    step(sim, wet, { throttle: 0, brake: 1, analogSteer: steer });
    dist += Math.max(0, sim.vxMs) * DT;
    abs += c.absWheelCut.some((x) => x < 0.98) ? 1 : 0;
    for (const w of W) lock += w.slipRatio < -0.5 ? 0.25 : 0;
    if (sim.telemetry.speedKmh > 15) {
      const share = (i: number) => Math.max(0, -W[i].slipRatio) / Math.max(0.01, W[i].peakBrakeSlipRatio);
      front += 0.5 * (share(0) + share(1));
      rear += 0.5 * (share(2) + share(3));
      nSlip++;
    }
    beta = Math.max(beta, bodySlip(sim));
    n++;
  }
  return {
    dist: seconds !== undefined ? v0 - sim.telemetry.speedKmh : dist,
    abs: abs / Math.max(1, n),
    lock: lock / Math.max(1, n),
    front: front / Math.max(1, nSlip),
    rear: rear / Math.max(1, nSlip),
    beta: (beta * 180) / Math.PI,
  };
}

/** A straight stop from `kmh` on `track` */
export function straightStop(id: VehicleModelId, track: BuiltTrackData, wet: boolean, level: number, kmh: number): Stop {
  const vMs = kmh / 3.6;
  const sim = start(id, track, wet, vMs, level);
  const hold = speedHold(vMs);
  for (let t = 0; t < 0.5; t += DT) step(sim, wet, { throttle: hold(sim), brake: 0 });
  return brake(sim, wet, 0);
}

/** Into the corner at `vMs` on the steer that holds 60 % of the grip, then the pedal down with the steering held */
export function trailBrake(id: VehicleModelId, wet: boolean, level: number, vMs: number, steer: number): Stop {
  const sim = start(id, flat, wet, vMs, level);
  const hold = speedHold(vMs);
  for (let t = 0; t < 3; t += DT) step(sim, wet, { throttle: hold(sim), brake: 0, analogSteer: steer * Math.min(1, t) });
  return brake(sim, wet, steer, 1.2);
}

export interface CarAbsReport {
  id: VehicleModelId;
  /** Each level's front slip target as a share of the tyre's peak brake slip, levels 1 to 12 */
  shares: readonly number[];
  maps: boolean;
  /** The front tyre's nominal peak brake slip on the dry tyre */
  peakSlip: number;
  rows: { wet: boolean; level: number; high: Stop; low: Stop; trail: Stop; bumpy: Stop }[];
}

export function reportCarAbs(id: VehicleModelId, levels: readonly number[]): CarAbsReport {
  const probe = TC_CARS[id](flat);
  const c = inside(probe);
  const peakSlip = c.vehicle.wheels[0].nominalPeakBrakeSlip;
  const [highKmh, lowKmh] = stopsOf(id);
  const rows: CarAbsReport["rows"] = [];
  for (const wet of [false, true]) {
    const [, fastKmh] = cornersOf(id, wet);
    const steer = steerForGrip(id, wet, fastKmh / 3.6);
    for (const level of levels) {
      rows.push({
        wet,
        level,
        high: straightStop(id, flat, wet, level, highKmh),
        low: straightStop(id, flat, wet, level, lowKmh),
        trail: trailBrake(id, wet, level, fastKmh / 3.6, steer),
        bumpy: straightStop(id, bumpy, wet, level, highKmh),
      });
    }
  }
  return { id, shares: [...ABS_LEVEL_PEAK_SHARE], maps: c.profile.enduranceAbsMaps === true, peakSlip, rows };
}

const f = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");
const cell = (s: Stop, trail = false) =>
  `${f(s.dist, trail ? 0 : 1).padStart(5)} ${f(s.abs * 100, 0).padStart(3)}% ${f(s.lock * 100, 0).padStart(3)}% ${f(s.front)}/${f(s.rear)}${trail ? ` ${f(s.beta, 0).padStart(2)}°` : ""}`;

export function printAbsReport(r: CarAbsReport) {
  const [highKmh, lowKmh] = stopsOf(r.id);
  const [, fastKmh] = cornersOf(r.id);
  console.log(`\n== ${r.id}: front tyre peak brake slip ${f(r.peakSlip * 100, 1)} %; stops from ${highKmh} and ${lowKmh} km/h, trail braking at ${fastKmh} km/h${r.maps ? "; endurance ABS maps" : ""}`);
  console.log(`   each cell: distance m (trail: speed lost km/h), ABS working, wheels locked, front/rear slip ÷ peak (trail: + body slip)`);
  console.log(`   ${"".padEnd(4)} ABS target (×peak) | ${"high".padEnd(26)} | ${"low".padEnd(26)} | ${"trail".padEnd(30)} | bumpy`);
  for (const row of r.rows) {
    const share = row.level > 0 ? r.shares[row.level - 1] : 0;
    const tgt = row.level === 0 ? "off".padEnd(14) : `${f(share * r.peakSlip * 100, 1).padStart(4)} % (${f(share, 2)})`;
    console.log(`   ${(row.wet ? "wet" : "dry").padEnd(4)} ${String(row.level).padStart(2)}  ${tgt} | ${cell(row.high)} | ${cell(row.low)} | ${cell(row.trail, true)} | ${cell(row.bumpy)}`);
  }
}

function main() {
  const ids = (process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TC_CARS)) as VehicleModelId[];
  const levels = (process.env.ABS_REPORT_LEVELS ?? "0,1,3,6,9,12").split(",").map(Number);
  const out: CarAbsReport[] = [];
  for (const id of ids) {
    if (!TC_CARS[id]) throw new Error(`no such car: ${id}`);
    const r = reportCarAbs(id, levels);
    printAbsReport(r);
    out.push(r);
  }
  if (process.env.ABS_REPORT_JSON) writeFileSync(process.env.ABS_REPORT_JSON, JSON.stringify(out, null, 1));
}

if (process.argv[1]?.endsWith("abs-levels-report.ts")) main();
