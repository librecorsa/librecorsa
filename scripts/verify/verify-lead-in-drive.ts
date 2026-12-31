/**
 * The lead-in driven on V4 (src/lib/sim/lead-in-drive.ts): V4's AI driver takes the player's car to the flying lap's
 * start while the HUD counts, and the driver takes it over moving at GO.
 *
 *   npx tsx scripts/verify/verify-lead-in-drive.ts
 *
 * - The hand-over at GO: the pedals and a wheel's steering pass from the AI's to the driver's without a step; a stick's
 *   and the keys' steering go as they are (the sim turns to them from where the AI left the wheel).
 * - The run-up's phases: held until the AI has the car, counted in the sim's steps, started over on a new car, drawn
 *   instead where the AI cannot have it.
 * - On the real st build (as /play starts it, on RISE Motordrome Short; skipped without the build or the circuit): the
 *   car is driven through the count, it reaches GO in the same state whatever the frame rate, the AI comes off on its
 *   own step, nothing steps at GO, and the car is on the road and off the barriers when the driver takes it.
 * - drive-session.ts keeps what the AI does before GO from the player.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { LEAD_IN_HANDOVER_S, LEAD_IN_S, LeadIn } from "../../src/lib/sim/lead-in";
import { handOverInputs, LEAD_IN_ARM_S, LEAD_IN_STEPS, LeadInDrive, type LeadInDriver, type LeadInV4 } from "../../src/lib/sim/lead-in-drive";
import { FIXED_DT_S } from "../../src/lib/sim/transport/abi";
import { type CarState, startLeadInRig, type LeadInRig } from "../lib/v4-lead-in-rig";
import { loadCircuit, loadGlueFiles } from "../physics/lib/v4-headless";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 60;

function handOver(): void {
  console.log("The hand-over at GO");
  const lead = new LeadIn();
  check("no lead-in: the inputs are all the driver's", lead.driverShare === 1);
  lead.start();
  check("while it counts none of them are", lead.driverShare === 0);
  let go = false;
  while (!go) go = lead.update(DT);
  const ai = { throttle: 0.9, brake: 0.1, steer: -0.2 };
  const wheel = { throttle: 0.2, brake: 0, analogSteer: 0.15, steerRim: true };
  const sent: { throttle: number; analogSteer: number }[] = [];
  let shareAt = 0;
  for (let t = 0; t < LEAD_IN_HANDOVER_S + 3 * DT; t += DT) {
    const out = handOverInputs(wheel, ai, lead.driverShare);
    sent.push({ throttle: out.throttle!, analogSteer: out.analogSteer! });
    shareAt = lead.driverShare;
    lead.update(DT);
  }
  const step = (key: "throttle" | "analogSteer") => Math.max(...sent.slice(1).map((s, i) => Math.abs(s[key] - sent[i][key])));
  check("starts at the AI's pedals and steering", Math.abs(sent[0].throttle - ai.throttle) < 0.02 && Math.abs(sent[0].analogSteer - ai.steer) < 0.02);
  check(`ends at the driver's after ${LEAD_IN_HANDOVER_S} s`, shareAt === 1 && sent.at(-1)!.throttle === wheel.throttle && sent.at(-1)!.analogSteer === wheel.analogSteer);
  check("without a step (60 Hz)", step("throttle") < 0.1 * 0.7 + 1e-9 && step("analogSteer") < 0.1 * 0.35 + 1e-9, `throttle ${step("throttle").toFixed(3)}, steering ${step("analogSteer").toFixed(3)}`);
  const pad = handOverInputs({ throttle: 1, padSteer: 0.5 }, ai, 0);
  check("a stick that steers goes as it is, its pedals fade", pad.padSteer === 0.5 && pad.analogSteer === undefined && pad.throttle === ai.throttle);
  const centred = [0, 0.5, 0.999].map((share) => handOverInputs({ throttle: 1, padSteer: 0 }, ai, share).analogSteer!);
  check("a centred stick's wheel unwinds from the AI's angle", centred[0] === ai.steer && Math.abs(centred[1] - ai.steer / 2) < 1e-9 && Math.abs(centred[2]) < 0.001);
}

async function phases(): Promise<void> {
  console.log("The run-up's phases");
  let spawns = 1;
  let settled = false;
  let drives = false;
  let refuses = false;
  let steps = 1000;
  let counted: number | null = null;
  const v4: LeadInV4 = {
    get spawnSettled() {
      return settled;
    },
    failed: null,
    get spawns() {
      return spawns;
    },
    simSteps: () => steps,
    handBackAfter: (n) => {
      counted = n;
      return Promise.resolve(steps);
    },
  };
  const driver: LeadInDriver = { drivesPlayer: () => drives, refusesPlayer: () => refuses };
  const d = new LeadInDrive();
  d.start(60);
  let out = "ok";
  for (let t = 0; t < 2 * LEAD_IN_ARM_S; t += DT) if (out === "ok") out = d.frame(v4, driver, DT);
  check("waits for the car without giving up", out === "ok" && d.phase === "arming");
  settled = true;
  d.frame(v4, driver, DT);
  check("asks for no steps until the AI has the car", counted === null);
  drives = true;
  d.frame(v4, driver, DT);
  check(`then has the sim count ${LEAD_IN_S} s of steps`, counted === LEAD_IN_STEPS && LEAD_IN_STEPS * FIXED_DT_S === LEAD_IN_S);
  await Promise.resolve();
  {
    check("and the countdown runs on them", d.phase === "counting");
    steps += 500;
    const first = d.elapsedS(v4);
    check("by the sim's time, not the frames'", Math.abs(first - 1) < 1e-9 && d.elapsedS(v4) === 0);
    const sent = d.inputs({ throttle: 1, analogSteer: 0.5 }, { throttle: 0.6, brake: 0.2, steering: -0.3 }, 0);
    check("the AI's own pedals and steering are what the sim is sent", sent?.throttle === 0.6 && sent.brake === 0.2 && sent.analogSteer === -0.3 && sent.steerRim === true);
    spawns++;
    check("a car spawned anew mid-count starts it over", d.frame(v4, driver, DT) === "restart");
    refuses = true;
    drives = false;
    d.start(60);
    check("a car the AI cannot have gets the drawn run-up", d.frame(v4, driver, DT) === "failed");
    refuses = false;
    d.start(60);
    out = "ok";
    let waited = 0;
    for (; out === "ok" && waited < 2 * LEAD_IN_ARM_S; waited += DT) out = d.frame(v4, driver, DT);
    check("and so does one it has not taken in time", out === "failed" && Math.abs(waited - LEAD_IN_ARM_S) < 0.1, `after ${waited.toFixed(1)} s`);
  }
}

interface Run {
  go: CarState;
  /** The car at each frame of the count */
  count: CarState[];
  /** ... and from GO's frame on */
  after: CarState[];
}

