/**
 * The player's drawn wheels follow the physics' hubs (corner-rig.ts `physicsHubHeight`), over the Las Vegas kerb the
 * trailer filmed: the LC26 on its autopilot one 2 ms tick at a time, its shipped wheels and suspension arms seated by
 * the real `updateCorners` (scripts/lib/wheel-hub-seating.ts).
 *
 *   npx tsx scripts/verify/verify-wheel-hub-seating.ts
 *
 * - The old seating (a road probe under the drawn corner) jumps the wheel tens of millimetres in a tick where the probe
 *   slides off the kerb's face; the hub seating moves it within 1 mm of what the physics' hub moves in every tick.
 * - The drawn hub keeps a steady height over the physics' (the drawn tyre's radius over the physics tyre's).
 * - A loaded tyre never floats over the road under its tread, either way.
 * - The arms' outer ends stay on the wheel, the wishbones' too where their hinge is tilted and the hub rises straight.
 * - The worker path (states captured, cloned, applied and carried forward to 60 fps frames) draws the hub where the
 *   physics has it at the frame's time, carried by the hub's own rate.
 */
import { LC26_GLB, KERB_TRACK, buildLc26Rig, driveKerb, gapStats, hubStepStats, workerPath } from "../lib/wheel-hub-seating";
import { missingCircuitFile, skipSuiteWithout } from "../lib/hosted-files";

skipSuiteWithout(LC26_GLB, `public/tracks/${KERB_TRACK}/track_data.json`);
const missing = missingCircuitFile(KERB_TRACK);
if (missing) skipSuiteWithout(missing);

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
const mm = (xs: number[]) => xs.map((x) => x.toFixed(2)).join(" / ");
const CORNERS = "FR / FL / RR / RL";

console.log(`=== Wheels over the Las Vegas kerb (${CORNERS}) ===`);
const probeRig = buildLc26Rig();
const probe = driveKerb(probeRig, false);
const probeSteps = hubStepStats(probe);
const rig = buildLc26Rig();
const run = driveKerb(rig, true);
const steps = hubStepStats(run);
const frames = hubStepStats(run, 8);

const physRange = Math.max(...run.ticks.map((t) => t.corners[0].physHubMm)) - Math.min(...run.ticks.map((t) => t.corners[0].physHubMm));
const airborne = run.ticks.filter((t) => !t.corners[0].onRoad).length;
check(
  "The run crosses the kerb: the front-right hub travels and the tyre leaves the road",
  run.ticks.length > 300 && physRange > 15 && airborne > 0,
  `${run.ticks.length} ticks, front-right hub over ${physRange.toFixed(1)} mm, ${airborne} ticks off the road`
);
check(
  "Seated on a road probe (as before), a wheel jumps over 20 mm in one tick there",
  Math.max(...probeSteps.maxStepDiffMm) > 20,
  `drawn − physics step at most ${mm(probeSteps.maxStepDiffMm)} mm`
);
check(
  "On the physics' hubs, each wheel moves within 1 mm of its physics hub in every 2 ms tick",
  Math.max(...steps.maxStepDiffMm) <= 1,
  `${mm(steps.maxStepDiffMm)} mm (drawn steps up to ${mm(steps.maxDrawnStepMm)}, physics ${mm(steps.maxPhysStepMm)}; per 60 fps frame ${mm(frames.maxStepDiffMm)})`
);
const spread = steps.offsetMm.map(([lo, hi]) => hi - lo);
check(
  "The drawn hub keeps a steady height over the physics' (the drawn tyre's larger radius), within 3 mm",
  Math.max(...spread) <= 3,
  steps.offsetMm.map(([lo, hi]) => `${lo.toFixed(1)}..${hi.toFixed(1)}`).join(" / ") + " mm"
);
const gaps = gapStats(run);
check(
  "A loaded tyre never floats over the road under its tread",
  Math.max(...gaps.maxFloatMm) <= 1,
  `highest clearance ${mm(gaps.maxFloatMm)} mm`
);
const probeGaps = gapStats(probe);
check(
  "Seated on the road instead (a replay, an opponent), a loaded tyre does not float either",
  Math.max(...probeGaps.maxFloatMm) <= 1,
  `highest clearance ${mm(probeGaps.maxFloatMm)} mm`
);
const armMiss = Math.max(...run.ticks.map((t) => t.armMissMm));
check(
  "The suspension arms' outer ends stay on the wheel (the wishbones swing, shear along their hinge and stretch), within 1 mm",
  probeRig.armTips.length === 18 && armMiss <= 1,
  `${rig.armTips.length} arms, worst ${armMiss.toFixed(2)} mm`
);

console.log(`\n=== The worker path at 60 fps (${CORNERS}) ===`);
for (const [latencyS, devMm] of [
  [0.002, 1],
  [0.008, 2],
] as const) {
  const w = workerPath(rig, run, latencyS);
  const held = workerPath(rig, run, latencyS, false);
  check(
    `States up to ${(latencyS * 1000).toFixed(0)} ms old, carried forward: the drawn hub stays within ${devMm} mm of the physics' at the frame's time`,
    w.frames > 40 && Math.max(...w.maxDevMm) <= devMm && Math.max(...w.maxFrameJitterMm) <= devMm,
    `off its mean by ${mm(w.maxDevMm)} mm, frame to frame ${mm(w.maxFrameJitterMm)} mm over ${w.frames} frames (hub held in the car frame instead: ${mm(held.maxDevMm)} mm)`
  );
}

console.log(`\nWheel hub seating: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
