/**
 * Verification suite for the development-only 1958 Pontiac Bonneville test car fixture
 * (`test-content/cars/pontiac-bonneville-1958/`). Runs on a plain clone with no hosted files.
 *
 *   npx tsx scripts/verify/verify-test-car.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import type { GLTFParser } from "three/examples/jsm/loaders/GLTFLoader.js";
import { BUILT_IN_CAR_IDS, CARS, carById, isCarId, type CarId } from "../../src/lib/cars/car-registry";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import { REPO_CAR_IDS } from "../../src/lib/hosted-content";
import { modCarProfile, modDefinitions, registerModContent } from "../../src/lib/mods/mod-content";
import { validateModManifest } from "../../src/lib/mods/mod-manifest";
import { createGltfLoader } from "../../src/lib/render/gltf-loader";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import type { Lc26AudioManifest } from "../../src/lib/sim/lc26-audio";
import { createFlatTestTrack } from "../lib/flat-track";
import { checkPackage } from "../mods/lib/package-check";

const ROOT = path.resolve(__dirname, "../..");
const FIXTURE_DIR = path.join(ROOT, "test-content", "cars", "pontiac-bonneville-1958");
const PKG_ID = "test.pontiac-1958";
const LOCAL_ID = "bonneville-58";
const FULL_CAR_ID = `mod:${PKG_ID}/${LOCAL_ID}` as CarId;
const MAX_FIXTURE_BYTES = 8_500_000;

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failed++;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkFiles(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

/** Disallowed strings assembled without writing them verbatim in source */
const DISALLOWED_PATTERNS: readonly RegExp[] = [
  ["v", "r", "c"].join(""),
  ["virtual ", "racing ", "cars"].join(""),
  ["r", "s", "s"].join(""),
  ["race ", "sim ", "studio"].join(""),
  ["u", "r", "d"].join(""),
  ["united ", "racing ", "design"].join(""),
  ["c", "s", "p"].join(""),
  ["custom ", "shaders ", "patch"].join(""),
  ["lights ", "patch"].join(""),
  ["nuz", "zi-style"].join(""),
].map((term) => new RegExp(`\\b${term}\\b`, "i"));

const DISALLOWED_FILENAMES = new Set([
  "readme.txt",
  "license.txt",
  "ext_config.ini",
  "collider.kn5",
  "driver_base_pos.knh",
  "imported-from.txt",
]);

// three's GLTFLoader reads image URL helpers from `self`
(globalThis as unknown as { self?: unknown }).self ??= globalThis;

const standInImages = (parser: GLTFParser) => {
  (parser as unknown as { textureLoader: unknown }).textureLoader = {
    isImageBitmapLoader: false,
    load(_url: string, onLoad: (t: THREE.Texture) => void) {
      const tex = new THREE.Texture();
      tex.image = { width: 4, height: 4 };
      onLoad(tex);
    },
  };
  return { name: "verify_test_car_stand_in_images" };
};

const arrayBufferOf = (b: Uint8Array): ArrayBuffer => {
  const copy = new Uint8Array(b.byteLength);
  copy.set(b);
  return copy.buffer;
};

