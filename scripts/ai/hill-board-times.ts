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

const at = process.argv.indexOf("--base");
const BASE = (at >= 0 ? process.argv[at + 1] : "https://librecorsa.org").replace(/\/$/, "");
const FILE = "src/lib/hillclimb/hill-board-times.json";

interface Lap {
  lapTimeMs: number;
  conditions?: { surface?: string; realism?: string };
}

const out = JSON.parse(readFileSync(FILE, "utf8")) as Record<string, Record<string, number>>;
const cars = [...new Set(HILL_BATCH_IDS.flatMap((b) => HILL_BATCHES[b].map((c) => CAR_META_BY_ID[c].physics)))];

for (const track of Object.keys(out)) {
  const times: Record<string, number> = {};
  for (const car of cars) {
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
    if (best) times[car] = Math.round(best.lapTimeMs);
  }
  out[track] = times;
  console.log(`${track}: ${Object.keys(times).length} of ${cars.length} cars`);
}
writeFileSync(FILE, `${JSON.stringify(out, null, 2)}\n`);
