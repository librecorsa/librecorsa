/**
 * The headlights' beams as Ultra's air shows them (car-headlights.ts `lampBeam`, webgpu/atmosphere.ts): one beam per
 * lamp from the lens itself, never the merged road light's stand-in half a metre above the lamps (seen from in front of
 * the car, that one drew a shaft from the roof into the sky); a dipped lamp's beam flagged flat for its cut-off, aimed
 * level or down; and the low beam's fall-off keeping the road just ahead of the car from flooding white.
 *
 *   node scripts/verify/run-verify.mjs headlight-lamp-beams
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { CarHeadlights, HEADLIGHT_SPOT_HEIGHT_LIFT_M, headlightProfileFor, type HeadlightBeam } from "../../src/lib/render/car-headlights";
import { lowBeam } from "../../src/lib/render/headlight-profile";
import type { InterpolatedPeerState } from "../../src/lib/sim/multiplayer-sync";
import { SimVisualFxManager } from "../../src/lib/sim/visual-fx";
import type { CarId } from "../../src/lib/cars/car-registry";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};

const newBeam = (): HeadlightBeam => ({ pos: new THREE.Vector3(), dir: new THREE.Vector3(), intensity: 0, range: 1 });
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

const CARS: CarId[] = ["lc-lmdh", "amg-gt3", "porsche-934-rsr"];

for (const carId of CARS) {
  const p = headlightProfileFor(carId);
  const hl = new CarHeadlights(carId, { spotCount: 2 });
  hl.group.updateMatrixWorld(true);
  const left = newBeam();
  const right = newBeam();
  const merged = newBeam();

  check(`${carId}: dark lamps give no beam in the air`, !hl.lampBeam(left, 1) && !hl.lampBeam(right, -1));

  hl.setEnabled(true, false);
  hl.group.updateMatrixWorld(true);
  const lit = hl.lampBeam(left, 1) && hl.lampBeam(right, -1) && hl.beam(merged);
  check(`${carId}: low beam lights both lamps' beams`, lit);
  check(
    `${carId}: each lamp's beam starts at its lens (x ±half width, the lamps' height and z)`,
    close(left.pos.x, p.halfWidthM) && close(right.pos.x, -p.halfWidthM) && close(left.pos.y, p.heightM) && close(right.pos.y, p.heightM) && close(left.pos.z, p.frontZM),
    `left (${left.pos.x.toFixed(3)}, ${left.pos.y.toFixed(3)}, ${left.pos.z.toFixed(3)}) lamps at y=${p.heightM.toFixed(3)}`
  );
  check(
    `${carId}: ...not at the merged road light's origin ${HEADLIGHT_SPOT_HEIGHT_LIFT_M} m above them`,
    close(merged.pos.y - left.pos.y, HEADLIGHT_SPOT_HEIGHT_LIFT_M) && merged.pos.y > left.pos.y + 0.4,
    `merged y=${merged.pos.y.toFixed(3)}`
  );
  check(
    `${carId}: the pair's beams together are as strong as the merged one, as far`,
    close(left.intensity + right.intensity, merged.intensity, 1e-6 * merged.intensity) && close(left.range, merged.range)
  );
  check(`${carId}: a dipped lamp's beam is flagged flat (its cut-off in the air)`, left.lowBeam === true && right.lowBeam === true);
  check(`${carId}: ...and aimed level or down, never up into the sky`, left.dir.y <= 1e-6 && right.dir.y <= 1e-6 && close(left.dir.length(), 1), `dir.y=${left.dir.y.toFixed(4)}`);

  // A car moved and turned: the beams start from its lenses where it is now
  hl.group.position.set(100, 2, -50);
  hl.group.rotation.set(0, Math.PI / 2, 0);
  hl.group.updateMatrixWorld(true);
  hl.lampBeam(left, 1);
  const lens = new THREE.Vector3(p.halfWidthM, p.heightM, p.frontZM).applyMatrix4(hl.group.matrixWorld);
  check(`${carId}: a moved car's beams start at its lenses there`, left.pos.distanceTo(lens) < 1e-6, `off by ${left.pos.distanceTo(lens).toExponential(1)} m`);

  // The high beam (a flash): not flat, stronger and longer
  hl.setFlash(true);
  hl.setEnabled(true, false);
  hl.group.updateMatrixWorld(true);
  const lowIntensity = right.intensity;
  hl.lampBeam(right, -1);
  check(`${carId}: on high beam the lamps' beams are round cones, stronger`, right.lowBeam === false && right.intensity > lowIntensity);
  hl.dispose();
}

// The low beam's fall-off: the road just ahead of the lamps gets well under the lit band's light further on, from the
// twin spots as WebGL lights it (the cone, the low beam's shape, the spot's own decay and N·L; as verify-rain-night's
// road). The fall-off's old power of 1.6 gave the road 3-5 m ahead 0.84-0.97 of the band's light, 2.6 gives 0.28-0.40
const roadLight = (carId: CarId, distM: number) => {
  const hl = new CarHeadlights(carId, { spotCount: 2 });
  hl.setEnabled(true, false);
  const spots = hl.group.children.filter((c): c is THREE.SpotLight => c instanceof THREE.SpotLight);
  let irr = 0;
  const roadPt = new THREE.Vector3(0, 0, headlightProfileFor(carId).frontZM + distM);
  for (const s of spots) {
    const toRoad = roadPt.clone().sub(s.position);
    const d = toRoad.length();
    const dirToRoad = toRoad.clone().divideScalar(d);
    const aimDir = s.target.position.clone().sub(s.position).normalize();
    const coneCos = Math.cos(s.angle);
    const penCos = Math.cos(s.angle * (1 - s.penumbra));
    const t = THREE.MathUtils.clamp((dirToRoad.dot(aimDir) - coneCos) / Math.max(1e-6, penCos - coneCos), 0, 1);
    const right = aimDir.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
    const up = right.clone().cross(aimDir);
    const z = Math.max(dirToRoad.dot(aimDir), 1e-3);
    const shaped = lowBeam((dirToRoad.dot(right) / z) * 57.29578, (dirToRoad.dot(up) / z) * 57.29578);
    const win = Math.pow(Math.max(0, 1 - (d / s.distance) ** 4), 2);
    irr += s.intensity * (win / Math.max(Math.pow(d, s.decay), 0.01)) * t * t * (3 - 2 * t) * shaped * Math.max(0, s.position.y / d);
  }
  hl.dispose();
  return irr;
};
for (const carId of CARS) {
  const near = Math.max(roadLight(carId, 3), roadLight(carId, 5));
  let band = 0;
  for (let d = 10; d <= 40; d += 2) band = Math.max(band, roadLight(carId, d));
  check(
    `${carId}: the road 3-5 m ahead under 0.6 of the lit band 10-40 m on (no white patch)`,
    near <= 0.6 * band,
    `near/band=${(near / band).toFixed(2)}`
  );
}

// The other cars (visual-fx.ts collectLampBeams): two lamp beams a car with its lights on, from its lenses, after the
// slots already filled (the player's)
{
  const fx = new SimVisualFxManager();
  fx.setGraphicsQuality("high");
  const wheel = (x: number, z: number) => ({ worldPos: new THREE.Vector3(x, 0.33, z), zRoad: 0, fzN: 4000, spinVel: 0, combinedSlipNorm: 0, slideSpeedMs: 0, lockShare: 0, surfaceType: "asphalt" });
  const wheels = [wheel(-0.8, 1.5), wheel(0.8, 1.5), wheel(-0.8, -1.5), wheel(0.8, -1.5)];
  const peers: InterpolatedPeerState[] = [0, 1].map((i) => ({
    peerId: `ai-${i}`,
    driverCode: ["KIG", "MUS"][i],
    teamColorHex: "#ff0000",
    vehicle: "amg-gt3",
    position: new THREE.Vector3(3 * i, 0, 30 + 20 * i),
    quaternion: new THREE.Quaternion(),
    linearVelocity: new THREE.Vector3(),
    steerAngle: 0,
    wheelRPMs: [600, 600, 600, 600],
    throttle: 1,
    brake: 0,
    trackS: 30 + 20 * i,
    speedKmh: 120,
    isAiPeer: true,
  }));
  fx.update(1 / 60, new THREE.Quaternion(), 30, wheels as never, peers, true);
  fx.setHeadlights(true);
  fx.group.updateMatrixWorld(true);
  const lamps: HeadlightBeam[] = [newBeam(), newBeam()];
  const merged: HeadlightBeam[] = [];
  const end = fx.collectLampBeams(lamps, 2);
  const mergedCount = fx.collectBeams(merged);
  const gt3 = headlightProfileFor("amg-gt3");
  let atLenses = end === 6 && mergedCount === 2;
  for (let car = 0; car < 2 && atLenses; car++) {
    const [l, r] = [lamps[2 + 2 * car], lamps[3 + 2 * car]];
    const m = merged[car];
    atLenses =
      close(m.pos.y - l.pos.y, HEADLIGHT_SPOT_HEIGHT_LIFT_M, 1e-4) &&
      close(m.pos.y - r.pos.y, HEADLIGHT_SPOT_HEIGHT_LIFT_M, 1e-4) &&
      close(l.pos.x - m.pos.x, gt3.halfWidthM, 1e-4) &&
      close(m.pos.x - r.pos.x, gt3.halfWidthM, 1e-4) &&
      l.lowBeam === true &&
      close(l.intensity + r.intensity, m.intensity, 1e-6 * m.intensity);
  }
  check("The other cars' beams in the air: two a car from its lenses, after the player's", atLenses, `slots ${end}, merged ${mergedCount}`);
  fx.setHeadlights(false);
  check("...none while their lights are off", fx.collectLampBeams(lamps, 0) === 0);
}

// The session hands Ultra's air the lamps' own beams (its own and the other cars'), not the merged road lights
const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
const volStart = session.indexOf("if (postFx.setVolumeLights && planNow?.volumetric === true)");
const volEnd = session.indexOf("postFx.setVolumeLights({", volStart);
const volBlock = volStart >= 0 && volEnd > volStart ? session.slice(volStart, volEnd) : "";
check(
  "The session's beams in the air: each lamp's from its lens (lampBeam, collectLampBeams), no merged beam",
  volBlock.includes("carHeadlights.lampBeam(") && volBlock.includes("visualFx.collectLampBeams(") && !/\.beam\(|beamScratch/.test(volBlock),
  volBlock ? "" : "block not found"
);

if (failures.length) {
  console.error(`\n${failures.length} headlight lamp beam check(s) failed`);
  process.exit(1);
}
console.log("\nAll headlight lamp beam checks passed.");