async function attempt(rig: LeadInRig, frameS: (i: number) => number, throttleAfter = 0, put: () => unknown = rig.putDown): Promise<Run> {
  let go = null as CarState | null;
  rig.onHandBack((s) => (go ??= s));
  put();
  const count: CarState[] = [];
  const after: CarState[] = [];
  let out = false;
  for (let i = 0; i < 4000; i++) {
    const dt = out ? DT : frameS(i);
    if (await rig.frame(dt, { throttle: throttleAfter })) out = true;
    if (rig.tel && rig.drive.phase !== "arming") (out ? after : count).push(rig.tel);
    if (out && after.length >= 30) break;
  }
  rig.onHandBack(null);
  if (!go) throw new Error(`no hand-back (${rig.drive.phase}): ${rig.warnings.join("; ")}`);
  return { go, count, after };
}

async function onV4(): Promise<void> {
  console.log("On the real sim");
  const circuit = existsSync(path.resolve(loadGlueFiles.wasm)) ? loadCircuit("rwanda_official_short") : null;
  if (!circuit) return void console.log("  SKIP  needs public/wasm (scripts/build-wasm.sh) and RISE Motordrome Short (npm run fetch-dev-content)");
  const rig = await startLeadInRig(circuit, "lc26");
  const todayS = rig.car.sMeters;
  const todayKmh = rig.car.telemetry.speedMs * 3.6;
  const first = await attempt(rig, () => DT);
  const second = await attempt(rig, (i) => (i % 7 === 0 ? 1 / 30 : 1 / 144));
  await rig.close();
  const fresh = await startLeadInRig(circuit, "lc26");
  const third = await attempt(fresh, () => 1 / 90);
  const fourth = await attempt(fresh, () => DT, 0);
  // (a corner whose practice starts with the wheel still turned)
  const corner = await attempt(fresh, () => DT, 0, () => fresh.putCorner(10));
  await fresh.close();
  const manual = await startLeadInRig(circuit, "lc26", { manualGears: true });
  const stick = await attempt(manual, () => DT);
  await manual.close();

  const span = (v: number[]) => Math.max(...v) - Math.min(...v);
  const c = first.count;
  check("driven, not held: its speed climbs", span(c.map((s) => s.speedKmh)) > 20, `${c[0].speedKmh.toFixed(0)} to ${c.at(-1)!.speedKmh.toFixed(0)} km/h`);
  check("... it covers the road", Math.hypot(c.at(-1)!.x - c[0].x, c.at(-1)!.z - c[0].z) > 80, `${Math.hypot(c.at(-1)!.x - c[0].x, c.at(-1)!.z - c[0].z).toFixed(0)} m`);
  check("... it rolls, pitches and is steered", span(c.map((s) => s.rollRad)) > 0.005 && span(c.map((s) => s.pitchRad)) > 0.005 && span(c.map((s) => s.steer)) > 0.01);
  check("GO comes near today's place and speed", Math.abs(first.go.s - todayS) < 20 && Math.abs(first.go.speedKmh - todayKmh) < 0.1 * todayKmh, `${(first.go.s - todayS).toFixed(1)} m, ${(first.go.speedKmh - todayKmh).toFixed(1)} km/h`);

  const same = (a: CarState, b: CarState) => ({ m: Math.hypot(a.x - b.x, a.z - b.z), kmh: Math.abs(a.speedKmh - b.speedKmh), c: Math.max(...a.carcassC.map((t, i) => Math.abs(t - b.carcassC[i]))), mj: Math.abs(a.ersMj - b.ersMj) });
  for (const [name, a, b] of [["two fresh sessions", first.go, third.go], ["a second attempt, at another frame rate", first.go, second.go], ["a third attempt", third.go, fourth.go]] as const) {
    const d = same(a, b);
    check(`the same state at GO: ${name}`, d.m < 0.005 && d.kmh < 0.02 && d.c < 0.01 && d.mj < 0.001, `${(d.m * 1000).toFixed(3)} mm, ${d.kmh.toFixed(5)} km/h`);
  }

  // Nothing steps at GO (the driver holds no pedal: both fade from the AI's)
  const around = [...first.count.slice(-6), ...first.after];
  const jump = (read: (s: CarState) => number) => Math.max(...around.slice(1).map((s, i) => Math.abs(read(s) - read(around[i]))));
  check("no step in the speed", jump((s) => s.speedKmh) < 4, `${jump((s) => s.speedKmh).toFixed(2)} km/h a frame`);
  check("no step in the steering", jump((s) => s.steer) < 0.05, `${jump((s) => s.steer).toFixed(3)} a frame`);
  check("no step in the throttle", jump((s) => s.throttle) < 0.25, `${jump((s) => s.throttle).toFixed(2)} a frame`);
  check("the pedal is the driver's after the fade", first.after.at(-1)!.throttle < 0.02);
  const gears = first.count.map((s) => s.gear).filter((g, i, all) => i === 0 || g !== all[i - 1]);
  check("an automatic does not hunt through the count", gears.length <= 3 && gears.every((g, i) => i === 0 || g > gears[i - 1]), `gears ${gears.join(", ")}`);
  const held = stick.after.map((s) => s.gear);
  check("manual gears: GO in the gear the car was driven in, which then stays", held[0] === first.go.gear && held.every((g) => g === held[0]), `gear ${held[0]} at GO, ${held.at(-1)} after`);
  const bend = [...corner.count.slice(-1), ...corner.after];
  const turned = Math.abs(bend[0].steer);
  const unwind = Math.max(...bend.slice(1).map((s, i) => Math.abs(s.steer - bend[i].steer)));
  check("a turned wheel unwinds to a centred stick without a step", turned > 0.02 && unwind < 0.2 * turned, `${turned.toFixed(3)} at GO, ${unwind.toFixed(4)} a frame`);
}

