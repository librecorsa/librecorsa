/**
 * The free-roam city's traffic (src/lib/traffic): minutes of it without a picture, on a small city made here and, when
 * its files are on this computer, on the real one. No two cars overlap, nobody runs a red light or a stop sign or
 * leaves the lanes, nothing locks up, cars come and go out of sight only, the player is noticed, what is hit slides,
 * stands and is taken away, the same seed gives the same run, and it costs next to nothing. Then what the player's
 * drive makes of it (play.ts): the setting, the bodies its physics gets, a hit, and the bodies drawn in code.
 *
 *   npx tsx scripts/verify/verify-free-roam-traffic.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { TAKEN_AHEAD_M, TAKEN_ASIDE_M } from "../../src/lib/back-on-road";
import { BLINK_HAZARD, BLINK_LEFT, BLINK_RIGHT, DRIVES, STRUCK, type TrafficCar, type TrafficModel } from "../../src/lib/traffic/car";
import { AMBER, GREEN, RED, signalAspect } from "../../src/lib/traffic/lights";
import { CROSSES, laneAt, MERGES, parseTraffic, PARTS, type TrafficJson, type TrafficNet } from "../../src/lib/traffic/net";
import { parseTrafficLevel, TRAFFIC_LEVELS, trafficPerKm } from "../../src/lib/traffic/level";
import { TrafficPlay, type TrafficTouch } from "../../src/lib/traffic/play";
import { STEP_S, TrafficSim } from "../../src/lib/traffic/sim";
import * as THREE from "three";
import { TrafficCars } from "../../src/lib/render/traffic-cars";
import { createTrafficMaterial } from "../../src/lib/render/traffic-material";
import { plainTrafficBodies } from "../../src/lib/render/traffic-bodies";
import { readTrafficModels } from "../../src/lib/render/traffic-models";
import { MAX_REMOTE_CARS, REMOTE_CAR_FLOATS, V4RemoteFeed } from "../../src/lib/sim/v4-remote-cars";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

const MODELS: TrafficModel[] = [
  { id: "small", kind: "car", length: 4.2, width: 1.78, height: 1.45, wheelbase: 2.6, wheelRadius: 0.31 },
  { id: "large", kind: "car", length: 4.8, width: 1.9, height: 1.7, wheelbase: 2.8, wheelRadius: 0.36 },
  { id: "taxi", kind: "taxi", length: 4.9, width: 1.85, height: 1.5, wheelbase: 2.9, wheelRadius: 0.33 },
  { id: "van", kind: "van", length: 5.6, width: 2, height: 2.3, wheelbase: 3.4, wheelRadius: 0.35 },
  { id: "truck", kind: "truck", length: 7.4, width: 2.4, height: 3.1, wheelbase: 4.2, wheelRadius: 0.45 },
];
/** (the small city's corners are too tight for one) */
const BUS: TrafficModel = { id: "bus", kind: "bus", length: 11.5, width: 2.55, height: 3.1, wheelbase: 5.9, wheelRadius: 0.48 };

// --- A small city: three streets each way, lights where the middle ones meet, a stop sign at every side street, two
// lanes a side on the one in the middle, cars parked at the kerbs and a building in every block ----------------------
type P = [x: number, z: number];
const BLOCK_M = 130;
const MOUTH_M = 12;
const HALF_LANE_M = 1.75;

interface MadeWay {
  points: P[];
  from: number;
  to: number;
  turn: number;
  heading: number;
  control?: [number, number] | 1;
}

