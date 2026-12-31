/**
 * The page's displays read V4's car, not the TS car's own step, for the values that step worked out: the TS car's record
 * beside it judges another copy of the drive, and once it stops stepping it holds what it last had.
 *
 *  1. The bridge, given a V4 frame over a TS record with other values: the drawn tyres' grain and blister and the braking
 *     guide's mass are V4's, whatever the record says, and the record is left as it was
 *  2. The car's heading against the road, from V4's rotation: the TS car's measure
 *  3. The motor's push, the Boost, the Automatic Overtake and the guide's grip from V4's frame: the lamps and the pad
 *     read V4's, the Overtake lamp says "in use" while the Automatic Overtake fires, and a frame without them (all 0)
 *     turns nothing on and leaves the guide's grip alone
 *  4. The page takes each of these from V4 (drive-session.ts, v4-session-adapter.ts)
 *
 *   npx tsx scripts/verify/verify-v4-readers.ts
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { ersButtons } from "../../src/components/hud/ers-buttons";
import { HUD_FLAG, HUD_OVERTAKE_STATE } from "../../src/lib/sim/transport/abi";
import { headingErrorRad } from "../../src/lib/v4-readers";
import { V4VisualBridge, type V4HudRaw, type V4HudReadings, type V4PoseLike, type V4VisualBase } from "../../src/lib/v4-visual-bridge";
import type { CarTelemetry } from "@/types/f1";

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? `  [${detail}]` : ""}`);
  if (!ok) failures++;
}

// ---- 1. the bridge

const pose = {
  speedKmh: 100, rpm: 6000, gear: 3, throttle: 0.5, brake: 0, steerAngle: 0, activeAeroMode: 0,
  brakeDiscTempC: new Float32Array(4), wheelSpinRad: new Float32Array(4), wheelHubY: new Float32Array(4), surfaceCodes: new Uint8Array(4),
  wheelSlipNorm: new Float32Array(4), vel: new Float32Array(3),
} as unknown as V4PoseLike;
const raw = { simTimeS: 1, flagBits: 0 } as V4HudRaw;
const hud = { mgukPowerKw: 0, ersBatteryPercent: 50, fuelKg: 42, tireGrainLevel: [0.1, 0.2, 0.3, 0.4], tireBlisterLevel: [0.5, 0.6, 0.7, 0.8] } as V4HudReadings;
/** The TS car's record, its own drive's */
const record = () => ({ fuelKg: 99, tireGrainLevel: [0.9, 0.9, 0.9, 0.9], tireBlisterLevel: [0.9, 0.9, 0.9, 0.9], guideMassKg: 1234 }) as unknown as CarTelemetry;

function drawn(bridge: V4VisualBridge, telemetry: CarTelemetry, dryMassKg: number | undefined): CarTelemetry {
  const base: V4VisualBase = { telemetry, maxSteerAngleRad: 0.4, dryMassKg };
  bridge.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, base, null, 1 / 60, hud, raw);
  return bridge.telemetry!;
}

console.log("1. the bridge");
{
  const bridge = new V4VisualBridge();
  const tel = record();
  const before = JSON.stringify(tel);
  const t = drawn(bridge, tel, 800);
  check("grain is V4's", JSON.stringify(t.tireGrainLevel) === "[0.1,0.2,0.3,0.4]", JSON.stringify(t.tireGrainLevel));
  check("blister is V4's", JSON.stringify(t.tireBlisterLevel) === "[0.5,0.6,0.7,0.8]", JSON.stringify(t.tireBlisterLevel));
  check("the braking guide's mass is the car's dry mass and V4's fuel", t.guideMassKg === 842, String(t.guideMassKg));
  check("the TS record is left as it was", JSON.stringify(tel) === before);
  tel.tireGrainLevel = [0, 0, 0, 0];
  tel.tireBlisterLevel = [0, 0, 0, 0];
  tel.guideMassKg = 1;
  check(
    "a change of the record reaches none of them",
    t.tireGrainLevel![3] === 0.4 && t.tireBlisterLevel![3] === 0.8 && t.guideMassKg === 842
  );
  const plain = drawn(new V4VisualBridge(), record(), undefined);
  check("without the car's dry mass the mass is the record's, not a guess", plain.guideMassKg === 1234, String(plain.guideMassKg));
  // The loads of a car standing on its weight: 1 g by V4's mass, not by the record's
  const weight = (842 * 9.81) / 4;
  const loaded = { ...hud, wheelLoadsN: [weight, weight, weight, weight] } as V4HudReadings;
  const g = new V4VisualBridge();
  g.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { telemetry: record(), maxSteerAngleRad: 0.4, dryMassKg: 800 }, null, 1 / 60, loaded, raw);
  check("the vertical g is the loads over V4's weight", Math.abs(g.telemetry!.verticalG - 1) < 1e-3, String(g.telemetry!.verticalG));
}

// ---- 2. the heading against the road

