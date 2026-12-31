/**
 * Corner practice (the pause menu's Corners, `cornerRunUpPoint` in src/lib/sim/simulator-car.ts): the car is put down
 * rolling on the calm road before the corner, not in it, and comes there through the 3, 2, 1 of a flying lap (#706).
 *
 *   npx tsx scripts/verify/verify-corner-practice.ts [--tracks a,b]
 *
 * - On a made-up road: before the corner's braking zone, on a straight; before the whole complex where corners follow
 *   each other; never behind a hill climb's start line; no further back than need be.
 * - On the Test Pad and every circuit this copy has, for every corner: ahead of the corner, on the road, pointed along
 *   it, no faster than the car's own pace there, and the countdown's run-up drawn on the road without a jump.
 * - On the Test Pad, Le Mans 1982 and Monaco: the autopilot takes the car from there through the corner without a wall.
 */
import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { LeadInPose } from "../../src/lib/render/lead-in-pose";
import { F1Physics2026 } from "../../src/lib/f1-physics-2026";
import { createLc25Sim } from "../../src/lib/sim/f12025-car/Lc25Sim";
import { LEAD_IN_S, leadInBackM, leadInRunUp } from "../../src/lib/sim/lead-in";
import { createNissanR32Sim } from "../../src/lib/sim/classic/NissanR32Sim";
import { ownPaceFor, ownSpeedAt } from "../../src/lib/sim/own-pace";
import { cornerRunUpPoint, type SimulatorCar } from "../../src/lib/sim/simulator-car";
import { type BuiltTrackData, getActiveTrackData, type RawTrackJson, setActiveTrack } from "../../src/lib/track-data";
import { hasFile } from "../lib/hosted-files";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};
const wrap = (s: number, L: number) => ((s % L) + L) % L;

console.log("On a made-up road");
{
  const L = 4000;
  /** Stretches [from, to) along the lap: a corner, or braking from 250 km/h down to `v` */
  const road = (parts: { from: number; to: number; v: number; curv?: number; brake?: boolean }[], turns: Record<number, number>, pointToPoint = false) => ({
    totalLengthM: L,
    pointToPoint: pointToPoint ? {} : undefined,
    samples: Array.from({ length: L / 4 }, (_, i) => {
      const s = i * 4;
      return { s, turnNumber: Number(Object.entries(turns).find(([, at]) => s >= at && s < at + 60)?.[0] ?? 0) };
    }),
    getSampleAtDistance: (at: number) => {
      const s = wrap(at, L);
      const p = parts.find((x) => s >= x.from && s < x.to);
      if (!p) return { optimalSpeedKmh: 250, curvature: 0 };
      if (p.brake) return { optimalSpeedKmh: 250 + ((p.v - 250) * (s - p.from)) / (p.to - p.from), curvature: 0 };
      return { optimalSpeedKmh: p.v, curvature: p.curv ?? 0 };
    },
  });
  const hairpin = [
    { from: 1900, to: 2000, v: 80, brake: true },
    { from: 2000, to: 2060, v: 80, curv: 0.04 },
  ];
  const one = cornerRunUpPoint(road(hairpin, { 1: 2000 }), 1);
  check("a corner after a straight: some seconds before it is braked for", one.s < 1900 - 150 && one.s > 1900 - 400, `${(2000 - one.s).toFixed(0)} m before the corner`);
  const chicane = [...hairpin, { from: 2060, to: 2120, v: 90, curv: -0.03 }];
  const two = cornerRunUpPoint(road(chicane, { 1: 2000, 2: 2060 }), 2);
  check("the second part of a chicane: before the first", Math.abs(two.s - one.s) <= 5, `${(2060 - two.s).toFixed(0)} m before it`);
  const far = cornerRunUpPoint(road([...hairpin, { from: 2120, to: 2500, v: 120, curv: 0.01 }], { 1: 2000, 2: 2480 }), 2);
  check("the end of a long complex: the short straight in it, not its far side", far.s > 2060 && far.s < 2120, `${(2480 - far.s).toFixed(0)} m before it`);
  const early = cornerRunUpPoint(road([{ from: 150, to: 210, v: 100, curv: 0.03 }], { 1: 150 }), 1);
  check("the first corner of a lap: back over the line", early.s > L / 2, `s ${early.s.toFixed(0)} m`);
  const climb = cornerRunUpPoint(road([{ from: 150, to: 210, v: 100, curv: 0.03 }], { 1: 150 }, true), 1);
  check("the first corner of a hill climb: past its start line", climb.s > 0 && climb.s < 150, `s ${climb.s.toFixed(0)} m`);
  const atOnce = cornerRunUpPoint(road([{ from: 8, to: 60, v: 100, curv: 0.03 }], { 1: 8 }, true), 1);
  check("... even one right at the line", atOnce.s >= 0 && atOnce.s <= 8 && atOnce.maxSpeedMs !== undefined, `s ${atOnce.s.toFixed(0)} m`);
}

const only = process.argv.includes("--tracks") ? process.argv[process.argv.indexOf("--tracks") + 1].split(",") : null;
const hosted = (JSON.parse(fs.readFileSync("public/tracks/index.json", "utf8")) as { id: string }[]).map((t) => t.id);
const testPad = path.resolve(__dirname, "../../test-content/tracks/test_pad/track_data.json");
const DRIVEN = new Set(["test_pad", "le_mans_82", "monaco"]);
const DT = 1 / 120;

