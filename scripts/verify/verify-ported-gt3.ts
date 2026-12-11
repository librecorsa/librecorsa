/**
 * Verification suite for the ported GT3 cars: the `amg-gt3` (the Mercedes-AMG GT3 Evo model) and the `bmw-m4-gt3`.
 *
 * Run with: npx tsx scripts/verify/verify-ported-gt3.ts
 */

import "../lib/use-procedural-track";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import * as THREE from "three";
import type { CarId } from "../../src/lib/cars/car-registry";
import { loadGlbGeometry } from "../lib/glb-geometry";
import { bodyFloorClearance, staticFloorOf } from "../../src/lib/render/body-floor";
import { gt3RigCameraAnchors } from "../../src/lib/gt3-car-model";
import { getActiveTrackData } from "../../src/lib/track-data";
import { trackColliders } from "../../src/lib/sim/track-colliders";
import { createAmgGt3Sim } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { AMG_GT3_CONFIG } from "../../src/lib/sim/gt3/AmgGt3Config";
import {
  measurePortedWheelContact,
  portedModelOffset,
  WHEEL_CONTACT_RUN_S,
  WHEEL_ON_ROAD_TOLERANCE_MM,
  type PortedWheelExtras,
} from "../lib/ported-wheel-contact";
import { noteSkip } from "../lib/hosted-files";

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

const PORTED_GT3_SPEC: ReadonlyArray<{
  id: CarId;
  /** The folder and file name of its GLB, `public/cars/<model>/model/<model>.glb` */
  model: string;
  title: string;
  expectedWheelbaseM: number;
}> = [
  {
    id: "amg-gt3",
    model: "amg-gt3-evo",
    title: "Mercedes-AMG GT3 Evo",
    expectedWheelbaseM: 2.63,
  },
  {
    id: "bmw-m4-gt3",
    model: "bmw-m4-gt3",
    title: "BMW M4 GT3 Evo",
    expectedWheelbaseM: 2.92,
  },
];

const CORNERS = ["RF", "LF", "RR", "LR"] as const;
const CAMERA_KEYS = ["cockpit", "tcam", "dash", "bumper", "nearChase", "farChase"] as const;
const MAX_GLB_BYTES = 15 * 1024 * 1024;

