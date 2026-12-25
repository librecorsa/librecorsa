/**
 * The modder's tools (scripts/mods): packaging a built circuit and a converted car, the mod.json they write, the paths
 * they refuse before writing or deleting anything, the zip `pack` writes read back by the game's importer, every
 * importer's shape, and the command line (`--help` everywhere, `from-car`'s paths). No converter runs here (those need
 * Python and a source mod); each importer's own checks are its suite. `inspect` reads made-up Assetto Corsa folders as
 * verify-ac-car.ts and verify-ac-track.ts write them: a car (its physics driven on the flat pad, a few seconds), a
 * circuit (the circuit porter's --entries-only, skipped without uv) and folders that are neither.
 *
 *   npx tsx scripts/verify/verify-mod-tools.ts
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { packageCircuit } from "../mods/lib/circuit-package";
import { packageCar } from "../mods/lib/car-package";
import { fitText, IMPORTED_FROM, packageCredit, writeManifest } from "../mods/lib/manifest-file";
import { swapFolder } from "../mods/lib/package-swap";
import { stepReason, systemReason } from "../mods/lib/toolchain";
import { checkPackage, hashFolder } from "../mods/lib/package-check";
import { zipPackage } from "../mods/lib/zip-writer";
import { importTarget } from "../mods/lib/importer";
import { readZip } from "../../src/lib/mods/zip-reader";
import { MOD_CAR_CLASSES, packageHash, sha256Hex } from "../../src/lib/mods/mod-manifest";
import { classBase, classOption, classSoundCar, PHYSICS_BASES } from "../mods/lib/car-classes";
import { aiCheckWords, withCircuitDefaults } from "../mods/lib/circuit-build";
import { engineLevelDb, soundLevelWords } from "../mods/lib/sound-level";
import { ffbWords, fitFfbReference, RISE_TRACK_PATH, riseForFit, riseTrackData, withFfbReference } from "../mods/lib/ffb-fit";
import { riseShort } from "../mods/importers/sd-car";
import { driveCheck } from "../cars/ac-physics-patch";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { VEHICLE_MODELS } from "../../src/lib/cars/vehicle-models";
import { DEFAULT_TRACK_FILE } from "../../src/lib/track-data";
import type { Lc26AudioManifest } from "../../src/lib/sim/lc26-audio";
import { VEHICLE_CLASS_OF } from "../../src/lib/cars/vehicle-class";
import { BUILT_IN_CAR_IDS } from "../../src/lib/cars/car-registry";
import type { CarFinding } from "../mods/inspect";
import type { ImportOptions } from "../mods/lib/import-options";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

const tmp = mkdtempSync(join(tmpdir(), "mod-tools-"));
const write = (path: string, text: string | Uint8Array) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
};
const info = { id: "jdoe.test-pack", name: "Test pack", version: "1.0.0", credit: { author: "J. Doe", license: "CC BY 4.0" } };

/** A made-up Assetto Corsa car's data folder: verify-ac-car.ts's, which drives on its base */
const AC_CAR_DATA: Record<string, string> = {
  'car.ini': `[BASIC]\nTOTALMASS=1100\nINERTIA=1.8,1.1,4.2\n[CONTROLS]\nSTEER_LOCK=270\nSTEER_RATIO=15\n[FUEL]\nCONSUMPTION=0.003\n[FUELTANK]\nPOSITION=0,-0.15,-0.7\n[GRAPHICS]\nDRIVEREYES=0.35,0.75,-0.3\n[RIDE]\nPICKUP_FRONT_HEIGHT=-0.30\nPICKUP_REAR_HEIGHT=-0.34\n`,
  'suspensions.ini': ['[BASIC]\nWHEELBASE=2.56\nCG_LOCATION=0.45\n[ARB]\nFRONT=60000\nREAR=30000'].concat(
    ['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nTYPE=DWB\nBASEY=-0.12\nTRACK=${1.55 + 0.03 * i}\nROD_LENGTH=0.02\nHUB_MASS=40\nSTATIC_CAMBER=${-1.5 + 0.5 * i}\nSPRING_RATE=${120000 - 20000 * i}\nPROGRESSIVE_SPRING_RATE=0\nBUMP_STOP_RATE=80000\nBUMPSTOP_UP=0.06\nBUMPSTOP_DN=0.08\nPACKER_RANGE=0.09\nDAMP_BUMP=4000\nDAMP_FAST_BUMP=2000\nDAMP_FAST_BUMPTHRESHOLD=0.08\nDAMP_REBOUND=6000\nDAMP_FAST_REBOUND=3000\nDAMP_FAST_REBOUNDTHRESHOLD=0.1\nWBCAR_TOP_FRONT=0.30, 0.17, 0.10\nWBCAR_TOP_REAR=0.30, 0.17, -0.10\nWBCAR_BOTTOM_FRONT=0.38, -0.12, 0.10\nWBCAR_BOTTOM_REAR=0.38, -0.12, -0.15\nWBTYRE_TOP=0.10, 0.18, 0.0\nWBTYRE_BOTTOM=0.06, -0.12, 0.0\nWBCAR_STEER=0.38, -0.10, ${i ? -0.12 : 0.12}\nWBTYRE_STEER=0.06, -0.10, ${i ? -0.12 : 0.12}`),
  ).join('\n'),
  'tyres.ini': `[HEADER]\nVERSION=10\n[COMPOUND_DEFAULT]\nINDEX=0\n${['FRONT', 'REAR'].map((ax, i) => `[${ax}]\nNAME=Slick\nSHORT_NAME=S\nWIDTH=${0.25 + 0.03 * i}\nRADIUS=0.31\nRIM_RADIUS=0.23\nANGULAR_INERTIA=1.2\nDAMP=500\nRATE=280000\nDY_REF=${1.4 - 0.02 * i}\nDX_REF=1.45\nFZ0=3000\nLS_EXPY=0.85\nLS_EXPX=0.88\nFLEX_GAIN=0.02\nFRICTION_LIMIT_ANGLE=8\nXMU=0.25\nPRESSURE_STATIC=24\nPRESSURE_SPRING_GAIN=4000\nPRESSURE_FLEX_GAIN=0.3\nPRESSURE_RR_GAIN=0.5\nPRESSURE_D_GAIN=0.004\nPRESSURE_IDEAL=30\nCAMBER_GAIN=0.15\nDCAMBER_0=1.2\nDCAMBER_1=-12\nRELAXATION_LENGTH=0.08\nROLLING_RESISTANCE_0=12\nROLLING_RESISTANCE_1=0.0004\nROLLING_RESISTANCE_SLIP=3000\nSPEED_SENSITIVITY=0.003\nCX_MULT=1.05\nFALLOFF_LEVEL=0.85\nFALLOFF_SPEED=3\nCOMBINED_FACTOR=2\nBRAKE_DX_MOD=0.05\nWEAR_CURVE=(0=100|10=99|30=96|60=90)\n[THERMAL_${ax}]\nPERFORMANCE_CURVE=(0=0.8|60=0.95|85=1|100=1|130=0.9)`).join('\n')}\n`,
  'engine.ini': `[ENGINE_DATA]\nALTITUDE_SENSITIVITY=0.1\nINERTIA=0.15\nLIMITER=8500\nLIMITER_HZ=30\nMINIMUM=1000\n[COAST_REF]\nRPM=8000\nTORQUE=100\n[TURBO_0]\nLAG_DN=0.99\nLAG_UP=0.997\nMAX_BOOST=0.8\nWASTEGATE=0.8\nDISPLAY_MAX_BOOST=1\nREFERENCE_RPM=5000\nGAMMA=2\n`,
  'power.lut': '0|0\n1000|150\n3000|250\n5000|330\n7000|350\n8500|320\n',
  'drivetrain.ini': `[TRACTION]\nTYPE=RWD\n[GEARS]\nCOUNT=5\nGEAR_R=-3.0\nGEAR_1=2.8\nGEAR_2=2.0\nGEAR_3=1.55\nGEAR_4=1.25\nGEAR_5=1.05\nFINAL=3.9\n[DIFFERENTIAL]\nPOWER=0.4\nCOAST=0.3\nPRELOAD=50\n[GEARBOX]\nCHANGE_UP_TIME=150\nCHANGE_DN_TIME=180\nAUTO_CUTOFF_TIME=150\nINERTIA=0.02\n[CLUTCH]\nMAX_TORQUE=800\n[AUTOCLUTCH]\nMIN_RPM=1500\nMAX_RPM=2500\n[DOWNSHIFT_PROFILE]\nPOINT_0=20\nPOINT_1=150\nPOINT_2=300\n[AUTOBLIP]\nLEVEL=0.6\nPOINT_0=30\n[AUTO_SHIFTER]\nUP=8200\nDOWN=5000\n`,
  'brakes.ini': '[DATA]\nMAX_TORQUE=2600\nFRONT_SHARE=0.62\nHANDBRAKE_TORQUE=0\nADJUST_STEP=1\n',
  'aero.ini': '[WING_0]\nNAME=BODY\nCHORD=1\nSPAN=1.4\nPOSITION=0,0,0\nLUT_AOA_CL=(-10=-0.1|0=0.1|10=0.2)\nCL_GAIN=1\nLUT_AOA_CD=(-10=0.35|0=0.32|10=0.35)\nCD_GAIN=1\nANGLE=0\n[WING_1]\nNAME=Rear Wing\nCHORD=0.4\nSPAN=1.6\nPOSITION=0,0.6,-2.0\nLUT_AOA_CL=(-5=0|0=0.3|10=0.8|15=0.9)\nLUT_AOA_CD=(-5=0.02|0=0.05|10=0.12|15=0.2)\nCL_GAIN=1\nCD_GAIN=1\nANGLE=8\nYAW_CL_GAIN=-0.2\n',
  'electronics.ini': '[ABS]\nSLIP_RATIO_LIMIT=0.12\nPRESENT=0\nRATE_HZ=50\n[TRACTION_CONTROL]\nSLIP_RATIO_LIMIT=0.1\nPRESENT=0\nRATE_HZ=100\nMIN_SPEED_KMH=20\n',
  'setup.ini': '[PRESSURE_LF]\nMIN=20\nMAX=34\n[CAMBER_LF]\nMIN=-3.0\nMAX=0\n',
  'colliders.ini': '[COLLIDER_0]\nCENTRE=0,-0.25,0.1\nSIZE=1.9,0.1,3.8\n',
};

// --- Ids and credits ---
{
  // Two mods of one circuit (ks_barcelona, fn_barcelona): the same author and name, and a package each
  const modsOut = join(tmp, "ids", "mods");
  const src = { author: "Kunos Simulazioni", name: "Barcelona", credit: packageCredit({ author: "Kunos Simulazioni" }) };
  const imported = (folder: string) => {
    const t = importTarget({ out: modsOut }, { ...src, folder: join(tmp, "ids", folder) });
    writeManifest(t.packageDir, { format: 1, id: t.info.id, name: t.info.name, version: "1.0.0", credit: t.info.credit } as never, t.info.importedFrom);
    return t.info.id;
  };
  const ks = imported("ks_barcelona");
  check("a package keeps the name of the folder it was imported from", readFileSync(join(modsOut, ks, IMPORTED_FROM), "utf8").trim() === "ks_barcelona");
  check("the same folder again: the same package", imported("ks_barcelona") === ks, ks);
  const fn = imported("fn_barcelona");
  check("another folder, the same author and name: a package of its own, by the folder's name", ks === "kunos-simulazion.barcelona" && fn === "kunos-simulazion.fn_barcelona", `${ks} ${fn}`);
  check("... and a third that cuts to that id too: numbered", importTarget({ out: modsOut }, { ...src, folder: join(tmp, "ids", "x", "fn_barcelona_") }).info.id === "kunos-simulazion.fn_barcelona-2");
  mkdirSync(join(modsOut, "j-doe.ring"), { recursive: true });
  check("a package from before packages kept their folder: taken as the mod's own", importTarget({ out: modsOut }, { ...src, author: "J. Doe", name: "Ring", folder: "ring2" }).info.id === "j-doe.ring");
  check("--package: as given", importTarget({ out: modsOut, package: "kunos-simulazion.barcelona" }, { ...src, folder: "fn_barcelona" }).info.id === "kunos-simulazion.barcelona");
}
const credit = packageCredit({ author: "A", license: "GPL-2.0", url: "http://insecure.example", licenseUrl: "https://licence.example" });
check("a credit keeps https links only, and needs an author and a licence", !credit.url && credit.licenseUrl === "https://licence.example" && packageCredit({}).author === "Unknown");

// --- A built circuit as a package ---
const build = join(tmp, "build", "modimport_ring");
const trackData = {
  metadata: { name: "Ring", mesh: { url: "/tracks/modimport_ring/modimport_ring.glb", scenery: ["/tracks/modimport_ring/scenery/trees.glb"], road: "Road" } },
  samples: Array.from({ length: 12 }, (_, i) => ({ s: i })),
};
write(join(build, "track_data.json"), JSON.stringify(trackData));
write(join(build, "modimport_ring.glb"), "glb");
write(join(build, "scenery", "trees.glb"), "trees");
write(join(build, "modimport_ring.ktx2.abc.glb"), "hosted variant");
write(
  join(build, "circuit.json"),
  JSON.stringify({ id: "modimport_ring", name: "Test Ring", layout: "Full", country: "Nowhere", city: "Somewhere", lengthM: 3210.4, turns: 12, direction: "clockwise", credit: { author: "J. Doe", license: "CC BY 4.0" } }),
);
const pkgDir = join(tmp, "mods", info.id);
const circuit = packageCircuit({ builtId: "modimport_ring", buildDir: build, packageDir: pkgDir, info, localId: "ring" });
check("a built circuit becomes a package that passes the game's checks", circuit.checked.ok, circuit.checked.problems.join("; "));
check("it is named mod:<package>/<circuit>", circuit.contentId === "mod:jdoe.test-pack/ring");
const packaged = JSON.parse(readFileSync(join(pkgDir, "ring", "track_data.json"), "utf8"));
check("its model and scenery are named by their paths in the package", packaged.metadata.mesh.url === "ring/modimport_ring.glb" && packaged.metadata.mesh.scenery[0] === "ring/scenery/trees.glb");
check("only the files the track data names are copied", circuit.skipped.join() === "modimport_ring.ktx2.abc.glb" && !readdirSync(join(pkgDir, "ring")).some((f) => f.includes("ktx2")));
const manifest = JSON.parse(readFileSync(join(pkgDir, "mod.json"), "utf8"));
check("mod.json lists it, its length rounded, its credit the package's", manifest.tracks?.[0]?.lengthM === 3210 && manifest.tracks[0].credit === undefined);
let refused = false;
try {
  write(join(build, "track_data.json"), JSON.stringify({ ...trackData, metadata: { mesh: { url: "/tracks/another/another.glb" } } }));
  packageCircuit({ builtId: "modimport_ring", buildDir: build, packageDir: join(tmp, "mods", "jdoe.other"), info: { ...info, id: "jdoe.other" }, localId: "ring" });
} catch {
  refused = true;
}
check("a circuit naming another circuit's files is refused", refused);

// --- Paths the packagers refuse, before anything is written or deleted ---
const refuses = (f: () => unknown, re: RegExp): string | true => {
  try {
    f();
    return "not refused";
  } catch (err) {
    return re.test((err as Error).message) || (err as Error).message;
  }
};
write(join(build, "track_data.json"), JSON.stringify(trackData));
const ringOpts = { builtId: "modimport_ring", buildDir: build, packageDir: pkgDir, info, localId: "ring" };
const intact = () => existsSync(join(pkgDir, "mod.json")) && existsSync(join(pkgDir, "ring", "track_data.json"));
const asCheck = (name: string, r: string | true, extra = true) => check(name, r === true && extra, r === true ? "" : r);
asCheck("a circuit id that is no id (..) is refused, and nothing is deleted", refuses(() => packageCircuit({ ...ringOpts, localId: ".." }), /not an id/), intact());
write(join(build, "track_data.json"), JSON.stringify({ ...trackData, metadata: { mesh: { url: "/tracks/modimport_ring/../../secret.glb" } } }));
asCheck("track data naming a file outside the build (..) is refused", refuses(() => packageCircuit(ringOpts), /not a path a package may use/), intact());
write(join(tmp, "outside.glb"), "someone else's");
write(join(build, "track_data.json"), JSON.stringify({ ...trackData, metadata: { mesh: { url: "/tracks/modimport_ring/linked.glb" } } }));
symlinkSync(join(tmp, "outside.glb"), join(build, "linked.glb"));
asCheck("a file the track data names that is a symbolic link is refused", refuses(() => packageCircuit(ringOpts), /symbolic link/), intact());
write(join(build, "track_data.json"), JSON.stringify(trackData));
write(join(tmp, "LICENSE.txt"), "CC BY 4.0");
asCheck("an extra file going outside the package is refused", refuses(() => packageCircuit({ ...ringOpts, extraFiles: [{ from: join(tmp, "LICENSE.txt"), to: "../escape.txt" }] }), /not a path a package may use/), intact() && !existsSync(join(tmp, "mods", "escape.txt")));
symlinkSync(join(tmp, "LICENSE.txt"), join(tmp, "linked-licence.txt"));
asCheck("an extra file that is a symbolic link is refused", refuses(() => packageCircuit({ ...ringOpts, extraFiles: [{ from: join(tmp, "linked-licence.txt"), to: "ring/LICENSE.txt" }] }), /symbolic link/));
const ok2 = packageCircuit({ ...ringOpts, removeBuild: true, credit: { author: "J. Doe", license: "unknown", note: "For personal use only: the author's permission is needed to share it" } });
const ownData = JSON.parse(readFileSync(join(pkgDir, "ring", "track_data.json"), "utf8"));
check("the track data's own credit is the circuit's in the package", ok2.checked.ok && ownData.metadata.credit.license === "unknown" && ownData.metadata.author === "J. Doe (unknown)");
check("a build outside public/tracks/ is never removed", existsSync(join(build, "track_data.json")));
packageCircuit(ringOpts);

// --- A converted car as a package, in the same package ---
const carSrc = join(tmp, "car");
write(join(carSrc, "gt-x.glb"), "glb");
write(join(carSrc, "thumb.webp"), "webp");
write(join(carSrc, "skins", "red", "paint.png"), "png");
write(join(carSrc, "skins", "red", "notes.psd"), "photoshop");
write(join(carSrc, "audio", "engine_ext_on_4000.ogg"), "ogg");
const car = packageCar({
  packageDir: pkgDir,
  info,
  car: { localId: "gt-x", title: "GT X", sub: "A test GT", badge: "GT X", classId: "gt3", year: 2024, base: "amg-gt3", physicsPatch: { config: { chassis: { totalMassKg: 1300 } } } },
  model: join(carSrc, "gt-x.glb"),
  thumb: join(carSrc, "thumb.webp"),
  paint: { id: "factory", name: "Factory", swatch: ["#111111", "#eeeeee"] },
  skins: [{ id: "red", name: "Red", swatch: ["#cc0000", "#111111"], dir: join(carSrc, "skins", "red") }],
  sound: { dir: join(carSrc, "audio"), limiterRpm: 7400 },
});
check("a converted car joins the package, which still passes the checks", car.checked.ok, car.checked.problems.join("; "));
const withCar = JSON.parse(readFileSync(join(pkgDir, "mod.json"), "utf8"));
check("the package now holds the circuit and the car", withCar.tracks?.length === 1 && withCar.cars?.length === 1);
check("its physics patch is a physics file on its base model", withCar.cars[0].physics?.base === "amg-gt3" && withCar.cars[0].physics.file === "cars/gt-x/physics.json");
check("a livery file a package can't carry is left out", car.skipped.some((s) => s.endsWith("notes.psd")));
const bad = packageCar({
  packageDir: join(tmp, "mods", "jdoe.bad-car"),
  info: { ...info, id: "jdoe.bad-car" },
  car: { localId: "bad", title: "Bad", sub: "A bad car", badge: "B", classId: "gt3", year: 2024, base: "amg-gt3", physicsPatch: { config: { chassis: { totalMassKg: -5 } } } },
  model: join(carSrc, "gt-x.glb"),
  paint: { id: "factory", name: "Factory", swatch: ["#111111", "#eeeeee"] },
  sound: { car: "amg-gt3" },
});
check("a car whose physics patch the game refuses fails the checks, by its path", !bad.checked.ok && bad.checked.problems.some((p) => /totalMassKg/.test(p)), bad.checked.problems.join("; "));
const carOpts = {
  packageDir: pkgDir,
  info,
  car: { localId: "gt-x", title: "GT X", sub: "A test GT", badge: "GT X", classId: "gt3" as const, year: 2024, base: "amg-gt3" },
  model: join(carSrc, "gt-x.glb"),
  paint: { id: "factory", name: "Factory", swatch: ["#111111", "#eeeeee"] as [string, string] },
  sound: { car: "amg-gt3" },
};
const carIntact = () => existsSync(join(pkgDir, "cars", "gt-x", "gt-x.glb"));
asCheck("a car id that is no id (../..) is refused, and nothing is deleted", refuses(() => packageCar({ ...carOpts, car: { ...carOpts.car, localId: "../.." } }), /not an id/), carIntact());
asCheck("a livery id that is no id is refused", refuses(() => packageCar({ ...carOpts, skins: [{ id: "../red", name: "Red", swatch: ["#cc0000", "#111111"], dir: join(carSrc, "skins", "red") }] }), /not an id/), carIntact());
asCheck("an extra file going outside the package is refused", refuses(() => packageCar({ ...carOpts, extraFiles: [{ from: join(tmp, "LICENSE.txt"), to: "cars/../../escape.txt" }] }), /not a path a package may use/), carIntact());
write(join(carSrc, "skins", "blue", "paint.png"), "png");
symlinkSync(join(tmp, "outside.glb"), join(carSrc, "skins", "blue", "linked.png"));
asCheck("a livery folder holding a symbolic link is refused", refuses(() => packageCar({ ...carOpts, skins: [{ id: "blue", name: "Blue", swatch: ["#0000cc", "#111111"], dir: join(carSrc, "skins", "blue") }] }), /symbolic link/), carIntact());

// --- A package is replaced whole or not at all (lib/package-swap.ts) ---
{
  const mods = join(tmp, "swap");
  const dir = join(mods, "jdoe.swap");
  const opts = { ...carOpts, packageDir: dir, info: { ...info, id: "jdoe.swap" } };
  const glb = (text: string) => {
    const p = join(tmp, "swap-src", `${text}.glb`);
    write(p, text);
    return p;
  };
  const has = () => readFileSync(join(dir, "cars", "gt-x", "gt-x.glb"), "utf8");
  const listing = () => readFileSync(join(dir, "mod.json"), "utf8");
  const leftovers = () => readdirSync(mods).filter((f) => f.startsWith(".")).concat(readdirSync(dir).filter((f) => f.startsWith(".")));
  packageCar({ ...opts, model: glb("first") });
  packageCar({ ...opts, model: glb("second") });
  check("a car imported again replaces the one there, and leaves nothing behind", has() === "second" && leftovers().length === 0, leftovers().join());
  const before = listing();
  const worse = packageCar({ ...opts, car: { ...opts.car, title: "Worse", physicsPatch: { config: { chassis: { totalMassKg: -5 } } } }, model: glb("third") });
  check("one that fails the game's checks leaves the version there, files and listing", !worse.checked.ok && has() === "second" && listing() === before && checkPackage(dir).ok && leftovers().length === 0, worse.checked.problems.join("; "));
  const swap = { packageDir: dir, target: join(dir, "cars", "gt-x"), packageFiles: ["mod.json"] };
  const thrown = (at: "fill" | "finish") =>
    refuses(
      () =>
        swapFolder({
          ...swap,
          fill(into) {
            write(join(into, "gt-x.glb"), "half");
            if (at === "fill") throw new Error("the disk is full");
          },
          finish() {
            write(join(dir, "mod.json"), "{");
            throw new Error("the disk is full");
          },
        }),
      /disk is full/,
    );
  asCheck("one that stops while its files are copied leaves the version there", thrown("fill"), has() === "second" && listing() === before && leftovers().length === 0);
  asCheck("... and one that stops while its listing is written", thrown("finish"), has() === "second" && listing() === before && leftovers().length === 0);
  // Ended (the power, a cancelled conversion) between the two renames: the installed folder is aside
  mkdirSync(join(mods, ".jdoe.swap.gt-x.new"), { recursive: true });
  renameSync(join(dir, "cars", "gt-x"), join(mods, ".jdoe.swap.gt-x.old"));
  asCheck("one that was ended half way is put back by the next, which fails too", thrown("fill"), has() === "second" && leftovers().length === 0);
  write(join(dir, "mod.json"), before.slice(0, 40));
  const mended = packageCar({ ...opts, model: glb("fourth") });
  check("a damaged mod.json is written afresh, not a failed import", mended.checked.ok && has() === "fourth" && JSON.parse(listing()).cars.length === 1, mended.checked.problems.join("; "));

  const long = `${"x".repeat(78)}🏎🏎🏎`;
  check("a mod's own text is cut between characters, without control characters", fitText(long, 80) === `${"x".repeat(78)}…` && fitText(" a\u0000\tb\ud83c ", 80) === "a b\ufffd" && fitText("a\r\nb", 80, true) === "a\nb" && fitText(undefined, 80) === undefined);
  const wild = packageCar({ ...opts, info: { ...opts.info, credit: packageCredit({ author: `${long}${long}`, license: "x".repeat(300), note: "y".repeat(900) }) }, model: glb("fifth") });
  check("a credit longer than a package takes is cut, not refused after the conversion", wild.checked.ok, wild.checked.problems.join("; "));

  const full = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  check("a full disk is said in plain words", /disk is full/.test(systemReason(full) ?? "") && stepReason(full) === systemReason(full));
  check(
    "a step's reason keeps a Windows path whole, and never the command it ran",
    stepReason(new Error("C:\\mods\\car.kn5: it can't be read\n(x failed (exit 1): uv run python)")) === "C:\\mods\\car.kn5: it can't be read" &&
      stepReason(new Error("scripts/cars/port.py failed (exit 1): uv run python -P scripts/cars/port.py C:\\a")) === "scripts/cars/port.py stopped without saying why",
  );
}

// --- The game's classes: each has a base model and a sound to borrow (lib/car-classes.ts) ---
{
  const bases = MOD_CAR_CLASSES.map((c) => ({ c, base: classBase(c) }));
  check(
    "every class a mod car may join has a base model of its own class that takes a physics file",
    bases.every(({ c, base }) => base !== null && VEHICLE_CLASS_OF[base] === c && PHYSICS_BASES.includes(base)),
    bases.map(({ c, base }) => `${c}=${base}`).join(", "),
  );
  check(
    "the reference bases stay where they are: GT on the AMG GT3, open-wheelers on the 2026 car, road cars on the Scirocco",
    classBase("gt3") === "amg-gt3" && classBase("f1") === "f12026-car" && classBase("road") === "vw-scirocco-gtx",
  );
  // The prototypes keep the 496R whichever class the LC-LMDH is in; a class of its own (Hypercar) takes the LC-LMDH
  const lmdhClass = VEHICLE_CLASS_OF["lc-lmdh"];
  check(
    "the prototypes' base is the 496R, and a class the LC-LMDH has apart from them takes it",
    classBase("proto") === "mtr-496r" && (lmdhClass === "proto" || classBase(lmdhClass) === "lc-lmdh"),
    `LC-LMDH: ${lmdhClass}`,
  );
  const sounds = MOD_CAR_CLASSES.map((c) => ({ c, car: classSoundCar(c) }));
  check("every class has a game car whose sound a car without its own borrows", sounds.every(({ car }) => BUILT_IN_CAR_IDS.has(car)), sounds.map(({ c, car }) => `${c}=${car}`).join(", "));
  check("--class takes the game's classes and refuses another in plain words", classOption("stock") === "stock" && refuses(() => classOption("kart"), /the game's classes are/) === true);
}

// --- What every mod circuit is built with, and the AI's check in words (lib/circuit-build.ts) ---
{
  const plain = withCircuitDefaults({ name: "Ring", minWidthM: 9 });
  check("a circuit is built with the road's physics in 1 m rows, its own settings kept", plain.colliderRowsPerSample === 5 && plain.minWidthM === 9 && plain.maxCrossfall === undefined);
  check("the modder's own rows win over the default", withCircuitDefaults({ colliderRowsPerSample: 1 }).colliderRowsPerSample === 1);
  const oval = withCircuitDefaults({ type: "oval" });
  check("an oval also gets its banking, apron and banked walls", oval.maxCrossfall === 0.7 && oval.roadResidualM === 1.5 && oval.bankedWalls === true);
  check("... and its own crossfall wins", withCircuitDefaults({ maxCrossfall: 0.5 }, { oval: true }).maxCrossfall === 0.5);
  check(
    "lineMarginM accepts finite non-negative numbers and null/undefined",
    withCircuitDefaults({ lineMarginM: 1.4 }).lineMarginM === 1.4 &&
      withCircuitDefaults({ lineMarginM: 0 }).lineMarginM === 0 &&
      withCircuitDefaults({ lineMarginM: null }).lineMarginM === null &&
      withCircuitDefaults({ lineMarginM: undefined }).lineMarginM === undefined,
  );
  check(
    "lineMarginM rejects strings, booleans, non-finite and negative values",
    ["0.5; touch /tmp/canary #", "1.4", true, false, Number.NaN, Number.POSITIVE_INFINITY, -0.5].every(
      (bad) => refuses(() => withCircuitDefaults({ lineMarginM: bad }), /lineMarginM/) === true,
    ),
  );
  const words = aiCheckWords([
    { car: "lc26", line: "f1", ok: true, physicsLapS: 93.7, planLapS: 92.1, wallHits: 0, offTrackFrames: 0, maxErrM: 0.9 },
    { car: "amg-gt3", line: "gt3", ok: false, physicsLapS: 111.1, planLapS: 110.9, wallHits: 2, offTrackFrames: 30, maxErrM: 1.2 },
  ]);
  check(
    "the AI's check in plain words: who laps cleanly, who drives its own way and why",
    words.length === 2 && /laps it cleanly.*Proto 26 1:33\.7/.test(words[0]) && /GT3 AI hit a barrier 2 times, ran off the road .*own careful way/.test(words[1]),
    words.join(" / "),
  );
}

// --- `test`: a bank's level against the game's cars (lib/sound-level.ts) ---
{
  const loop = (rpm: number, rms: number) => ({ file: `e_${rpm}.ogg`, layer: "on" as const, rpm, channels: 1, rms });
  const bank = (rms: number) => ({ engine: { int: [loop(3000, rms), loop(6000, rms), loop(9000, rms)], ext: [loop(3000, rms), loop(6000, rms), loop(9000, rms)] } }) as unknown as Lc26AudioManifest;
  const level = engineLevelDb(bank(0.21), "ext");
  check("an anchored bank's level is its loops' rms near the top of its range", level !== null && Math.abs(level - 20 * Math.log10(0.21)) < 0.05, `${level?.toFixed(2)} dB`);
  check("a bank at the game's level passes, in words", soundLevelWords(bank(0.21)).ok && /as loud as the game's cars/.test(soundLevelWords(bank(0.21)).words));
  check("one far louder is said to drown the field", !soundLevelWords(bank(0.9)).ok && /louder than the game's cars/.test(soundLevelWords(bank(0.9)).words));
  check("one far quieter is said to be hard to hear", !soundLevelWords(bank(0.03)).ok && /quieter than the game's cars/.test(soundLevelWords(bank(0.03)).words));
  const flat = { engine: { int: [{ ...loop(8000, 0.5), gain: [[0, 0.2], [10000, 0.2]] }], ext: [{ ...loop(8000, 0.5), gain: [[0, 0.2], [10000, 0.2]], throttle: [[0, 0], [1, 2]] }] } } as unknown as Lc26AudioManifest;
  check("a bank from FMOD's mix: its loops' gains over the revs and the throttle count", Math.abs((engineLevelDb(flat, "int") ?? 0) - 20 * Math.log10(0.1)) < 0.05 && Math.abs((engineLevelDb(flat, "ext") ?? 0) - 20 * Math.log10(0.2)) < 0.05);
}

// --- pack: the zip the game's importer reads ---
void (async () => {
  const c = checkPackage(pkgDir);
  const zip = zipPackage(pkgDir, c.files);
  const entries = await readZip(zip);
  const hashes: Record<string, string> = {};
  for (const e of entries) hashes[e.path] = await sha256Hex(await e.read());
  check("the packed zip reads back whole, with the folder's content hash", (await packageHash(hashes)) === (await hashFolder(pkgDir, c.files)) && entries.length === c.files.length);

  // --- The command line ---
  const repo = join(__dirname, "..", "..");
  const tool = (...args: string[]) => spawnSync(process.execPath, ["--disable-warning=THREE_CJS_DEPRECATED", "--import", "tsx", join(repo, "scripts", "mods", "mod-tool.ts"), ...args], { cwd: repo, encoding: "utf8" });
  tool("index", "--help");
  check("`index --help` writes no index in a folder named --help", !existsSync(join(repo, "--help")));
  check("an unknown command: the usage, exit 1", tool("no-such-command").status === 1);
  const notPackage = join(tmp, "not-a-package");
  mkdirSync(notPackage, { recursive: true });
  const tested = tool("test", notPackage);
  check("`test` on a folder that isn't a package: it says so, exit 1", tested.status === 1 && /failed: not-a-package isn't a package the game loads/.test(tested.stderr), tested.stderr.trim().split("\n").at(-1) ?? "");
  // from-car: every path in the spec is the spec's, extra files too
  const specDir = join(tmp, "spec");
  write(join(specDir, "LICENSE-CC-BY-4.0.txt"), "CC BY 4.0");
  write(join(specDir, "spec.json"), JSON.stringify({ ...carOpts, packageDir: "../spec-pkg", car: { ...carOpts.car, localId: "spec-car" }, model: "../car/gt-x.glb", extraFiles: [{ from: "LICENSE-CC-BY-4.0.txt", to: "cars/spec-car/LICENSE-CC-BY-4.0.txt" }] }));
  const fromCar = tool("from-car", join(specDir, "spec.json"));
  check("from-car: the spec's extra files are found beside the spec", fromCar.status === 0 && existsSync(join(tmp, "spec-pkg", "cars", "spec-car", "LICENSE-CC-BY-4.0.txt")), (fromCar.stdout + fromCar.stderr).trim().split("\n").pop());

  // --- inspect: whether an Assetto Corsa folder will convert, reading it only ---
  const uv = spawnSync("uv", ["--version"], { encoding: "utf8" });
  const uvHere = !uv.error && uv.status === 0;
  const inspected = (dir: string, ...choices: string[]) => {
    const r = tool("inspect", dir, ...choices);
    const text = `${r.stdout}${r.stderr}`;
    return { code: r.status, text, last: text.split(/\r?\n/).filter((l) => /^(done|failed):/.test(l)).pop() ?? text.trim().split("\n").pop() ?? "" };
  };
  /** Every file under a folder with its size: what inspect must leave as it found it */
  const listing = (dir: string): string =>
    existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).map((e) => `${join(e.parentPath, e.name)}${e.isFile() ? `:${statSync(join(e.parentPath, e.name)).size}` : "/"}`).sort().join("\n") : "";
  // The circuits built in public/tracks/ named for what is inspected here, or for the porter's reading of a mod (another
  // import may be building others there meanwhile)
  const builtTracks = join(repo, "public", "tracks");
  const ours = () => (existsSync(builtTracks) ? readdirSync(builtTracks).filter((d) => /modimport_entry|testring|test_addon/i.test(d)).sort().join() : "");
  const tracksBefore = ours();
  const acRoot = join(tmp, "ac");
  // A car: its data unpacked, ui_car.json naming it a GT3, a plain model and two liveries
  const acCar = join(acRoot, "cars", "test_gt");
  for (const [f, text] of Object.entries(AC_CAR_DATA)) write(join(acCar, "data", f), text);
  write(join(acCar, "ui", "ui_car.json"), JSON.stringify({ name: "Test GT", class: "race", tags: ["gt3", "rwd"], year: 2019, author: "J. Doe", specs: { acceleration: "4.1s 0-100", topspeed: "260 km/h" } }));
  // A whole model with nothing in it: version 5, no textures, no materials, an empty root node
  const words = (...n: number[]) => Buffer.from(Int32Array.from(n).buffer);
  write(join(acCar, "test_gt.kn5"), Buffer.concat([Buffer.from("sc6969"), words(5, 0, 0, 1, 0, 0), Buffer.alloc(1 + 64, 1)]));
  for (const skin of ["red", "blue"]) write(join(acCar, "skins", skin, "preview.jpg"), "jpg");
  const carBefore = listing(acCar);
  const car1 = inspected(acCar);
  check("inspect, a car: it converts on the base its class chooses, exit 0", car1.code === 0 && /^done: test_gt converts: Test GT on .*amg-gt3/.test(car1.last), car1.last);
  check("... saying what its physics carry, what they leave out, and the drive", /physics: \d+ of the car's values carried onto amg-gt3, \d+ not/.test(car1.text) && /driven on a flat pad: 0–100 km\/h in [\d.]+ s \(ui_car.json says "4.1s 0-100"\)/.test(car1.text) && /2 liveries/.test(car1.last) && /no bank in sfx/.test(car1.text), car1.text.split("\n").filter((l) => /physics:|driven/.test(l)).join(" | "));
  check("... and leaves the folder as it found it", listing(acCar) === carBefore);
  // What the launcher reads of it, and the import's choices taken by the check too
  const finding = (text: string) => JSON.parse(/^car: (.*)$/m.exec(text)?.[1] ?? "{}") as Partial<CarFinding>;
  const found = finding(car1.text);
  check("... and one line for the launcher: its base, class, sound and liveries", found.base?.id === "amg-gt3" && found.class?.id === "gt3" && found.physics === "own" && found.ownSound === false && found.liveries?.join() === "blue,red", JSON.stringify(found));
  const chosen = inspected(acCar, "--base", "bmw-m1-procar", "--class", "classic", "--skip-fixes", "all", "--skins", "red", "--sound", "liana");
  const asChosen = finding(chosen.text);
  check("inspect with an import's choices: on the base and in the class chosen", chosen.code === 0 && asChosen.base?.id === "bmw-m1-procar" && asChosen.class?.id === "classic", chosen.last);
  const asBase = finding(inspected(acCar, "--no-physics").text);
  check("... and with none of its own physics", asBase.physics === "base" && asBase.base?.id === "amg-gt3", JSON.stringify(asBase));
  const badBase = inspected(acCar, "--base", "no-such-car");
  check("... a base there isn't: refused, exit 1", badBase.code === 1 && /--base no-such-car: the bases are/.test(badBase.text), badBase.last);

  // --- options: what the launcher offers a player ---
  const opts = tool("options");
  const offered = JSON.parse(opts.stdout) as ImportOptions;
  check("options: JSON alone, with every class, base, game car and fix", opts.status === 0 && offered.car.classes.map((c) => c.id).join() === MOD_CAR_CLASSES.join() && offered.car.bases.length === PHYSICS_BASES.length && offered.car.sounds.length === BUILT_IN_CAR_IDS.size && offered.car.fixes.join() === "brake-balance,idle,engine", `${offered.car.bases.length} bases, ${offered.car.sounds.length} sounds`);
  check("... each with a title, not its id", [...offered.car.classes, ...offered.car.bases, ...offered.car.sounds].every((c) => c.title && c.title !== c.id), [...offered.car.bases, ...offered.car.sounds].filter((c) => c.title === c.id).map((c) => c.id).join());
  check("... and each importer's version", Number.isInteger(offered.revisions["ac-car"]) && offered.revisions["ac-car"] >= 2, JSON.stringify(offered.revisions));
  // lods.ini naming a model the folder hasn't got, and no other: an incomplete install
  const noModel = join(acRoot, "cars", "test_nomodel");
  for (const [f, text] of Object.entries(AC_CAR_DATA)) write(join(noModel, "data", f), text);
  write(join(noModel, "data", "lods.ini"), "[LOD_0]\nFILE=body.kn5\n");
  const car2 = inspected(noModel);
  check("inspect, a car whose model isn't there: it won't convert, saying why, exit 1", car2.code === 1 && /^failed: test_nomodel won't convert: lods\.ini names body\.kn5/.test(car2.last), car2.last);
  // Neither a car nor a circuit
  const skinPack = join(acRoot, "cars", "test_skins");
  write(join(skinPack, "skins", "red", "livery.png"), "png");
  const pack1 = inspected(skinPack);
  check("inspect, a skin pack: not a car, in the car reader's words, exit 1", pack1.code === 1 && /won't convert: this folder holds only liveries \(skins\/\)/.test(pack1.last), pack1.last);
  const notes = join(acRoot, "notes");
  write(join(notes, "readme.txt"), "nothing here");
  const other = inspected(notes);
  check("inspect, a folder that is neither: it says so, exit 1", other.code === 1 && /neither an Assetto Corsa car .* nor a circuit .*: it holds readme\.txt/.test(other.last), other.last);
  if (!uvHere) console.log("SKIP  inspect, a circuit: no uv on this machine (the circuit porter runs on it)");
  else {
    // A circuit (verify-ac-track.ts's test ring): its own model, an AI lane, ui_track.json; a helicopter its models.ini places
    const ring = join(acRoot, "tracks", "testring");
    write(join(ring, "testring.kn5"), "sc6969");
    write(join(ring, "heli.kn5"), "sc6969");
    write(join(ring, "ai", "fast_lane.ai"), "lane");
    write(join(ring, "models.ini"), "[MODEL_0]\nFILE=testring.kn5\n\n[MODEL_1]\nFILE=heli.kn5\nPOSITION=10,50,0\n");
    write(join(ring, "ui", "ui_track.json"), JSON.stringify({ name: "Test Ring", country: "UK", city: "Somewhere", pitboxes: "18", length: "3.2 km", author: "J. Doe" }));
    write(join(ring, "readme.txt"), "Please do not upload this track anywhere without my permission.\n");
    const ringBefore = listing(ring);
    const track = inspected(ring);
    check("inspect, a circuit: it will convert, exit 0", track.code === 0 && /^done: testring will convert: 1 of 1 layout \(Test Ring: Full circuit\)/.test(track.last), track.last);
    check("... each value read or GUESSED, the models left out and why, the one placed, its lane", /read +name +Test Ring/.test(track.text) && /GUESSED +baseAltitudeM/.test(track.text) && /placed: heli\.kn5 — by models\.ini/.test(track.text) && /AI lane: has its own lane file, ai\/fast_lane\.ai/.test(track.text), track.text.split("\n").filter((l) => /left out|AI lane/.test(l)).join(" | "));
    check("... and its licence: personal use, as its readme asks", /FOR PERSONAL USE ONLY/.test(track.text));
    check("... and leaves the folder as it found it", listing(ring) === ringBefore);
    // An add-on for a circuit installed separately: a layout's settings and no models
    const addon = join(acRoot, "tracks", "test_addon");
    write(join(addon, "gp", "data", "cameras.ini"), "[CAMERA_0]\n");
    const add = inspected(addon);
    check("inspect, an add-on for a circuit installed separately: it won't convert, in the porter's words", add.code === 1 && /won't convert: "test_addon" is not a whole circuit/.test(add.last), add.last);
  }
  check("inspect writes no circuit into public/tracks", ours() === tracksBefore, ours());

  // The full force at the wheel, fitted on a RISE lap (lib/ffb-fit.ts): the game's fitted cars get their own back
  if (existsSync(DEFAULT_TRACK_FILE)) {
    const fits = await Promise.all(
      (["bmw-m1-procar", "ligier-jsp4"] as const).map(async (id) => ({ id, own: VEHICLE_MODELS[id].simProfile!.config.chassis.ffbReferenceNm ?? 600, fit: await fitFfbReference(VEHICLE_MODELS[id].simProfile!) })),
    );
    check(
      "the wheel's full force fitted on a RISE lap gives the game's fitted cars their own within 30 Nm",
      fits.every(({ own, fit }) => !("why" in fit) && Math.abs(fit.referenceNm - own) <= 30),
      fits.map(({ id, own, fit }) => `${id} ${"why" in fit ? fit.why : fit.referenceNm} (own ${own})`).join(", "),
    );
    // Without this copy's file: fetched from the launcher's own server (its site mirror), held in memory only
    const riseJson = readFileSync(DEFAULT_TRACK_FILE, "utf8");
    const mirror = createServer((req, res) => {
      if (req.url === RISE_TRACK_PATH) res.writeHead(200, { "content-type": "application/json" }).end(riseJson);
      else res.writeHead(404).end();
    });
    await new Promise<void>((ok) => mirror.listen(0, "127.0.0.1", ok));
    const site = `http://127.0.0.1:${(mirror.address() as AddressInfo).port}`;
    const fetched = await riseTrackData({ localFile: null, sites: [{ url: site, name: "the launcher's copy of the site" }] });
    check("RISE's data comes from the launcher's copy of the site when this copy has none", "raw" in fetched && fetched.from === "RISE Motordrome from the launcher's copy of the site" && fetched.raw.samples.length > 10, "why" in fetched ? fetched.why : fetched.from);
    const fromMirror = "raw" in fetched ? await fitFfbReference(VEHICLE_MODELS["ligier-jsp4"].simProfile!, fetched) : fetched;
    check("... and the fit on it is the same as on this copy's", !("why" in fromMirror) && fits.some((f) => f.id === "ligier-jsp4" && !("why" in f.fit) && f.fit.referenceNm === fromMirror.referenceNm), "why" in fromMirror ? fromMirror.why : String(fromMirror.referenceNm));
    const missing = await riseTrackData({ localFile: null, sites: [{ url: `${site}/nowhere`, name: "the launcher's copy of the site" }, { url: "http://127.0.0.1:9", name: "librecorsa.org" }] });
    mirror.close();
    const unfitted = await fitFfbReference(VEHICLE_MODELS["ligier-jsp4"].simProfile!, missing);
    check(
      "without it, the fit says why in plain words, and the import's line says the car keeps its base's force",
      "why" in unfitted && /couldn't be had: the launcher's copy of the site answered 404; librecorsa\.org couldn't be reached/.test(unfitted.why) && /^warning: Its wheel force isn't fitted, so it keeps its base's/.test(ffbWords(unfitted)),
      "why" in unfitted ? unfitted.why : "fitted",
    );
    const patched = withFfbReference({ config: { chassis: { totalMassKg: 900 } } }, 480) as { config: { chassis: Record<string, number> } };
    check("... and goes into the physics patch beside what it holds", patched.config.chassis.ffbReferenceNm === 480 && patched.config.chassis.totalMassKg === 900);
  } else console.log(`SKIP  the wheel's full-force fit (RISE Motordrome isn't here: ${DEFAULT_TRACK_FILE})`);

  // RISE's files are in no clone nor in the launcher: the drive checks lap it on its data all the same. Without that lap
  // a car that slides is never found out, and a Speed Dreams car wasn't imported at all
  const rise = await riseForFit();
  if ("why" in rise) console.log(`SKIP  the drive checks' lap of RISE (${rise.why})`);
  else {
    const drive = await driveCheck(VEHICLE_MODELS["ligier-jsp4"].simProfile!, { lap: true });
    check("the drive check laps RISE wherever its data comes from", drive.lap?.done === true && drive.lapWhy === undefined && drive.lap.lapS > 40, `${drive.lap?.lapS.toFixed(2)} s; ${drive.problems.join("; ")}`);
    const short = await riseShort();
    check("... and so does the Speed Dreams importer's", (short?.track.samples.length ?? 0) > 100);
  }

  rmSync(tmp, { recursive: true, force: true });
  if (failed) {
    console.log(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll mod tool checks passed");
})();
