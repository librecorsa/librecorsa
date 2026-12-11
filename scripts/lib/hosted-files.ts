/**
 * Hosted-only cars and circuits (src/lib/hosted-content.ts) live on librecorsa.org, not in the repository. A suite that
 * reads one of their files skips that part, with a note, when the file isn't there, so `npm run verify` passes in a
 * clone and in CI and still checks everything on a machine that has the hosted files in public/. Paths are relative to
 * the repository root, the working directory the suites run in.
 */
import { existsSync, readFileSync } from "node:fs";
import { REPO_CAR_IDS, REPO_TRACK_IDS } from "../../src/lib/hosted-content";

export { REPO_CAR_IDS, REPO_TRACK_IDS };

/** Whether this copy has a file under the repository root */
export const hasFile = (rel: string): boolean => existsSync(rel);

/**
 * The first file a circuit's check needs that this copy lacks, or null when it has them: the circuit's track file,
 * then the model that file names. Without the content key `npm run fetch-dev-content` writes a circuit's track file but
 * not its sealed model (docs/HOSTED-CONTENT.md), so a check that loads the model must ask for both.
 */
export function missingCircuitFile(id: string): string | null {
  const data = `public/tracks/${id}/track_data.json`;
  if (!existsSync(data)) return data;
  const url = (JSON.parse(readFileSync(data, "utf8")) as { metadata?: { mesh?: { url?: string } } }).metadata?.mesh?.url;
  return url && !existsSync(`public${url}`) ? `public${url}` : null;
}

/** Exit code used by verify suites to signal an explicit full skip (never confused with pass = 0) */
export const SKIP_EXIT_CODE = 77;

/** Structured marker printed by `noteSkip` so `run-verify.mjs` can account for partial skips */
export const PARTIAL_SKIP_MARKER = "[verify:partial-skip]";

/** Prints why a check was skipped (counted as a partial skip by `run-verify.mjs`) */
export function noteSkip(what: string, missing: string): void {
  console.log(`  SKIP  ${what}: hosted on librecorsa.org only, not in this copy (${missing}) ${PARTIAL_SKIP_MARKER}`);
}

/** Ends the suite with the explicit skip exit code (77) and a note */
export function skipSuite(reason: string): never {
  console.log(`SKIP: ${reason}`);
  process.exit(SKIP_EXIT_CODE);
}

/** Ends the suite with the explicit skip exit code (77), with a note, when any of these files is missing */
export function skipSuiteWithout(...files: string[]): void {
  const missing = files.filter((f) => !existsSync(f));
  if (!missing.length) return;
  skipSuite(`this suite needs hosted files this copy doesn't have (${missing.join(", ")})`);
}
