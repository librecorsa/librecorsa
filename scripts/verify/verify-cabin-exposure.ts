/**
 * A closed car's cabin views are exposed brighter than the views outside it, and nothing else is (camera-modes.ts
 * cabinExposureFor): the cockpit, shoulder and over-the-wheel views of a car with a roof; never an open cockpit, the
 * chase, T-cam, nose or broadcast views.
 *
 *   node scripts/verify/run-verify.mjs cabin-exposure
 */
import { CAMERA_MODES, cabinExposureFor, CLOSED_CABIN_EXPOSURE } from "../../src/lib/render/camera-modes";
import { carHasClosedCockpit } from "../../src/lib/render/rain-fx";
import type { CameraMode } from "../../src/types/f1";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

const CABIN: readonly CameraMode[] = ["cockpit", "cockpit_shoulder", "dash"];
check("the lift brightens, within the range closed cars' own cockpit exposures span", CLOSED_CABIN_EXPOSURE > 1 && CLOSED_CABIN_EXPOSURE <= 2.3, `${CLOSED_CABIN_EXPOSURE}`);
for (const mode of Object.keys(CAMERA_MODES) as CameraMode[]) {
  const inCabin = CABIN.includes(mode);
  check(`${mode}: ${inCabin ? "a closed car's cabin is lifted" : "outside the cabin, no lift"}`, cabinExposureFor(mode, true) === (inCabin ? CLOSED_CABIN_EXPOSURE : 1), `${cabinExposureFor(mode, true)}`);
  check(`${mode}: an open cockpit is never lifted`, cabinExposureFor(mode, false) === 1);
}
check("a GT3 has a closed cockpit", carHasClosedCockpit("amg-gt3"));
check("the LC26 single-seater has an open one", !carHasClosedCockpit("lc26"));

if (failures.length > 0) {
  console.log(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nAll cabin exposure checks passed.");
