/**
 * The car registry's rules (`src/lib/cars/car-registry.ts`, `src/lib/cars/f1-mod-physics.ts`): the cars with their own
 * vehicle model stay on it whatever the F1 physics switch says, no car takes the switch while there is no ported F1
 * car, a folded car's old id opens the car that took its place, each class's year groups hold its cars once, and no
 * class is named after a car. The ported GT3s' GLBs are
 * checked by `scripts/verify/verify-ported-gt3.ts`.
 *
 *   npx tsx scripts/verify/verify-ported-cars.ts
 */
import * as THREE from "three";
import { anyCarForVehicle, CAR_CLASSES, carById, CARS, carsByYear, carsInClass, resolveCarId } from "../../src/lib/cars/car-registry";
import { carPhysics, carTakesPhysicsSwitch } from "../../src/lib/cars/f1-mod-physics";
import { carSurfaceKind, isInteriorGlassMaterial, isWindowStickerMaterial } from "../../src/lib/render/car-surface";
import { installShadowTwin } from "../../src/lib/render/car-shadow-twin";
import { cleanPortedCarMaterial } from "../../src/lib/render/ported-car-materials";
import { carListed } from "../../src/lib/hosted-content";
import { lapGoesOnBoards } from "../../src/lib/sim/lap-types";
import { opponentBodyUrl } from "../../src/lib/sim/visual-fx";
import { VEHICLE_MODEL_IDS } from "../../src/types/f1";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ` (${detail})` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
}

console.log("Registry checks");
for (const native of ["lc26", "lc25", "amg-gt3", "bmw-m4-gt3", "mtr-496r", "zonda-c12r", "ligier-jsp4", "audi-r8-hit", "oreca-07", "vanwall-680", "copa-montana", "legends-car", "euronascar", "lc-lmdh", "nissan-r33-jgtc", "nissan-r32-jtcc", "bmw-m1-procar", "vw-scirocco-gtx", "lamborghini-diablo-se30-jota", "chaparral-2d", "chaparral-2d-67", "porsche-934-rsr", "f1-2007", "mclaren-mp4-13", "fr35-2014", "cat04", "bmw-m6-gt3", "mx5-gt4", "mx5-cup", "aston-vantage-gte", "porsche-911-rsr", "ferrari-488-gte", "nissan-gtr-gt1", "ka100"] as const) {
  // A hosted car is only listed where hosted content is on; elsewhere carById falls back to another car
  if (!carListed(native)) {
    console.log(`  SKIP  ${native}: hosted on librecorsa.org only, not listed in this copy`);
    continue;
  }
  check(
    `${native}: physics switch leaves it on its own model`,
    !carTakesPhysicsSwitch(native) && carPhysics(native, "lc26") === carById(native).physics && carPhysics(native, "f12026-car") === carById(native).physics
  );
}
// A preview car (the KA100) is reached by its link where its files are, and stays out of every list and class
if (carListed("ka100")) {
  check("The KA100 preview opens by its link", resolveCarId("ka100") === "ka100" && carById("ka100").preview === true);
  check(
    "The KA100 preview is in no list or class",
    !CARS.some((c) => c.id === "ka100") && CAR_CLASSES.every((k) => !carsInClass(k.id).some((c) => c.id === "ka100") && !carsByYear(k.id).some((g) => g.cars.some((c) => c.id === "ka100")))
  );
  check("Its laps stay off the boards and the weekly challenge", !lapGoesOnBoards({ trackId: "rwanda_official", vehicle: "ka100" }) && lapGoesOnBoards({ trackId: "rwanda_official", vehicle: "liana" }));
} else console.log("  SKIP  ka100: hosted on librecorsa.org only, not listed in this copy");
const switched = CARS.filter((c) => carTakesPhysicsSwitch(c.id)).map((c) => c.id);
check("No car takes the F1 physics switch (no ported F1 car is listed)", switched.length === 0, switched.join(", "));

// The Mercedes-AMG GT3 took the GT3 Evo's body: the Evo's old id opens it, and its picture is the Evo's
check("A saved or linked amg-gt3-evo opens the amg-gt3", resolveCarId("amg-gt3-evo") === "amg-gt3" && resolveCarId("amg-gt3") === "amg-gt3" && resolveCarId("nope") === null);
if (carListed("lc26")) check("A saved or linked vf26 opens the lc26", resolveCarId("vf26") === "lc26" && resolveCarId("lc26") === "lc26"); // keep-old-id
else console.log("  SKIP  lc26: hosted on librecorsa.org only, not listed in this copy");

