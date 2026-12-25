/**
 * The steering torque the wheel would be sent, V4 against the game's own physics, on the same ground with the same
 * inputs (npx tsx src/lib/input/v4-ffb-ab-test.ts; `--json` adds the numbers as one JSON line):
 *
 *  - V4: the real st WASM build, one 500 Hz step a call on a 23,808-byte image, read as the page reads it: the FFB
 *    ring's sample of each step (`ffb_torque_norm`) drained by the page's `V4FfbFeed`, the HUD's `rack_torque_nm`,
 *    `lat_g`, speed
 *  - the game's physics: the AMG GT3 sim the page drives (`createAmgGt3Sim`), stepped at 0.002 s, read from its
 *    telemetry: `ffbSubframeSamples` (one a 500 Hz step), `lateralG`, speed
 *
 * Both drive the AMG GT3 with the page's semi-pro aids on one collider (TrackColliderQuery, encoded for V4 by
 * track-codec.ts as the page loads it): a flat 2 km pad, and a raised kerb strip laid at 2° to the car's path so its
 * wheels climb it, ride it and come down. The same driver (a speed hold on the throttle, a lateral-g hold on the
 * steering) drives both:
 *
 *  1. at rest, no inputs: zero torque
 *  2. a steady 1 g corner at 80, 140 and 200 km/h, each way: the torque's mean and its sign (the same on both)
 *  3. a slalom at 120 km/h (the same open-loop steering, 0.8 Hz)
 *  4. a kerb strike at 140 km/h
 *  5. a straight at 200 km/h
 *
 * For each: the mean, the peak |torque| and the RMS in 0-10, 10-30, 30-60 and 60-120 Hz (Hann-windowed periodogram of
 * the detrended 500 Hz series; the bands' powers sum to its variance). Checked hard: every sample finite, zero at rest,
 * both cars turning the same way, and the corner torque's sign the same on both once V4's samples are in the wheel's
 * sign (`V4FfbFeed`, v4-ffb.ts: V4 publishes the opposite sign). The levels are reported, not judged.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import * as THREE from "three";
import type { CarTelemetry } from "@/types/f1";
import { createAmgGt3Sim } from "../sim/gt3/AmgGt3Sim";
import { TrackColliderQuery, TrackWallQuery } from "../sim/f12026-car/TrackColliderQuery";
import type { F12026CarSim } from "../sim/f12026-car/F12026CarSim";
import { CarPoseFrame, HudFrame, InputCommand, SAB_CMD_OFFSET, SAB_FFB_RING_OFFSET, SAB_HUD_OFFSET, SAB_POSES_OFFSET, SAB_TOTAL_BYTES, SimSharedHeader } from "../sim/transport/abi";
import { encodeTrackCollider, encodeTrackWalls } from "../sim/transport/track-codec";
import { VEHICLE_CODE_AMG_GT3 } from "../sim/transport/vehicle-codes";
import type { WasmSimWorldLike } from "../sim/transport/wasm-loader";
import { serializeDriverAidsJson } from "../v4-aids-serializer";
import { VEHICLE_MODELS } from "../cars/vehicle-models";
import { DEFAULT_PLAYER_SETTINGS } from "../settings/player-settings";
import { createFlatTestTrack } from "../../../scripts/lib/flat-track";
import { V4FfbFeed } from "./v4-ffb";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const DT = 0.002;
const HZ = 500;

let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
}

// ---- the ground: a flat pad and a kerb strip

/** The kerb's cross-section (m across, m up), outside edge first: a 0.3 m ramp, a 0.6 m top 40 mm up, a 0.3 m ramp */
const KERB_PROFILE: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.3, 0.04],
  [0.9, 0.04],
  [1.2, 0],
];
/** The kerb runs from (KERB_X0, KERB_Z0) for KERB_LEN_M at KERB_ANGLE to +Z, rising towards the car's right (−X) */
const KERB_X0 = -2.0;
const KERB_Z0 = 180;
const KERB_LEN_M = 60;
const KERB_ANGLE = (2 * Math.PI) / 180;

