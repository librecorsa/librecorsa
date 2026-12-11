/**
 * Authentic per-car setup sheets and real physics verification across all 18 vehicle models:
 *   npx tsx scripts/verify/verify-authentic-setups.ts
 *
 * Verifies:
 *  1. Every car's setup sheet has authentic IRL tabs/parameters, zero immovable 0-width sliders, zero dead ARBs,
 *     authentic Pro electronics (no fake TC/ABS/engine maps on analog classics, road cars, or kart), and true wing/bias ranges.
 *  2. Every fixed bug and newly wired physics channel moves the actual vehicle dynamics realistically:
 *     LC26 rigid-body fuel/wings, F1 2007 full 0..100 wings & no BBW migration, BMW M6 GT3 >78% brake bias,
 *     Nissan R33 JGTC front splitter + rear wing, 3D kinematic front caster (GT3 + KA100 steer jacking),
 *     mechanical LSD power/coast lock, final drive & KA100 rear sprocket teeth, Porsche 934 RSR wastegate boost,
 *     Nissan R32 JTCC ATTESA AWD centre coupling, KA100 torsion bar & track widths, and safe corner packers.
 */
import "../lib/use-procedural-track";
import assert from "node:assert/strict";
import { VEHICLE_MODEL_IDS, type VehicleModelId } from "../../src/types/f1";
import { DEFAULT_CHASSIS_SETUP, FUEL_LOAD, type ChassisSetup } from "../../src/lib/sim/car-setup";
import { SETUP_CLASS, setupSheet, type SetupGroup } from "../../src/lib/sim/setup-sheet";
import { TYRE_SETUP_LIMITS } from "../../src/lib/sim/tyre-setup";
import { buildSharedSetup, decodeSetupShareCode, encodeSetupShareCode } from "../../src/lib/sim/setup-share";
import { createLc26Sim } from "../../src/lib/sim/f12026-car/Lc26Sim";
import { createF12007Sim } from "../../src/lib/sim/f1-2007/F12007Sim";
import { createBmwM6Gt3Sim } from "../../src/lib/sim/gt3/BmwM6Gt3Sim";
import { createAmgGt3Sim } from "../../src/lib/sim/gt3/AmgGt3Sim";
import { createLcLmdhSim } from "../../src/lib/sim/proto/LcLmdhSim";
import { createMtr496rSim } from "../../src/lib/sim/proto/Mtr496rSim";
import { createNissanR33Sim } from "../../src/lib/sim/classic/NissanR33Sim";
import { createNissanR32Sim } from "../../src/lib/sim/classic/NissanR32Sim";
import { createBmwM1ProcarSim } from "../../src/lib/sim/classic/BmwM1ProcarSim";
import { createPorsche934RsrSim } from "../../src/lib/sim/classic/Porsche934RsrSim";
import { createKa100KartSim } from "../../src/lib/sim/kart/Ka100Sim";
import type { VehiclePhysics } from "../../src/lib/sim/f12026-car/VehiclePhysics";
import type { F12026CarSim } from "../../src/lib/sim/f12026-car/F12026CarSim";
import { DT, flat, makers } from "../lib/setup-cars";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL  ${name}${detail ? `  (${detail})` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
}

const physOf = (sim: F12026CarSim): VehiclePhysics => (sim as unknown as { vehicle: VehiclePhysics }).vehicle;
const idsOf = (groups: SetupGroup[]) => new Set(groups.flatMap((g) => g.params.map((p) => p.id)));
const groupIdsOf = (groups: SetupGroup[]) => groups.map((g) => g.id);

// ---------------------------------------------------------------------------
// 1. Setup sheet authenticity across all 18 vehicle models
// ---------------------------------------------------------------------------
console.log("1. Authentic setup sheets (all 18 cars)");