async function main(): Promise<void> {
  console.log("\n== 1. Fixture isolation, licence and cleanliness");
  check("Fixture folder exists outside public/", existsSync(FIXTURE_DIR) && !FIXTURE_DIR.includes(`${path.sep}public${path.sep}`), path.relative(ROOT, FIXTURE_DIR));
  check("Test car is not in REPO_CAR_IDS or BUILT_IN_CAR_IDS", !REPO_CAR_IDS.has(LOCAL_ID) && !BUILT_IN_CAR_IDS.has(LOCAL_ID) && !REPO_CAR_IDS.has(FULL_CAR_ID) && !BUILT_IN_CAR_IDS.has(FULL_CAR_ID));
  check("Test car is not in CARS before mod loading", !isCarId(FULL_CAR_ID) && !CARS.some((c) => c.id === FULL_CAR_ID));

  const files = walkFiles(FIXTURE_DIR);
  const totalBytes = files.reduce((sum, f) => sum + statSync(f).size, 0);
  check("Fixture folder is compact (under 8.5 MB)", totalBytes <= MAX_FIXTURE_BYTES, `${(totalBytes / 1e6).toFixed(2)} MB across ${files.length} files`);

  const unwantedFiles = files.filter((f) => DISALLOWED_FILENAMES.has(path.basename(f).toLowerCase()));
  check("No disallowed mod statement or Kunos files present", unwantedFiles.length === 0, unwantedFiles.join(", "));

  const bannedHits: string[] = [];
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    // Scan every text/json/md file and the JSON header chunk of GLB files
    let text = "";
    if (ext === ".glb") {
      const buf = readFileSync(f);
      if (buf.length >= 20) text = buf.subarray(20, 20 + buf.readUInt32LE(12)).toString("utf8");
    } else if ([".json", ".md", ".txt"].includes(ext)) {
      text = readFileSync(f, "utf8");
    } else {
      continue;
    }
    for (const pat of DISALLOWED_PATTERNS) {
      if (pat.test(text)) bannedHits.push(`${path.relative(FIXTURE_DIR, f)} (${pat.source})`);
    }
  }
  check("No file in fixture folder contains disallowed terms", bannedHits.length === 0, bannedHits.join("; "));

  console.log("\n== 2. Package validation, GLB rig and engine-only audio");
  const checked = checkPackage(FIXTURE_DIR);
  check("Package passes checkPackage()", checked.ok, checked.ok ? `${checked.files.length} files` : checked.problems.join("; "));

  const rawManifest = JSON.parse(readFileSync(path.join(FIXTURE_DIR, "mod.json"), "utf8"));
  const validated = validateModManifest(rawManifest, modDefinitions());
  check("mod.json passes validateModManifest()", validated.ok, validated.ok ? validated.manifest.id : validated.errors.join("; "));
  if (!validated.ok) throw new Error("Manifest invalid");

  const modCar = validated.manifest.cars?.[0];
  check("Manifest defines one car with physics patch and own sound", !!modCar && modCar.id === LOCAL_ID && typeof modCar.physics === "object" && "dir" in modCar.sound);
  if (!modCar || typeof modCar.physics === "string" || !("dir" in modCar.sound)) throw new Error("Unexpected manifest car entry");

  const rawPhysics = JSON.parse(readFileSync(path.join(FIXTURE_DIR, modCar.physics.file), "utf8"));
  const profileResult = modCarProfile(validated.manifest, modCar, rawPhysics, undefined);
  check("Physics patch builds valid CarSimProfile", profileResult.ok, profileResult.ok ? profileResult.profile.id : profileResult.errors.join("; "));
  if (!profileResult.ok) throw new Error("Physics patch invalid");

  const glbPath = path.join(FIXTURE_DIR, modCar.model);
  const glbBuf = readFileSync(glbPath);
  const parsed = await createGltfLoader().register(standInImages).parseAsync(arrayBufferOf(glbBuf), "");
  let rootWithExtras: THREE.Object3D | null = null;
  parsed.scene.traverse((o) => {
    if (!rootWithExtras && (o.userData as { wheelCentres?: unknown }).wheelCentres) rootWithExtras = o;
  });
  const extras = (rootWithExtras as THREE.Object3D | null)?.userData as {
    wheelCentres?: Record<string, number[]>;
    tyreRadius?: Record<string, number>;
    wheelbaseM?: number;
    cameras?: Record<string, unknown>;
  } | undefined;
  const tyreMeshes = ["WHEEL_RF_TYRE", "WHEEL_LF_TYRE", "WHEEL_RR_TYRE", "WHEEL_LR_TYRE"].map((n) => parsed.scene.getObjectByName(n));
  let lowestTyreY = Infinity;
  parsed.scene.updateMatrixWorld(true);
  const v = new THREE.Vector3();
  for (const t of tyreMeshes) {
    if (t instanceof THREE.Mesh) {
      const pos = t.geometry.getAttribute("position");
      for (let i = 0; i < pos.count; i++) {
        lowestTyreY = Math.min(lowestTyreY, v.fromBufferAttribute(pos, i).applyMatrix4(t.matrixWorld).y);
      }
    }
  }
  check(
    "GLB loads via game GLTFLoader with rig nodes, extras and tyres on y = 0",
    !!extras?.wheelCentres &&
      !!extras.cameras &&
      typeof extras.wheelbaseM === "number" &&
      Math.abs(extras.wheelbaseM - 3.1) < 0.05 &&
      !!parsed.scene.getObjectByName("BODY") &&
      !!parsed.scene.getObjectByName("STEER") &&
      tyreMeshes.every((t) => t instanceof THREE.Mesh) &&
      Math.abs(lowestTyreY) < 0.02,
    `wheelbase=${extras?.wheelbaseM?.toFixed(3)} m, lowestTyreY=${lowestTyreY.toFixed(4)} m`
  );

  const audioDir = path.join(FIXTURE_DIR, modCar.sound.dir);
  const audioManifest = JSON.parse(readFileSync(path.join(audioDir, "manifest.json"), "utf8")) as Lc26AudioManifest;
  const engineEntries = [...(audioManifest.engine?.ext ?? []), ...(audioManifest.engine?.int ?? [])];
  const allOggsValid =
    engineEntries.length >= 8 &&
    engineEntries.every((e) => {
      const p = path.join(audioDir, e.file);
      return /^engine_(ext|int)_(on|off)_\d+\.ogg$/.test(e.file) && existsSync(p) && readFileSync(p).subarray(0, 4).toString("ascii") === "OggS";
    });
  check(
    "Audio bank has valid Street Corsa engine loops only (no Kunos SFX)",
    allOggsValid &&
      (audioManifest.transmission?.length ?? 0) === 0 &&
      (audioManifest.oneshots?.length ?? 0) === 0 &&
      !audioManifest.skid &&
      !audioManifest.wind &&
      !audioManifest.tyreRolling &&
      !audioManifest.bodywork,
    `${engineEntries.length} engine loops`
  );

  console.log("\n== 3. Register as mod car and check specs");
  const profiles = new Map([[modCar.id, profileResult.profile]]);
  registerModContent([
    {
      manifest: validated.manifest,
      origin: { packageId: validated.manifest.id, packageName: validated.manifest.name, version: validated.manifest.version },
      profiles,
    },
  ]);
  const def = carById(FULL_CAR_ID);
  check("Mod car resolves via carById() with its own simProfile", def.id === FULL_CAR_ID && def.simProfile === profileResult.profile);
  const cfg = def.simProfile!.config;
  check("Mass is around 1840 kg (1780..1920 kg)", cfg.chassis.totalMassKg >= 1780 && cfg.chassis.totalMassKg <= 1920, `${cfg.chassis.totalMassKg} kg`);
  check("Rear-wheel drive, 4-speed gearbox, 5100 rpm limiter", cfg.drivenAxle === "rear" && cfg.gearbox.ratios.length === 4 && cfg.gearbox.gears.redline_rpm === 5100, `ratios=[${cfg.gearbox.ratios.join(", ")}]`);
  const fadeCurve = cfg.brakes.padMuCurve ?? [];
  check("Drum brake fade curve drops at high temperature", fadeCurve.length >= 3 && fadeCurve[fadeCurve.length - 1][1] < fadeCurve[1][1] * 0.6, `peak=${fadeCurve[1]?.[1]}, hot=${fadeCurve[fadeCurve.length - 1]?.[1]}`);

  console.log("\n== 4. Headless driving on synthetic flat track");
  const track = createFlatTestTrack();
  const DT = 1 / 120;

  const makeSim = (): F12026CarSim => {
    const sim = createVehicleSim(def.physics, track, null, def.bodyPlan, def.simProfile) as F12026CarSim;
    sim.aiAutopilot = false;
    sim.autoGearbox = true;
    sim.resetToStartGrid(false);
    return sim;
  };

  const yawOf = (sim: F12026CarSim): number => {
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(sim.vehicle.quaternion);
    return Math.atan2(fwd.x, fwd.z);
  };

  // 4a. Standing start to 100 km/h and top speed
  let t100 = NaN;
  let topKmh = 0;
  let maxGear = 0;
  let maxAccelYawDeg = 0;
  {
    const sim = makeSim();
    // Settle 0.5 s on the brakes first
    for (let i = 0; i < 60; i++) sim.step(DT, { throttle: 0, brake: 1, analogSteer: 0 });
    const startYaw = yawOf(sim);
    let t = 0;
    while (t < 65) {
      sim.step(DT, { throttle: 1, brake: 0, analogSteer: 0 });
      t += DT;
      const vKmh = sim.telemetry.speedKmh;
      if (Number.isNaN(t100) && vKmh >= 100) t100 = t;
      if (vKmh > topKmh) topKmh = vKmh;
      if (sim.telemetry.gear > maxGear) maxGear = sim.telemetry.gear;
      let dyaw = yawOf(sim) - startYaw;
      while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
      while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
      maxAccelYawDeg = Math.max(maxAccelYawDeg, Math.abs(dyaw) * (180 / Math.PI));
    }
    check("Standing start 0-100 km/h in 8..12 s", Number.isFinite(t100) && t100 >= 8 && t100 <= 12, `${t100.toFixed(2)} s`);
    check("Top speed in 180..205 km/h", topKmh >= 180 && topKmh <= 205, `${topKmh.toFixed(1)} km/h`);
    check("4-speed automatic shifts through all 4 gears", maxGear === 4, `maxGear=${maxGear}`);
    check("Tracks straight under full acceleration", maxAccelYawDeg < 5, `max yaw drift=${maxAccelYawDeg.toFixed(2)} deg`);
  }

  // 4b. Braking from 100 km/h to 0
  {
    const sim = makeSim();
    for (let i = 0; i < 60; i++) sim.step(DT, { throttle: 0, brake: 1, analogSteer: 0 });
    let t = 0;
    while (t < 20 && sim.telemetry.speedKmh < 100) {
      sim.step(DT, { throttle: 1, brake: 0, analogSteer: 0 });
      t += DT;
    }
    const startZ = sim.vehicle.position.z;
    const startVms = sim.telemetry.speedKmh / 3.6;
    const startHeading = yawOf(sim);
    let brakeT = 0;
    let maxYawDrift = 0;
    while (brakeT < 15 && sim.telemetry.speedKmh > 0.5) {
      sim.step(DT, { throttle: 0, brake: 1, analogSteer: 0 });
      brakeT += DT;
      let dyaw = yawOf(sim) - startHeading;
      while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
      while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
      maxYawDrift = Math.max(maxYawDrift, Math.abs(dyaw) * (180 / Math.PI));
    }
    const stopDistM = sim.vehicle.position.z - startZ;
    const avgBrakeG = (startVms * startVms) / (2 * Math.max(1, stopDistM) * 9.81);
    check(
      "Braking from 100 km/h stops cleanly in 35..95 m (drum brakes)",
      sim.telemetry.speedKmh <= 1 && stopDistM >= 35 && stopDistM <= 95,
      `${stopDistM.toFixed(1)} m (${avgBrakeG.toFixed(2)} g, ${brakeT.toFixed(2)} s)`
    );
    check("Stays straight under hard braking (no spin)", maxYawDrift < 15, `max yaw drift=${maxYawDrift.toFixed(1)} deg`);
  }

  // 4c. Steady-state skidpad corner
  {
    const sim = makeSim();
    for (let i = 0; i < 60; i++) sim.step(DT, { throttle: 0, brake: 1, analogSteer: 0 });
    // Accelerate to ~75 km/h
    let t = 0;
    while (t < 15 && sim.telemetry.speedKmh < 75) {
      sim.step(DT, { throttle: 0.9, brake: 0, analogSteer: 0 });
      t += DT;
    }
    // Hold a steady turn at ~72 km/h for 8 seconds; measure over the last 3 seconds
    const targetKmh = 72;
    let sumLatG = 0;
    let sumSpeedKmh = 0;
    let sumYawRate = 0;
    let samples = 0;
    let prevHeading = yawOf(sim);
    let allFinite = true;
    for (let step = 0; step < Math.round(8 / DT); step++) {
      const ramp = Math.min(1, (step * DT) / 1.5);
      const speedErr = targetKmh - sim.telemetry.speedKmh;
      const thr = THREE.MathUtils.clamp(0.35 + speedErr * 0.08, 0, 1);
      sim.step(DT, { throttle: thr, brake: 0, analogSteer: 0.28 * ramp, steerRim: true });
      const curHeading = yawOf(sim);
      let dh = curHeading - prevHeading;
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      prevHeading = curHeading;
      const yawRate = Math.abs(dh) / DT;
      const vMs = sim.telemetry.speedKmh / 3.6;
      const latG = (vMs * yawRate) / 9.81;
      if (!Number.isFinite(latG) || !Number.isFinite(vMs)) allFinite = false;
      if (step * DT >= 5) {
        sumLatG += latG;
        sumSpeedKmh += sim.telemetry.speedKmh;
        sumYawRate += yawRate;
        samples++;
      }
    }
    const meanLatG = sumLatG / Math.max(1, samples);
    const meanKmh = sumSpeedKmh / Math.max(1, samples);
    const meanYawRate = sumYawRate / Math.max(1, samples);
    const radiusM = meanYawRate > 1e-3 ? (meanKmh / 3.6) / meanYawRate : Infinity;
    const minWheelFz = Math.min(...sim.vehicle.wheels.map((w) => w.fz));
    check(
      "Steady-state skidpad corner holds 0.45..0.95 g on bias-ply tyres",
      allFinite && meanLatG >= 0.45 && meanLatG <= 0.95 && meanKmh >= 55 && meanKmh <= 85,
      `${meanLatG.toFixed(2)} g at ${meanKmh.toFixed(1)} km/h (R=${radiusM.toFixed(1)} m)`
    );
    check("All four wheels stay loaded on the skidpad (no rollover)", minWheelFz > 100, `min wheel Fz=${minWheelFz.toFixed(0)} N`);
  }

  // Clean up registry
  registerModContent([]);

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll test car verification checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