// The menus group each class by year, newest first; no heading may be a single car's name
check(
  "Year groups hold every car of their class once, newest first",
  CAR_CLASSES.every((k) => {
    const groups = carsByYear(k.id);
    const grouped = groups.flatMap((g) => g.cars.map((c) => c.id));
    const own = carsInClass(k.id).map((c) => c.id);
    const newestFirst = groups.every((g, i) => i === 0 || groups[i - 1].year > g.year);
    return newestFirst && grouped.length === own.length && own.every((id) => grouped.includes(id));
  })
);
check(
  "No class is named after a car",
  CAR_CLASSES.every((k) => {
    const name = k.title.toLowerCase();
    return !name.includes("liana") && !CARS.some((c) => c.title.toLowerCase() === name || c.badge.toLowerCase() === name);
  }),
  CAR_CLASSES.map((k) => k.title).join(", ")
);

// Every ported vehicle model draws opponents in its own body URL (never falling back to the LC26 rig)
{
  const mismatches: string[] = [];
  for (const v of VEHICLE_MODEL_IDS) {
    const expected = anyCarForVehicle(v)?.modelUrl ?? null;
    const actual = opponentBodyUrl(v);
    if (actual !== expected) mismatches.push(`${v}: got ${String(actual)}, want ${String(expected)}`);
  }
  check("Every vehicle model's opponent rig matches its registry modelUrl", mismatches.length === 0, mismatches.join("; "));
  check(
    "Native F1 rigs return null opponent body URL",
    opponentBodyUrl("lc26") === null && opponentBodyUrl("lc25") === null && opponentBodyUrl("f12026-car") === null
  );
  if (carListed("bmw-m4-gt3")) {
    check(
      "Guest car override uses the guest car's own body URL",
      opponentBodyUrl("amg-gt3", "bmw-m4-gt3") === carById("bmw-m4-gt3").modelUrl,
      String(opponentBodyUrl("amg-gt3", "bmw-m4-gt3"))
    );
  }
}

console.log("\nInterior glass and window sticker material checks (issue #371)");
{
  const mk = (name: string, kn5: string[], opacity: number, acFinish = true) => {
    const m = new THREE.MeshStandardMaterial({ name, transparent: true, opacity });
    m.userData = { kn5, ...(acFinish ? { acFinish: { roughness: 0.1 } } : {}) };
    return m;
  };
  const r32GlassIn = mk("glass_008", ["Glass_IN"], 0.153);
  cleanPortedCarMaterial(r32GlassIn);
  check("R32 Glass_IN is interior glass, skips Fresnel, and caps opacity", isInteriorGlassMaterial(r32GlassIn) && carSurfaceKind(r32GlassIn) === null && r32GlassIn.opacity <= 0.14, `opacity=${r32GlassIn.opacity}`);

  const r32StickerIn = mk("glass_062", ["window_sticker_in"], 1);
  cleanPortedCarMaterial(r32StickerIn);
  check("R32 window_sticker_in is classified as sticker and skips glass Fresnel", isWindowStickerMaterial(r32StickerIn) && carSurfaceKind(r32StickerIn) === null);

  const r32StickerExt = mk("glass_073", ["window_sticker_ext"], 1);
  cleanPortedCarMaterial(r32StickerExt);
  check("R32 window_sticker_ext skips glass Fresnel so clear pixels stay transparent", isWindowStickerMaterial(r32StickerExt) && carSurfaceKind(r32StickerExt) === null);

  const r32GlassOut = mk("glass_030", ["Glass_OUT"], 0.153);
  cleanPortedCarMaterial(r32GlassOut);
  check("R32 Glass_OUT keeps exterior glass Fresnel", !isInteriorGlassMaterial(r32GlassOut) && carSurfaceKind(r32GlassOut) === "glass" && r32GlassOut.opacity === 0.153);

  const m1IntGlass = mk("glass_027", ["INT_GLASS2"], 0.25);
  cleanPortedCarMaterial(m1IntGlass);
  check("BMW M1 Procar INT_GLASS2 skips Fresnel and caps opacity", isInteriorGlassMaterial(m1IntGlass) && carSurfaceKind(m1IntGlass) === null && m1IntGlass.opacity <= 0.14);
}