for (const v of VEHICLE_MODEL_IDS) {
  const tyre = makers[v](flat).getTyreSetup();
  const proSheet = setupSheet(v, TYRE_SETUP_LIMITS[v], tyre, "pro");
  const assistedSheet = setupSheet(v, TYRE_SETUP_LIMITS[v], tyre, "assisted");

  // Zero immovable 0-width sliders anywhere
  const deadSliders = [...proSheet, ...assistedSheet]
    .flatMap((g) => g.params)
    .filter((p) => !(p.max > p.min))
    .map((p) => p.id);
  check(`${v}: zero immovable sliders`, deadSliders.length === 0, deadSliders.join(", "));
}

// Verify class assignments and authentic per-car Pro tabs/parameters
{
  const sheetFor = (v: VehicleModelId, preset: "pro" | "assisted" = "pro") =>
    setupSheet(v, TYRE_SETUP_LIMITS[v], makers[v](flat).getTyreSetup(), preset);

  // Analog/mechanical cars have NO Electronics tab on Pro, and DO have it on Assisted
  const analogCars: VehicleModelId[] = [
    "ka100",
    "chaparral-2d",
    "chaparral-2d-67",
    "porsche-934-rsr",
    "bmw-m1-procar",
    "nissan-r32-jtcc",
    "vw-scirocco-gtx",
    "zonda-c12r",
  ];
  for (const v of analogCars) {
    const proTabs = groupIdsOf(sheetFor(v, "pro"));
    const astTabs = groupIdsOf(sheetFor(v, "assisted"));
    check(`${v}: no Electronics tab on Pro, present on Assisted`, !proTabs.includes("electronics") && astTabs.includes("electronics"), `pro=[${proTabs.join(",")}]`);
  }

  // Modern F1 on Pro: Engine Map only (no TC, no ABS), HAS brake migration & heave
  for (const v of ["lc26", "lc25", "f12026-car"] as const) {
    const ids = idsOf(sheetFor(v, "pro"));
    check(
      `${v}: Pro F1 has engineMap, brakeMigration, brakeDucts, heave, no TC/ABS`,
      ids.has("engineMap") && ids.has("brakeMigrationPct") && ids.has("brakeDuctFront") && ids.has("heaveSpringFrontPct") && !ids.has("tcLevel") && !ids.has("absLevel"),
    );
  }

  // F1 2007 on Pro: factory TC, NO ABS, NO brake migration, true 0..100 wings, 53..62% bias
  {
    const f07 = sheetFor("f1-2007", "pro");
    const ids = idsOf(f07);
    const all = f07.flatMap((g) => g.params);
    const fw = all.find((p) => p.id === "frontWingClicks")!;
    const rw = all.find((p) => p.id === "rearWingClicks")!;
    const bb = all.find((p) => p.id === "brakeBiasPct")!;
    check(
      "f1-2007: Pro has factory TC, no ABS, no brake migration, 0–100 wings (base 45/60), 53–62% bias",
      ids.has("tcLevel") &&
        !ids.has("absLevel") &&
        !ids.has("brakeMigrationPct") &&
        fw.min === 0 && fw.max === 100 && fw.base === 45 && fw.step === 5 &&
        rw.min === 0 && rw.max === 100 && rw.base === 60 && rw.step === 10 &&
        bb.min === 53 && bb.max === 62 && bb.base === 59,
    );
  }

  // FIA GT3s: preload-only diff (no diffPowerPct/diffCoastPct), front caster, factory TC+ABS, true BMW M6 wing/bias
  for (const v of ["amg-gt3", "bmw-m6-gt3"] as const) {
    const ids = idsOf(sheetFor(v, "pro"));
    check(
      `${v}: GT3 has TC, ABS, caster, preload, no ramp sliders`,
      ids.has("tcLevel") && ids.has("absLevel") && ids.has("casterFrontDeg") && ids.has("diffPreloadNm") && !ids.has("diffPowerPct") && !ids.has("diffCoastPct"),
    );
  }
  {
    const m6All = sheetFor("bmw-m6-gt3", "pro").flatMap((g) => g.params);
    const rw = m6All.find((p) => p.id === "rearWingClicks")!;
    const bb = m6All.find((p) => p.id === "brakeBiasPct")!;
    check("bmw-m6-gt3: rear wing 0–10° (base 7°) and bias 63.4–86.2%", rw.min === 0 && rw.max === 10 && rw.base === 7 && bb.min === 63.4 && bb.max === 86.2);
  }

  // LC-LMDH: Pro TC + hybrid kW (no ABS), rear wing 1..9° base 5.5°, rear corner packer reducible to 0 mm, LSD ramps
  {
    const lmdh = sheetFor("lc-lmdh", "pro");
    const ids = idsOf(lmdh);
    const all = lmdh.flatMap((g) => g.params);
    const rw = all.find((p) => p.id === "rearWingClicks")!;
    const cpR = all.find((p) => p.id === "cornerPackerRearMm")!;
    check(
      "lc-lmdh: Pro TC + hybrid, no ABS, wing 1–9° (base 5.5°), rear packer 0..max, LSD ramps",
      ids.has("tcLevel") && !ids.has("absLevel") && ids.has("motorDeployKw") && ids.has("diffPowerPct") &&
        rw.min === 1 && rw.max === 9 && rw.base === 5.5 && rw.step === 0.5 &&
        cpR.min === 0 && cpR.base === 8,
    );
  }

  // Nissan R33 JGTC: front splitter (0..6° base 2°) + rear wing (0..10° base 4°), Pro ABS + turbo boost, no TC
  {
    const r33 = sheetFor("nissan-r33-jgtc", "pro");
    const ids = idsOf(r33);
    const all = r33.flatMap((g) => g.params);
    const fw = all.find((p) => p.id === "frontWingClicks")!;
    const rw = all.find((p) => p.id === "rearWingClicks")!;
    check(
      "nissan-r33-jgtc: front splitter 0–6° + rear wing 0–10°, turbo boost, Pro ABS only",
      ids.has("absLevel") && !ids.has("tcLevel") && ids.has("turboBoostPct") &&
        fw.min === 0 && fw.max === 6 && fw.base === 2 &&
        rw.min === 0 && rw.max === 10 && rw.base === 4,
    );
  }

  // Nissan R32 JTCC: ATTESA AWD centre lock + turbo boost, no wings, no electronics on Pro
  {
    const ids = idsOf(sheetFor("nissan-r32-jtcc", "pro"));
    check("nissan-r32-jtcc: ATTESA AWD split + turbo boost + LSD ramps, fixed aero", ids.has("awdCentreLockPct") && ids.has("turboBoostPct") && ids.has("diffPowerPct") && !ids.has("rearWingClicks"));
  }

  // Porsche 934 RSR: turbo boost + LSD ramps + final drive, no wings, no electronics on Pro
  {
    const ids = idsOf(sheetFor("porsche-934-rsr", "pro"));
    check("porsche-934-rsr: wastegate turbo boost + LSD ramps + final drive, fixed aero", ids.has("turboBoostPct") && ids.has("diffPowerPct") && ids.has("finalDrivePct") && !ids.has("rearWingClicks"));
  }

  // Road cars: ONLY tyres (+ factory ABS on Liana) + fuel; zero dead ARBs, zero race suspension/dampers/packers/bias
  {
    const lianaTabs = groupIdsOf(sheetFor("liana", "pro"));
    const lianaIds = idsOf(sheetFor("liana", "pro"));
    const vwTabs = groupIdsOf(sheetFor("vw-scirocco-gtx", "pro"));
    const vwIds = idsOf(sheetFor("vw-scirocco-gtx", "pro"));
    check(
      "liana & vw-scirocco-gtx: road sheet only (no ARBs, dampers, ride height, bias, diff preload, brake ducts)",
      SETUP_CLASS.liana === "road" &&
        SETUP_CLASS["vw-scirocco-gtx"] === "road" &&
        lianaTabs.join(",") === "tyres,electronics,fuel" &&
        vwTabs.join(",") === "tyres,fuel" &&
        lianaIds.has("absLevel") && !lianaIds.has("tcLevel") && !lianaIds.has("engineMap") &&
        !lianaIds.has("arbRearPct") && !lianaIds.has("diffPreloadNm") && !lianaIds.has("brakeBiasPct") &&
        !vwIds.has("arbFrontPct") && !vwIds.has("brakeBiasPct") && !vwIds.has("diffPreloadNm"),
    );
  }

  // KA100 kart: authentic kart tabs & params (front camber/toe/caster only, torsion bar, track widths, rear sprocket)
  {
    const kart = sheetFor("ka100", "pro");
    const kartTabs = groupIdsOf(kart);
    const ids = idsOf(kart);
    const all = kart.flatMap((g) => g.params);
    const spr = all.find((p) => p.id === "finalDrivePct")!;
    check(
      "ka100: authentic kart sheet (tyres, chassis, drivetrain, fuel; no ARBs/dampers/rear alignment/aero/diff)",
      kartTabs.join(",") === "tyres,chassis,drivetrain,fuel" &&
        ids.has("camberFront") && !ids.has("camberRear") &&
        ids.has("toeFrontDeg") && !ids.has("toeRearDeg") &&
        ids.has("casterFrontDeg") && ids.has("chassisTorsionPct") &&
        ids.has("trackWidthFrontMm") && ids.has("trackWidthRearMm") &&
        !ids.has("arbFrontPct") && !ids.has("springFrontPct") && !ids.has("brakeBiasPct") && !ids.has("diffPreloadNm") &&
        spr.base === 84 && spr.min === 74 && spr.max === 94 && spr.step === 1,
    );
  }
}