function padRoot(): THREE.Group {
  const root = new THREE.Group();
  const g = new THREE.PlaneGeometry(2000, 2000, 16, 16);
  g.rotateX(-Math.PI / 2);
  // (z from −200 to 1,800: the game's car is placed by lap distance on a pad track from z = 0)
  g.translate(0, 0, 800);
  const road = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
  road.name = "Track_Collider_Road";
  road.userData.surface = "road";
  root.add(road);
  // The kerb: rows every 0.5 m along it; u runs along it (KERB_LEN_M a unit), v across it, so its serrations apply
  const along = new THREE.Vector3(Math.sin(KERB_ANGLE), 0, Math.cos(KERB_ANGLE));
  const across = new THREE.Vector3(along.z, 0, -along.x);
  const rows = Math.round(KERB_LEN_M / 0.5) + 1;
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let r = 0; r < rows; r++) {
    const d = (r / (rows - 1)) * KERB_LEN_M;
    for (const [a, h] of KERB_PROFILE) {
      pos.push(KERB_X0 + along.x * d + across.x * a, h, KERB_Z0 + along.z * d + across.z * a);
      uv.push(r / (rows - 1), a / 1.2);
    }
  }
  const n = KERB_PROFILE.length;
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c + 1 < n; c++) {
      const a = r * n + c;
      index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
    }
  }
  const kg = new THREE.BufferGeometry();
  kg.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  kg.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  kg.setIndex(index);
  const kerb = new THREE.Mesh(kg, new THREE.MeshBasicMaterial());
  kerb.name = "Track_Kerbs";
  kerb.userData.surface = "kerb";
  kerb.userData.uvScaleM = KERB_LEN_M;
  root.add(kerb);
  const wg = new THREE.BoxGeometry(1, 2, 2000);
  wg.translate(950, 1, 800);
  const wall = new THREE.Mesh(wg, new THREE.MeshBasicMaterial());
  wall.name = "Track_Collider_Wall_1";
  root.add(wall);
  root.updateMatrixWorld(true);
  return root;
}

// ---- the two cars behind one interface

interface Reading {
  speedKmh: number;
  latG: number;
  z: number;
  x: number;
}
interface Car {
  readonly name: string;
  /** One 500 Hz step; the FFB samples of the step (in the wheel's sign) pushed to `ffb` */
  step(throttle: number, brake: number, steer: number, ffb: number[], rackNm?: number[]): Reading;
  free?(): void;
}

interface Glue {
  initSync(init: { module: BufferSource }): unknown;
  WasmSimWorld: new () => WasmSimWorldLike;
}
let glue: Glue | null = null;
async function wasmGlue(): Promise<Glue> {
  if (glue) return glue;
  const g = (await import(pathToFileURL(path.join(ROOT, "public/wasm/st/lc-sim-st.js")).href)) as Glue;
  g.initSync({ module: readFileSync(path.join(ROOT, "public/wasm/st/lc-sim-st_bg.wasm")) });
  glue = g;
  return g;
}

const AIDS = (() => {
  const dials = VEHICLE_MODELS["amg-gt3"].simProfile!.assistDials.semi_pro;
  return serializeDriverAidsJson(
    "amg-gt3",
    { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro" },
    { tcLevel: dials.tcLevel, tc2Level: dials.tc2Level, tcSlipAngleLevel: dials.tcSlipAngleLevel ?? 0, absLevel: dials.absLevel },
    true,
    true
  );
})();

async function v4Car(root: THREE.Group, x: number, z: number, speedMs: number): Promise<Car> {
  const { WasmSimWorld } = await wasmGlue();
  const world = new WasmSimWorld();
  world.load_track_lctg(encodeTrackCollider(TrackColliderQuery.fromTrackRoot(root).toBuffers()));
  world.load_walls_lctw(encodeTrackWalls(TrackWallQuery.fromTrackRoot(root).toBuffers()));
  world.set_driver_aids!(0, AIDS);
  world.spawn_car(0, VEHICLE_CODE_AMG_GT3, x, 0, z, 0, speedMs);
  const image = new Uint8Array(SAB_TOTAL_BYTES);
  const dv = new DataView(image.buffer);
  const C = InputCommand.f;
  const H = HudFrame.f;
  let seq = 0;
  // The page's drain (v4-ffb.ts) on the step's samples: what the wheel gets, in its sign
  const feed = new V4FfbFeed();
  const ring = {
    ffbDrain(out: Float32Array): number {
      const n = Math.min(out.length, dv.getUint32(SimSharedHeader.f.ffb_write_idx.offset, true));
      for (let k = 0; k < n; k++) out[k] = dv.getFloat32(SAB_FFB_RING_OFFSET + 4 * k, true);
      return n;
    },
  };
  return {
    name: "V4",
    step(throttle, brake, steer, ffb, rackNm) {
      image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
      dv.setUint32(SAB_CMD_OFFSET + C.seq.offset, ++seq, true);
      dv.setFloat64(SAB_CMD_OFFSET + C.frame_dt_s.offset, DT, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.throttle.offset, throttle, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.brake.offset, brake, true);
      dv.setFloat32(SAB_CMD_OFFSET + C.steer.offset, steer, true);
      dv.setUint32(SAB_CMD_OFFSET + C.folded_frames.offset, 1, true);
      world.step_500hz(image, 1);
      feed.drain(ring, seq * DT * 1000);
      for (const s of feed.samples) ffb.push(s);
      rackNm?.push(dv.getFloat32(SAB_HUD_OFFSET + H.rack_torque_nm.offset, true));
      return {
        speedKmh: dv.getFloat32(SAB_HUD_OFFSET + H.speed_kmh.offset, true),
        latG: dv.getFloat32(SAB_HUD_OFFSET + H.lat_g.offset, true),
        x: dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset, true),
        z: dv.getFloat64(SAB_POSES_OFFSET + CarPoseFrame.f.pos.offset + 16, true),
      };
    },
    free: () => world.free(),
  };
}

