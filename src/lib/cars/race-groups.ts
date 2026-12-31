/**
 * The cars that race each other on one grid (discussion #727): an AI race set to "Same class", and a career season in a
 * series with several cars. A group is closer than a menu class (a GT4 is a GT car too): its cars are of one kind and
 * within a few per cent of each other on V4 (v4-lap-times.ts), and each drives at its own speed. The MX-5 GT4 and the
 * MX-5 Cup race apart: 10 to 16 % lie between them.
 *
 * No React, DOM or three.js.
 */
import { carListed } from "@/lib/hosted-content";
import type { CarId } from "./car-registry";
import { CAR_META_BY_ID, type BuiltInCarId } from "./car-names";

export const RACE_GROUPS: readonly (readonly BuiltInCarId[])[] = [
  // GT3
  ["amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3", "lc-gt3"],
  // GTE
  ["porsche-911-rsr", "ferrari-488-gte", "aston-vantage-gte"],
  // GT1
  ["zonda-c12r", "nissan-gtr-gt1"],
  // Hypercar
  ["lc-lmdh", "vanwall-680", "audi-r8-hit"],
  // Can-Am
  ["chaparral-2d", "chaparral-2d-67"],
  // Stock cars
  ["copa-montana", "euronascar"],
];

/** The most car models a phone races at once: each is its own model and textures in memory */
export const PHONE_RACE_MODELS = 2;

/** This copy of the game lists the car (a preview or a car on hold races nobody) */
const inThisBuild = (id: BuiltInCarId): boolean => carListed(id) && !CAR_META_BY_ID[id].preview;

/** The cars that can share a grid with `car`, itself first; only `car` where it has no classmate here (a mod car never) */
export function raceClassOf(car: CarId, has: (id: BuiltInCarId) => boolean = inThisBuild): CarId[] {
  const group = RACE_GROUPS.find((g) => (g as readonly string[]).includes(car));
  return [car, ...(group ?? []).filter((id) => id !== car && has(id))];
}

/** An AI race in `car` can have other cars of its class in it */
export const hasClassmates = (car: CarId): boolean => raceClassOf(car).length > 1;

/**
 * The cars of `n` AI drivers in a race of `models` (the player's first): as many of each as fit, the player's own among
 * them, the first drivers in the others. `turn` moves the others round, so that a field too small for them all (or a
 * phone's, `most` models) is not always short of the same one
 */
export function dealRaceCars(models: readonly CarId[], n: number, turn = 0, most = Infinity): CarId[] {
  const [mine, ...others] = models;
  if (!others.length || most < 2) return new Array<CarId>(n).fill(mine);
  const from = ((turn % others.length) + others.length) % others.length;
  const raced = [mine, ...others.slice(from), ...others.slice(0, from)].slice(0, most);
  return Array.from({ length: n }, (_, i) => raced[(i + 1) % raced.length]);
}

/**
 * A field dealt elsewhere (a career season, the same on every device) with at most `most` models, the player's among
 * them: the cars of the models left out go to those kept, in turn
 */
export function limitRaceCars(cars: readonly CarId[], mine: CarId, most: number): CarId[] {
  const models = [...new Set<CarId>([mine, ...cars])];
  if (models.length <= most) return [...cars];
  const kept = models.slice(0, Math.max(1, most));
  let next = 0;
  return cars.map((car) => (kept.includes(car) ? car : kept[++next % kept.length]));
}