// ---------------------------------------------------------------------------
// 2. Ported GLB node layout, geometry & extras checks
// ---------------------------------------------------------------------------
const wheelExtras: Record<string, PortedWheelExtras> = {};
for (const spec of PORTED_GT3_SPEC) {
  console.log(`\n=== 2. Ported GLB: ${spec.id} (${spec.title}) ===`);
  const glbPath = resolve(process.cwd(), `public/cars/${spec.model}/model/${spec.model}.glb`);
  if (!existsSync(glbPath)) {
    noteSkip(spec.id, `public/cars/${spec.model}/model/${spec.model}.glb`);
    continue;
  }

  const sizeBytes = statSync(glbPath).size;
  const sizeMb = sizeBytes / (1024 * 1024);
  check(
    `${spec.id} GLB size <= 15 MiB`,
    sizeBytes <= MAX_GLB_BYTES,
    `${sizeMb.toFixed(2)} MiB (${(sizeBytes / 1e6).toFixed(2)} MB)`
  );

  const scene = loadGlbGeometry(glbPath);
  const car = scene.getObjectByName("CAR");
  check(`${spec.id} has CAR root node`, Boolean(car));
  if (!car) continue;

  const body = car.getObjectByName("BODY");
  const steer = car.getObjectByName("STEER");
  let bodyMeshCount = 0;
  body?.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) bodyMeshCount++;
  });
  let steerMeshCount = 0;
  steer?.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) steerMeshCount++;
  });

  check(`${spec.id} has BODY node with meshes`, Boolean(body) && bodyMeshCount > 10, `${bodyMeshCount} meshes`);
  check(`${spec.id} has STEER node with meshes`, Boolean(steer) && steerMeshCount >= 1, `${steerMeshCount} meshes`);

  if (steer) {
    check(
      `${spec.id} STEER pivot is positioned on LHD driver side`,
      steer.position.x > 0.25 && steer.position.x < 0.5 && steer.position.y > 0.6 && steer.position.y < 0.9,
      `pos=(${steer.position.x.toFixed(3)}, ${steer.position.y.toFixed(3)}, ${steer.position.z.toFixed(3)})`
    );
  }

  const extras = car.userData as {
    wheelCentres?: Record<string, [number, number, number]>;
    tyreRadius?: Record<string, number>;
    tyreHalfWidth?: Record<string, number>;
    cameras?: Record<string, { pos: [number, number, number]; pitchDeg: number; fov: number }>;
  };

  check(`${spec.id} CAR.extras has wheelCentres, tyreRadius, tyreHalfWidth, cameras`, Boolean(
    extras.wheelCentres && extras.tyreRadius && extras.tyreHalfWidth && extras.cameras
  ));
  if (extras.wheelCentres && extras.tyreRadius) {
    wheelExtras[spec.id] = { wheelCentres: extras.wheelCentres, tyreRadius: extras.tyreRadius, tyreHalfWidth: extras.tyreHalfWidth };
  }

  for (const c of CORNERS) {
    const wName = `WHEEL_${c}`;
    const wheelNode = car.getObjectByName(wName);
    const rimNode = car.getObjectByName(`${wName}_RIM`) as THREE.Mesh | undefined;
    const tyreNode = car.getObjectByName(`${wName}_TYRE`) as THREE.Mesh | undefined;
    check(
      `${spec.id} ${wName} has _RIM and _TYRE mesh children`,
      Boolean(wheelNode && rimNode?.isMesh && tyreNode?.isMesh)
    );

    const wc = extras.wheelCentres?.[wName];
    const r = extras.tyreRadius?.[c];
    const hw = extras.tyreHalfWidth?.[c];
    check(
      `${spec.id} ${wName} extras (centre, radius, halfWidth) are valid`,
      Array.isArray(wc) &&
        wc.length === 3 &&
        typeof r === "number" &&
        r > 0.31 &&
        r < 0.38 &&
        typeof hw === "number" &&
        hw > 0.12 &&
        hw < 0.22,
      `c=${JSON.stringify(wc?.map((v) => Number(v.toFixed(3))) )}, r=${r?.toFixed(3)}, hw=${hw?.toFixed(3)}`
    );

    if (wheelNode && wc) {
      const dist = wheelNode.position.distanceTo(new THREE.Vector3(...wc));
      check(`${spec.id} ${wName} node position matches extras.wheelCentres`, dist < 1e-4, `dist=${dist.toFixed(6)}`);
    }

    if (tyreNode?.isMesh && r && hw) {
      tyreNode.geometry.computeBoundingBox();
      const bb = tyreNode.geometry.boundingBox!;
      const center = bb.getCenter(new THREE.Vector3());
      const size = bb.getSize(new THREE.Vector3());
      check(
        `${spec.id} ${wName}_TYRE geometry is centred on hub pivot`,
        center.length() < 0.01 && Math.abs(0.5 * size.y - r) < 0.015 && Math.abs(0.5 * size.x - hw) < 0.01,
        `center=(${center.x.toFixed(4)}, ${center.y.toFixed(4)}, ${center.z.toFixed(4)}), size=(${size.x.toFixed(3)}, ${size.y.toFixed(3)}, ${size.z.toFixed(3)})`
      );
    }
  }

  const wc = extras.wheelCentres!;
  const lf = wc.WHEEL_LF;
  const rf = wc.WHEEL_RF;
  const lr = wc.WHEEL_LR;
  const rr = wc.WHEEL_RR;
  if (lf && rf && lr && rr) {
    const symFrontX = Math.abs(lf[0] + rf[0]);
    const symRearX = Math.abs(lr[0] + rr[0]);
    const symFrontZ = Math.abs(lf[2] - rf[2]);
    const symRearZ = Math.abs(lr[2] - rr[2]);
    check(
      `${spec.id} wheel centres are left/right symmetric`,
      symFrontX < 0.005 && symRearX < 0.005 && symFrontZ < 0.005 && symRearZ < 0.005 && lf[0] > 0.7 && rf[0] < -0.7,
      `dFx=${symFrontX.toFixed(4)}, dRx=${symRearX.toFixed(4)}, dFz=${symFrontZ.toFixed(4)}, dRz=${symRearZ.toFixed(4)}`
    );

    const wheelbase = lf[2] - lr[2];
    const trackFront = lf[0] - rf[0];
    const trackRear = lr[0] - rr[0];
    check(
      `${spec.id} wheelbase is close to ${spec.expectedWheelbaseM} m`,
      Math.abs(wheelbase - spec.expectedWheelbaseM) < 0.03,
      `wheelbase=${wheelbase.toFixed(4)} m (expected ~${spec.expectedWheelbaseM} m)`
    );
    check(
      `${spec.id} front and rear track widths are in [1.60, 1.80] m`,
      trackFront > 1.6 && trackFront < 1.8 && trackRear > 1.6 && trackRear < 1.8,
      `front=${trackFront.toFixed(4)} m, rear=${trackRear.toFixed(4)} m`
    );
  }

  for (const key of CAMERA_KEYS) {
    const cam = extras.cameras?.[key];
    check(
      `${spec.id} camera "${key}" is present and valid`,
      Boolean(
        cam &&
          Array.isArray(cam.pos) &&
          cam.pos.length === 3 &&
          typeof cam.pitchDeg === "number" &&
          typeof cam.fov === "number" &&
          cam.fov >= 40 &&
          cam.fov <= 80
      ),
      cam ? `pos=${JSON.stringify(cam.pos)}, pitch=${cam.pitchDeg}, fov=${cam.fov}` : "missing"
    );
  }
  check(
    `${spec.id} cockpit camera is on LHD side (+X)`,
    (extras.cameras?.cockpit?.pos?.[0] ?? 0) > 0.25,
    `x=${extras.cameras?.cockpit?.pos?.[0]}`
  );

  // Full car bounding box & floor at y = 0
  const carBox = new THREE.Box3().setFromObject(car);
  const carSize = carBox.getSize(new THREE.Vector3());
  check(
    `${spec.id} floor sits at y = 0`,
    Math.abs(carBox.min.y) < 0.005,
    `min.y=${carBox.min.y.toFixed(5)} m`
  );
  check(
    `${spec.id} overall dimensions are real-world GT3 scale`,
    carSize.x > 1.85 &&
      carSize.x < 2.2 &&
      carSize.y > 1.15 &&
      carSize.y < 1.55 &&
      carSize.z > 4.5 &&
      carSize.z < 5.2,
    `W=${carSize.x.toFixed(3)} m, H=${carSize.y.toFixed(3)} m, L=${carSize.z.toFixed(3)} m`
  );
}