console.log("2. the heading against the road");
{
  // The road heads +Z, its binormal +X: a car turned toward +X reads positive
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.2);
  const along = headingErrorRad(q, { x: 0, z: 1 }, { x: 1, z: 0 });
  check("turned 0.2 rad toward the binormal reads +0.2", Math.abs(along - 0.2) < 1e-9, String(along));
  let worst = 0;
  const forward = new THREE.Vector3();
  for (let i = 0; i < 200; i++) {
    const car = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.1 * Math.sin(i), i * 0.37, 0.15 * Math.cos(i), "YXZ"));
    const tan = new THREE.Vector3(Math.sin(i * 0.11), 0, Math.cos(i * 0.11));
    const bin = new THREE.Vector3(tan.z, 0, -tan.x);
    forward.set(0, 0, 1).applyQuaternion(car);
    // (F12026CarSim's own measure)
    const want = Math.atan2(forward.x * bin.x + forward.z * bin.z, forward.x * tan.x + forward.z * tan.z);
    worst = Math.max(worst, Math.abs(headingErrorRad(car, tan, bin) - want));
  }
  check("rolled, pitched and turned: the TS car's measure", worst < 1e-9, String(worst));
}

// ---- 3. the motor and the guide's grip

console.log("3. the motor and the guide's grip");
{
  /** The TS car's record says the opposite of every flag */
  const tsSays = (on: boolean) =>
    ({ manualOverrideActive: on, ersBoostActive: on, overtakeAuto: on, overtakeInUse: on, overtakeAvailable: on, overtakeRace: true, lowGrip: false, guideGrip: 0.77 }) as unknown as CarTelemetry;
  const frame = (flagBits: number, state: number, guideGrip: number, tel: CarTelemetry, rules2026: boolean) => {
    const bridge = new V4VisualBridge();
    bridge.update(pose, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { telemetry: tel, maxSteerAngleRad: 0.4, rules2026 }, null, 1 / 60, hud, { simTimeS: 1, flagBits, overtakeState: state, guideGrip } as V4HudRaw);
    return bridge.telemetry!;
  };
  const off = frame(0, HUD_OVERTAKE_STATE.AVAILABLE, 0.9, tsSays(true), true);
  check("no flag: no push, no Boost, no Automatic Overtake, whatever the TS car says", off.manualOverrideActive === false && off.ersBoostActive === false && off.overtakeAuto === false && off.overtakeInUse === false);
  const push = frame(HUD_FLAG.MOTOR_PUSH, HUD_OVERTAKE_STATE.AVAILABLE, 0.9, tsSays(false), true);
  check("MOTOR_PUSH alone is the push", push.manualOverrideActive === true && push.ersBoostActive === false && push.overtakeAuto === false);
  const boost = frame(HUD_FLAG.ERS_BOOST, HUD_OVERTAKE_STATE.AVAILABLE, 0.9, tsSays(false), true);
  check("ERS_BOOST alone is the Boost", boost.ersBoostActive === true && boost.manualOverrideActive === false);
  // The case the lamp fix left: V4's state says only whether the driver's press is in use
  const auto = frame(HUD_FLAG.OVERTAKE_AUTO, HUD_OVERTAKE_STATE.AVAILABLE, 0.9, tsSays(false), true);
  const lamps = ersButtons({ ...auto, overtakeRace: true, lowGrip: false } as CarTelemetry);
  check("while the Automatic Overtake fires the lamp says so, not \"available\"", auto.overtakeInUse === true && auto.overtakeAuto === true && lamps.overtake === "auto", String(lamps.overtake));
  const older = frame(HUD_FLAG.MOTOR_PUSH, HUD_OVERTAKE_STATE.NONE, 0.9, tsSays(false), false);
  check("off the 2026 rules there is no Boost reading (the lamps tell the cars apart by it)", older.ersBoostActive === undefined && older.manualOverrideActive === true);
  check("the guide's grip is V4's", off.guideGrip === 0.9, String(off.guideGrip));
  for (const sent of [0, NaN]) {
    const none = frame(0, HUD_OVERTAKE_STATE.NONE, sent, tsSays(false), true);
    check(`a guide grip of ${sent} is not sent: the record's stays, never 0`, none.guideGrip === 0.77, String(none.guideGrip));
  }
}

// ---- 4. the page

console.log("4. the page");
{
  const page = readFileSync("src/lib/drive-session.ts", "utf8");
  const adapter = readFileSync("src/lib/v4-session-adapter.ts", "utf8");
  // (which mass that is, every car: verify-v4-car-mass)
  check("the adapter gives the bridge the car's dry mass", adapter.includes("vb.dryMassKg = this.spawnedMassKg ?? config?.chassis.totalMassKg;"));
  check("and whether it runs the 2026 rules", adapter.includes('vb.rules2026 = config ? config.ers.regulations === "f1-2026" : undefined;'));
  check("the braking guide's grip on a wet road is the driven car's", page.includes("? 1 : drivenTel().guideGrip;"));
  check("the braking guide's mass is the driven car's", page.includes("{ grip: guideGrip, massKg: drivenTel().guideMassKg }"));
  check("on autopilot the target corner speed is worked out where V4's car is", page.includes("if (!t.aiAutopilot || v4Reads()) t.targetCornerSpeedKmh ="));
  check("the heading against the road is V4's car's", page.includes("v4CarTel.headingErrorRad = headingErrorRad(v4Quat, here.tangent, here.binormal);"));
  check("/boost asks V4's store while V4 drives", page.includes("if (v4Reads() ? drivenTel().ersBatteryPercent > 0 : physics.activateBoostOverride()) setLatch(true);"));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