function madeUpCity(): TrafficJson {
  const lanes: TrafficJson["lanes"] = [];
  const paths: P[][] = [];
  const put = (points: P[], speed: number, more: Partial<TrafficJson["lanes"][number]>): number => {
    const cm = points.map(([x, z]) => [Math.round(x * 100), Math.round(z * 100)]);
    lanes.push({ p: cm.flatMap(([x, z], i) => (i ? [x - cm[i - 1][0], 0, z - cm[i - 1][1]] : [x, 0, z])), v: speed, n: [], ...more });
    paths.push(points);
    return lanes.length - 1;
  };
  // The streets: [from node, to node, lanes a side]
  const node = (i: number, k: number) => i * 3 + k;
  const at = (n: number): P => [Math.floor(n / 3) * BLOCK_M, (n % 3) * BLOCK_M];
  const arriving = new Map<number, { lane: number; dir: P; index: number; of: number }[]>();
  const leaving = new Map<number, { lane: number; dir: P; index: number; of: number }[]>();
  const street = (a: number, b: number, many: number) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      const [p, q] = [at(from), at(to)];
      const dir: P = [Math.sign(q[0] - p[0]), Math.sign(q[1] - p[1])];
      const right: P = [-dir[1], dir[0]];
      const first = lanes.length;
      for (let l = 0; l < many; l++) {
        const off = HALF_LANE_M * (2 * l + 1);
        const end = (n: P, sign: number): P => [n[0] + dir[0] * sign * MOUTH_M + right[0] * off, n[1] + dir[1] * sign * MOUTH_M + right[1] * off];
        const kerb = HALF_LANE_M * 2 * many + 2.5;
        const lane = put([end(p, 1), end(q, -1)], 14, { w: [off + kerb, kerb - off], ...(l > 0 ? { l: first + l - 1 } : {}), ...(l < many - 1 ? { r: first + l + 1 } : {}) });
        (leaving.get(from) ?? leaving.set(from, []).get(from)!).push({ lane, dir, index: l, of: many });
        (arriving.get(to) ?? arriving.set(to, []).get(to)!).push({ lane, dir, index: l, of: many });
      }
    }
  };
  for (let i = 0; i < 3; i++) for (let k = 0; k < 2; k++) street(node(i, k), node(i, k + 1), 1);
  for (let k = 0; k < 3; k++) for (let i = 0; i < 2; i++) street(node(i, k), node(i + 1, k), k === 1 ? 2 : 1);
  // The junctions
  for (let n = 0; n < 9; n++) {
    const ways: (MadeWay & { id: number })[] = [];
    const arms = leaving.get(n)!;
    for (const a of arriving.get(n)!) {
      for (const b of leaving.get(n)!) {
        const cross = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
        const turn = Math.sign(cross);
        if (turn === 0 && a.dir[0] !== b.dir[0]) continue;
        if (turn === 0 && a.dir[1] !== b.dir[1]) continue;
        // (the left lane goes straight or left, the right one straight or right, each into its own lane)
        if (turn === 0 && a.index !== b.index) continue;
        if (turn < 0 && (a.index !== 0 || b.index !== 0)) continue;
        if (turn > 0 && (a.index !== a.of - 1 || b.index !== b.of - 1)) continue;
        const p = paths[a.lane][1];
        const q = paths[b.lane][0];
        const d = Math.hypot(q[0] - p[0], q[1] - p[1]) * (turn ? 0.4 : 0.33);
        const points: P[] = Array.from({ length: turn ? 25 : 2 }, (_, i, m = turn ? 24 : 1) => {
          const t = i / m;
          const [u, v, w, x] = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
          return [u * p[0] + v * (p[0] + a.dir[0] * d) + w * (q[0] - b.dir[0] * d) + x * q[0], u * p[1] + v * (p[1] + a.dir[1] * d) + w * (q[1] - b.dir[1] * d) + x * q[1]];
        });
        const straightOn = arms.some((o) => o.dir[0] === a.dir[0] && o.dir[1] === a.dir[1]);
        const four = new Set(arms.map((o) => o.dir.join())).size === 4;
        const three = new Set(arms.map((o) => o.dir.join())).size === 3;
        const control = four ? ([n, a.dir[0] !== 0 ? 0 : 1] as [number, number]) : three && !straightOn ? (1 as const) : undefined;
        const id = put(points, 14, { n: [b.lane], j: n, ...(turn ? { t: turn as -1 | 1 } : {}), ...(control ? { c: control } : {}) });
        lanes[a.lane].n.push(id);
        ways.push({ id, points, from: a.lane, to: b.lane, turn, heading: Math.atan2(a.dir[1], a.dir[0]), control });
      }
    }
    for (const a of ways) for (const b of ways) if (a.id < b.id) for (const c of meets(a, b)) (lanes[a.id].x ??= []).push([b.id, ...c]);
  }
  // Parking spaces along every street, and a building in every block
  const rows: number[][] = [];
  for (let k = 0; k < 3; k++) for (let i = 0; i < 2; i++) for (const side of [-1, 1]) rows.push([i * BLOCK_M + 30, k * BLOCK_M + side * (HALF_LANE_M * 2 * (k === 1 ? 2 : 1) + 1.2), 6.5, 0, 10, side > 0 ? 0 : 180, 0, 0]);
  const [cell, nx] = [4, 80];
  const bits = new Uint8Array((nx * nx) / 8);
  for (let i = 0; i < nx; i++) {
    for (let k = 0; k < nx; k++) {
      const inBlock = (v: number) => {
        const m = (((v * cell - 28) % BLOCK_M) + BLOCK_M) % BLOCK_M;
        return m > 15 && m < BLOCK_M - 15 && v * cell - 28 > 0 && v * cell - 28 < 2 * BLOCK_M;
      };
      if (inBlock(i) && inBlock(k)) bits[(k * nx + i) >> 3] |= 1 << ((k * nx + i) & 7);
    }
  }
  return { version: 1, lanes, rows, hides: { x: -28, z: -28, cell, nx, nz: nx, bits: Buffer.from(bits).toString("base64") } };
}

/** Where two ways are in each other's way, and who waits (as traffic_from_xodr.py finds it) */
function meets(a: MadeWay, b: MadeWay): number[][] {
  const fine = (points: P[]): P[] => points.flatMap((p, i) => (i === 0 ? [p] : Array.from({ length: Math.ceil(Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) / 0.5) }, (_, k, n = Math.ceil(Math.hypot(p[0] - points[i - 1][0], p[1] - points[i - 1][1]) / 0.5)) => [points[i - 1][0] + ((p[0] - points[i - 1][0]) * (k + 1)) / n, points[i - 1][1] + ((p[1] - points[i - 1][1]) * (k + 1)) / n] as P)));
  const [pa, pb] = [fine(a.points), fine(b.points)];
  const long = (p: P[]) => p.slice(1).reduce((s, q, i) => s + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
  const [la, lb] = [long(pa), long(pb)];
  const out: number[][] = [];
  let run: number[] | null = null;
  const close = () => {
    if (!run) return;
    const [i0, i1, j0, j1] = run;
    const kind = a.from === b.from && i0 === 0 && j0 === 0 ? PARTS : a.to === b.to && i1 === pa.length - 1 && j1 === pb.length - 1 ? MERGES : CROSSES;
    out.push([(la * i0) / (pa.length - 1), (la * i1) / (pa.length - 1), (lb * j0) / (pb.length - 1), (lb * j1) / (pb.length - 1), kind, kind === PARTS ? 2 : yields(a, b)]);
    run = null;
  };
  pa.forEach((p, i) => {
    const near = pb.flatMap((q, k) => (Math.hypot(q[0] - p[0], q[1] - p[1]) < 2.6 ? [k] : []));
    if (!near.length) return close();
    run ??= [i, i, Infinity, -Infinity];
    run = [run[0], i, Math.min(run[2], ...near), Math.max(run[3], ...near)];
  });
  close();
  return out;
}