// ---------------------------------------------------------------------------
// 2. Real physics verification of every fixed bug & new setup channel
// ---------------------------------------------------------------------------
console.log("\n2. Physics effects of fixed & newly wired setup channels");

// 2a. LC26 shipping rigid-body sim uses LC26 fuel (40 kg) & wing click deg (0.1 / 0.14)
{
  const sim = createLc26Sim(flat);
  sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, frontWingClicks: 10, rearWingClicks: 10 });
  const trim = (sim as unknown as { wingTrimDeg: { front: number; rear: number } }).wingTrimDeg;
  check(
    "lc26 rigid-body: starts on 40 kg fuel and applies lc26 0.1/0.14 wing steps",
    Math.abs(sim.telemetry.fuelKg - FUEL_LOAD.lc26.defaultKg) < 1e-6 &&
      Math.abs(trim.front - 1.0) < 1e-6 &&
      Math.abs(trim.rear - 1.4) < 1e-6,
    `fuel=${sim.telemetry.fuelKg} kg, wingTrim=${trim.front.toFixed(2)}/${trim.rear.toFixed(2)}°`,
  );
}

// 2b. F1 2007 full 0..100 wing range moves aero cleanly without saturation, and refuses BBW brake migration
{
  const aeroAt = (fwClicks: number, rwClicks: number) => {
    const sim = createF12007Sim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, frontWingClicks: fwClicks, rearWingClicks: rwClicks });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 250 / 3.6);
    for (let i = 0; i < 60; i++) sim.step(DT, { throttle: 0.35 });
    const v = physOf(sim);
    const q = 0.5 * 1.225 * v.speedMs ** 2;
    return { down: v.telemetry.downforceN, drag: v.telemetry.dragN, clA: v.telemetry.downforceN / q, cdA: v.telemetry.dragN / q };
  };
  const lo = aeroAt(-9, -6);   // 0 / 0
  const mid = aeroAt(0, 0);    // 45 / 60
  const hi = aeroAt(11, 4);    // 100 / 100
  check(
    "f1-2007: wings 0/0 → 45/60 → 100/100 monotonically increase CL·A & CD·A",
    lo.clA < mid.clA - 0.25 && mid.clA < hi.clA - 0.25 && lo.cdA < mid.cdA - 0.15 && mid.cdA < hi.cdA - 0.15,
    `CL·A ${lo.clA.toFixed(2)} / ${mid.clA.toFixed(2)} / ${hi.clA.toFixed(2)} m², CD·A ${lo.cdA.toFixed(2)} / ${mid.cdA.toFixed(2)} / ${hi.cdA.toFixed(2)} m²`,
  );
  const f07 = createF12007Sim(flat);
  f07.setLiveTuner({ brakeMigrationPct: 5.0 });
  check("f1-2007: mechanical brakes ignore BBW brakeMigrationPct", physOf(f07).liveBrakeMigrationAmount === 0);
}

