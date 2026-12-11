/**
 * Mesh + data guard for suites that specifically require RISE Motordrome's hosted track_data.json and sealed
 * `rwanda_official.glb` collider mesh. Suites that only need track data should import `./needs-rise-data`, and
 * general physics/AI suites should run against the in-repo procedural circuit (`./use-procedural-track`).
 *
 * Exits with `SKIP_EXIT_CODE` (77) when any required file is absent so `run-verify.mjs` never counts a skip as pass.
 */
import { existsSync } from "node:fs";
import { DEFAULT_TRACK_FILE } from "../../src/lib/track-data";
import { skipSuite } from "./hosted-files";

const RISE_FILES = [
  DEFAULT_TRACK_FILE,
  "public/tracks/rwanda_official/track_data.json",
  "public/tracks/rwanda_official/rwanda_official.glb",
];

const missing = RISE_FILES.filter((f) => !existsSync(f));
if (missing.length) {
  skipSuite(
    `this suite requires RISE Motordrome mesh/data hosted on librecorsa.org (${missing.join(", ")}): ` +
      "npm run fetch-dev-content (with LIBRECORSA_CONTENT_KEY for sealed GLBs) fetches it"
  );
}
