// Prints the game's wheel tables as JSON for tests/devices_ts.rs: KNOWN_DEVICES from src/lib/input/wheel-devices.ts
// and the force-feedback lists from src/lib/input/wheel-support.ts. Run from the repository root:
//   node crates/lc-input/tests/ts/dump-devices.mjs
// Node strips the TypeScript types itself; wheel-support.ts's one value import (the UI text table) is stubbed out on a
// temporary copy, since none of the lists read it.
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2] ?? ".");
const dir = mkdtempSync(join(tmpdir(), "lc-input-ts-"));
try {
  const devices = await import(pathToFileURL(join(root, "src/lib/input/wheel-devices.ts")).href);
  const supportSrc = readFileSync(join(root, "src/lib/input/wheel-support.ts"), "utf8").replace(
    /^import \{ text as t \} from "@\/lib\/text";$/m,
    "const t = (key) => key;"
  );
  const supportPath = join(dir, "wheel-support.ts");
  writeFileSync(supportPath, supportSrc);
  const support = await import(pathToFileURL(supportPath).href);
  process.stdout.write(
    JSON.stringify({
      knownDevices: devices.KNOWN_DEVICES,
      logitechClassic: support.LOGITECH_CLASSIC_WHEELS,
      logitechHidpp: support.LOGITECH_HIDPP_WHEELS,
      thrustmasterWheels: support.THRUSTMASTER_WHEELS,
      thrustmasterStartup: support.THRUSTMASTER_STARTUP_PRODUCT_IDS,
      thrustmasterBridgeOnly: support.THRUSTMASTER_BRIDGE_ONLY_PRODUCT_IDS,
      thrustmasterPid: support.THRUSTMASTER_PID_PRODUCT_IDS,
    })
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
