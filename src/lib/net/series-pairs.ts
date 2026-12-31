/**
 * The pairs Race A, B and C are on, named as the calendar names them ("monaco lc26"): the scheduled races' list
 * (race-rotation.ts RACE_PAIRS_ALL) and the ones the real race weekends of 2027 asked for (SERIES_PAIRS).
 *
 * No three.js, no DOM: the Worker imports this file.
 */
import trackIndex from "../../../public/tracks/index.json";
import { CARS_ON_HOLD } from "../cars/cars-on-hold";
import { CIRCUITS_ON_HOLD } from "../circuits-on-hold";
import { RACE_PAIRS_ALL, type RacePair } from "./race-rotation";

/**
 * Pairs only these races have. Their laps are V4's own: the weekly calendar's measured lap (v4-lap-times.ts) where it
 * has one, else 1.5 % under the best lap of an AI race there. Interlagos and Mount Panorama wait for their circuits
 * (`canRace`).
 */
export const SERIES_PAIRS: readonly RacePair[] = [
  { trackId: "jeddah", vehicle: "lc26", lapS: 100.1, ownDriver: true },
  { trackId: "spielberg", vehicle: "lc26", lapS: 69.6, ownDriver: true },
  { trackId: "istanbul_park", vehicle: "lc26", lapS: 92.5, ownDriver: true },
  { trackId: "las_vegas", vehicle: "lc26", lapS: 107.1, ownDriver: true },
  { trackId: "madring", vehicle: "lc26", lapS: 97, ownDriver: true },
  { trackId: "yas_marina_gp", vehicle: "lc26", lapS: 91.3, ownDriver: true },
  { trackId: "madring", vehicle: "amg-gt3", lapS: 122.1, ownDriver: true },
  { trackId: "yas_marina_gp", vehicle: "amg-gt3", lapS: 115.6, ownDriver: true },
  { trackId: "interlagos", vehicle: "lc26", lapS: 76.2, ownDriver: true },
  { trackId: "interlagos", vehicle: "lc-lmdh", lapS: 85.3, ownDriver: true },
  { trackId: "mugello", vehicle: "amg-gt3", lapS: 110.2, ownDriver: true },
  { trackId: "mugello", vehicle: "lc25", lapS: 78.9, ownDriver: true },
  { trackId: "mugello", vehicle: "legends-car", lapS: 145.3, ownDriver: true },
  { trackId: "bathurst", vehicle: "copa-montana", lapS: 140, ownDriver: true },
  { trackId: "daytona", vehicle: "amg-gt3", lapS: 105.4, ownDriver: true },
  { trackId: "watkins_glen", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 110.3, ownDriver: true },
  { trackId: "road_america", vehicle: "amg-gt3", car: "bmw-m4-gt3", lapS: 127.9, ownDriver: true },
  { trackId: "vir", vehicle: "porsche-911-rsr", lapS: 106.7, ownDriver: true },
  { trackId: "okayama", vehicle: "mx5-cup", lapS: 114.1, ownDriver: true },
  { trackId: "daytona", vehicle: "mx5-cup", lapS: 136.1, ownDriver: true },
  { trackId: "road_america", vehicle: "mx5-cup", lapS: 155.5, ownDriver: true },
  { trackId: "le_mans_82", vehicle: "lc-lmdh", lapS: 198.1, ownDriver: true },
  { trackId: "rwanda_official_short", vehicle: "lc-gt3", lapS: 111.0, ownDriver: true },
];

const PAIRS: ReadonlyMap<string, RacePair> = new Map([...RACE_PAIRS_ALL, ...SERIES_PAIRS].map((p) => [`${p.trackId} ${p.car ?? p.vehicle}`, p]));

/** The pair a calendar entry names ("circuit car", the car's own id where its vehicle has more than one) */
export function pairNamed(name: string): RacePair {
  const pair = PAIRS.get(name);
  if (!pair) throw new Error(`No race pair ${name}`);
  return pair;
}

const CIRCUITS: ReadonlySet<string> = new Set(trackIndex.map((t) => t.id));

/** Its circuit is in the game, and neither it nor the car is on hold */
export const canRace = (p: RacePair): boolean => CIRCUITS.has(p.trackId) && !CIRCUITS_ON_HOLD.has(p.trackId) && !CARS_ON_HOLD.has(p.vehicle);

/** The pairs Race B goes round when no real race weekend asks for its own */
export const SPRINT_PAIRS: readonly string[] = [
  "hokkaido nissan-r33-jgtc",
  "korea_national copa-montana",
  "barbagallo ligier-jsp4",
  "valencia mtr-496r",
  "monaco zonda-c12r",
  "jeddah f1-2007",
  "las_vegas lc25",
  "oschersleben aston-vantage-gte",
  "watkins_glen_short euronascar",
  "hokkaido_west mx5-cup",
  "rwanda_official_short lc26",
  "las_vegas f1-2007",
  "oschersleben amg-gt3",
  "sachsenring bmw-m6-gt3",
  "daytona oreca-07",
  "jeddah mtr-496r",
  "lusail lc-lmdh",
  "okayama nissan-r33-jgtc",
  "watkins_glen_short copa-montana",
  "rwanda_official_short lc-gt3",
  "vir_grand_west bmw-m6-gt3",
  "barbagallo nissan-gtr-gt1",
  "chang mx5-gt4",
  "sebring audi-r8-hit",
  "rwanda_official vanwall-680",
  "willow_springs lc26",
  "jeddah lc25",
  "watkins_glen porsche-911-rsr",
  "vir_north mx5-cup",
  "sebring vanwall-680",
  "las_vegas zonda-c12r",
  "willow_springs aston-vantage-gte",
  "korea_short ligier-jsp4",
  "istanbul_park lc-lmdh",
  "grobnik ferrari-488-gte",
  "watkins_glen_short mx5-gt4",
  "willow_springs nissan-gtr-gt1",
  "road_america audi-r8-hit",
  "sebring porsche-911-rsr",
  "rwanda_official_short bmw-m4-gt3",
  "norisring lc-gt3",
  "okayama ferrari-488-gte",
  "qiddiya lc26",
  "spielberg amg-gt3",
  "norisring amg-gt3",
  "sachsenring amg-gt3",
  "monaco lc26",
  "lusail lc26",
  "madring lc26",
  "yas_marina_gp lc26",
  "mugello ferrari-488-gte",
  "madring amg-gt3",
  "yas_marina_gp amg-gt3",
  "mugello lc25",
];

/** The pairs Race C goes round when no real race weekend asks for its own */
export const LONG_PAIRS: readonly string[] = [
  "rwanda_official lc26",
  "istanbul_park lc-lmdh",
  "chang bmw-m4-gt3",
  "daytona lc-lmdh",
  "valencia lc25",
  "lusail lc-lmdh",
  "okayama nissan-r33-jgtc",
  "valencia mtr-496r",
  "vir_grand_west bmw-m6-gt3",
  "sebring porsche-911-rsr",
  "watkins_glen oreca-07",
  "vir amg-gt3",
  "road_america porsche-911-rsr",
  "watkins_glen porsche-911-rsr",
  "istanbul_park ferrari-488-gte",
  "oschersleben aston-vantage-gte",
  "qiddiya lc26",
  "daytona amg-gt3",
  "okayama bmw-m4-gt3",
];