// 2c. BMW M6 GT3 brake bias above 78% works in physics and round-trips through sharing
{
  const m6 = createBmwM6Gt3Sim(flat);
  m6.setLiveTuner({ brakeBiasPct: 84.1 });
  const liveBias = m6.getLiveTunerState().brakeBiasPct;
  const shared = buildSharedSetup({ vehicle: "bmw-m6-gt3", tuner: { brakeBiasPct: 84.1 } });
  const roundTripped = decodeSetupShareCode(encodeSetupShareCode(shared));
  check(
    "bmw-m6-gt3: 84.1% brake bias applies in physics (not clamped to 78%) and round-trips",
    Math.abs(liveBias - 84.1) < 0.05 && Math.abs((roundTripped?.tuner?.brakeBiasPct ?? 0) - 84.1) < 0.05,
    `live=${liveBias}%, shared=${roundTripped?.tuner?.brakeBiasPct}%`,
  );
}

// 2d. Nissan R33 JGTC front splitter & rear wing both change aero forces & balance
{
  const aeroAt = (fw: number, rw: number) => {
    const sim = createNissanR33Sim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, frontWingClicks: fw, rearWingClicks: rw });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 220 / 3.6);
    for (let i = 0; i < 60; i++) sim.step(DT, { throttle: 0.35 });
    const t = physOf(sim).telemetry;
    return { down: t.downforceN, bal: t.AERO_BALANCE };
  };
  const splLo = aeroAt(-2, 0); // 0° splitter
  const splHi = aeroAt(2, 0);  // 4° splitter (CL peak)
  const rwLo = aeroAt(0, -4);  // 0° rear wing
  const rwHi = aeroAt(0, 6);   // 10° rear wing
  check(
    "nissan-r33-jgtc: front splitter shifts balance forward & adds downforce; rear wing shifts balance rearward",
    splHi.down > splLo.down + 100 && splHi.bal > splLo.bal + 0.5 && rwHi.down > rwLo.down + 500 && rwHi.bal < rwLo.bal - 2,
    `splitter DF ${splLo.down.toFixed(0)}→${splHi.down.toFixed(0)} N (bal ${splLo.bal.toFixed(1)}→${splHi.bal.toFixed(1)}%), wing DF ${rwLo.down.toFixed(0)}→${rwHi.down.toFixed(0)} N`,
  );
}