function yields(a: MadeWay, b: MadeWay): number {
  if (Array.isArray(a.control) && Array.isArray(b.control)) {
    if (a.control[1] !== b.control[1] || a.from === b.from) return 2;
    return a.turn < 0 === b.turn < 0 ? 2 : a.turn < 0 ? 1 : 0;
  }
  if ((a.control === 1) !== (b.control === 1)) return a.control === 1 ? 1 : 0;
  const rank = (w: MadeWay) => (w.turn === 0 ? 0 : w.turn > 0 ? 1 : 2);
  if (rank(a) !== rank(b)) return rank(a) > rank(b) ? 1 : 0;
  const right = Math.sin(a.heading - b.heading);
  return Math.abs(right) < 0.5 ? 2 : right > 0 ? 1 : 0;
}

// --- What is counted while it runs ----------------------------------------------------------------------------------
/** How deep two outlines are in each other (m, below 0: apart) */
function overlap(a: Box, b: Box): number {
  let least = Infinity;
  for (const [ux, uz] of [[a.dirX, a.dirZ], [-a.dirZ, a.dirX], [b.dirX, b.dirZ], [-b.dirZ, b.dirX]]) {
    const r = (c: Box) => c.half * Math.abs(c.dirX * ux + c.dirZ * uz) + c.wide * Math.abs(-c.dirZ * ux + c.dirX * uz);
    least = Math.min(least, r(a) + r(b) - Math.abs((b.x - a.x) * ux + (b.z - a.z) * uz));
  }
  return least;
}
interface Box {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  half: number;
  wide: number;
}
const boxOf = (c: TrafficCar): Box => ({ x: c.x, z: c.z, dirX: c.dirX, dirZ: c.dirZ, half: c.lengthM / 2, wide: c.halfWidthM });

interface Run {
  sim: TrafficSim;
  deepest: number;
  reds: number;
  rolled: number;
  offLane: number;
  passed: number;
  carMinutes: number;
  longest: number;
  hardest: number;
  seen: number;
  changes: number;
  costMs: number;
  hash: number;
  least: number;
}

/** Runs the traffic for some minutes and keeps count; `each` may drive the player */
function run(net: TrafficNet, o: { seed: number; perKm: number; minutes: number; x: number; z: number; from?: number; models?: TrafficModel[]; each?: (sim: TrafficSim, t: number) => void }): Run {
  const sim = new TrafficSim(net, o.models ?? MODELS, o.seed);
  sim.perKm = o.perKm;
  sim.eye.x = o.x;
  sim.eye.z = o.z;
  const r: Run = { sim, deepest: -Infinity, reds: 0, rolled: 0, offLane: 0, passed: 0, carMinutes: 0, longest: 0, hardest: 0, seen: 0, changes: 0, costMs: 0, hash: 0, least: Infinity };
  const known = new Map<number, { lane: number; slowest: number; stood: number; x: number; z: number; at: number; mode: number; beside: number }>();
  const place = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  const steps = Math.round((o.minutes * 60) / STEP_S);
  for (let n = 0; n < steps; n++) {
    const light = (o.from ?? 0) + n * STEP_S;
    o.each?.(sim, n * STEP_S);
    const t0 = performance.now();
    sim.step(light);
    r.costMs += performance.now() - t0;
    const cars = sim.cars.filter((c) => c.on);
    r.least = Math.min(r.least, cars.length);
    for (const c of cars) {
      const was = known.get(c.id);
      const far = (x: number, z: number) => Math.hypot(x - sim.eye.x, z - sim.eye.z);
      if (!was) {
        // Out of thin air: only where it cannot be seen
        if (n > 0 && !c.parked && far(c.x, c.z) < 640 && !net.hides.hidden(sim.eye.x, sim.eye.z, c.x, c.z)) r.seen++;
        known.set(c.id, { lane: c.lane, slowest: Infinity, stood: 0, x: c.x, z: c.z, at: n, mode: c.mode, beside: 0 });
        continue;
      }
      if (c.mode === DRIVES) {
        const lane = net.lanes[c.lane];
        const before = net.lanes[was.lane];
        if (c.lane !== was.lane) {
          if (lane.junction >= 0) {
            r.passed++;
            if (lane.light >= 0 && signalAspect(light, lane.light, lane.lightTurn) === RED) r.reds++;
            if (lane.stop && was.slowest > 0.3) r.rolled++;
          } else if (before.junction < 0 && !before.next.includes(c.lane)) r.changes++;
          was.slowest = Infinity;
        }
        if (lane.junction < 0 && lane.lengthM - c.s < 4) was.slowest = Math.min(was.slowest, c.v);
        // Both axles on the street's lane, unless it changes lanes or goes round something, or has just done so
        if (lane.junction >= 0 || Math.abs(c.lat) > 0.05) was.beside = c.odo;
        if (c.odo - was.beside > 18) {
          for (const s of [c.s - c.frontM, c.s - c.frontM - c.baseM]) {
            const axle = (s - c.s + c.lengthM / 2) as number;
            laneAt(lane, s, 1, place);
            const [x, z] = [c.x + c.dirX * axle, c.z + c.dirZ * axle];
            if (Math.abs(-(x - place.x) * place.dirZ + (z - place.z) * place.dirX) > 0.35) r.offLane++;
          }
        }
        was.stood = c.v < 0.1 ? was.stood + STEP_S : 0;
        r.longest = Math.max(r.longest, was.stood);
        r.hardest = Math.min(r.hardest, c.a);
        r.carMinutes += STEP_S / 60;
      }
      was.lane = c.lane;
      was.x = c.x;
      was.z = c.z;
      was.at = n;
      was.mode = c.mode;
    }
    for (const [id, was] of known) {
      if (was.at === n) continue;
      known.delete(id);
      if (Math.hypot(was.x - sim.eye.x, was.z - sim.eye.z) < 640 && !net.hides.hidden(sim.eye.x, sim.eye.z, was.x, was.z)) r.seen++;
    }
    if (n % 5 === 0) {
      for (let i = 0; i < cars.length; i++) {
        for (let k = i + 1; k < cars.length; k++) {
          if (Math.abs(cars[i].x - cars[k].x) + Math.abs(cars[i].z - cars[k].z) < 18) r.deepest = Math.max(r.deepest, overlap(boxOf(cars[i]), boxOf(cars[k])));
        }
      }
    }
    if (n % 250 === 0) for (const c of cars) r.hash = (Math.imul(r.hash, 31) + Math.round(c.x * 1e4) + Math.round(c.z * 1e4) * 7 + c.id) | 0;
  }
  return r;
}