function tsCar(root: THREE.Group, x: number, z: number, speedMs: number): Car {
  const sim: F12026CarSim = createAmgGt3Sim(createFlatTestTrack(4000, 2000), root);
  sim.assistPreset = "semi_pro";
  sim.resetToStartGrid(false);
  // The pad's centreline runs along +Z at x = 0, its right (−X) the lateral offset's positive side
  sim.teleportToDistance(z, speedMs, -x);
  return {
    name: "TS",
    step(throttle, brake, steer, ffb) {
      const t: CarTelemetry = sim.step(DT, { throttle, brake, analogSteer: steer });
      for (const s of t.ffbSubframeSamples ?? []) ffb.push(s);
      return { speedKmh: t.speedKmh, latG: t.lateralG, x: sim.worldPosition.x, z: sim.worldPosition.z };
    },
  };
}

// ---- the driver

/** Holds `kmh` on the throttle (brakes 3 km/h over it) */
class SpeedHold {
  throttle = 0.3;
  constructor(readonly kmh: number) {}
  inputs(speedKmh: number): [number, number] {
    const e = this.kmh - speedKmh;
    this.throttle = Math.min(1, Math.max(0, this.throttle + 0.004 * e));
    return e < -3 ? [0, Math.min(1, -0.05 * (e + 3))] : [this.throttle, 0];
  }
}

// ---- the spectrum

interface Stats {
  n: number;
  mean: number;
  peak: number;
  rms: number;
  bands: [number, number, number, number];
}
const BANDS: readonly (readonly [number, number])[] = [
  [0, 10],
  [10, 30],
  [30, 60],
  [60, 120],
];
function stats(x: readonly number[]): Stats {
  const n = x.length;
  let mean = 0;
  let peak = 0;
  for (const v of x) {
    mean += v;
    peak = Math.max(peak, Math.abs(v));
  }
  mean /= n;
  // Detrend (least-squares line), then a Hann window; P_k = 2|X_k|² / (N² · mean(w²)) sums to the variance
  let st = 0;
  let stt = 0;
  let sx = 0;
  let stx = 0;
  for (let i = 0; i < n; i++) {
    st += i;
    stt += i * i;
    sx += x[i];
    stx += i * x[i];
  }
  const slope = (n * stx - st * sx) / (n * stt - st * st || 1);
  const icpt = (sx - slope * st) / n;
  const y = new Float64Array(n);
  let w2 = 0;
  let variance = 0;
  for (let i = 0; i < n; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    const d = x[i] - (icpt + slope * i);
    variance += d * d;
    y[i] = d * w;
    w2 += w * w;
  }
  variance /= n;
  w2 /= n;
  const bands: [number, number, number, number] = [0, 0, 0, 0];
  for (let k = 1; k < n / 2; k++) {
    const f = (k * HZ) / n;
    const b = BANDS.findIndex(([lo, hi]) => f > lo && f <= hi);
    if (b < 0) continue;
    let re = 0;
    let im = 0;
    const a = (-2 * Math.PI * k) / n;
    for (let i = 0; i < n; i++) {
      re += y[i] * Math.cos(a * i);
      im += y[i] * Math.sin(a * i);
    }
    bands[b] += (2 * (re * re + im * im)) / (n * n * w2);
  }
  return { n, mean, peak, rms: Math.sqrt(variance), bands: bands.map(Math.sqrt) as Stats["bands"] };
}

