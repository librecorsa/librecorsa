/**
 * What every mod circuit is built with unless the modder's settings say otherwise: what the game's own circuits have
 * needed since the importers were written (docs/PORTING-TRACKS.md, "Common issues and fixes").
 *
 * - The road's physics in rows 1 m apart (`colliderRowsPerSample` 5 on the builders' 5 m samples), their heights curved
 *   through the samples: built from the 5 m rows, every drivable surface was a run of flat 5 m pieces, and the fold at
 *   each row is the bump a car feels through every corner. The game's circuits had theirs cut to 1 m rows (Okayama
 *   0.19 → 0.10 g rms of vertical bumps on the racing line at 150 km/h, Watkins Glen 0.18 → 0.08). A closed circuit's
 *   only: a point-to-point course keeps its rows.
 * - An oval's banking as steep as it is (`maxCrossfall` 0.7, about 35°, where the road was held to 15°), its flat apron
 *   below the banking (`roadResidualM` 1.5) and its outside wall judged against the banking's plane (`bankedWalls`):
 *   Daytona's 31° banking needed all three.
 *
 * A key in the modder's settings wins over the default (`"colliderRowsPerSample": 1` builds the old 5 m rows).
 *
 * Once built, the AI's drive plans are checked on it with a flying lap per car (`checkAiLines`), as the game's own
 * circuits' are, so a car drives its plan where the lap on it was clean: without a check, every car on a mod circuit
 * drove its own careful way round.
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { VEHICLE_DISPLAY_NAME } from "../../../src/lib/cars/vehicle-class";
import type { VehicleModelId } from "../../../src/types/f1";
import { runTsx } from "./toolchain";

/** The defaults every mod circuit is built with */
export const CIRCUIT_DEFAULTS: Readonly<Record<string, unknown>> = { colliderRowsPerSample: 5 };

/** And an oval's (its type `oval`: AC's tags, Speed Dreams' speedways) */
export const OVAL_DEFAULTS: Readonly<Record<string, unknown>> = { maxCrossfall: 0.7, roadResidualM: 1.5, bankedWalls: true };

/** The settings a circuit builder is given: the defaults, with the source's and the modder's own over them */
export function withCircuitDefaults(own: Readonly<Record<string, unknown>> | undefined, opts: { oval?: boolean } = {}): Record<string, unknown> {
  const oval = opts.oval || own?.type === "oval";
  const merged = { ...CIRCUIT_DEFAULTS, ...(oval ? OVAL_DEFAULTS : {}), ...(own ?? {}) };
  if (merged.lineMarginM !== undefined && merged.lineMarginM !== null) {
    if (typeof merged.lineMarginM !== "number" || !Number.isFinite(merged.lineMarginM) || merged.lineMarginM < 0) {
      throw new Error(`lineMarginM must be a finite non-negative number, got ${JSON.stringify(merged.lineMarginM)}`);
    }
  }
  return merged;
}

/** `withCircuitDefaults`, written to `file` for a builder's --settings; returns the file */
export function writeCircuitSettings(file: string, own: Readonly<Record<string, unknown>> | undefined, opts: { oval?: boolean } = {}): string {
  writeFileSync(file, `${JSON.stringify(withCircuitDefaults(own, opts), null, 2)}\n`);
  return file;
}

/** The cars the AI's plans are checked with on a built circuit: the F1 line's two and the GT3 line's (check-lines.ts) */
export const AI_CHECK_CARS: readonly VehicleModelId[] = ["lc26", "f12026-car", "amg-gt3"];

/** One car's check: a flying AI lap on its plan, on the full physics (scripts/ai/check-lines.ts) */
export interface AiLineCheck {
  car: VehicleModelId;
  line: string;
  ok: boolean;
  physicsLapS: number;
  planLapS: number;
  wallHits: number;
  offTrackFrames: number;
  maxErrM: number;
}

/**
 * The AI's plans checked on a circuit built in public/tracks/<builtId>/, and the checks written into its track data
 * (`metadata.aiPlans`), as the game's own circuits get them: a car drives its plan here where its flying lap on it
 * was clean (finished, no barrier hit, at most 12 frames off the road, never 3 m off the line), and its own, careful
 * driver elsewhere. Null when the check couldn't run, with the reason logged: the circuit is packaged all the same,
 * every car on its own driver
 */
export function checkAiLines(builtId: string, work: string = tmpdir(), layout?: string): AiLineCheck[] | null {
  console.log(`==> Checking the AI's laps${layout ? ` (${layout})` : ""}`);
  const json = join(work, `${builtId}.ai-check.json`);
  try {
    runTsx("scripts/ai/check-lines.ts", ["--track", builtId, "--cars", AI_CHECK_CARS.join(","), "--write", "--json", json]);
    const out = JSON.parse(readFileSync(json, "utf8")) as { checks: Record<string, Omit<AiLineCheck, "car">> };
    return AI_CHECK_CARS.filter((car) => out.checks[car]).map((car) => ({ car, ...out.checks[car] }));
  } catch (err) {
    console.log(`warning: The AI's laps of the circuit couldn't be checked (${(err as Error).message.split("\n")[0]}), so every car drives its own careful way round it.`);
    return null;
  } finally {
    rmSync(json, { force: true });
  }
}

export function lapTime(s: number): string {
  if (!Number.isFinite(s) || s <= 0) return "no lap";
  const tenths = Math.round(s * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

/** What the AI's check found, in plain words for the import's log */
export function aiCheckWords(checks: readonly AiLineCheck[]): string[] {
  const name = (c: AiLineCheck) => VEHICLE_DISPLAY_NAME[c.car] ?? c.car;
  const clean = checks.filter((c) => c.ok);
  const lines: string[] = [];
  if (clean.length) lines.push(`      The AI laps it cleanly on its plan: ${clean.map((c) => `${name(c)} ${lapTime(c.physicsLapS)}`).join(", ")}.`);
  for (const c of checks.filter((x) => !x.ok)) {
    const what = !(c.physicsLapS > 0)
      ? "didn't finish its lap"
      : [c.wallHits ? `hit a barrier ${c.wallHits === 1 ? "once" : `${c.wallHits} times`}` : "", c.offTrackFrames > 12 ? "ran off the road" : "", c.maxErrM >= 3 ? `strayed ${c.maxErrM.toFixed(1)} m off its line` : ""]
          .filter(Boolean)
          .join(", ") || "didn't lap cleanly";
    lines.push(`      The ${name(c)} AI ${what} on its plan here, so it drives its own careful way round instead.`);
  }
  return lines;
}

/** What the defaults did, a line for the import's log */
export function circuitDefaultsNote(settings: Readonly<Record<string, unknown>>): string {
  const rows = Math.max(1, Math.round(Number(settings.colliderRowsPerSample ?? 1)));
  const spacing = Number(settings.sampleSpacingM ?? 5);
  const parts = [`the road's physics in rows ${Number((spacing / rows).toFixed(1))} m apart`];
  if (settings.maxCrossfall !== undefined) parts.push(`banking up to ${Math.round((Math.atan(Number(settings.maxCrossfall)) * 180) / Math.PI)}°`);
  if (settings.bankedWalls) parts.push("walls judged against the banking");
  return `      built with ${parts.join(", ")}`;
}