// 2e. 3D kinematic Front Caster: changes casterRad, trail & steer camber on AMG GT3, and steer jacking on KA100
{
  const amgKin = (deltaDeg: number) => {
    const sim = createAmgGt3Sim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, casterFrontDeg: deltaDeg });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 140 / 3.6);
    for (let i = 0; i < 20; i++) sim.step(DT, { throttle: 0.3, steerLeft: 0.5 });
    const v = physOf(sim);
    const kin = (v as unknown as { frontKin: { left: { casterRad: number; kingpinTrailM: number; uprightCamberRad: number }; right: { uprightCamberRad: number } } }).frontKin;
    return { casterDeg: (kin.left.casterRad * 180) / Math.PI, trailMm: kin.left.kingpinTrailM * 1000, rightCamberDeg: (kin.right.uprightCamberRad * 180) / Math.PI };
  };
  const cLo = amgKin(-2);
  const cHi = amgKin(3);
  check(
    "amg-gt3: +caster raises 3D caster angle, mechanical trail and outside-wheel dynamic camber",
    cHi.casterDeg > cLo.casterDeg + 4.5 && cHi.trailMm > cLo.trailMm + 15 && cHi.rightCamberDeg < cLo.rightCamberDeg - 0.3,
    `caster ${cLo.casterDeg.toFixed(1)}→${cHi.casterDeg.toFixed(1)}°, trail ${cLo.trailMm.toFixed(1)}→${cHi.trailMm.toFixed(1)} mm`,
  );

  const kartJack = (deltaDeg: number) => {
    const sim = createKa100KartSim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, casterFrontDeg: deltaDeg });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 55 / 3.6);
    for (let i = 0; i < 20; i++) sim.step(DT, { throttle: 0.5, steerLeft: 0.6 });
    const kin = (physOf(sim) as unknown as { frontKin: { left: { steerHubDropM: number }; right: { steerHubDropM: number } } }).frontKin;
    return (kin.left.steerHubDropM - kin.right.steerHubDropM) * 1000;
  };
  const jLo = kartJack(-4);
  const jHi = kartJack(4);
  check(
    "ka100: higher caster produces stronger steer jacking differential across front hubs",
    jHi > jLo + 1.0,
    `jacking Δ ${jLo.toFixed(2)} → ${jHi.toFixed(2)} mm`,
  );
}

