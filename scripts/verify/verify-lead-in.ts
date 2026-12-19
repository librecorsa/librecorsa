/**
 * A flying lap's lead-in (src/lib/sim/lead-in.ts): the car is put down a few seconds of driving before the flying
 * lap's own start point and drives itself there while the HUD counts 3, 2, 1, GO; a steering wheel's force feedback
 * stays limp through the countdown and fades in after it.
 *
 *   npx tsx scripts/verify/verify-lead-in.ts
 *
 * - The countdown: 3, 2, 1 then GO, the hand-over reported on exactly one step, a pause (no driving time) holding it,
 *   a reset ending it at once.
 * - The force: nothing while it counts, rising without a step back to full over the ramp after GO, full with no lead-in;
 *   `scaleFfbShaped` fades the force, the 500 Hz samples and the vibrations, and leaves a full-strength frame as it is.
 * - The run-up: 3 s of the speed profile on made-up roads, capped on a long fast one and on a short lap.
 * - On the Test Pad (CC0, in the repository), for both car models: put down with the run-up, the car is that far back,
 *   the autopilot drives it about to the flying lap's own start point in the countdown's time, still on its out-lap
 *   (the timed lap starts at the line, after the hand-over), on the road.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { LEAD_IN_FFB_RAMP_S, LEAD_IN_GO_S, LEAD_IN_S, LeadIn, leadInRunUpM } from "../../src/lib/sim/lead-in";
import { scaleFfbShaped, type FfbShaped } from "../../src/lib/input/ffb-shaper";
import { hotLapStartPoint, type SimulatorCar } from "../../src/lib/sim/simulator-car";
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

// ---- The run-up
console.log("\nRun-up");
{
  const road = (L: number, kmh: (s: number) => number) => ({
    totalLengthM: L,
    getSampleAtDistance: (s: number) => ({ optimalSpeedKmh: kmh(s) }),
  });
  const even = leadInRunUpM(road(5000, () => 200), 4000);
  const expect = (200 / 3.6) * LEAD_IN_S;
  check("3 s of an even 200 km/h", Math.abs(even - expect) < 1, `${even.toFixed(1)} m (expected ${expect.toFixed(1)})`);
  // A slow corner 60 m back: the run-up is shorter for it
  const corner = leadInRunUpM(road(5000, (s) => (s < 3940 && s > 3800 ? 80 : 200)), 4000);
  check("shorter through a slow corner behind the start", corner < even && corner > 60, `${corner.toFixed(1)} m`);
  check("capped on a long fast road", leadInRunUpM(road(20_000, () => 400), 10_000, 10) === 600);
  check("a third of a short lap at most", leadInRunUpM(road(300, () => 250), 200) <= 100 + 1e-9);
  check("wraps back past the line", Math.abs(leadInRunUpM(road(5000, () => 200), 20) - expect) < 1);
  check("no time, no run-up", leadInRunUpM(road(5000, () => 200), 4000, 0) === 0);
}

// ---- On the Test Pad
console.log("\nOn the Test Pad");
{
  const raw = JSON.parse(readFileSync(path.resolve(__dirname, "../../test-content/tracks/test_pad/track_data.json"), "utf8")) as RawTrackJson;
  setActiveTrack("test_pad", raw);
  const track = getActiveTrackData(1200);
  const L = track.totalLengthM;
  const hot = hotLapStartPoint(track);
  const runUp = leadInRunUpM(track, hot.s);
  const ahead = (from: number, to: number) => ((((to - from) % L) + L) % L);
  const cars: [string, () => SimulatorCar][] = [
    ["LC25 (F12026CarSim)", () => createLc25Sim(track, null)],
    ["F1Physics2026", () => new F1Physics2026(track)],
  ];
  for (const [name, make] of cars) {
    const plain = make();
    plain.resetToStartGrid(true);
    const car = make();
    car.resetToStartGrid(true, 0, undefined, false, false, runUp);
    const back = ahead(car.sMeters, plain.sMeters);
    check(`${name}: put down the run-up further back`, Math.abs(back - runUp) < 3, `${back.toFixed(1)} m back (run-up ${runUp.toFixed(1)} m)`);
    car.aiAutopilot = true;
    if (car.aiPaceScale !== undefined) car.aiPaceScale = 1;
    const lead = new LeadIn();
    lead.start();
    const DT = 1 / 120;
    let off = false;
    let steps = 0;
    while (lead.active && steps++ < 2000) {
      car.step(DT, {});
      if (Math.abs(car.lateralOffsetM) > track.getSampleAtDistance(car.sMeters).width / 2 + 0.5) off = true;
      if (lead.update(DT)) car.aiAutopilot = false;
    }
    const from = ahead(plain.sMeters, car.sMeters);
    const miss = from > L / 2 ? from - L : from;
    check(
      `${name}: handed over about at the flying lap's start, on the road`,
      Math.abs(miss) < Math.max(25, 0.35 * runUp) && !off && !car.aiAutopilot,
      `${miss >= 0 ? "+" : ""}${miss.toFixed(1)} m from it at ${(car.vxMs * 3.6).toFixed(0)} km/h (put down at ${(plain.vxMs * 3.6).toFixed(0)})`
    );
    check(`${name}: still on its out-lap at the hand-over (the timed lap starts at the line)`, car.telemetry.outLap === true && !car.telemetry.lapInvalid);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nAll lead-in checks passed");