// Each body sits on the AMG GT3 model's floor (the rig moves it there from wherever the export modelled it), and the
// rest of it clears the road
{
  console.log(`\n=== 3a. Bodies on the AMG GT3 model's floor (BODY's lowest 0.1 m² of level faces between the axles) ===`);
  const RIDE_MIN_MM = 30;
  const RIDE_MAX_MM = 100;
  const floor = staticFloorOf(AMG_GT3_CONFIG);
  const v = new THREE.Vector3();
  for (const spec of PORTED_GT3_SPEC) {
    const extras = wheelExtras[spec.id];
    if (!extras) continue;
    const scene = loadGlbGeometry(resolve(process.cwd(), `public/cars/${spec.model}/model/${spec.model}.glb`));
    scene.updateMatrixWorld(true);
    const car = scene.getObjectByName("CAR") ?? scene;
    const offset = portedModelOffset(extras, AMG_GT3_CONFIG.chassis);
    const toCar = new THREE.Matrix4().makeTranslation(offset.x, offset.y, offset.z).multiply(car.matrixWorld.clone().invert());
    const frontZ = extras.wheelCentres.WHEEL_LF[2] + offset.z;
    const rearZ = extras.wheelCentres.WHEEL_LR[2] + offset.z;
    const body = scene.getObjectByName("BODY");
    const drop = body ? bodyFloorClearance(body, toCar, frontZ, rearZ, floor) : null;
    check(`${spec.id} floor found under BODY`, drop !== null, drop === null ? "" : `body ${drop >= 0 ? "lowered" : "raised"} ${Math.abs(drop * 1000).toFixed(0)} mm`);
    let between = Infinity;
    let lowest = Infinity;
    body?.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const toBody = toCar.clone().multiply(mesh.matrixWorld);
      const pos = mesh.geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(toBody);
        lowest = Math.min(lowest, v.y);
        if (v.z < frontZ && v.z > rearZ) between = Math.min(between, v.y);
      }
    });
    const betweenMm = (between - (drop ?? 0)) * 1000;
    const lowestMm = (lowest - (drop ?? 0)) * 1000;
    check(`${spec.id} body rides ${RIDE_MIN_MM}-${RIDE_MAX_MM} mm off the road between the axles`, betweenMm >= RIDE_MIN_MM && betweenMm <= RIDE_MAX_MM, `${betweenMm.toFixed(0)} mm`);
    check(`${spec.id} no part of the body under the road at rest`, lowestMm > 0, `lowest ${lowestMm.toFixed(0)} mm`);
  }
}