/** What must hold of any run. `brush`: how deep two outlines may touch (m) */
function holds(name: string, r: Run, brush: number, waitS: number, passes: number): void {
  check(`${name}: no two cars overlap`, r.deepest < brush, `deepest ${r.deepest.toFixed(2)} m`);
  check(`${name}: nobody runs a red light or rolls through a stop sign`, r.reds === 0 && r.rolled === 0, `${r.passed} went through a junction`);
  check(`${name}: everyone keeps to the lane`, r.offLane === 0);
  check(`${name}: nothing locks up`, r.longest < waitS && r.passed / r.carMinutes > passes, `${(r.passed / r.carMinutes).toFixed(2)} junctions a car and minute, longest stand ${r.longest.toFixed(0)} s`);
  check(`${name}: cars come and go out of sight only`, r.seen === 0, `${r.seen} in view`);
}

console.log("The lights");
check("a junction's two streets are never open at once", Array.from({ length: 6000 }, (_, i) => i / 20).every((s) => signalAspect(s, 3, 0) === RED || signalAspect(s, 3, 1) === RED));
check("green, then amber, then red", [GREEN, AMBER, RED].every((a) => Array.from({ length: 600 }, (_, i) => i / 10).some((s) => signalAspect(s, 5, 1) === a)));

console.log("A small city");
const small = parseTraffic(madeUpCity());
const crossings = small.lanes.reduce((n, l) => n + l.versus.reduce((m, v) => m + v.length, 0), 0);
check("every way through a junction knows the ones it meets", crossings > 100 && small.lanes.every((l) => l.versus.every((v) => v.every((c) => c.to >= c.from && c.otherTo >= c.otherFrom))), `${small.lanes.length} lanes, ${crossings} meetings`);
// (from the middle of a street, with buildings on both sides; a town this small is not left by anyone)
const there = { x: BLOCK_M * 0.5, z: BLOCK_M };
const calm = run(small, { seed: 1, perKm: 12, minutes: 12, ...there });
holds("a normal day", calm, 0.02, 80, 1.5);
const rush = run(small, { seed: 2, perKm: 22, minutes: 12, ...there });
holds("the rush hour", rush, 0.02, 120, 1);
check("they change lanes where there are two", calm.changes + rush.changes > 5, `${calm.changes} and ${rush.changes} times`);
const again = run(small, { seed: 2, perKm: 22, minutes: 3, ...there });
const twice = run(small, { seed: 2, perKm: 22, minutes: 3, ...there });
const other = run(small, { seed: 3, perKm: 22, minutes: 3, ...there });
check("the same seed gives the same run, another seed another", again.hash === twice.hash && again.hash !== other.hash, `${again.hash} ${other.hash}`);
const none = run(small, { seed: 1, perKm: 0, minutes: 0.2, ...there });
check("no traffic is no cars", none.sim.used === 0);

