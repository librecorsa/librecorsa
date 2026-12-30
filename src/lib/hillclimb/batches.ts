/**
 * The batches of a hill climb weekend: the cars that compete for one trophy. A batch is cut by pace, not by age or by a
 * series' rules, since the raw time wins it: its cars are within 3 to 7 s of each other up Goodwood, where the cars of
 * one era lie up to 33 s apart (a CAT04 takes twice an LC25's time).
 *
 * No React, DOM or three.js.
 */
import type { CarId } from "@/lib/cars/car-registry";
import { BUILT_IN_CAR_META, CAR_META_BY_ID, type BuiltInCarId } from "@/lib/cars/car-names";
import { carListed } from "@/lib/hosted-content";
import type { VehicleModelId } from "@/types/f1";

/** Slowest first: the order they take to the hill in on Sunday */
export const HILL_BATCH_IDS = ["road", "classic", "touring", "gt", "prototype", "formula"] as const;
export type HillBatchId = (typeof HILL_BATCH_IDS)[number];

export const isHillBatch = (v: unknown): v is HillBatchId => HILL_BATCH_IDS.includes(v as HillBatchId);

/** Each batch's cars, quickest first (standing-start times up Goodwood) */
export const HILL_BATCHES: Readonly<Record<HillBatchId, readonly BuiltInCarId[]>> = {
  formula: ["lc25", "lc26", "f1-2007", "mclaren-mp4-13", "fr35-2014"],
  prototype: ["audi-r8-hit", "lc-lmdh", "vanwall-680", "mtr-496r", "oreca-07", "zonda-c12r"],
  gt: [
    "lc-gt3",
    "amg-gt3",
    "bmw-m4-gt3",
    "ferrari-488-gte",
    "aston-vantage-gte",
    "porsche-911-rsr",
    "nissan-gtr-gt1",
    "bmw-m6-gt3",
    "nissan-r33-jgtc",
  ],
  touring: ["ligier-jsp4", "nissan-r32-jtcc", "bmw-m1-procar", "mx5-gt4"],
  classic: [
    "chaparral-2d-67",
    "copa-montana",
    "euronascar",
    "chaparral-2d",
    "legends-car",
    "porsche-934-rsr",
    "lamborghini-diablo-se30-jota",
    "mx5-cup",
  ],
  road: ["vw-scirocco-gtx", "cat04", "liana"],
};

/** Physics models no built-in car drives on: the rigid-body F1 (ported F1 cars and F1 mods) */
const PHYSICS_ONLY: Partial<Record<VehicleModelId, HillBatchId>> = { "f12026-car": "formula" };

const BATCH_BY_PHYSICS: ReadonlyMap<string, HillBatchId> = new Map<string, HillBatchId>([
  ...HILL_BATCH_IDS.flatMap((b) => HILL_BATCHES[b].map((id) => [CAR_META_BY_ID[id].physics as string, b] as const)),
  ...Object.entries(PHYSICS_ONLY),
]);

/** The batch a car on this physics model runs in (a mod car's is its base car's); null: no batch takes it */
export const batchOfPhysics = (physics: VehicleModelId): HillBatchId | null => BATCH_BY_PHYSICS.get(physics) ?? null;

/** The batch a built-in car runs in; null for one that isn't released yet */
export function batchOfBuiltIn(id: BuiltInCarId): HillBatchId | null {
  return HILL_BATCH_IDS.find((b) => HILL_BATCHES[b].includes(id)) ?? null;
}

/** This copy of the game lists the car */
const inThisBuild = (id: BuiltInCarId): boolean => carListed(id) && !CAR_META_BY_ID[id].preview;

/** The cars a batch's rivals drive in this copy of the game */
export const batchCars = (batch: HillBatchId, has: (id: BuiltInCarId) => boolean = inThisBuild): BuiltInCarId[] => HILL_BATCHES[batch].filter(has);

/**
 * The four cars of a full festival entry, one per slot. A batch belongs to one slot only, so two of the player's cars
 * never run for the same trophy
 */
export const HILL_SLOT_IDS = ["road", "historic", "gt", "prototype"] as const;
export type HillSlotId = (typeof HILL_SLOT_IDS)[number];

export const HILL_SLOT_BATCHES: Readonly<Record<HillSlotId, readonly HillBatchId[]>> = {
  road: ["road", "touring"],
  historic: ["classic"],
  gt: ["gt"],
  prototype: ["prototype", "formula"],
};

export const slotOfBatch = (batch: HillBatchId): HillSlotId => HILL_SLOT_IDS.find((s) => HILL_SLOT_BATCHES[s].includes(batch))!;

/** The one-click grid: a car of each slot this copy of the game has, the first pick first */
const CURATED: Readonly<Record<HillSlotId, readonly BuiltInCarId[]>> = {
  road: ["bmw-m1-procar", "nissan-r32-jtcc", "vw-scirocco-gtx", "mx5-gt4", "ligier-jsp4", "liana", "cat04"],
  historic: ["porsche-934-rsr", "chaparral-2d", "chaparral-2d-67", "legends-car", "euronascar", "copa-montana", "lamborghini-diablo-se30-jota", "mx5-cup"],
  gt: ["lc-gt3", "ferrari-488-gte", "nissan-r33-jgtc", "porsche-911-rsr", "amg-gt3", "aston-vantage-gte", "nissan-gtr-gt1", "bmw-m6-gt3", "bmw-m4-gt3"],
  prototype: ["mclaren-mp4-13", "f1-2007", "lc26", "lc25", "zonda-c12r", "oreca-07", "lc-lmdh", "audi-r8-hit", "vanwall-680", "mtr-496r", "fr35-2014"],
};

export interface HillPick {
  slot: HillSlotId;
  car: CarId;
  batch: HillBatchId;
}

/**
 * The curated grid, with the player's own car in its slot when it has one (`own`): a grid nobody has to change before
 * they start. A slot no car of this copy fits is left out
 */
export function curatedGrid(own?: { car: CarId; batch: HillBatchId | null }, has: (id: BuiltInCarId) => boolean = inThisBuild): HillPick[] {
  const out: HillPick[] = [];
  for (const slot of HILL_SLOT_IDS) {
    if (own?.batch && slotOfBatch(own.batch) === slot) {
      out.push({ slot, car: own.car, batch: own.batch });
      continue;
    }
    const car = CURATED[slot].find(has);
    if (car) out.push({ slot, car, batch: batchOfBuiltIn(car)! });
  }
  return out;
}

/** Built-in cars that compete nowhere: a check that a new car was given a batch (previews are allowed to be here) */
export const unbatchedCars = (): BuiltInCarId[] => BUILT_IN_CAR_META.filter((c) => !c.preview && !batchOfBuiltIn(c.id)).map((c) => c.id);