// The wheels stay on the road (neither sunk nor floating) while the AMG GT3 model drives them
{
  console.log(`\n=== 3. Wheels on the road while driving (AMG GT3 model, RISE Motordrome colliders) ===`);
  const track = getActiveTrackData(1200);
  const trackRoot = loadGlbGeometry(resolve(process.cwd(), `public${track.meshUrl}`));
  const ground = trackColliders(trackRoot).ground;
  check("Track colliders load", Boolean(ground));
  // On the road under each corner (a replay, an opponent) and on the physics' hubs (the player's live car)
  for (const hubs of ground ? [false, true] : []) {
    const contact = measurePortedWheelContact(createAmgGt3Sim(track, trackRoot), ground!, wheelExtras, AMG_GT3_CONFIG.chassis, WHEEL_CONTACT_RUN_S, hubs);
    for (const spec of PORTED_GT3_SPEC) {
      if (!wheelExtras[spec.id]) continue;
      const r = contact[spec.id];
      check(
        `${spec.id} loaded tyres sit on the road within ±${WHEEL_ON_ROAD_TOLERANCE_MM} mm${hubs ? " on the physics' hubs" : ""}`,
        Boolean(r) &&
          r.samples > 10_000 &&
          r.topSpeedKmh > 200 &&
          r.minMm > -WHEEL_ON_ROAD_TOLERANCE_MM &&
          r.maxMm < WHEEL_ON_ROAD_TOLERANCE_MM,
        r
          ? `${r.minMm.toFixed(1)}..${r.maxMm.toFixed(1)} mm up to ${r.topSpeedKmh.toFixed(0)} km/h (carried by the body: ${r.bodyFrameMinMm.toFixed(1)}..${r.bodyFrameMaxMm.toFixed(1)} mm)`
          : "no extras"
      );
    }
  }
}

// Ported GT3s keep the AMG GT3's views relative to their own driver and nose
{
  const amg = gt3RigCameraAnchors();
  // The AMG's own steering wheel and front axle in rig space give back its cameras unchanged
  const amgFit = gt3RigCameraAnchors({
    steerCentre: amg.cockpit.pos.clone().add(new THREE.Vector3(0, 0.729 - 0.955, -0.04 + 0.58)),
    frontAxleZ: amg.bumper.pos.z + (1.4 - 0.95),
  });
  const same = (Object.keys(amg) as (keyof typeof amg)[]).every((k) => amg[k].pos.distanceTo(amgFit[k].pos) < 1e-6);
  check("GT3 camera fit: the AMG's own fit leaves its cameras where they are", same);
  const shift = new THREE.Vector3(-0.09, 0.02, 0.07);
  const moved = gt3RigCameraAnchors({
    steerCentre: amg.cockpit.pos.clone().add(new THREE.Vector3(0, 0.729 - 0.955, -0.04 + 0.58)).add(shift),
    frontAxleZ: amg.bumper.pos.z + (1.4 - 0.95) + 0.14,
  });
  check("GT3 camera fit: eye point follows the steering wheel", moved.cockpit.pos.clone().sub(amg.cockpit.pos).distanceTo(shift) < 1e-6);
  check("GT3 camera fit: roof pod stays on the centre line", Math.abs(moved.tcam.pos.x - amg.tcam.pos.x) < 1e-6 && Math.abs(moved.tcam.pos.z - amg.tcam.pos.z - 0.07) < 1e-6);
  check("GT3 camera fit: bonnet camera follows the front axle", Math.abs(moved.bumper.pos.z - amg.bumper.pos.z - 0.14) < 1e-6);
  check("GT3 camera fit: chase cameras stay put", moved.nearChase.pos.distanceTo(amg.nearChase.pos) < 1e-6 && moved.farChase.pos.distanceTo(amg.farChase.pos) < 1e-6);
}

console.log(`\n========================================`);
console.log(`Ported GT3 verification: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);

if (failed > 0) {
  process.exit(1);
}