/** Spielberg's turn 5: its practice starts in a hard bend whose line runs out to the road's edge */
async function cornerPractice(): Promise<void> {
  console.log("A practised corner");
  const circuit = existsSync(path.resolve(loadGlueFiles.wasm)) ? loadCircuit("spielberg") : null;
  if (!circuit) return void console.log("  SKIP  needs public/wasm (scripts/build-wasm.sh) and Spielberg (npm run fetch-dev-content)");
  circuit.activate();
  const rig = await startLeadInRig(circuit, "lc26");
  const flying = rig.putDown().today.speedMs;
  check("the flying lap's run-up still ends at its start speed", rig.drive.capMs === flying, `${(flying * 3.6).toFixed(1)} km/h`);
  let startMs = 0;
  const run = await attempt(rig, () => DT, 0, () => (startMs = rig.putCorner(5).today.speedMs));
  check("the corner's ends slower than its start speed", rig.drive.capMs < startMs, `${(rig.drive.capMs * 3.6).toFixed(0)} of ${(startMs * 3.6).toFixed(0)} km/h`);
  check("... every wheel inside the track at GO", run.go.offM <= 0, `${run.go.offM.toFixed(2)} m past`);
  await rig.close();
}

function session(): void {
  console.log("drive-session.ts");
  const src = readFileSync(path.resolve("src/lib/drive-session.ts"), "utf8");
  check("the lead-in's AI is never the autopilot's (the lap is not marked AI)", /if \(leadIn\.active\) physics\.aiAutopilot = false;/.test(src));
  check("nothing before GO is judged", /const judged = driving && !leadIn\.active/.test(src) && /if \(leadIn\.active\) \{\s*trackLimitsWaitS = 0;\s*wallJudgedFromV4 = false;/.test(src));
  check("no damage while the AI drives", /alone && !leadDrive\.driving \? soloDamageLevel\(\)/.test(src) && /if \(leadDrive\.driving\) v4DamageLevel = "off";/.test(src));
  check("automatic gears while the AI drives", /const shift = ai \|\| physics\.autoGearbox;/.test(src));
  check("a lap started under the AI never counts", /if \(leadRunUp\?\.crossesLine && leadDrive\.phase !== "off"\) \{\s*v4Lap\?\.invalidate\(\);\s*lapRecorder\.invalidateCurrentLap\(\);/.test(src));
}

async function main(): Promise<void> {
  handOver();
  await phases();
  await onV4();
  await cornerPractice();
  session();
  if (failures.length) {
    console.error(`\n${failures.length} failed: ${failures.join("; ")}`);
    process.exit(1);
  }
  console.log("\nAll lead-in drive checks passed");
  process.exit(0);
}

void main();
