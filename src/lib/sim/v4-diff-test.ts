/**
 * The garage shows the coast ramp and preload V4 drives each car with (v4-diff.ts):
 *
 *  1. The table is the Rust one's.
 *  2. V4's sheet starts from it, the game's own physics' from the config, and every other car's preload is its config's.
 *
 * Run: npx tsx src/lib/sim/v4-diff-test.ts
 */
import { readFileSync } from "node:fs";
import { VEHICLE_MODELS } from "@/lib/cars/vehicle-models";
import { TYRE_SETUP_LIMITS } from "@/lib/sim/tyre-setup";
import type { TyreSetup, VehicleModelId } from "@/types/f1";
import { setupSheet } from "./setup-sheet";
import { V4_DIFF_COAST_PRELOAD } from "./v4-diff";

let failed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (!ok) failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const rust = readFileSync("crates/lc-ai/src/v4_calibration.rs", "utf8");
const table = /pub fn diff_coast_preload\([\s\S]*?\n}/.exec(rust)?.[0] ?? "";
const rows: Record<string, { coast: number; preload: number }> = {};
for (const [, ids, coast, preload] of table.matchAll(/((?:"[\w-]+"(?: \| )?)+) => Some\(\[([\d.]+), ([\d.]+)\]\)/g))
  for (const [, id] of ids!.matchAll(/"([\w-]+)"/g)) rows[id!] = { coast: Number(coast), preload: Number(preload) };
const sorted = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
check("1. the table is the Rust one's", Object.keys(rows).length > 0 && sorted(rows) === sorted(V4_DIFF_COAST_PRELOAD), JSON.stringify(rows));

const TYRES: TyreSetup = { coldPressurePsi: { fl: 25, fr: 25, rl: 25, rr: 25 }, camberDeg: { front: -2, rear: -1.5 } };
const wrong: string[] = [];
let shown = 0;
for (const id of Object.keys(VEHICLE_MODELS) as VehicleModelId[]) {
  const settings = VEHICLE_MODELS[id].simProfile!.config.differential.settings;
  for (const onV4 of [true, false]) {
    const params = setupSheet(id, TYRE_SETUP_LIMITS[id], TYRES, "semi_pro", onV4).flatMap((g) => g.params);
    const own = onV4 ? { ...settings, ...V4_DIFF_COAST_PRELOAD[id] } : settings;
    for (const [param, due] of [["diffPreloadNm", own.preload], ["diffCoastPct", Math.round(own.coast * 100)]] as const) {
      const p = params.find((q) => q.id === param);
      if (!p) continue;
      shown++;
      if (p.base !== due) wrong.push(`${id} ${onV4 ? "V4" : "the game's"} ${param} ${p.base} for ${due}`);
    }
  }
}
check(`2. each sheet starts from its physics' own figures (${shown} rows)`, shown > 20 && wrong.length === 0, wrong.join("; "));
process.exit(failed ? 1 : 0);