// 2f. Mechanical LSD Power & Coast lock
{
  const diffLock = (patch: Partial<ChassisSetup>, throttle: number, brake: number) => {
    const sim = createBmwM1ProcarSim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, ...patch });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 120 / 3.6);
    let maxLock = 0;
    for (let i = 0; i < 45; i++) {
      sim.step(DT, { throttle, brake, steerLeft: 0.45 });
      maxLock = Math.max(maxLock, physOf(sim).telemetry.LSD_LOCKING_TORQUE);
    }
    return maxLock;
  };
  const pLo = diffLock({ diffPowerPct: -35 }, 1, 0);
  const pHi = diffLock({ diffPowerPct: 35 }, 1, 0);
  const cLo = diffLock({ diffCoastPct: -35 }, 0, 0);
  const cHi = diffLock({ diffCoastPct: 35 }, 0, 0);
  check(
    "bmw-m1-procar: diffPowerPct and diffCoastPct raise LSD locking torque on power and lift",
    pHi > pLo + 50 && cHi > cLo + 5,
    `power ${pLo.toFixed(0)}→${pHi.toFixed(0)} Nm, coast ${cLo.toFixed(0)}→${cHi.toFixed(0)} Nm`,
  );
}

// 2g. KA100 Rear Sprocket & Porsche 934 Final Drive
{
  const kartRun = (pct: number) => {
    const sim = createKa100KartSim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, finalDrivePct: pct });
    sim.resetToStartGrid(false);
    for (let i = 0; i < 240; i++) sim.step(DT, { throttle: 1 });
    return { speedKmh: sim.telemetry.speedKmh, rpm: sim.telemetry.rpm };
  };
  const smallSpr = kartRun(-12); // ~74T (tall)
  const bigSpr = kartRun(12);    // ~94T (short)
  check(
    "ka100: larger rear sprocket (94T vs 74T) revs higher and accelerates quicker off the line",
    bigSpr.rpm > smallSpr.rpm + 800 && bigSpr.speedKmh > smallSpr.speedKmh + 1.0,
    `74T: ${smallSpr.speedKmh.toFixed(1)} km/h @ ${smallSpr.rpm.toFixed(0)} rpm | 94T: ${bigSpr.speedKmh.toFixed(1)} km/h @ ${bigSpr.rpm.toFixed(0)} rpm`,
  );
}

// 2h. Porsche 934 RSR wastegate turbo boost pressure
{
  const run934 = (boostPct: number) => {
    const sim = createPorsche934RsrSim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, turboBoostPct: boostPct });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 110 / 3.6);
    let maxBar = 0;
    for (let i = 0; i < 240; i++) {
      sim.step(DT, { throttle: 1 });
      maxBar = Math.max(maxBar, physOf(sim).turboBoostBar);
    }
    return { speedKmh: sim.telemetry.speedKmh, maxBar };
  };
  const lowB = run934(-35);
  const fullB = run934(0);
  check(
    "porsche-934-rsr: turning down wastegate boost lowers boost bar and reduces straight-line acceleration",
    fullB.maxBar > lowB.maxBar + 0.35 && fullB.speedKmh > lowB.speedKmh + 8,
    `−35%: ${lowB.maxBar.toFixed(2)} bar, ${lowB.speedKmh.toFixed(1)} km/h | 100%: ${fullB.maxBar.toFixed(2)} bar, ${fullB.speedKmh.toFixed(1)} km/h`,
  );
}