// ---- the runs

interface Run {
  name: string;
  ffb: number[];
  rackNm: number[];
  latG: number[];
  speedKmh: number[];
  /** Where the car ended up across the pad (m, +X its left at the start) */
  endX: number;
}

type Driver = (r: Reading, t: number) => [number, number, number];

async function drive(name: string, make: () => Promise<Car> | Car, seconds: number, driver: Driver, keep: (r: Reading, t: number) => boolean): Promise<Run> {
  const car = await make();
  const run: Run = { name: `${car.name} ${name}`, ffb: [], rackNm: [], latG: [], speedKmh: [], endX: 0 };
  const ffb: number[] = [];
  const rack: number[] = [];
  let r: Reading = { speedKmh: 0, latG: 0, x: 0, z: 0 };
  for (let i = 0, steps = Math.round(seconds * HZ); i < steps; i++) {
    const t = i * DT;
    const [throttle, brake, steer] = driver(r, t);
    ffb.length = 0;
    rack.length = 0;
    r = car.step(throttle, brake, steer, ffb, rack);
    if (keep(r, t)) {
      run.ffb.push(...ffb);
      run.rackNm.push(...rack);
      run.latG.push(r.latG);
      run.speedKmh.push(r.speedKmh);
    }
  }
  run.endX = r.x;
  car.free?.();
  return run;
}

const mean = (x: readonly number[]): number => x.reduce((a, b) => a + b, 0) / Math.max(1, x.length);
const f3 = (v: number): string => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(3));

