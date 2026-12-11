/**
 * Data-only guard for suites that read RISE Motordrome's track_data.json without loading the sealed GLB mesh.
 * Exits with `SKIP_EXIT_CODE` (77) when either layout's track_data.json is absent so `run-verify.mjs` accounts for
 * the skip explicitly instead of counting it as passed.
 */
import { existsSync } from "node:fs";
import { DEFAULT_TRACK_FILE } from "../../src/lib/track-data";
import { skipSuite } from "./hosted-files";

const RISE_DATA_FILES = [DEFAULT_TRACK_FILE, "public/tracks/rwanda_official/track_data.json"];

const missing = RISE_DATA_FILES.filter((f) => !existsSync(f));
if (missing.length) {
  skipSuite(
    `this suite requires RISE Motordrome track data hosted on librecorsa.org (${missing.join(", ")}): ` +
      "npm run fetch-dev-content fetches it"
  );
}