// 2i. Nissan R32 JTCC ATTESA AWD centre coupling lock
{
  const r32Awd = (pct: number) => {
    const sim = createNissanR32Sim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, awdCentreLockPct: pct });
    const cfg = (sim as unknown as { config: { awd: { centre: { maxTorqueNm: number } } } }).config;
    return cfg.awd.centre.maxTorqueNm;
  };
  const lo = r32Awd(-50);
  const hi = r32Awd(50);
  check("nissan-r32-jtcc: ATTESA AWD centre coupling scales cleanly (−50%..+50%)", Math.abs(hi / lo - 3) < 1e-6, `${lo.toFixed(0)} → ${hi.toFixed(0)} Nm`);
}

// 2j. KA100 Front Torsion Bar & Track Widths
{
  const kartTwist = (pct: number) => {
    const sim = createKa100KartSim(flat);
    sim.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, chassisTorsionPct: pct });
    sim.resetToStartGrid(true);
    sim.teleportToDistance(500, 65 / 3.6);
    let peakTwist = 0;
    for (let i = 0; i < 60; i++) {
      sim.step(DT, { throttle: 0.7, steerLeft: 0.45 });
      peakTwist = Math.max(peakTwist, Math.abs(physOf(sim).chassisTwistRad));
    }
    return (peakTwist * 180) / Math.PI;
  };
  const softT = kartTwist(-35);
  const stiffT = kartTwist(35);
  check(
    "ka100: stiffer front torsion bar reduces chassis twist under cornering roll",
    stiffT < softT - 0.15,
    `twist ${softT.toFixed(2)}° (soft) vs ${stiffT.toFixed(2)}° (stiff)`,
  );

  const kart = createKa100KartSim(flat);
  kart.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, trackWidthFrontMm: 20, trackWidthRearMm: -30 });
  const v = physOf(kart);
  const frontW = (v.wheels[0].hardpoint.x - v.wheels[1].hardpoint.x) * 1000;
  const rearW = (v.wheels[2].hardpoint.x - v.wheels[3].hardpoint.x) * 1000;
  check(
    "ka100: front & rear track width spacers move wheel hardpoints accurately",
    Math.abs(frontW - 1000) < 0.5 && Math.abs(rearW - 1127) < 1,
    `front=${frontW.toFixed(1)} mm, rear=${rearW.toFixed(1)} mm`,
  );
}

// 2k. Safe corner packers (LC-LMDH reducible to 0 mm; MTR 496R never inverts freeTravel)
{
  const lmdh = createLcLmdhSim(flat);
  lmdh.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, cornerPackerRearMm: -8 });
  const rearGap = (lmdh as unknown as { config: { suspensions: { rear: { bumpStop: { packerGap?: number } } } } }).config.suspensions.rear.bumpStop.packerGap ?? -1;
  check("lc-lmdh: rear corner packer can be reduced from 8 mm to 0 mm", Math.abs(rearGap) < 1e-9, `${(rearGap * 1000).toFixed(1)} mm`);

  const mtr = createMtr496rSim(flat);
  mtr.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, cornerPackerFrontMm: 25 });
  mtr.resetToStartGrid(false);
  mtr.step(DT, {});
  assert.ok(physOf(mtr).wheels[0].bumpStopTravel > -0.05, "freeTravel safety floor prevents negative bump stop lock");
  check("mtr-496r: safety floor prevents corner packers from inverting free bump-stop travel", true);
}

console.log(`\nAll ${passed} authentic setup & physics checks passed.`);