function report(rows: { label: string; a: Run; b: Run }[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  console.log(`\n${"scenario".padEnd(26)} ${"phys".padEnd(4)} ${"n".padStart(5)} ${"mean".padStart(7)} ${"peak".padStart(6)} ${"0-10".padStart(8)} ${"10-30".padStart(8)} ${"30-60".padStart(8)} ${"60-120".padStart(8)}  lat g   km/h  V4 rack Nm`);
  for (const { label, a, b } of rows) {
    const sa = stats(a.ffb);
    const sb = stats(b.ffb);
    for (const [run, s] of [
      [a, sa],
      [b, sb],
    ] as const) {
      const rack = run.rackNm.length ? f3(mean(run.rackNm)) : "";
      console.log(
        `${label.padEnd(26)} ${run.name.split(" ")[0].padEnd(4)} ${String(s.n).padStart(5)} ${f3(s.mean).padStart(7)} ${f3(s.peak).padStart(6)} ${s.bands.map((v) => v.toExponential(2).padStart(8)).join(" ")}  ${f3(mean(run.latG)).padStart(6)} ${f3(mean(run.speedKmh)).padStart(6)}  ${rack}`
      );
    }
    const ratio = sb.bands.map((v, k) => (v > 0 ? sa.bands[k] / v : NaN));
    console.log(`${"".padEnd(26)} V4/TS band RMS: ${ratio.map((v) => `×${v.toFixed(2)}`).join(" ")}`);
    out[label] = { v4: sa, ts: sb, ratio };
  }
  return out;
}

async function main(): Promise<void> {
  const root = padRoot();
  const both = async (label: string, x: number, z: number, kmh: number, seconds: number, driver: () => Driver, keep: (r: Reading, t: number) => boolean) => ({
    label,
    a: await drive(label, () => v4Car(root, x, z, kmh / 3.6), seconds, driver(), keep),
    b: await drive(label, () => tsCar(root, x, z, kmh / 3.6), seconds, driver(), keep),
  });
  const rows: { label: string; a: Run; b: Run }[] = [];

  // 1. At rest
  const rest = await both("at rest", 0, 100, 0, 3, () => () => [0, 0, 0], (_r, t) => t >= 1);
  rows.push(rest);
  for (const run of [rest.a, rest.b]) check(`1. ${run.name}: zero torque, no inputs`, run.ffb.length > 0 && run.ffb.every((v) => Math.abs(v) < 0.02), `max |${f3(Math.max(...run.ffb.map(Math.abs)))}|`);

  // 2. Steady 1 g corners: the steering integrates the lateral-g error; the sign of g per car is learnt from its first second
  for (const kmh of [80, 140, 200]) {
    for (const dir of [1, -1] as const) {
      const label = `corner ${kmh} km/h ${dir > 0 ? "+steer" : "-steer"}`;
      const corner = (): Driver => {
        const hold = new SpeedHold(kmh);
        let steer = 0.02 * dir;
        let gSign = 0;
        return (r, t) => {
          const [thr, brk] = hold.inputs(r.speedKmh);
          if (t < 1) {
            if (t > 0.8 && gSign === 0 && Math.abs(r.latG) > 0.02) gSign = Math.sign(r.latG) * dir;
            return [thr, brk, steer];
          }
          const want = 1.0 * dir * (gSign || 1);
          steer = Math.max(-1, Math.min(1, steer + 0.15 * (want - r.latG) * DT * (gSign || 1)));
          return [thr, brk, steer];
        };
      };
      const row = await both(label, 0, 200, kmh, 10, corner, (_r, t) => t >= 6);
      rows.push(row);
      for (const run of [row.a, row.b]) {
        check(`2. ${run.name}: holds about 1 g at about ${kmh} km/h`, Math.abs(Math.abs(mean(run.latG)) - 1) < 0.1 && Math.abs(mean(run.speedKmh) - kmh) < 5, `${f3(mean(run.latG))} g ${f3(mean(run.speedKmh))} km/h`);
        check(`2. ${run.name}: every sample finite`, run.ffb.every(Number.isFinite));
      }
      check(`2. ${label}: both cars turn the same way`, Math.sign(row.a.endX) === Math.sign(row.b.endX) && Math.abs(row.a.endX) > 5, `V4 x ${f3(row.a.endX)} m TS x ${f3(row.b.endX)} m`);
      const ma = mean(row.a.ffb);
      const mb = mean(row.b.ffb);
      check(`2. ${label}: the wheel's torque has the same sign on both`, Math.sign(ma) === Math.sign(mb) && Math.abs(ma) > 0.02 && Math.abs(mb) > 0.02, `V4 ${f3(ma)} TS ${f3(mb)}`);
    }
  }

  // 3. Slalom at 120 km/h: the same open-loop steering on both (0.8 Hz)
  const SLALOM_STEER = 0.08;
  const slalom = await both(
    "slalom 120 km/h 0.8 Hz",
    0,
    200,
    120,
    10,
    () => {
      const hold = new SpeedHold(120);
      return (r, t) => {
        const [thr, brk] = hold.inputs(r.speedKmh);
        return [thr, brk, t < 1 ? 0 : SLALOM_STEER * Math.sin(2 * Math.PI * 0.8 * (t - 1))];
      };
    },
    (_r, t) => t >= 3
  );
  rows.push(slalom);
  for (const run of [slalom.a, slalom.b]) check(`3. ${run.name}: every sample finite`, run.ffb.every(Number.isFinite), `lat g peak ${f3(Math.max(...run.latG.map(Math.abs)))}`);

  // 4. Kerb strike at 140 km/h: straight on over the kerb; kept from 20 m before it to 20 m after
  const straightOn = (kmh: number) => (): Driver => {
    const hold = new SpeedHold(kmh);
    return (r) => {
      const [thr, brk] = hold.inputs(r.speedKmh);
      return [thr, brk, 0];
    };
  };
  const kerb = await both("kerb strike 140 km/h", 0, 100, 140, 6, straightOn(140), (r) => r.z >= KERB_Z0 - 20 && r.z <= KERB_Z0 + KERB_LEN_M + 20);
  rows.push(kerb);
  for (const run of [kerb.a, kerb.b]) check(`4. ${run.name}: every sample finite, the whole kerb kept`, run.ffb.length > 1000 && run.ffb.every(Number.isFinite), `${run.ffb.length} samples`);

  // 5. Straight at 200 km/h
  const straight = await both("straight 200 km/h", 0, 200, 200, 6, straightOn(200), (_r, t) => t >= 2);
  rows.push(straight);
  for (const run of [straight.a, straight.b]) check(`5. ${run.name}: every sample finite`, run.ffb.every(Number.isFinite));

  for (const { a, b } of rows) check(`one FFB sample a 500 Hz step: ${a.name.split(" ").slice(1).join(" ")}`, a.ffb.length === b.ffb.length, `V4 ${a.ffb.length} TS ${b.ffb.length}`);

  const numbers = report(rows);
  if (process.argv.includes("--json")) console.log(JSON.stringify(numbers));
  console.log(failures ? `\n${failures} checks failed.` : "\nAll V4 FFB A/B checks passed.");
  process.exit(failures ? 1 : 0);
}

void main();