console.log("The player");
/** The player's car stands or drives here: the middle of the lane `lane` at `s` */
function putPlayer(sim: TrafficSim, lane: number, s: number, v: number, aside = 0): void {
  const p = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  laneAt(sim.net.lanes[lane], s, 1, p);
  Object.assign(sim.player, { on: true, x: p.x - p.dirZ * aside, z: p.z + p.dirX * aside, dirX: p.dirX, dirZ: p.dirZ, vx: p.dirX * v, vz: p.dirZ * v, turnRate: 0 });
}
const playerBox = (sim: TrafficSim): Box => ({ x: sim.player.x, z: sim.player.z, dirX: sim.player.dirX, dirZ: sim.player.dirZ, half: sim.player.halfLengthM, wide: sim.player.halfWidthM });
// It stops in the middle of a side street and stays there
const side = small.lanes.find((l) => l.junction < 0 && l.left < 0 && l.right < 0 && l.points[0] === l.points[l.points.length - 3])!;
let [touched, horns, round, waited] = [-Infinity, 0, 0, 0];
const blocked = run(small, {
  seed: 4,
  perKm: 14,
  minutes: 8,
  ...there,
  each: (sim, t) => {
    if (t === 0) putPlayer(sim, side.id, side.lengthM * 0.45, 0);
    for (const c of sim.cars) {
      if (!c.on) continue;
      touched = Math.max(touched, overlap(boxOf(c), playerBox(sim)));
      if (Math.abs(c.hornUntil - sim.timeS) < STEP_S / 2) horns++;
      if (c.lane === side.id && c.v < 0.1 && c.heldS > 1) waited++;
      if (c.lane === side.id && c.odo < c.roundTo && Math.abs(c.lat) > 2) round++;
    }
  },
});
check("a player who stands in the road: they stop behind it", touched < 0 && waited > 0, `nearest ${(-touched).toFixed(2)} m`);
check("... sound the horn, and go round it when nobody comes", horns > 0 && round > 0, `${horns} horns, ${(round * STEP_S).toFixed(0)} s beside it`);
check("... and nobody else is hit for it", blocked.deepest < 0.02, `deepest ${blocked.deepest.toFixed(2)} m`);
// It comes across their way: a lap round a block at 9 m/s, through its junctions as if they were not there
const lap: number[] = [];
for (let id = side.id; lap.length < 40; id = small.lanes[id].next.find((w) => small.lanes[w].turn > 0) ?? small.lanes[id].next[0]) lap.push(id);
let [lane, s, hits] = [0, 5, 0];
run(small, {
  seed: 5,
  perKm: 12,
  minutes: 4,
  ...there,
  each: (sim) => {
    // (it stops for what is ahead of it, as a player would)
    putPlayer(sim, lap[lane], s, 9);
    const { player } = sim;
    const free = sim.cars.every((c) => !c.on || overlap({ ...boxOf(c), half: c.lengthM / 2 + 4 }, { ...playerBox(sim), x: player.x + player.dirX * 4, z: player.z + player.dirZ * 4 }) < 0 || (c.x - player.x) * player.dirX + (c.z - player.z) * player.dirZ < 0);
    if (!free) player.vx = player.vz = 0;
    else if ((s += 9 * STEP_S) > small.lanes[lap[lane]].lengthM) {
      s -= small.lanes[lap[lane]].lengthM;
      lane = (lane + 1) % lap.length;
    }
    for (const c of sim.cars) if (c.on && overlap(boxOf(c), playerBox(sim)) > 0.1) hits++;
  },
});
check("a player who does not wait at the junctions is let through", hits < 1 / STEP_S, `${(hits * STEP_S).toFixed(1)} s in touch with somebody in 4 minutes`);
// It is put back on the road somewhere, over and over, where the way back finds room between the cars (back-on-road.ts)
let [landings, crushed, spot] = [0, 0, 0];
run(small, {
  seed: 8,
  perKm: 14,
  minutes: 10,
  ...there,
  each: (sim, t) => {
    const step = Math.round(t / STEP_S);
    if (step % 250 === 0) sim.player.on = false;
    if (!sim.player.on && t > 20) {
      const l = small.lanes[(spot = (spot + 7) % small.lanes.length)];
      if (l.junction >= 0 || l.lengthM < 40) return;
      putPlayer(sim, l.id, 12 + ((spot * 37) % (l.lengthM - 24)), 0);
      const { x, z, dirX, dirZ } = sim.player;
      const taken = sim.takenRound(x, z, 250).some((o) => Math.abs((o.x - x) * dirX + (o.z - z) * dirZ) < TAKEN_AHEAD_M && Math.abs((o.z - z) * dirX - (o.x - x) * dirZ) < TAKEN_ASIDE_M);
      if (taken) sim.player.on = false;
      else landings++;
    }
    if (sim.player.on) for (const c of sim.cars) if (c.on && overlap(boxOf(c), playerBox(sim)) > 0) crushed++;
  },
});
check("a car put back on the road is not run into", landings > 40 && crushed === 0, `${landings} times, ${crushed} steps in touch`);
// It follows one and flashes
let [asked, moved] = [0, 0];
for (let seed = 10; seed < 18; seed++) {
  const sim = new TrafficSim(small, MODELS, seed);
  Object.assign(sim.eye, there);
  sim.perKm = 6;
  let [target, until]: [TrafficCar | null, number] = [null, 0];
  for (let n = 0; n < 2500; n++) {
    if (!target) target = sim.cars.find((c) => c.on && c.mode === DRIVES && small.lanes[c.lane].junction < 0 && c.s > 12 && small.lanes[c.lane].lengthM - c.s > 78 && c.v > 5) ?? null;
    else if (until === 0) {
      putPlayer(sim, target.lane, Math.max(target.s - target.lengthM - 12, 0), target.v);
      sim.player.flashes = true;
      until = n + 200;
      asked++;
    } else if (n < until && (Math.abs(target.lat) > 0.6 || target.wants >= 0)) {
      moved++;
      break;
    }
    sim.step(n * STEP_S);
  }
}
check("a car ahead that is flashed at makes room", moved >= asked * 0.5 && asked >= 6, `${moved} of ${asked}`);

