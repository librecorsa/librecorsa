/**
 * A flying lap's lead-in (src/lib/sim/lead-in.ts, src/lib/render/lead-in-pose.ts): the sim holds the car where the
 * flying lap puts it down while the HUD counts 3, 2, 1, GO and the car is drawn coming from a few seconds of driving
 * back; a steering wheel's force feedback stays limp through the countdown and fades in after it.
 *
 *   npx tsx scripts/verify/verify-lead-in.ts
 *
 * - The countdown: 3, 2, 1 then GO, the hand-over reported on exactly one step (with what is left of that frame), a
 *   pause (no driving time) holding it, a reset ending it at once.
 * - The force: nothing while it counts, rising without a step back to full over the ramp after GO, full with no lead-in;
 *   `scaleFfbShaped` fades the force, the 500 Hz samples and the vibrations, and leaves a full-strength frame as it is.
 * - A wheel, on the bridge and on WebHID: nothing is sent through the countdown with a car in a hard corner, then the
 *   force comes in without a step to what it is with no lead-in; the worker is told the same (`prepareStep`).
 * - The run-up: 3 s of driving behind the start, at the start's speed or slower through a corner, capped on a short lap.
 * - On the Test Pad (CC0, in the repository), for both car models: drawn from the run-up to the start without a jump,
 *   on the road, and exactly the sim's own pose at GO.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { LEAD_IN_FFB_RAMP_S, LEAD_IN_GO_S, LEAD_IN_RUN_UP_STEP_S, LEAD_IN_S, LeadIn, leadInBackM, leadInRunUp, leadInShown } from "../../src/lib/sim/lead-in";
import { LeadInPose } from "../../src/lib/render/lead-in-pose";
import { scaleFfbShaped, type FfbShaped } from "../../src/lib/input/ffb-shaper";
import { WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import { DEFAULT_WHEEL_SETTINGS } from "../../src/lib/input/device-input";
import type { CarTelemetry } from "../../src/types/f1";
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
import { createLc25Sim } from "../../src/lib/sim/f12025-car/Lc25Sim";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../../src/lib/track-data";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- The countdown
console.log("Countdown");
{
  const lead = new LeadIn();
  check("no lead-in: not active, no count, full force", !lead.active && lead.count === null && lead.ffbScale === 1);
  lead.start();
  const DT = 1 / 60;
  const counts: (number | null)[] = [];
  let handOvers = 0;
  let handOverAtS = -1;
  let lastScale = -1;
  let scaleDropped = false;
  let scaleDuringCount = 0;
  for (let t = 0; t < LEAD_IN_S + LEAD_IN_FFB_RAMP_S + 1; t += DT) {
    if (lead.count !== counts.at(-1)) counts.push(lead.count);
    if (lead.active) scaleDuringCount = Math.max(scaleDuringCount, lead.ffbScale);
    else {
      if (lead.ffbScale < lastScale - 1e-12) scaleDropped = true;
      lastScale = lead.ffbScale;
    }
    if (lead.update(DT)) {
      handOvers++;
      handOverAtS = t + DT;
    }
  }
  if (lead.count !== counts.at(-1)) counts.push(lead.count);
  check("counts 3, 2, 1, GO, then nothing", counts.join(",") === "3,2,1,0,", counts.map((c) => (c === null ? "-" : c === 0 ? "GO" : c)).join(" "));
  check("hands over once, after the countdown's time", handOvers === 1 && Math.abs(handOverAtS - LEAD_IN_S) < 2 * DT, `${handOvers}× at ${handOverAtS.toFixed(3)} s`);
  check("no force while it counts", scaleDuringCount === 0);
  check("the force rises to full after GO without a step back", !scaleDropped && lead.ffbScale === 1, `${lead.ffbScale}`);
  lead.start();
  lead.update(1.2);
  const left = lead.secondsLeft;
  lead.update(0);
  lead.update(-1);
  check("a pause (no driving time) holds the countdown", lead.secondsLeft === left && lead.count === 2, `${left.toFixed(2)} s left`);
  lead.reset();
  check("a reset ends it at once at full force", !lead.active && lead.count === null && lead.ffbScale === 1);
  lead.start();
  lead.update(LEAD_IN_S);
  lead.update(LEAD_IN_GO_S / 2);
  const mid = lead.ffbScale;
  check("GO stays up a moment, the force partly in", lead.count === 0 && mid > 0 && mid < 1, `scale ${mid.toFixed(2)}`);

  // The frame GO falls in: what is left of it after GO is the car's
  lead.start();
  let gone = false;
  for (let i = 0; i < 4; i++) gone = lead.update(0.7) || gone;
  const atGo = lead.update(0.7);
  check("GO's frame gives the car what is left of it", !gone && atGo && Math.abs(lead.driverDtS - 0.5) < 1e-9, `${lead.driverDtS.toFixed(3)} s`);

  // What the HUD listens to: told only as the number changes
  let told = 0;
  const stop = leadInShown.subscribe(() => told++);
  for (const c of [3, 3, 2, 2, 1, 0, 0, null, null] as const) leadInShown.set(c);
  stop();
  leadInShown.set(3);
  leadInShown.set(null);
  check("the HUD's countdown is told only of changes", told === 5, `${told}×`);
}

// ---- The fade on a shaped frame
console.log("\nForce fade");
{
  const frame: FfbShaped = {
    force: 0.8,
    shaped: 0.7,
    subframes: [0.5, -0.25, 1],
    kerb: 0.6,
    kerbHz: 40,
    abs: 0.4,
    rough: 0.2,
    slide: 0.3,
    shift: 1,
    downforceMult: 0.9,
    collisionGuard: 0.5,
    gyroFactor: 0.7,
  };
  check("full strength gives the frame back as it is", scaleFfbShaped(frame, 1) === frame);
  const none = scaleFfbShaped(frame, 0);
  check(
    "nothing: no force, samples or vibrations",
    none.force === 0 && none.subframes!.every((v) => v === 0) && none.kerb === 0 && none.abs === 0 && none.rough === 0 && none.slide === 0 && none.shift === 0
  );
  const half = scaleFfbShaped(frame, 0.5);
  check(
    "half: everything halved, the meter's reading and the buzz rate kept",
    half.force === 0.4 && half.subframes!.join(",") === "0.25,-0.125,0.5" && half.kerb === 0.3 && half.shaped === 0.7 && half.kerbHz === 40,
    `${half.force} [${half.subframes!.join(", ")}]`
  );
  check("the frame it was given is untouched", frame.force === 0.8 && frame.subframes!.join(",") === "0.5,-0.25,1");
}

// ---- A wheel through a lead-in, as the session drives it (forceScale set, not driving while it counts)
console.log("\nWheel");
{
  const tel = {
    speedKmh: 197, steering: 0.3, rpm: 6000, gear: 4, throttle: 0, brake: 0, lateralG: 2, longitudinalG: 0,
    ffbTorqueNorm: 0.8, tireSlipRatio: [0.8, 0.8, 0.7, 0.7], wheelSlipRatios: [0, 0, 0, 0], wheelSlipAnglesDeg: [3, 3, 3, 3],
    wheelLoadsN: [5000, 5000, 6000, 6000], wheelSurfaces: ["kerb", "asphalt", "kerb", "asphalt"], suspensionTravelMm: [20, 20, 25, 25],
    onKerbLeft: true, onKerbRight: false, surface: "kerb", f12026: { absActive: true, tcActive: false, carId: "lc26" },
  } as unknown as CarTelemetry;
  const DT = 1 / 60;
  const run = (hid: boolean, withLeadIn: boolean, filterS = 0.05) => {
    const client = new WheelFfbClient();
    const sent: { f?: number; k?: number; a?: number; s?: number[] }[] = [];
    const hidOut: number[] = [];
    const inner = client as unknown as { send(m: object): boolean; keepConnection(): void };
    inner.send = (m) => (sent.push(m), true);
    inner.keepConnection = () => {};
    if (hid) client.hidSink = (f) => hidOut.push(f);
    const wheel = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: hid, ffbFilterS: filterS };
    const lead = new LeadIn();
    if (withLeadIn) lead.start();
    const force: number[] = [];
    let limp = true;
    for (let i = 0; i < 360; i++) {
      lead.update(DT);
      client.forceScale = lead.ffbScale;
      const before = sent.length;
      client.update(tel, wheel, [], 1000 + i * 16, !lead.active);
      if (lead.active) limp &&= client.force === 0 && sent.slice(before).every((m) => !m.f && !m.k && !m.a && !m.s?.length) && hidOut.every((f) => f === 0);
      force.push(client.force);
    }
    client.stop();
    const zeroed = hid ? hidOut.at(-1) === 0 : sent.at(-1)!.f === 0;
    client.dispose();
    return { force, limp, zeroed };
  };
  for (const hid of [false, true]) {
    const name = hid ? "WebHID" : "bridge";
    const plain = run(hid, false);
    const lead = run(hid, true);
    const full = plain.force.at(-1)!;
    const counted = Math.round(LEAD_IN_S / DT);
    const after = lead.force.slice(counted - 1);
    const step = Math.max(...after.slice(1).map((f, i) => Math.abs(f - after[i])));
    check(`${name}: no force or buzz through the countdown, in a hard corner`, lead.limp && Math.abs(full) > 0.3, `(full force ${full.toFixed(2)})`);
    check(`${name}: comes in after GO without a step, to the force with no lead-in`, step < 0.05 * Math.abs(full) && Math.abs(lead.force.at(-1)! - full) < 1e-6, `largest step ${(step / Math.abs(full) * 100).toFixed(1)}% of full`);
    check(`${name}: a stop still zeroes it`, lead.zeroed);
    // With no low-pass, every frame after GO is the full force times the ramp: the fade after a reset is not on top
    const bare = run(hid, true, 0);
    const want = new LeadIn();
    want.start();
    const off = Math.max(
      ...bare.force.map((f, i) => {
        want.update(DT);
        return i < counted - 1 ? 0 : Math.abs(f - run(hid, false, 0).force[i] * want.ffbScale);
      })
    );
    check(`${name}: the countdown's ramp is the only fade after GO`, off < 1e-3, `off by ${off.toExponential(1)}`);
  }
  // The worker's car: the page tells it each frame
  const client = new WheelFfbClient();
  client.attachWorker({ post: () => {}, listen: () => () => {} } as unknown as Parameters<WheelFfbClient["attachWorker"]>[0]);
  const lead = new LeadIn();
  lead.start();
  const frame = () => {
    client.forceScale = lead.ffbScale;
    return client.prepareStep(DEFAULT_WHEEL_SETTINGS, [], 2000, !lead.active)!;
  };
  const counting = frame();
  lead.update(LEAD_IN_S);
  lead.update(LEAD_IN_FFB_RAMP_S / 2);
  const rising = frame();
  lead.update(LEAD_IN_FFB_RAMP_S);
  const after = frame();
  check("the worker is told: not driving while it counts, then a share, then all of it", counting.active === false && counting.scale === 0 && rising.active && rising.scale! > 0.4 && rising.scale! < 0.6 && after.active && after.scale === undefined, `${counting.scale} ${rising.scale?.toFixed(2)} ${after.scale}`);
  client.dispose();
}

// ---- The run-up
console.log("\nRun-up");
{
  const road = (L: number, kmh: (s: number) => number) => ({
    totalLengthM: L,
    getSampleAtDistance: (s: number) => ({ optimalSpeedKmh: kmh(s) }),
  });
  const v = 200 / 3.6;
  const STEP = LEAD_IN_RUN_UP_STEP_S;
  const speeds = (table: Float64Array) => Array.from({ length: table.length - 1 }, (_, i) => (table[i + 1] - table[i]) / STEP);
  const even = leadInRunUp(road(5000, () => 200), 4000, v);
  check("starts at the lap's start", even[0] === 0 && leadInBackM(even, 0) === 0);
  check("3 s of an even 200 km/h", Math.abs(leadInBackM(even, LEAD_IN_S) - v * LEAD_IN_S) < 0.01, `${leadInBackM(even, LEAD_IN_S).toFixed(1)} m`);
  check("read between its entries", Math.abs(leadInBackM(even, 1.005) - v * 1.005) < 0.01);
  check("arrives at the start's own speed", Math.abs(speeds(even)[0] - v) < 1e-9);
  // A slow corner 40 m back: slower through it, at a car's rate of change, never faster than at the start
  const corner = leadInRunUp(road(5000, (s) => (s < 3960 && s > 3820 ? 80 : 300)), 4000, v);
  const c = speeds(corner);
  const hardest = Math.max(...c.slice(1).map((s, i) => Math.abs(s - c[i]) / STEP));
  check("slower through a slow corner behind the start", leadInBackM(corner, LEAD_IN_S) < leadInBackM(even, LEAD_IN_S) - 10, `${leadInBackM(corner, LEAD_IN_S).toFixed(1)} m`);
  check("never faster than at the start, however fast the road behind", Math.max(...c) <= v + 1e-9);
  check("gains and loses speed as a car does", hardest <= 10 + 1e-6, `${hardest.toFixed(1)} m/s²`);
  check("a third of a short lap at most", leadInRunUp(road(300, () => 250), 200, 70).every((d) => d <= 100 + 1e-9));
  check("wraps back past the line", Math.abs(leadInBackM(leadInRunUp(road(5000, () => 200), 20, v), LEAD_IN_S) - v * LEAD_IN_S) < 0.01);
  check("no speed or no time, no run-up", leadInRunUp(road(5000, () => 200), 4000, 0).every((d) => d === 0) && leadInBackM(leadInRunUp(road(5000, () => 200), 4000, v, 0), 2) === 0);
}

// ---- On the Test Pad
console.log("\nOn the Test Pad");
{
  const raw = JSON.parse(readFileSync(path.resolve(__dirname, "../../test-content/tracks/test_pad/track_data.json"), "utf8")) as RawTrackJson;
  setActiveTrack("test_pad", raw);
  const track = getActiveTrackData(1200);
  const cars: [string, () => SimulatorCar][] = [
    ["LC25 (F12026CarSim)", () => createLc25Sim(track, null)],
    ["F1Physics2026", () => new F1Physics2026(track)],
  ];
  for (const [name, make] of cars) {
    const car = make();
    car.resetToStartGrid(true);
    const speed = Math.abs(car.telemetry.speedMs);
    const table = leadInRunUp(track, car.sMeters, speed);
    const pose = new LeadInPose();
    pose.begin(track, car.sMeters, car.racingLineId ?? "f1");
    const position = new THREE.Vector3();
    const rotation = new THREE.Quaternion();
    const draw = (leftS: number) => {
      position.copy(car.worldPosition);
      rotation.copy(car.worldQuaternion);
      pose.apply(position, rotation, leadInBackM(table, leftS), car.groundQuery ?? null);
    };
    draw(0);
    check(`${name}: at GO drawn exactly where the sim has it`, position.equals(car.worldPosition) && rotation.equals(car.worldQuaternion));
    const DT = 1 / 60;
    const last = new THREE.Vector3();
    let longest = 0;
    let off = 0;
    let turned = 0;
    const lastQ = new THREE.Quaternion();
    draw(LEAD_IN_S);
    const from = position.distanceTo(car.worldPosition);
    for (let left = LEAD_IN_S; left > -DT; left -= DT) {
      last.copy(position);
      lastQ.copy(rotation);
      draw(Math.max(0, left));
      if (left < LEAD_IN_S) {
        longest = Math.max(longest, position.distanceTo(last));
        turned = Math.max(turned, rotation.angleTo(lastQ));
      }
      const s = car.sMeters - leadInBackM(table, Math.max(0, left));
      const L = track.totalLengthM;
      const sample = track.getSampleAtDistance(((s % L) + L) % L);
      off = Math.max(off, Math.abs(position.clone().sub(sample.position).dot(sample.binormal)) - sample.width / 2);
    }
    check(`${name}: comes from a run-up back`, from > 0.5 * speed * LEAD_IN_S, `${from.toFixed(1)} m at ${(speed * 3.6).toFixed(0)} km/h`);
    check(`${name}: no jump on the way, or at GO`, longest < speed * DT * 1.3 + 0.05, `longest frame ${longest.toFixed(2)} m`);
    check(`${name}: turns smoothly`, turned < 0.05, `${((turned * 180) / Math.PI).toFixed(2)}° in a frame`);
    check(`${name}: drawn on the road`, off <= 0);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nAll lead-in checks passed");
