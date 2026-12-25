/**
 * The game's car classes as the importers use them: each class's base vehicle model (what a car of that class drives on
 * when nothing else picks one) and the game car whose engine sound it borrows when it brings none. Both come from the
 * game's own lists (vehicle-class.ts `VEHICLE_CLASS_OF`, the vehicle models that take a physics file), so a class the
 * game gains has a base here as soon as one of its vehicle models takes a physics file, with nothing to add (the
 * Hypercar class took the LC-LMDH that way). verify-mod-tools checks that every class has one.
 */
import { BUILT_IN_CAR_IDS } from "../../../src/lib/cars/car-registry";
import { isVehicleClassId, VEHICLE_CLASS_META, VEHICLE_CLASS_OF, type VehicleClassId } from "../../../src/lib/cars/vehicle-class";
import { VEHICLE_MODELS } from "../../../src/lib/cars/vehicle-models";
import { MOD_CAR_CLASSES, type ModCarClass } from "../../../src/lib/mods/mod-manifest";
import { VEHICLE_MODEL_IDS, type VehicleModelId } from "../../../src/types/f1";

/** The vehicle models a mod car's physics file can change: those the game's car simulation runs on a profile */
export const PHYSICS_BASES: readonly VehicleModelId[] = VEHICLE_MODEL_IDS.filter((id) => VEHICLE_MODELS[id].simProfile);

/**
 * The bases a class takes first, in this order: the game's reference car of each kind. The 496R comes before the
 * LC-LMDH, so the prototypes keep the 496R and the LC-LMDH is the base of whichever class it is in (the Hypercar
 * class). Any other base of the class comes after these, in the game's order
 */
const PREFERRED_BASES: readonly VehicleModelId[] = [
  "f12026-car",
  "amg-gt3",
  "mtr-496r",
  "lc-lmdh",
  "copa-montana",
  "legends-car",
  "bmw-m1-procar",
  "vw-scirocco-gtx",
  "cat04",
];

/** Vehicle models no class takes as its base by default: a preview with no class of its own (vehicle-class.ts) */
const NOT_A_DEFAULT: ReadonlySet<VehicleModelId> = new Set<VehicleModelId>(["ka100"]);

/** The base vehicle model a car of the class drives on when nothing else picks one; null for a class with none */
export function classBase(cls: ModCarClass): VehicleModelId | null {
  const order = [...new Set([...PREFERRED_BASES, ...PHYSICS_BASES])];
  return order.find((id) => VEHICLE_CLASS_OF[id] === cls && PHYSICS_BASES.includes(id) && !NOT_A_DEFAULT.has(id)) ?? null;
}

/**
 * The game car whose sound a car of the class borrows when it brings none of its own: the open-wheelers LC26's, the
 * classics the 934 RSR's turbo six, any other class its base's own car
 */
const CLASS_SOUND: Partial<Record<string, string>> = { f1: "lc26", classic: "porsche-934-rsr" };

export function classSoundCar(cls: ModCarClass): string {
  const own = CLASS_SOUND[cls];
  if (own && BUILT_IN_CAR_IDS.has(own)) return own;
  const base = classBase(cls);
  return base && BUILT_IN_CAR_IDS.has(base) ? base : "lc26";
}

/** A class named on the command line (`--class`), checked against the game's; throws in plain words */
export function classOption(value: string | undefined): ModCarClass | undefined {
  if (value === undefined) return undefined;
  if (!isVehicleClassId(value)) throw new Error(`--class ${value}: the game's classes are ${MOD_CAR_CLASSES.join(", ")}`);
  return value;
}

/** A class's name for the log ("gt3" → "GT", "proto" → "Prototypes") */
export const classLabel = (cls: VehicleClassId): string => VEHICLE_CLASS_META[cls].label;
