// The sim's two WASM builds: scripts/build-wasm.sh writes them into public/wasm/, which isn't in git, and `next build`
// copies them into out/. V4 is the only physics, so a game packed without them looks fine until someone presses Drive.
// The app builds check what they are about to pack with this (launcher/build.mjs, apple/build-web.mjs).
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Each build's glue and module, as src/lib/sim/transport/wasm-loader.ts asks for them */
const SIM_WASM_FILES = [
  "wasm/st/lc-sim-st.js",
  "wasm/st/lc-sim-st_bg.wasm",
  "wasm/mt/lc-sim-mt.js",
  "wasm/mt/lc-sim-mt_bg.wasm",
];

/** Stops the build unless `dir` (an export, or what an app carries of one) holds both builds */
export function requireSimWasm(dir, name) {
  const missing = SIM_WASM_FILES.filter((f) => !existsSync(join(dir, f)));
  if (!missing.length) return;
  console.error(
    `${name} has no V4 physics, so no car could be driven. Missing: ${missing.join(", ")}.\n` +
      "Run `bash scripts/build-wasm.sh`, then build the export again (public/wasm/ isn't in git).",
  );
  process.exit(1);
}
