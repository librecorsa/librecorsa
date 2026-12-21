/**
 * The measured pedals of `scripts/physics/v4-brake-windows.json` and the table the game reads made from them
 * (src/lib/input/v4-brake-map-table.ts): shared by the generator (scripts/physics/v4-brake-map.ts) and the check that the
 * table is still of the physics it ships with (scripts/verify/verify-v4-brake-table.ts).
 */
import type { V4BrakeWindow } from "../../src/lib/input/v4-brake-map";

export const WINDOWS_FILE = "scripts/physics/v4-brake-windows.json";
export const TABLE_FILE = "src/lib/input/v4-brake-map-table.ts";

/** One speed, water depth and bias of a car, as crates/lc-ai/tests/v4_brake_window.rs measures it (its top says how) */
export interface BrakeRow {
  kmh: number;
  /** Water on the road (mm) */
  water: number;
  /** The bias moved from the car's default (a share, + forward) */
  bias: number;
  gear: number;
  /** The best deceleration (g), the pedal that gives it and the lowest that gives 97 % of it */
  g?: number;
  best?: number;
  from?: number;
  /** The pedal a wheel locks at and which (FL, FR, RL, RR); absent: a full pedal locks none */
  lock?: number;
  wheel?: number;
  /** The pedal it must fall to for a locked wheel to turn again, 0.1 s after it locked and at once; null: too slow to tell */
  free?: number | null;
  catch?: number | null;
}

export interface MeasuredCar {
  id: string;
  /** The car it was measured on: `lc_ai::ggv_tables_v4::measured_on` (its config, V4 calibration and V4's revision) */
  key: string;
  /** The front's share of the brake by default */
  bias: number;
  /** The front and rear tyres' brush fullness on V4 (brush_v4.rs) */
  fullness: [number, number];
  windows: BrakeRow[];
}

export interface MeasuredFleet {
  physicsRevision: number;
  cars: MeasuredCar[];
}

const mean = (v: number[]) => (v.length ? Math.exp(v.reduce((a, x) => a + Math.log(x), 0) / v.length) : null);
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r3n = (v: number | null) => (v === null ? null : r3(v));

/** The rows of a car on a dry road at its default bias: what its curve is made for */
export const dryRows = (car: MeasuredCar) => car.windows.filter((w) => w.water === 0 && w.bias === 0);

/**
 * The brake (pedal × the axle's share of it) each axle locks at, by speed: read at the default bias where that axle is
 * the one to lock there, else with the bias moved toward it
 */
function axleLocks(car: MeasuredCar, front: boolean): Map<number, number> {
  const out = new Map<number, number>();
  const dry = car.windows.filter((w) => w.water === 0 && w.lock !== undefined && w.wheel! < 2 === front);
  const nearest = (a: BrakeRow, b: BrakeRow) => Math.abs(a.bias) - Math.abs(b.bias) || (front ? b.bias - a.bias : a.bias - b.bias);
  for (const w of [...dry].sort(nearest)) {
    if (!out.has(w.kmh)) out.set(w.kmh, w.lock! * (front ? car.bias + w.bias : 1 - car.bias - w.bias));
  }
  return out;
}

/** What the game keeps of a car */
export function brakeWindowOf(car: MeasuredCar): V4BrakeWindow {
  const dry = dryRows(car);
  const locks = dry.filter((w) => w.lock !== undefined);
  const f = axleLocks(car, true);
  const r = axleLocks(car, false);
  const front = mean([...f.values()]);
  // The rear's as a ratio of the front's over the speeds both were read at, so a missing speed doesn't tilt it
  const both = [...f.keys()].filter((k) => r.has(k));
  const rear = front !== null && both.length ? front * mean(both.map((k) => r.get(k)! / f.get(k)!))! : mean([...r.values()]);
  return {
    free: r3(Math.min(...locks.map((w) => w.free ?? Infinity), 1)),
    from: r3(Math.min(...dry.map((w) => w.from!))),
    lock: locks.length ? r3(Math.max(...locks.map((w) => w.lock!))) : null,
    bias: car.bias,
    front: r3n(front),
    rear: r3n(rear),
    fullness: car.fullness,
  };
}

/** The table's file, whole */
export function tableSource(fleet: MeasuredFleet): string {
  const n = (v: number | null) => (v === null ? "null" : String(v));
  const line = (car: MeasuredCar) => {
    const w = brakeWindowOf(car);
    return (
      `  ${JSON.stringify(car.id)}: { free: ${w.free}, from: ${w.from}, lock: ${n(w.lock)}, bias: ${w.bias}, ` +
      `front: ${n(w.front)}, rear: ${n(w.rear)}, fullness: [${w.fullness.join(", ")}] },`
    );
  };
  return `/**
 * Where each car's wheels lock on V4: what the controller's brake curve (v4-brake-map.ts) is made from.
 *
 * Generated from ${WINDOWS_FILE} by scripts/physics/v4-brake-map.ts: never edit it by hand. Measure again
 * when V4's physics or a car changes (\`npx tsx scripts/physics/v4-brake-map.ts\`); verify-v4-brake-table fails until then.
 */
import type { V4BrakeWindow } from "./v4-brake-map";

/** The V4 physics revision (\`lc_sim::V4_PHYSICS_REVISION\`) these were measured on */
export const V4_BRAKE_TABLE_REVISION = ${fleet.physicsRevision};

export const V4_BRAKE_WINDOWS: Readonly<Record<string, V4BrakeWindow>> = {
${fleet.cars.map(line).join("\n")}
};
`;
}

/** The measurement's file: one row a line, so a new one reads as a diff */
export function windowsSource(fleet: MeasuredFleet): string {
  const car = (c: MeasuredCar) => {
    const { windows, ...head } = c;
    return `    ${JSON.stringify(head).slice(0, -1)}, "windows": [\n${windows.map((w) => `      ${JSON.stringify(w)}`).join(",\n")}\n    ]}`;
  };
  return `{\n  "physicsRevision": ${fleet.physicsRevision},\n  "cars": [\n${fleet.cars.map(car).join(",\n")}\n  ]\n}\n`;
}