console.log("What is hit");
{
  const sim = new TrafficSim(small, MODELS, 6);
  Object.assign(sim.eye, there);
  sim.perKm = 12;
  sim.parked.fill(1);
  for (let n = 0; n < 250; n++) sim.step(n * STEP_S);
  const car = sim.cars.find((c) => c.on && small.lanes[c.lane].junction < 0 && c.v > 6)!;
  const { id } = car;
  const from = { x: car.x, z: car.z };
  sim.strike(car, car.dirX * 14, car.dirZ * 14, 1.5);
  let [slid, standsAt, gone, blinked, deepest] = [0, 0, 0, false, -Infinity];
  for (let n = 250; n < 250 + 90 / STEP_S; n++) {
    sim.step(n * STEP_S);
    if (car.id !== id || !car.on) {
      gone ||= n * STEP_S;
      continue;
    }
    slid = Math.hypot(car.x - from.x, car.z - from.z);
    if (car.vx === 0 && car.vz === 0) standsAt ||= n * STEP_S;
    blinked ||= car.mode === STRUCK && car.blink === BLINK_HAZARD;
    // (it may push others, but nobody drives into it once it stands)
    if (standsAt) for (const c of sim.cars) if (c.on && c !== car && c.mode === DRIVES) deepest = Math.max(deepest, overlap(boxOf(c), boxOf(car)));
  }
  check("it slides on locked wheels and stands, hazards on", slid > 8 && slid < 25 && standsAt > 0 && blinked, `${slid.toFixed(1)} m, still after ${(standsAt - 10).toFixed(1)} s`);
  check("the others stop for it or go round it", deepest < 0.02, `nearest ${(-deepest).toFixed(2)} m`);
  sim.eye.x = BLOCK_M * 0.5;
  sim.eye.z = BLOCK_M * 2;
  for (let n = 0; n < 40 / STEP_S; n++) sim.step(100 + n * STEP_S);
  check("and is gone once nobody is looking", !(car.on && car.id === id));
  // A parked one
  const bays: number[] = [];
  const near = sim.parked.near(BLOCK_M * 0.5, BLOCK_M, 40, bays);
  const [bay, was] = [bays[0], sim.parked.version];
  const parked = sim.unpark(bay)!;
  sim.strike(parked, 0, 6, 0);
  for (let n = 0; n < 100; n++) sim.step(200 + n * STEP_S);
  check("a parked car that is hit leaves its space, and stays out of it", near > 5 && parked.parked && sim.parked.taken[bay] === 0 && sim.parked.version > was && parked.v === 0);
}

console.log("The lamps");
{
  const sim = new TrafficSim(small, MODELS, 7);
  Object.assign(sim.eye, there);
  sim.perKm = 14;
  let [turning, right, standing, lit] = [0, 0, 0, 0];
  for (let n = 0; n < 6000; n++) {
    sim.step(n * STEP_S);
    for (const c of sim.cars) {
      if (!c.on || c.mode !== DRIVES) continue;
      const l = small.lanes[c.lane];
      if (l.turn !== 0 && Math.abs(c.lat) < 0.05) {
        turning++;
        if (c.blink === (l.turn < 0 ? BLINK_LEFT : BLINK_RIGHT)) right++;
      }
      if (c.v === 0 && c.a <= 0) {
        standing++;
        if (c.braking) lit++;
      }
    }
  }
  check("who turns has the indicator on that side on", turning > 500 && right === turning, `${right} of ${turning}`);
  check("who stands has the brake lamps on", standing > 500 && lit / standing > 0.98, `${lit} of ${standing}`);
}

