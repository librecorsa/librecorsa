/**
 * Live WASM E2E verification for M4 pits, fuel, lap measurement, sector timing,
 * and remote-car contact against a field AI car (slot 1), run on BOTH the
 * single-threaded (`public/wasm/st`) and multi-threaded (`public/wasm/mt`) builds.
 *
 *   node --import tsx src/lib/sim/transport/v4-m4-timing-live-test.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as THREE from "three";
import {
  CarStatusEntry,
  FieldFrame,
  HudFrame,
  IncidentEntry,
  InputCommand,
  SAB_CMD_OFFSET,
  SAB_FIELD_OFFSET,
  SAB_HUD_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedHeader,
} from "./abi";
import { VEHICLE_CODE_AMG_GT3 } from "./vehicle-codes";
import type { SimWasmMode } from "./wasm-loader";
import { REMOTE_INCIDENT_BASE, V4RemoteFeed } from "../v4-remote-cars";
import type { InterpolatedPeerState } from "../multiplayer-sync";

const here = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(here, "../../../..");
const EXPECTED_ABI = "34ca9719a6198fe7dde2fd7bdbbafc40e6a5a0d76599fb842ecd7722be070966";

const GLUE: Record<SimWasmMode, { js: string; wasm: string }> = {
  st: { js: "public/wasm/st/lc-sim-st.js", wasm: "public/wasm/st/lc-sim-st_bg.wasm" },
  mt: { js: "public/wasm/mt/lc-sim-mt.js", wasm: "public/wasm/mt/lc-sim-mt_bg.wasm" },
};

interface M4WasmWorld {
  free(): void;
  spawn_car(car_idx: number, vehicle_code: number, x: number, y: number, z: number, yaw_rad: number, speed_ms: number): void;
  step_500hz(sab_bytes: Uint8Array, steps: number): number;
  state_sha256_hex(): string;
  set_car_fuel(car_idx: number, kg: number, burns: boolean): void;
  set_race_fuel(car_idx: number, need_kg: number | null | undefined, own_offset: boolean): void;
  pit_service_json(car_idx: number, json: string): void;
  load_ai_track_json(json: string): void;
  load_ai_line(line_id: number, s_n: Float64Array | number[]): number;
  enable_ai_driver(car_idx: number, line_id: number, json: string): void;
  measure_lap(vehicle_code: number, line_id: number, json: string): string;
  load_pit_lane_json(json: string): void;
  ai_pit_request(car_idx: number, box_idx: number, json: string): void;
  ai_pit_cancel(car_idx: number): void;
  set_sector_gates(s2_m: number, s3_m: number): void;
  start_race_clock(): void;
  set_remote_cars(feed: Float32Array | number[]): void;
}

interface RealGlue {
  initSync(init: { module: BufferSource; memory?: WebAssembly.Memory }): unknown;
  WasmSimWorld: new () => M4WasmWorld;
  abi_layout_fingerprint_hex(): string;
}

function readLeb(bytes: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    const b = bytes[pos++];
    result |= (b & 0x7f) << shift;
    shift += 7;
    if ((b & 0x80) === 0) return [result, pos];
  }
}

function memoryImport(bytes: Uint8Array): { initial: number; maximum?: number; shared: boolean } | null {
  let pos = 8;
  while (pos < bytes.length) {
    const id = bytes[pos++];
    let size: number;
    [size, pos] = readLeb(bytes, pos);
    const end = pos + size;
    if (id !== 2) {
      pos = end;
      continue;
    }
    let count: number;
    [count, pos] = readLeb(bytes, pos);
    for (let i = 0; i < count; i++) {
      for (let k = 0; k < 2; k++) {
        let len: number;
        [len, pos] = readLeb(bytes, pos);
        pos += len;
      }
      const kind = bytes[pos++];
      const flags = () => {
        const f = bytes[pos++];
        let initial: number;
        let maximum: number | undefined;
        [initial, pos] = readLeb(bytes, pos);
        if (f & 1) [maximum, pos] = readLeb(bytes, pos);
        return { initial, maximum, shared: (f & 2) !== 0 };
      };
      if (kind === 0) [, pos] = readLeb(bytes, pos);
      else if (kind === 1) {
        pos++;
        flags();
      } else if (kind === 2) return flags();
      else if (kind === 3) pos += 2;
      else if (kind === 4) {
        pos++;
        [, pos] = readLeb(bytes, pos);
      } else throw new Error(`unknown import kind ${kind}`);
    }
    return null;
  }
  return null;
}

const modules = new Map<SimWasmMode, Promise<RealGlue>>();
function loadRealGlue(mode: SimWasmMode): Promise<RealGlue> {
  let p = modules.get(mode);
  if (!p) {
    p = (async () => {
      const g = globalThis as { self?: unknown };
      if (g.self === undefined) g.self = new EventTarget();
      const glue = (await import(pathToFileURL(path.join(ROOT, GLUE[mode].js)).href)) as RealGlue;
      const bytes = readFileSync(path.join(ROOT, GLUE[mode].wasm));
      if (mode === "mt") {
        const mem = memoryImport(bytes);
        if (!mem || !mem.shared) throw new Error("mt bundle missing shared memory import");
        const memory = new WebAssembly.Memory({ initial: mem.initial, maximum: mem.maximum, shared: true });
        glue.initSync({ module: bytes, memory });
      } else {
        glue.initSync({ module: bytes });
      }
      return glue;
    })();
    modules.set(mode, p);
  }
  return p;
}

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) failures++;
}

function throws(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

function stepBatch(world: M4WasmWorld, image: Uint8Array, dv: DataView, seq: number, steps = 5): void {
  image.fill(0, SAB_CMD_OFFSET, SAB_CMD_OFFSET + InputCommand.size);
  dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.seq.offset, seq, true);
  dv.setFloat64(SAB_CMD_OFFSET + InputCommand.f.frame_dt_s.offset, steps * 0.002, true);
  dv.setUint32(SAB_CMD_OFFSET + InputCommand.f.folded_frames.offset, 1, true);
  world.step_500hz(image, steps);
}

function latestHudBase(dv: DataView): number {
  const slot = dv.getUint32(SimSharedHeader.f.hud_front_idx.offset, true);
  return SAB_HUD_OFFSET + slot * HudFrame.size;
}

function latestFieldBase(dv: DataView): number {
  const slot = dv.getUint32(SimSharedHeader.f.field_front_idx.offset, true);
  return SAB_FIELD_OFFSET + slot * FieldFrame.size;
}

function carStatusOffset(fieldBase: number, carIdx: number): number {
  return fieldBase + FieldFrame.f.cars.offset + carIdx * CarStatusEntry.size;
}

function buildCircularTrack(radiusM = 120, nSamples = 180): { lengthM: number; trackJson: string; lineSn: Float64Array; pitLaneJson: string } {
  const lengthM = 2 * Math.PI * radiusM;
  const samples: { p: [number, number, number]; w: number; b: number }[] = [];
  for (let i = 0; i < nSamples; i++) {
    const a = (i / nSamples) * 2 * Math.PI;
    samples.push({ p: [radiusM * Math.sin(a), 0, radiusM * Math.cos(a)], w: 14, b: 0 });
  }
  const trackJson = JSON.stringify({ metadata: { lengthMeters: lengthM }, samples });
  const lineSn = new Float64Array(nSamples * 2);
  for (let i = 0; i < nSamples; i++) {
    lineSn[i * 2] = (i / nSamples) * lengthM;
    lineSn[i * 2 + 1] = 0;
  }

  // Pit lane offset inside the circle around s = 350..510 m (well ahead of car 1 at s ~ 25 m)
  const entryS = 350;
  const exitS = 510;
  const pitR = radiusM - 10;
  const pathPts: { m: number; x: number; y: number; z: number }[] = [];
  const pitSteps = 20;
  let cum = 0;
  for (let i = 0; i <= pitSteps; i++) {
    const s = entryS + (i / pitSteps) * (exitS - entryS);
    const a = s / radiusM;
    const x = pitR * Math.sin(a);
    const z = pitR * Math.cos(a);
    if (i > 0) {
      const prev = pathPts[i - 1];
      cum += Math.hypot(x - prev.x, z - prev.z);
    }
    pathPts.push({ m: cum, x, y: 0, z });
  }
  const mid = pathPts[Math.floor(pitSteps / 2)];
  const midA = Math.atan2(mid.x, mid.z);
  const pitLaneJson = JSON.stringify({
    entryS,
    exitS,
    leaveM: 0,
    rejoinM: cum,
    limitKmh: 80,
    limitStartM: cum * 0.2,
    limitEndM: cum * 0.8,
    path: pathPts,
    boxes: [{ x: mid.x, y: 0, z: mid.z, yawRad: midA + Math.PI / 2, laneM: mid.m, offsetM: 0 }],
  });
  return { lengthM, trackJson, lineSn, pitLaneJson };
}

async function runMode(mode: SimWasmMode): Promise<void> {
  console.log(`\n=== ${mode.toUpperCase()} WASM ===`);
  const glue = await loadRealGlue(mode);

  // 1. ABI fingerprint
  const fp = glue.abi_layout_fingerprint_hex();
  check(`${mode}: abi_layout_fingerprint_hex matches pinned ABI`, fp === EXPECTED_ABI, fp);

  // 2. Fuel + additive pit_service_json
  {
    const w = new glue.WasmSimWorld();
    const img = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(img.buffer);
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 0);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 6, 0, 0, 0, 0);
    w.set_race_fuel(0, 10.0, false);
    w.set_car_fuel(1, 0.0, true);
    stepBatch(w, img, dv, 1, 5);
    const fBase0 = latestFieldBase(dv);
    const hBase0 = latestHudBase(dv);
    const car1FuelAfterZero = dv.getFloat32(carStatusOffset(fBase0, 1) + CarStatusEntry.f.fuel_kg.offset, true);
    const car0HudBefore = dv.getFloat32(hBase0 + HudFrame.f.fuel_kg.offset, true);
    const car0FieldBefore = dv.getFloat32(carStatusOffset(fBase0, 0) + CarStatusEntry.f.fuel_kg.offset, true);

    w.pit_service_json(0, '{"newSet":false,"repair":false,"fuelKg":5.0}');
    stepBatch(w, img, dv, 2, 5);
    const fBase1 = latestFieldBase(dv);
    const hBase1 = latestHudBase(dv);
    const car0HudAfter = dv.getFloat32(hBase1 + HudFrame.f.fuel_kg.offset, true);
    const car0FieldAfter = dv.getFloat32(carStatusOffset(fBase1, 0) + CarStatusEntry.f.fuel_kg.offset, true);
    const dHud = car0HudAfter - car0HudBefore;
    const dField = car0FieldAfter - car0FieldBefore;

    check(`${mode}: set_car_fuel(1, 0.0, true) sets slot 1 fuel_kg to 0 in FieldFrame`, Math.abs(car1FuelAfterZero) < 1e-3, `got ${car1FuelAfterZero.toFixed(4)} kg`);
    check(`${mode}: pit_service_json additive +5.0 kg updates HudFrame`, Math.abs(dHud - 5.0) < 0.15, `${car0HudBefore.toFixed(3)} -> ${car0HudAfter.toFixed(3)} (Δ ${dHud.toFixed(3)})`);
    check(`${mode}: pit_service_json additive +5.0 kg updates FieldFrame`, Math.abs(dField - 5.0) < 0.15, `${car0FieldBefore.toFixed(3)} -> ${car0FieldAfter.toFixed(3)} (Δ ${dField.toFixed(3)})`);
    w.free();
  }

  // 3. measure_lap, pit lane / ai_pit_request / ai_pit_cancel, sector gates, start_race_clock
  {
    const { lengthM, trackJson, lineSn, pitLaneJson } = buildCircularTrack(120, 180);
    const w = new glue.WasmSimWorld();
    const img = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(img.buffer);
    w.load_ai_track_json(trackJson);
    const lineLen = w.load_ai_line(1, lineSn);
    check(`${mode}: load_ai_line(1) loaded circular track`, lineLen > 0, `len=${lineLen}`);

    // Spawn car 0 & car 1 on the circle at s=0 and s=25m
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, 0, 0, 120, Math.PI / 2, 0);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 25, 0, 117.36, Math.PI / 2, 0);
    w.enable_ai_driver(1, 1, "{}");
    stepBatch(w, img, dv, 1, 5);

    const hashBefore = w.state_sha256_hex();
    const lapRaw = w.measure_lap(VEHICLE_CODE_AMG_GT3, 1, JSON.stringify({ fuelKg: 25 }));
    const hashAfter = w.state_sha256_hex();
    let lapParsed: { lapS?: number; fuelKgPerLap?: number } = {};
    try {
      lapParsed = JSON.parse(lapRaw) as { lapS?: number; fuelKgPerLap?: number };
    } catch {
      lapParsed = {};
    }
    check(
      `${mode}: measure_lap returns valid {lapS > 0, fuelKgPerLap > 0}`,
      typeof lapParsed.lapS === "number" && lapParsed.lapS > 0 && typeof lapParsed.fuelKgPerLap === "number" && lapParsed.fuelKgPerLap > 0,
      lapRaw
    );
    check(`${mode}: measure_lap does not mutate live world state`, hashBefore === hashAfter, `${hashBefore.slice(0, 8)} vs ${hashAfter.slice(0, 8)}`);

    // Pit lane + ai_pit_request + ai_pit_cancel
    w.load_pit_lane_json(pitLaneJson);
    w.ai_pit_request(1, 0, JSON.stringify({ compound: "medium", serviceS: 2.5, repair: false, fuelKg: 5 }));
    stepBatch(w, img, dv, 2, 5);
    const pitReqState = dv.getUint8(carStatusOffset(latestFieldBase(dv), 1) + CarStatusEntry.f.pit_state.offset);
    check(`${mode}: ai_pit_request sets CarStatusEntry.pit_state = 1 (Requested)`, pitReqState === 1, `got ${pitReqState}`);

    w.ai_pit_cancel(1);
    stepBatch(w, img, dv, 3, 5);
    const pitCancelState = dv.getUint8(carStatusOffset(latestFieldBase(dv), 1) + CarStatusEntry.f.pit_state.offset);
    check(`${mode}: ai_pit_cancel resets CarStatusEntry.pit_state = 0`, pitCancelState === 0, `got ${pitCancelState}`);

    // Sector gates + start_race_clock
    const gatesValidOk = !throws(() => w.set_sector_gates(lengthM / 3, (2 * lengthM) / 3));
    const gatesNegThrows = throws(() => w.set_sector_gates(-10, lengthM / 2));
    const gatesOrderThrows = throws(() => w.set_sector_gates(lengthM * 0.7, lengthM * 0.3));
    const gatesOverThrows = throws(() => w.set_sector_gates(lengthM * 0.3, lengthM + 50));
    const clockOk = !throws(() => w.start_race_clock());
    check(`${mode}: set_sector_gates accepts valid gates`, gatesValidOk);
    check(`${mode}: set_sector_gates rejects invalid gates`, gatesNegThrows && gatesOrderThrows && gatesOverThrows, `neg=${gatesNegThrows} order=${gatesOrderThrows} over=${gatesOverThrows}`);
    check(`${mode}: start_race_clock succeeds`, clockOk);

    w.free();
  }

  // 4. set_remote_cars reports contact incident against field AI car (slot 1, car_a=1, car_b=32)
  {
    const w = new glue.WasmSimWorld();
    const img = new Uint8Array(SAB_TOTAL_BYTES);
    const dv = new DataView(img.buffer);
    // Keep car 0 well out of the way; slot 1 drives straight along +z into parked remote car at z = 8
    w.spawn_car(0, VEHICLE_CODE_AMG_GT3, -100, 0, 0, 0, 0);
    w.spawn_car(1, VEHICLE_CODE_AMG_GT3, 0, 0, 0, 0, 20);
    const parked: InterpolatedPeerState = {
      peerId: "remote-slot-0",
      driverCode: "RMT",
      teamColorHex: "#ffffff",
      vehicle: "amg-gt3",
      position: new THREE.Vector3(0, 0.3, 8),
      quaternion: new THREE.Quaternion(),
      linearVelocity: new THREE.Vector3(0, 0, 0),
      steerAngle: 0,
      wheelRPMs: [0, 0, 0, 0],
      throttle: 0,
      brake: 1,
      trackS: 0,
      speedKmh: 0,
      isAiPeer: false,
      yawRateRadS: 0,
      contactReady: true,
    };
    const feed = new V4RemoteFeed();
    for (let k = 0; k < 16; k++) {
      feed.begin();
      feed.add(parked, 0);
      w.set_remote_cars(feed.end());
      stepBatch(w, img, dv, k + 1, 25);
    }
    let found = false;
    const seen: string[] = [];
    for (let slot = 0; slot < 3; slot++) {
      const base = SAB_FIELD_OFFSET + slot * FieldFrame.size;
      const total = dv.getUint32(base + FieldFrame.f.incident_total.offset, true);
      for (let i = 0; i < Math.min(total, FieldFrame.f.incidents.count); i++) {
        const at = base + FieldFrame.f.incidents.offset + i * IncidentEntry.size;
        const a = dv.getUint8(at + IncidentEntry.f.car_a.offset);
        const b = dv.getUint8(at + IncidentEntry.f.car_b.offset);
        if (slot === 0) seen.push(`(${a},${b})`);
        if (a === 1 && b === REMOTE_INCIDENT_BASE) found = true;
      }
    }
    check(`${mode}: set_remote_cars reports contact incident (car_a=1, car_b=${REMOTE_INCIDENT_BASE}) in FieldFrame`, found, `seen=${seen.join(" ") || "none"}`);
    w.free();
  }
}

async function main(): Promise<void> {
  await runMode("st");
  await runMode("mt");

  console.log(`\nv4-m4-timing-live-test: ${checks - failures}/${checks} passed`);
  if (failures > 0) process.exit(1);
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