const cars: [string, (track: BuiltTrackData) => SimulatorCar][] = [
  ["LC25", (t) => createLc25Sim(t, null)],
  ["Nissan R32", (t) => createNissanR32Sim(t, null)],
  ["F1Physics2026", (t) => new F1Physics2026(t)],
];

for (const id of ["test_pad", ...hosted]) {
  if (only && !only.includes(id)) continue;
  const file = id === "test_pad" ? testPad : `public/tracks/${id}/track_data.json`;
  if (id !== "test_pad" && !hasFile(file)) continue;
  setActiveTrack(id, JSON.parse(fs.readFileSync(file, "utf8")) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const L = track.totalLengthM;
  const turns = [...new Set(track.samples.map((s) => s.turnNumber))].filter((n) => n > 0);
  if (turns.length === 0) continue;
  for (const [name, make] of cars) {
    const car = make(track);
    const bad: string[] = [];
    let furthest = 0;
    for (const n of turns) {
      const cornerS = track.samples.find((s) => s.turnNumber === n)!.s;
      car.teleportToTurn(n);
      const s = car.sMeters;
      const back = track.pointToPoint ? cornerS - s : wrap(cornerS - s, L);
      furthest = Math.max(furthest, back);
      if (!(back > 0 && back < Math.min(1510, L / 2 + 10))) bad.push(`T${n} put ${back.toFixed(0)} m before it`);
      const sample = track.getSampleAtDistance(s);
      const across = car.worldPosition.clone().sub(sample.position).dot(sample.binormal);
      if (Math.abs(across) > sample.width / 2 - 0.5) bad.push(`T${n} ${across.toFixed(1)} m off the middle`);
      const nose = new THREE.Vector3(0, 0, 1).applyQuaternion(car.worldQuaternion);
      if (nose.dot(sample.tangent) < Math.cos((12 * Math.PI) / 180)) bad.push(`T${n} not along the road`);
      const speed = Math.abs(car.telemetry.speedMs);
      const pace = ownPaceFor(track, car.vehicleId, car.racingLineId ?? "f1");
      if (!(speed > 3) || (pace && speed > ownSpeedAt(pace, s) + 0.5)) bad.push(`T${n} at ${(speed * 3.6).toFixed(0)} km/h`);
      if (car.telemetry.lapInvalid !== true) bad.push(`T${n} the lap still counts`);
      // The countdown's run-up (on a hill climb, only where there is road behind)
      const table = leadInRunUp(track, s, speed);
      if (track.pointToPoint && table[table.length - 1] >= s) continue;
      const pose = new LeadInPose();
      pose.begin(track, s, car.racingLineId ?? "f1");
      const at = new THREE.Vector3();
      const q = new THREE.Quaternion();
      const last = new THREE.Vector3();
      for (let left = LEAD_IN_S; left >= 0; left -= 1 / 60) {
        const backM = leadInBackM(table, left);
        at.copy(car.worldPosition);
        q.copy(car.worldQuaternion);
        pose.apply(at, q, backM, car.groundQuery ?? null);
        const under = track.getSampleAtDistance(wrap(s - backM, L));
        const jump = left < LEAD_IN_S && at.distanceTo(last) > speed / 60 * 1.3 + 0.05;
        const off = Math.abs(at.clone().sub(under.position).dot(under.binormal)) > under.width / 2;
        last.copy(at);
        if (jump || off) {
          bad.push(`T${n} run-up ${jump ? "jumps" : "off the road"} ${backM.toFixed(0)} m back`);
          break;
        }
      }
    }
    check(`${id}: ${name}: every corner's run-up`, bad.length === 0, bad.length ? bad.slice(0, 6).join("; ") : `${turns.length} corners, ${furthest.toFixed(0)} m back at most`);
  }
  if (!DRIVEN.has(id)) continue;
  for (const [name, make] of cars.slice(0, 2)) {
    const car = make(track);
    car.aiAutopilot = true;
    const bad: string[] = [];
    for (const n of turns) {
      const cornerS = track.samples.find((s) => s.turnNumber === n)!.s;
      car.teleportToTurn(n);
      const toGo = wrap(cornerS - car.sMeters, L) + 60;
      const wallBefore = car.telemetry.f12026?.wallImpact?.atMs;
      let driven = 0;
      let widest = -Infinity;
      let prevS = car.sMeters;
      for (let t = 0; t < 90 && driven < toGo; t += DT) {
        car.step(DT, {});
        const ds = wrap(car.sMeters - prevS + L / 2, L) - L / 2;
        driven += ds;
        prevS = car.sMeters;
        const sample = track.getSampleAtDistance(car.sMeters);
        widest = Math.max(widest, Math.abs(car.worldPosition.clone().sub(sample.position).dot(sample.binormal)) - sample.width / 2);
      }
      if (driven < toGo) bad.push(`T${n} not reached (${driven.toFixed(0)} of ${toGo.toFixed(0)} m)`);
      if (widest > 1) bad.push(`T${n} ${widest.toFixed(1)} m off the road`);
      if (car.telemetry.f12026?.wallImpact?.atMs !== wallBefore) bad.push(`T${n} hit a wall`);
    }
    check(`${id}: ${name}: driven from there through every corner`, bad.length === 0, bad.length ? bad.slice(0, 6).join("; ") : `${turns.length} corners`);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nAll corner practice checks passed");