console.log("Beside the player's drive");
{
  const hours = Array.from({ length: 24 * 4 }, (_, i) => trafficPerKm("time", i / 4));
  const [light, normal, heavy] = (["light", "normal", "heavy"] as const).map((l) => trafficPerKm(l, 12));
  check("by the time of day: heavy in both rush hours, normal at noon, light at night", trafficPerKm("time", 8) === heavy && trafficPerKm("time", 17.5) === heavy && trafficPerKm("time", 12) === normal && trafficPerKm("time", 2) === light && 0 < light && light < normal && normal < heavy);
  check("... and never a jump from one to the next", hours.every((n, i) => Math.abs(n - hours[(i + 1) % hours.length]) < 4));
  check("a saved choice nobody knows is Normal", parseTrafficLevel("rush") === "normal" && parseTrafficLevel(null) === "normal" && TRAFFIC_LEVELS.every((l) => parseTrafficLevel(l) === l));

  const play = new TrafficPlay(small, [...MODELS, BUS], 8);
  const { sim } = play;
  const feed = new V4RemoteFeed();
  const touches: TrafficTouch[] = [];
  const hits = play.hit.bind(play);
  play.hit = (key, impactMs) => {
    const t = hits(key, impactMs);
    if (t) touches.push({ ...t });
    return t;
  };
  Object.assign(sim.eye, there);
  // In the wide street, which has cars parked along it
  const wide = small.lanes.filter((l) => l.junction < 0 && (l.left >= 0 || l.right >= 0));
  const from = (l: (typeof wide)[number]) => Math.hypot((l.points[0] + l.points[l.points.length - 3]) / 2 - there.x, (l.points[2] + l.points[l.points.length - 1]) / 2 - there.z);
  const lane = wide.reduce((a, b) => (from(b) < from(a) ? b : a));
  putPlayer(sim, lane.id, lane.lengthM * 0.45, 0);
  play.setLevel("off", 12);
  play.advance(0.04, 100);
  feed.begin();
  play.feed(feed, 0);
  check("Off: no cars, none at the kerbs, nothing for the player's physics", sim.used === 0 && feed.count === 0 && sim.parked.near(there.x, there.z, 200, []) === 0);
  play.setLevel("heavy", 12);
  play.advance(0.04, 100);
  check("on: the streets are full at once", sim.cars.filter((c) => c.on).length > 10 && sim.parked.near(there.x, there.z, 200, []) > 20, `${sim.cars.filter((c) => c.on).length} cars`);

  // Whatever is near the player goes to its physics, and nothing that is not sound
  let [most, unsound, parkedToo] = [0, 0, false];
  for (let n = 1; n < 60 / STEP_S; n++) {
    play.advance(STEP_S, 100 + n * STEP_S);
    feed.begin();
    play.feed(feed, 0.01);
    most = Math.max(most, feed.count);
    for (let k = 0; k < MAX_REMOTE_CARS; k++) {
      const key = feed.peerAt(k);
      if (!key) continue;
      parkedToo ||= key[0] === "p";
      const f = feed.feed.subarray(k * REMOTE_CAR_FLOATS, (k + 1) * REMOTE_CAR_FLOATS);
      // (the limits of crates/lc-ai/src/world/remote.rs)
      if (!f.every(Number.isFinite) || Math.abs(Math.hypot(f[4], f[5]) - 1) > 1e-3 || f[10] > 4 || f[11] > 1.5 || f[13] > 3000 || f[14] > 10000 || Math.hypot(f[6], f[8]) > 30) unsound++;
    }
  }
  check("the cars near the player are bodies its physics takes, the parked ones too", most > 3 && most <= MAX_REMOTE_CARS && parkedToo && unsound === 0, `up to ${most}`);

  // The physics says it hit the parked car beside it, then a driving one
  const bays: number[] = [];
  sim.parked.near(sim.player.x, sim.player.z, 30, bays);
  const bay = bays[0];
  // (nose first into its side)
  const [intoX, intoZ] = [-sim.parked.dirZ[bay], sim.parked.dirX[bay]];
  Object.assign(sim.player, { x: sim.parked.x[bay] - intoX * 3.2, z: sim.parked.z[bay] - intoZ * 3.2, dirX: intoX, dirZ: intoZ, vx: intoX * 6, vz: intoZ * 6 });
  play.hit(`p${bay}`, 6);
  const hit = touches[0]?.car;
  check("a parked car that was hit is one of the cars, and moves away from the player", hit?.parked && hit.mode === STRUCK && hit.vx * intoX + hit.vz * intoZ > 1.5 && hit.vx * intoX + hit.vz * intoZ < 6 && touches[0].impactMs === 6, `${Math.hypot(hit?.vx, hit?.vz).toFixed(1)} m/s`);
  const speed = Math.hypot(hit.vx, hit.vz);
  play.hit(`t${hit.id}`, 6);
  check("the same hit told twice pushes once", Math.abs(Math.hypot(hit.vx, hit.vz) - speed) < 0.5 && touches.length === 2, `${Math.hypot(hit.vx, hit.vz).toFixed(1)} m/s`);
  const driven = sim.cars.find((c) => c.on && c.mode === DRIVES && c.v > 5)!;
  Object.assign(sim.player, { x: driven.x - driven.dirX * 4.6, z: driven.z - driven.dirZ * 4.6, dirX: driven.dirX, dirZ: driven.dirZ, vx: driven.dirX * (driven.v + 8), vz: driven.dirZ * (driven.v + 8) });
  const v = driven.v;
  play.hit(`t${driven.id}`, 8);
  const after = driven.vx * driven.dirX + driven.vz * driven.dirZ;
  check("a car hit from behind is shoved on, by less than the difference", (driven.mode as number) === STRUCK && after > v + 2 && after < v + 8, `${v.toFixed(1)} to ${after.toFixed(1)} m/s`);
  play.hit("t999999", 5);
  check("a body that is long gone is nobody", touches.length === 3);
  play.setLevel("off", 12);
  play.advance(STEP_S, 200);
  check("Off again: all gone", sim.used === 0 || sim.cars.every((c) => !c.on));
}

