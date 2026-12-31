/**
 * A flying lap's lead-in measured, the driven run-up against the drawn one it replaces: the car at GO (speed, place,
 * tyres, battery, fuel), V4's AI driver's flying lap from there, and how far two attempts at GO differ.
 *
 *   npx tsx scripts/physics/v4-lead-in.ts [circuit,...] [vehicle,...]
 */
import type { VehicleModelId } from "../../src/types/f1";
import { type CarState, startLeadInRig, type LeadInRig } from "../lib/v4-lead-in-rig";
import { type Circuit, loadCircuit } from "./lib/v4-headless";

const circuits = (process.argv[2] ?? "rwanda_official_short,spielberg,monaco").split(",");
const vehicles = (process.argv[3] ?? "lc26,amg-gt3,mx5-cup").split(",") as VehicleModelId[];

/** Frames until GO; the car at GO */
async function countDown(rig: LeadInRig, drawn: boolean, frameS: (i: number) => number): Promise<CarState> {
  let handed: CarState | null = null;
  rig.onHandBack((s) => (handed ??= s));
  rig.putDown();
  for (let i = 0; i < 4000; i++) {
    if (await rig.frame(frameS(i))) {
      rig.onHandBack(null);
      const at = drawn ? rig.tel : (handed as CarState | null);
      if (!at) throw new Error("GO with no car state");
      if (rig.fellBack) throw new Error(`fell back to the drawn run-up: ${rig.warnings.join("; ")}`);
      return at;
    }
  }
  throw new Error(`no GO (${rig.drive.phase}): ${rig.warnings.join("; ")}`);
}

/** V4's AI from where the car is: the lap between its next two crossings of the line (s), from the sim's clock */
async function aiLap(rig: LeadInRig, c: Circuit): Promise<number> {
  await rig.setAutopilot(false);
  await rig.setAutopilot(true);
  const L = c.track.totalLengthM;
  const crossed: number[] = [];
  let prev = rig.tel!;
  for (let i = 0; i < 60 * 400 && crossed.length < 2; i++) {
    await rig.frame(1 / 60);
    const now = rig.tel!;
    if (prev.s > 0.7 * L && now.s < 0.3 * L) {
      const before = L - prev.s;
      crossed.push(prev.t + ((now.t - prev.t) * before) / (before + now.s));
    }
    prev = now;
  }
  if (crossed.length < 2) throw new Error("the AI did not finish a lap");
  return crossed[1] - crossed[0];
}

const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const row = (s: CarState) =>
  `${s.speedKmh.toFixed(2)} km/h, s ${s.s.toFixed(2)} m, carcass ${mean(s.carcassC).toFixed(2)} C, tread ${mean(s.treadC).toFixed(2)} C, battery ${s.ersMj.toFixed(3)} MJ, fuel ${s.fuelKg.toFixed(3)} kg, gear ${s.gear}`;

async function main(): Promise<void> {
  for (const id of circuits) {
    const c = loadCircuit(id);
    if (!c) {
      console.log(`${id}: files missing`);
      continue;
    }
    for (const vehicle of vehicles) {
      c.activate();
      const before = await startLeadInRig(c, vehicle, { drawn: true });
      const oldGo = await countDown(before, true, () => 1 / 60);
      const oldLap = await aiLap(before, c);
      await before.close();

      const after = await startLeadInRig(c, vehicle);
      const go = await countDown(after, false, () => 1 / 60);
      const lap = await aiLap(after, c);
      // Again on the same world, at another frame rate with every seventh frame long
      const again = await countDown(after, false, (i) => (i % 7 === 0 ? 1 / 30 : 1 / 144));
      await after.close();
      const fresh = await startLeadInRig(c, vehicle);
      const freshGo = await countDown(fresh, false, () => 1 / 90);
      await fresh.close();
      const spread = (b: CarState) => `${(Math.hypot(b.x - go.x, b.z - go.z) * 1000).toFixed(3)} mm, ${(b.speedKmh - go.speedKmh).toFixed(5)} km/h`;

      console.log(`\n${id} ${vehicle}`);
      console.log(`  today  at GO: ${row(oldGo)}`);
      console.log(`  driven at GO: ${row(go)}`);
      console.log(`  AI lap from GO: today ${oldLap.toFixed(3)} s, driven ${lap.toFixed(3)} s, difference ${(lap - oldLap >= 0 ? "+" : "") + (lap - oldLap).toFixed(3)} s`);
      console.log(`  second attempt differs by ${spread(again)}; a fresh session by ${spread(freshGo)}`);
    }
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
