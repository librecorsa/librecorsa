/**
 * The quickest clean dry lap per car on the online boards of the hill climbs, for the weekend's rivals
 * (src/lib/hillclimb/hill-context.ts). Times only: no driver's name and no lap id is kept.
 *
 *   npx tsx scripts/ai/hill-board-times.ts [--base https://librecorsa.org]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { boardPhysicsVersion, CIRCUIT_REVISION_STEP, PHYSICS_VERSION } from "../../src/lib/sim/lap-types";
import { HILL_BATCH_IDS, HILL_BATCHES } from "../../src/lib/hillclimb/batches";
import { CAR_META_BY_ID } from "../../src/lib/cars/car-names";
import type { VehicleModelId } from "../../src/types/f1";

const at = process.argv.indexOf("--base");
const BASE = (at >= 0 ? process.argv[at + 1] : "https://librecorsa.org").replace(/\/$/, "");
const FILE = "src/lib/hillclimb/hill-board-times.json";

interface Lap {
  lapTimeMs: number;
  conditions?: { surface?: string; realism?: string };
}

const out = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, Record<string, number>>;
const cars = [...new Set(HILL_BATCH_IDS.flatMap((b) => HILL_BATCHES[b].map((c) => CAR_META_BY_ID[c].physics)))];

async function bestOf(track: string, car: VehicleModelId): Promise<number | null> {
  const board = async (physics: number) => {
    const r = await fetch(`${BASE}/api/laps?${new URLSearchParams({ track, vehicle: car, physics: String(physics), limit: "50" })}`, {
      headers: { "User-Agent": "librecorsa-ai-tools" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) throw new Error(`${track} ${car}: ${r.status}`);
    return (await r.json()) as { laps?: Lap[]; physics?: number[] };
  };
  const own = boardPhysicsVersion(PHYSICS_VERSION, car);
  const first = await board(own);
  // A circuit whose boards were started again: its newest one
  const revision = Math.max(-1, ...(first.physics ?? []).filter((p) => p % CIRCUIT_REVISION_STEP === own));
  const laps = (revision > own ? await board(revision) : first).laps ?? [];
  const best = laps.find((l) => l.conditions?.surface === "dry" && (l.conditions.realism ?? "full") === "full");
  return best ? Math.round(best.lapTimeMs) : null;
}

/** Boards asked for at once */
const PARALLEL = 4;

async function main() {
  for (const track of Object.keys(out)) {
    const found = new Map<VehicleModelId, number>();
    const queue = [...cars];
    await Promise.all(
      Array.from({ length: PARALLEL }, async () => {
        for (let car = queue.shift(); car; car = queue.shift()) {
          const ms = await bestOf(track, car);
          if (ms !== null) found.set(car, ms);
        }
      }),
    );
    // In the batches' order, whichever answered first
    out[track] = Object.fromEntries(cars.flatMap((car) => (found.has(car) ? [[car, found.get(car)!]] : [])));
    console.log(`${track}: ${found.size} of ${cars.length} cars`);
  }
  writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
}

void main();