console.log("\nCockpit lighting & glass shadow checks (issue #365)");
{
  const body = new THREE.Group();
  const opaqueBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ name: "body_panel" }));
  opaqueBox.castShadow = true;
  const glassPane = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ name: "glass_020", transparent: true, opacity: 0.2 }));
  glassPane.castShadow = true;
  body.add(opaqueBox, glassPane);
  const twin = installShadowTwin(body, { simplify: false });
  check(
    "CarShadowTwin omits transparent glass meshes while keeping opaque bodywork",
    twin !== null && twin.sources === 1 && !opaqueBox.castShadow && glassPane.castShadow,
    `sources=${twin?.sources ?? 0}`
  );
  twin?.dispose();

  const dummyMap = new THREE.Texture();
  const zondaSuede = new THREE.MeshStandardMaterial({ name: "part_003", color: new THREE.Color(0.12, 0.12, 0.12), map: dummyMap });
  zondaSuede.userData = { kn5: ["mat_int_sued"], acFinish: { ksAmbient: 0.15, ksDiffuse: 0.1 } };
  cleanPortedCarMaterial(zondaSuede);
  check(
    "Crushed textured acFinish interior suede lifts baseColorFactor to readable floor",
    Math.abs(zondaSuede.color.r - 0.45) < 1e-3,
    `r=${zondaSuede.color.r.toFixed(3)}`
  );

  const zondaCarbon = new THREE.MeshStandardMaterial({ name: "carbon_002", color: new THREE.Color(1, 1, 1), map: dummyMap });
  zondaCarbon.userData = { kn5: ["mat_int_carbon"], acFinish: { ksAmbient: 1.0, ksDiffuse: 0.25 } };
  cleanPortedCarMaterial(zondaCarbon);
  check(
    "High-ksAmbient acFinish dark interior carbon boosts IBL envMapIntensity",
    zondaCarbon.envMapIntensity >= 1.9 && zondaCarbon.envMapIntensity <= 2.0,
    `env=${zondaCarbon.envMapIntensity.toFixed(2)}`
  );

  const extPaint = new THREE.MeshStandardMaterial({ name: "paint_013", color: new THREE.Color(1, 1, 1), map: dummyMap });
  extPaint.userData = { acFinish: { ksAmbient: 1.0, ksDiffuse: 0.25 } };
  cleanPortedCarMaterial(extPaint);
  check(
    "Exterior car paint keeps default envMapIntensity (not boosted by interior rule)",
    extPaint.envMapIntensity === 1,
    `env=${extPaint.envMapIntensity}`
  );

  const zondaDisc = new THREE.MeshStandardMaterial({ name: "part_006", color: new THREE.Color(0.36, 0.36, 0.36), map: dummyMap });
  zondaDisc.userData = { kn5: ["mat_ext_disc"], acFinish: { ksAmbient: 0.25, ksDiffuse: 0.3 } };
  cleanPortedCarMaterial(zondaDisc);
  const f1Brake = new THREE.MeshStandardMaterial({ name: "part_011", color: new THREE.Color(1, 1, 1), map: dummyMap });
  f1Brake.userData = { kn5: ["RBR3_BRAKE"], acFinish: { ksAmbient: 0.9, ksDiffuse: 0.3 } };
  cleanPortedCarMaterial(f1Brake);
  check(
    "Exterior AC parts keep their colour and reflections (no cabin lift on discs or brakes)",
    Math.abs(zondaDisc.color.r - 0.36) < 1e-3 && zondaDisc.envMapIntensity === 1 && f1Brake.envMapIntensity === 1,
    `disc r=${zondaDisc.color.r.toFixed(3)} env=${zondaDisc.envMapIntensity}, brake env=${f1Brake.envMapIntensity}`
  );

  const bodyPaint = new THREE.MeshPhysicalMaterial({ name: "paint_primary", color: new THREE.Color(0.2, 0.2, 0.2), map: dummyMap });
  cleanPortedCarMaterial(bodyPaint);
  check(
    "Body paint named paint_* gets no cabin lift",
    Math.abs(bodyPaint.color.r - 0.2) < 1e-3 && bodyPaint.envMapIntensity < 1.35,
    `r=${bodyPaint.color.r.toFixed(3)} env=${bodyPaint.envMapIntensity}`
  );
}

console.log(`\nCar registry: all ${passed} checks passed.`);