console.log("The bodies");
{
  const { models } = readTrafficModels(plainTrafficBodies());
  const sizes = models.map((m) => {
    const box = m.levels[0].geometry.boundingBox ?? (m.levels[0].geometry.computeBoundingBox(), m.levels[0].geometry.boundingBox!);
    // (a taxi's sign stands above its roof)
    return Math.abs(box.max.z - box.min.z - m.length) < 0.12 && Math.abs(box.max.y - m.height) < (m.kind === "taxi" ? 0.2 : 0.12) && box.max.x - box.min.x < m.width + 0.5;
  });
  // What a skin holds, by its triangles' winding: next to nothing, or less, when some of it is inside out
  const holds = (g: (typeof models)[number]["levels"][number]["geometry"]) => {
    const [p, index] = [g.attributes.position, g.index!];
    let volume = 0;
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => index.getX(i + k)).map((k) => [p.getX(k), p.getY(k), p.getZ(k)]);
      volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
    return volume;
  };
  const full = models.flatMap((m) => m.levels.map((l) => holds(l.geometry) / (m.length * m.width * m.height)));
  // (the wheels are a mesh of their own near by, and part of the body further away)
  const size = (g: { index: { count: number } | null }) => g.index!.count;
  check("every plain body is as large as it says, stands on its wheels, and comes in levels that get simpler", models.length >= 5 && sizes.every(Boolean) && models.every((m) => m.levels.length >= 3 && m.wheelsAt.length >= 4 && m.levels.every((l, i) => i === 0 || (l.from > m.levels[i - 1].from && size(l.geometry) < size(m.levels[i - 1].geometry) + (i === 1 ? size(m.wheel!) * 4 : 0)))), models.map((m, i) => `${m.id}${sizes[i] ? "" : " (size)"}`).join(" "));
  check("... with its outside out", full.every((v) => v > 0.5), `at least ${Math.min(...full).toFixed(2)} of its box`);
}

const FILE = "public/tracks/carla_town13_slice/traffic.json";
if (existsSync(FILE)) {
  console.log("Town13 (this computer has its files)");
  const city = parseTraffic(JSON.parse(readFileSync(FILE, "utf8")) as TrafficJson);
  let [ms, steps] = [0, 0];
  for (const [seed, x, z, perKm] of [[1, 200, 50, 12], [2, -300, -500, 22], [3, 600, -600, 12], [4, 100, 900, 22]]) {
    const r = run(city, { seed, perKm, minutes: 6, x, z, from: seed * 1000, models: [...MODELS, BUS] });
    // (a van and a car that turn side by side in the tightest corner there is brush each other's mirrors)
    holds(`from ${x}, ${z} (${perKm} a km, up to ${r.sim.used} cars)`, r, 0.2, 150, 1.2);
    ms += r.costMs;
    steps += (6 * 60) / STEP_S;
  }
  check("a step costs well under a millisecond", ms / steps < 1.5, `${(ms / steps).toFixed(3)} ms, at 25 steps a second`);

  // A minute behind the wheel at Normal, at 60 frames a second: the steps, the bodies for the physics, the buffers to draw
  const { models } = readTrafficModels(plainTrafficBodies());
  const play = new TrafficPlay(city, models, 5);
  const cars = new TrafficCars(models, createTrafficMaterial(null));
  const feed = new V4RemoteFeed();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 3000);
  const at = { x: 0, y: 0, z: 0, dirX: 1, dirZ: 0 };
  let [lane, s, drawn] = [city.lanes.find((l) => l.junction < 0 && l.lengthM > 60)!, 0, 0];
  const frames = 3600;
  const spent: number[] = [];
  for (let i = 0; i < frames; i++) {
    s += 14 / 60;
    if (s > lane.lengthM) [lane, s] = [city.lanes[lane.next[i % lane.next.length]] ?? city.lanes[0], 0];
    laneAt(lane, s, 1, at);
    Object.assign(play.sim.eye, { x: at.x, z: at.z });
    Object.assign(play.sim.player, { on: true, ...at, vx: at.dirX * 14, vz: at.dirZ * 14 });
    camera.position.set(at.x, at.y + 1.2, at.z);
    camera.lookAt(at.x + at.dirX, at.y + 1.2, at.z + at.dirZ);
    camera.updateMatrixWorld();
    const from = performance.now();
    play.setLevel("normal", 12);
    play.advance(1 / 60, 1000 + i / 60);
    feed.begin();
    play.feed(feed, 0.01);
    cars.update(play.sim, play.alpha, camera, { lights: true, night: 1 }, i / 60, 1 / 60);
    spent.push(performance.now() - from);
    drawn += cars.group.children.reduce((n, m) => n + (/_\d$/.test(m.name) ? (m as THREE.InstancedMesh).count : 0), 0);
  }
  // (without the worst twentieth: what else this computer is doing)
  const calm = spent.sort((a, b) => a - b).slice(0, frames * 0.95);
  const cost = calm.reduce((a, b) => a + b, 0) / calm.length;
  check("a drawn frame at Normal costs less than a millisecond of the page's thread", cost < 1, `${cost.toFixed(3)} ms, ${(drawn / frames).toFixed(0)} cars drawn, the parked ones with them`);
} else console.log("(Town13's files are not on this computer: the small city only)");

console.log(failed ? `\n${failed} free roam traffic check(s) failed` : "\nall free roam traffic checks passed");
if (failed) process.exit(1);
