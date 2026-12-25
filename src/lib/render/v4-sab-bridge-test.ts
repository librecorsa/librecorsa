/**
 * The V4 render bridge (v4-sab-bridge.ts), the track flux on the GPU (webgpu/track-flux.ts) and three r187's API
 * rules across src/lib/render/, headless:
 *
 *   npx tsx src/lib/render/v4-sab-bridge-test.ts
 *
 *  1. 600 ticks of CarPoseFrame[20] and TrackSectorFluxBuffer published through all three slots of a real
 *     SharedArrayBuffer: every pose field matches the frame, the brake glow and spray follow it, and the flux image
 *     packs as its rows say
 *  2. pollPoses() and pollFlux() allocate nothing, with or without a new publish
 *  3. The brake disc glow's ramp: black, cherry, red-orange, yellow-white; smooth, never falling, finite
 *  4. track-flux.ts on a stand-in renderer: the WebGL path uploads the image (half floats); the WebGPU path makes a
 *     StorageTexture, dispatches with the synchronous compute and warms with compileComputeAsync
 *  5. No banned r187 API in src/lib/render/ code, and every StorageTexture / instancedArray in webgpu/*.ts sits in a
 *     file that checks `isWebGPUBackend`
 *  6. The V4 flux on the road (webgpu/asphalt.ts): the lap coordinates baked from a round circuit, the binding's
 *     weight (0 unbound, with no sectors, or on the WebGL backend), the node, and the road's shader reading the flux
 *     only when a `?sim=` page enabled it
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import {
  CarPoseFrame,
  CarPoseFrameView,
  MAX_GRID_CARS,
  POSE_FLAG,
  SimSharedBufferView,
  TRIPLE_SECTIONS,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  TrackSectorFluxView,
} from "@/lib/sim/transport/abi";
import {
  SPRAY_MAX_RATE,
  SPRAY_MIN_KMH,
  SPRAY_PER_FLUX,
  TRACK_FLUX_HEIGHT,
  TRACK_FLUX_WIDTH,
  V4RenderBridge,
  WET_FULL_MM,
  brakeDiscBlackbody,
} from "./v4-sab-bridge";

const here = path.dirname(new URL(import.meta.url).pathname);
const renderDir = here;
let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
async function run(section: string, fn: () => void | Promise<void>): Promise<void> {
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}

const PF = CarPoseFrame.f;
const SF = TrackSectorEntry.f;
const FF = TrackSectorFluxBuffer.f;
const POSE_STRIDE = TRIPLE_SECTIONS.pose.stride;
const FLUX_STRIDE = TRIPLE_SECTIONS.flux.stride;

/** Tick i's 20 poses into the slot at `slotBase` (cars past `i % 7 + 14` are left invalid) */
function writePoses(v: CarPoseFrameView, slotBase: number, i: number): void {
  const t = i / 60;
  const live = 14 + (i % 7);
  for (let car = 0; car < MAX_GRID_CARS; car++) {
    v.base = slotBase + car * CarPoseFrame.size;
    const on = car < live;
    v.set(PF.flags, on ? POSE_FLAG.VALID | (car === 0 ? POSE_FLAG.PLAYER : 0) | (i % 5 === 0 ? POSE_FLAG.BRAKE_LIGHT : 0) : 0);
    v.set(PF.car_index, car);
    v.set(PF.pos, 1234.56789012345 + car * 7.25 + t * 61.3, 0);
    v.set(PF.pos, -3.5 + Math.sin(t + car) * 0.01, 1);
    v.set(PF.pos, -987.654321 + car * 3.1 - t * 12.2, 2);
    const yaw = 0.3 * t + car * 0.1;
    v.set(PF.quat, 0, 0);
    v.set(PF.quat, Math.sin(yaw / 2), 1);
    v.set(PF.quat, 0, 2);
    v.set(PF.quat, Math.cos(yaw / 2), 3);
    v.set(PF.vel, 60 * Math.cos(yaw), 0);
    v.set(PF.vel, 0.1 * Math.sin(t * 9), 1);
    v.set(PF.vel, 60 * Math.sin(yaw), 2);
    v.set(PF.yaw_rate, 0.3);
    v.set(PF.steer_angle, 0.12 * Math.sin(t + car));
    // Some cars crawl below the spray cut-off
    const kmh = car % 6 === 5 ? 4.5 : 120 + 150 * Math.abs(Math.sin(t * 0.4 + car));
    v.set(PF.speed_kmh, kmh);
    v.set(PF.track_s, (t * 60 + car * 25) % 5338);
    v.set(PF.rpm, 6000 + 5000 * Math.abs(Math.sin(t * 1.3 + car)));
    v.set(PF.throttle, 0.5 + 0.5 * Math.sin(t * 2 + car));
    v.set(PF.brake, Math.max(0, -Math.sin(t * 2 + car)));
    v.set(PF.gear, car % 9 === 8 ? -1 : 1 + ((i + car) % 8));
    v.set(PF.active_aero_mode, (i + car) % 2);
    v.set(PF.diffuser_vel_ms, 0.03 * Math.sin(t * 5 + car));
    for (let w = 0; w < 4; w++) {
      v.set(PF.wheel_spin_rad, (t * 120 + w) % (2 * Math.PI), w);
      v.set(PF.wheel_hub_y, 0.33 + 0.004 * Math.sin(t * 20 + w), w);
      v.set(PF.wheel_slip_norm, 0.4 * Math.abs(Math.sin(t + w + car)), w);
      // Dry, damp and soaked wheels, one throwing past the spray cap
      v.set(PF.wheel_water_flux, car % 4 === 0 ? 0 : car % 4 === 1 ? 0.35 * w : car % 4 === 2 ? 1.1 + w * 0.2 : 4.0, w);
      v.set(PF.brake_disc_temp_c, 200 + 900 * Math.abs(Math.sin(t * 0.7 + w + car)), w);
      v.set(PF.surface_codes, (car + w + i) % 7, w);
    }
  }
}

/** Tick i's flux buffer at `base`: 61 sectors (three past the end, to show they are blanked) */
function writeFlux(base: number, view: TrackSectorFluxView, i: number): void {
  view.base = base;
  const t = i / 60;
  view.set(FF.seq, i + 1);
  view.set(FF.sector_count, 61);
  view.set(FF.track_length_m, 5338);
  view.set(FF.rain_intensity, 0.6 + 0.4 * Math.sin(t));
  view.set(FF.ambient_temp_c, 18);
  view.set(FF.base_track_temp_c, 31.5);
  view.set(FF.wind_xz_ms, 2.5, 0);
  view.set(FF.wind_xz_ms, -1.25, 1);
  for (let s = 0; s < 64; s++) {
    view.setSector(s, SF.rubber, Math.min(1.2, 0.2 + 0.01 * s + t * 0.01));
    view.setSector(s, SF.marbles, 0.3 * Math.abs(Math.sin(s + t)));
    view.setSector(s, SF.water_depth_mm, s % 9 === 0 ? 0 : 0.2 + 2 * Math.abs(Math.sin(s * 0.3 + t)));
    view.setSector(s, SF.drying_ribbon, 0.5 + 0.5 * Math.sin(s + t * 0.1));
    view.setSector(s, SF.temp_delta_c, 3 * Math.sin(s * 0.1 + t));
    view.setSector(s, SF.spray_flux, 0.1 * s);
    view.setSector(s, SF.dirty_gravel, 0.01 * s);
  }
}

const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

function poseMismatches(bridge: V4RenderBridge, sab: SimSharedBufferView, slot: number): string[] {
  const out: string[] = [];
  const v = new CarPoseFrameView(sab.view, 0);
  const glow = new Float32Array(3);
  let valid = 0;
  for (let car = 0; car < MAX_GRID_CARS; car++) {
    v.base = TRIPLE_SECTIONS.pose.base + slot * POSE_STRIDE + car * CarPoseFrame.size;
    const p = bridge.poses[car];
    const eq = (name: string, got: number | boolean, want: number | boolean) => {
      if (!Object.is(got, want)) out.push(`car ${car} ${name}: ${String(got)} vs ${String(want)}`);
    };
    const flags = v.get(PF.flags);
    if (flags & POSE_FLAG.VALID) valid++;
    eq("flags", p.flags, flags);
    eq("valid", p.valid, (flags & POSE_FLAG.VALID) !== 0);
    eq("carIndex", p.carIndex, v.get(PF.car_index));
    for (let k = 0; k < 3; k++) eq(`pos[${k}]`, p.pos[k], v.get(PF.pos, k));
    for (let k = 0; k < 4; k++) eq(`quat[${k}]`, p.quat[k], v.get(PF.quat, k));
    for (let k = 0; k < 3; k++) eq(`vel[${k}]`, p.vel[k], v.get(PF.vel, k));
    eq("yawRate", p.yawRate, v.get(PF.yaw_rate));
    eq("steerAngle", p.steerAngle, v.get(PF.steer_angle));
    eq("speedKmh", p.speedKmh, v.get(PF.speed_kmh));
    eq("trackS", p.trackS, v.get(PF.track_s));
    eq("rpm", p.rpm, v.get(PF.rpm));
    eq("throttle", p.throttle, v.get(PF.throttle));
    eq("brake", p.brake, v.get(PF.brake));
    eq("gear", p.gear, v.get(PF.gear));
    eq("activeAeroMode", p.activeAeroMode, v.get(PF.active_aero_mode));
    eq("diffuserVelMs", p.diffuserVelMs, v.get(PF.diffuser_vel_ms));
    const kmh = v.get(PF.speed_kmh);
    for (let w = 0; w < 4; w++) {
      eq(`wheelSpinRad[${w}]`, p.wheelSpinRad[w], v.get(PF.wheel_spin_rad, w));
      eq(`wheelHubY[${w}]`, p.wheelHubY[w], v.get(PF.wheel_hub_y, w));
      eq(`wheelSlipNorm[${w}]`, p.wheelSlipNorm[w], v.get(PF.wheel_slip_norm, w));
      const flux = v.get(PF.wheel_water_flux, w);
      eq(`wheelWaterFlux[${w}]`, p.wheelWaterFlux[w], flux);
      const disc = v.get(PF.brake_disc_temp_c, w);
      eq(`brakeDiscTempC[${w}]`, p.brakeDiscTempC[w], disc);
      eq(`surfaceCodes[${w}]`, p.surfaceCodes[w], v.get(PF.surface_codes, w));
      brakeDiscBlackbody(disc, glow);
      for (let c = 0; c < 3; c++) {
        eq(`brakeGlowRgb[${w}][${c}]`, p.brakeGlowRgb[w][c], glow[c]);
        eq(`brakeGlowFlat[${w * 3 + c}]`, p.brakeGlowFlat[w * 3 + c], glow[c]);
      }
      const rate = kmh >= SPRAY_MIN_KMH && flux > 0 ? Math.min(flux * SPRAY_PER_FLUX, SPRAY_MAX_RATE) : 0;
      eq(`sprayEmitRate[${w}]`, p.sprayEmitRate[w], Math.fround(rate));
    }
  }
  if (bridge.validCount !== valid) out.push(`validCount ${bridge.validCount} vs ${valid}`);
  return out;
}

/** The flux image as its rows say, from the slot's bytes and the image before */
function fluxMismatches(bridge: V4RenderBridge, sab: SimSharedBufferView, slot: number, before: Float32Array | null): string[] {
  const out: string[] = [];
  const v = new TrackSectorFluxView(sab.view, TRIPLE_SECTIONS.flux.base + slot * FLUX_STRIDE);
  const t = bridge.fluxTexels;
  const W = TRACK_FLUX_WIDTH * 4;
  const count = v.get(FF.sector_count);
  const rain = Math.min(1, Math.max(0, v.get(FF.rain_intensity)));
  const c01 = (x: number) => Math.min(1, Math.max(0, x));
  const m = bridge.fluxMeta;
  if (m.seq !== v.get(FF.seq) || m.sectorCount !== count || m.trackLengthM !== v.get(FF.track_length_m) || m.windZ !== v.get(FF.wind_xz_ms, 1) || m.baseTrackTempC !== v.get(FF.base_track_temp_c)) out.push("meta");
  for (let s = 0; s < 64; s++) {
    const want = new Array<number>(16).fill(0);
    if (s < count) {
      const wetOff = c01(v.sector(s, SF.water_depth_mm) / WET_FULL_MM);
      const water = v.sector(s, SF.water_depth_mm);
      want.splice(0, 4, c01(v.sector(s, SF.rubber)), wetOff * (1 - c01(v.sector(s, SF.drying_ribbon))), wetOff, c01(v.sector(s, SF.marbles)));
      want.splice(4, 4, v.get(FF.base_track_temp_c) + v.sector(s, SF.temp_delta_c), water > 0 ? water : 0, rain * wetOff, 1);
      for (let c = 0; c < 4; c++) want[8 + c] = before ? want[c] - before[s * 4 + c] : 0;
      want.splice(12, 4, 1, (s + 0.5) / count, 0, 0);
    }
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) {
        const got = t[r * W + s * 4 + c];
        const w = want[r * 4 + c];
        if (!close(got, w, r === 2 ? 1e-5 : 1e-6)) out.push(`sector ${s} row ${r} ch ${c}: ${got} vs ${w}`);
      }
  }
  return out;
}

/** Code only: comments out (a `//` after a colon is a URL, not a comment) */
const code = (f: string) =>
  readFileSync(f, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

async function main(): Promise<void> {
  const sab = SimSharedBufferView.create(true);
  // The view itself, so the torn-read test can stand in for its stillValid()
  const bridge = new V4RenderBridge(sab);
  const pv = new CarPoseFrameView(sab.view, 0);
  const fv = new TrackSectorFluxView(sab.view, 0);

  await run("before any publish: nothing to read", () => {
    check("pollPoses() false", bridge.pollPoses() === false);
    check("pollFlux() false", bridge.pollFlux() === false);
    check("records made once, 20 of them", bridge.poses.length === MAX_GRID_CARS && new Set(bridge.poses).size === MAX_GRID_CARS);
    check("flux image is 64 × 4 RGBA", bridge.fluxTexels.length === 64 * 4 * 4 && TRACK_FLUX_HEIGHT === 4);
  });

  await run("600 ticks through all three slots: poses and flux match the frames", () => {
    const poseSlots = new Set<number>();
    const fluxSlots = new Set<number>();
    const errors: string[] = [];
    let poseTrue = 0;
    let fluxTrue = 0;
    let unchangedTrue = 0;
    const firstPoses = bridge.poses.slice();
    const firstArrays = bridge.poses.map((p) => p.brakeGlowRgb[2]);
    const texels = bridge.fluxTexels;
    let before: Float32Array | null = null;
    for (let i = 0; i < 600; i++) {
      const ps = sab.backSlot("pose");
      poseSlots.add(ps);
      writePoses(pv, TRIPLE_SECTIONS.pose.base + ps * POSE_STRIDE, i);
      sab.publish("pose", ps);
      // The flux moves at a third of the rate
      let fs = -1;
      if (i % 3 === 0) {
        fs = sab.backSlot("flux");
        fluxSlots.add(fs);
        writeFlux(TRIPLE_SECTIONS.flux.base + fs * FLUX_STRIDE, fv, i);
        sab.publish("flux", fs);
      }
      if (bridge.pollPoses()) poseTrue++;
      errors.push(...poseMismatches(bridge, sab, ps).map((e) => `tick ${i}: ${e}`));
      if (fs >= 0) {
        const prev: Float32Array | null = before;
        if (bridge.pollFlux()) fluxTrue++;
        errors.push(...fluxMismatches(bridge, sab, fs, prev).map((e) => `tick ${i}: ${e}`));
        before = bridge.fluxTexels.slice(0, 256);
      }
      // No publish since: nothing read, nothing written
      if (bridge.pollPoses() || bridge.pollFlux()) unchangedTrue++;
    }
    check("all three pose slots used", poseSlots.size === 3);
    check("all three flux slots used", fluxSlots.size === 3);
    check("each publish read once", poseTrue === 600 && fluxTrue === 200, `${poseTrue} / ${fluxTrue}`);
    check("a poll with no publish reads nothing", unchangedTrue === 0);
    check("every field matches, every tick", errors.length === 0, errors.slice(0, 5).join(" | "));
    check("the same records and arrays throughout", bridge.poses.every((p, k) => p === firstPoses[k] && p.brakeGlowRgb[2] === firstArrays[k]) && bridge.fluxTexels === texels);
    check("glow views share the flat array", bridge.poses[3].brakeGlowRgb[1].buffer === bridge.poses[3].brakeGlowFlat.buffer && bridge.poses[3].brakeGlowRgb[1].byteOffset === 12);
    // The writes cover the cases: cars dropping in and out, spray capped and cut, glowing and cold discs
    check("invalid cars seen", bridge.poses.some((p) => !p.valid));
    check("spray capped somewhere", bridge.poses.some((p) => p.sprayEmitRate.some((r) => r === SPRAY_MAX_RATE)));
    check("slow cars throw no spray", bridge.poses.filter((p, k) => k % 6 === 5 && p.valid).every((p) => p.sprayEmitRate.every((r) => r === 0)));
  });

  await run("a torn read is retried, a twice-torn one dropped", () => {
    const real = sab.stillValid.bind(sab);
    let fails = 1;
    sab.stillValid = (s, t) => (fails-- > 0 ? false : real(s, t));
    const ps = sab.backSlot("pose");
    writePoses(pv, TRIPLE_SECTIONS.pose.base + ps * POSE_STRIDE, 700);
    sab.publish("pose", ps);
    const torn = bridge.stats.torn;
    check("retried and taken", bridge.pollPoses() === true && bridge.stats.torn === torn + 1);
    fails = 2;
    const goodRow0 = bridge.fluxTexels.slice(0, 256);
    const fs = sab.backSlot("flux");
    writeFlux(TRIPLE_SECTIONS.flux.base + fs * FLUX_STRIDE, fv, 701);
    sab.publish("flux", fs);
    check("dropped after two", bridge.pollFlux() === false && bridge.stats.torn === torn + 3);
    sab.stillValid = real;
    check("taken on the next poll", bridge.pollFlux() === true);
    // The torn image was never a frame: the deltas run from the last whole one
    let deltasOk = true;
    for (let k = 0; k < 61 * 4; k++) if (!close(bridge.fluxTexels[2 * 256 + k], bridge.fluxTexels[k] - goodRow0[k], 1e-5)) deltasOk = false;
    check("after a dropped read, deltas run from the last whole frame", deltasOk);
    check("a plain ArrayBuffer works too", new V4RenderBridge(new ArrayBuffer(sab.buffer.byteLength)).pollPoses() === false);
    // The raw SharedArrayBuffer: its own view, the same frames
    const other = new V4RenderBridge(sab.buffer);
    check("the shared buffer itself works too", other.pollPoses() === true && other.poses[4].pos[0] === bridge.poses[4].pos[0]);
  });

  await run("pollPoses() and pollFlux() allocate nothing", () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    // Frames prepared up front; a publish copies bytes (its own allocation is measured alone and taken off)
    const K = 8;
    const poseBytes = new Uint8Array(POSE_STRIDE * K);
    const fluxBytes = new Uint8Array(FLUX_STRIDE * K);
    const ppv = new CarPoseFrameView(poseBytes.buffer, 0);
    const pfv = new TrackSectorFluxView(fluxBytes.buffer, 0);
    for (let k = 0; k < K; k++) {
      writePoses(ppv, k * POSE_STRIDE, 900 + k);
      writeFlux(k * FLUX_STRIDE, pfv, 900 + k);
    }
    const shared = new Uint8Array(sab.buffer);
    const publish = (k: number) => {
      const a = (k % K) * POSE_STRIDE;
      const ps = sab.backSlot("pose");
      shared.set(poseBytes.subarray(a, a + POSE_STRIDE), TRIPLE_SECTIONS.pose.base + ps * POSE_STRIDE);
      sab.publish("pose", ps);
      const b = (k % K) * FLUX_STRIDE;
      const fs = sab.backSlot("flux");
      shared.set(fluxBytes.subarray(b, b + FLUX_STRIDE), TRIPLE_SECTIONS.flux.base + fs * FLUX_STRIDE);
      sab.publish("flux", fs);
    };
    const N = 1000;
    const perIter = (poll: boolean, fresh: boolean): number => {
      let least = Infinity;
      for (let r = 0; r < 15; r++) {
        gc();
        const before = process.memoryUsage().heapUsed;
        for (let k = 0; k < N; k++) {
          if (fresh) publish(k);
          if (poll) {
            bridge.pollPoses();
            bridge.pollFlux();
          }
        }
        const grew = (process.memoryUsage().heapUsed - before) / N;
        if (grew >= 0) least = Math.min(least, grew);
      }
      return least;
    };
    for (let w = 0; w < 3; w++) {
      perIter(true, true);
      perIter(false, true);
    }
    const updates = bridge.stats.poseUpdates;
    const base = perIter(false, true);
    const changed = perIter(true, true) - base;
    const unchanged = perIter(true, false);
    console.log(`      per tick (both polls): ${changed.toFixed(2)} B with new publishes (publishing alone ${base.toFixed(2)} B), ${unchanged.toFixed(2)} B without`);
    check("the polls did read new frames", bridge.stats.poseUpdates - updates >= 15 * N);
    check("with new publishes: < 2 B a tick", changed < 2, `${changed.toFixed(2)} B`);
    check("without: < 2 B a tick", unchanged < 2, `${unchanged.toFixed(2)} B`);
  });

  await run("brake disc glow ramp", () => {
    const at = (c: number) => {
      const o = new Float32Array(3);
      brakeDiscBlackbody(c, o);
      return o;
    };
    check("black at and below 380 °C", [-50, 20, 300, 379.9, 380].every((c) => at(c).every((x) => x === 0)));
    const cherry = at(550);
    check("dull cherry at 550 °C: red, dim, little green", cherry[0] > 0.2 && cherry[0] < 0.8 && cherry[1] < cherry[0] * 0.15 && cherry[2] < cherry[1] + 0.01, Array.from(cherry).join(","));
    const orange = at(750);
    check("bright red-orange at 750 °C", orange[0] > 1 && orange[1] / orange[0] > 0.15 && orange[1] / orange[0] < 0.5 && orange[2] < orange[1], Array.from(orange).join(","));
    const yellow = at(1000);
    check("yellow-white at 1000 °C", yellow[1] / yellow[0] > 0.6 && yellow[2] / yellow[0] > 0.25 && yellow[0] > orange[0], Array.from(yellow).join(","));
    check("held past 1200 °C", at(1500).every((x, k) => x === at(1200)[k]) && at(Infinity).every((x) => x === 0));
    check("not finite: black", [NaN, -Infinity, Infinity].every((c) => at(c).every((x) => x === 0)));
    // Never falling, and no jumps: 0.5 °C steps from 300 to 1400
    let monotone = true;
    let maxStep = 0;
    let prev = at(300);
    for (let c = 300.5; c <= 1400; c += 0.5) {
      const cur = at(c);
      for (let k = 0; k < 3; k++) {
        if (cur[k] < prev[k] - 1e-7) monotone = false;
        maxStep = Math.max(maxStep, cur[k] - prev[k]);
      }
      prev = cur;
    }
    check("never falls as the disc heats", monotone);
    check("continuous (no step over 0.02 a half degree)", maxStep < 0.02, maxStep.toFixed(4));
    const arr = [9, 9, 9, 9, 9];
    brakeDiscBlackbody(750, arr, 2);
    check("writes at the offset only", arr[0] === 9 && arr[1] === 9 && Math.fround(arr[2]) === orange[0] && Math.fround(arr[4]) === orange[2]);
  });

  await run("track-flux.ts on a stand-in renderer", async () => {
    const THREE = await import("three/webgpu");
    const { createTrackFlux } = await import("./webgpu/track-flux");
    const img = bridge.fluxTexels;
    // WebGL backend: the DataTexture is the texture, nothing dispatched
    const calls: string[] = [];
    const glRenderer = { backend: { isWebGPUBackend: false, isWebGLBackend: true }, compute: () => calls.push("compute") };
    const gl = createTrackFlux(glRenderer, img);
    check("WebGL: data texture path", gl.webgpu === false && gl.texture === gl.dataTexture && gl.dataTexture.image.width === 64 && gl.dataTexture.image.height === 4);
    check("WebGL: half floats fetched texel by texel (the shader blends and wraps)", gl.dataTexture.type === THREE.HalfFloatType && gl.dataTexture.magFilter === THREE.NearestFilter && gl.dataTexture.wrapS === THREE.ClampToEdgeWrapping);
    check("WebGL: the lap spans the track's 61 sectors", gl.sectorCount.value === 61, String(gl.sectorCount.value));
    const half = gl.dataTexture.image.data as Uint16Array;
    let worst = 0;
    for (let k = 0; k < img.length; k++) worst = Math.max(worst, Math.abs(THREE.DataUtils.fromHalfFloat(half[k]) - img[k]) / Math.max(1, Math.abs(img[k])));
    check("WebGL: the image uploaded to half precision", worst < 1e-3, worst.toExponential(2));
    const version = gl.dataTexture.version;
    const fewer = img.slice();
    for (let i = 40; i < 64; i++) fewer[3 * 64 * 4 + i * 4] = 0;
    gl.update(fewer);
    check("WebGL: an update takes the new sector count", gl.sectorCount.value === 40);
    check("WebGL: update re-uploads and dispatches nothing", gl.dataTexture.version > version && calls.length === 0);
    check("WebGL: a sample node", typeof gl.sampleTrackFlux(0.5, 0.5) === "object");
    await gl.warm();
    gl.dispose();
    // WebGPU backend: a storage texture, filled by the synchronous compute
    const gpuRenderer = {
      backend: { isWebGPUBackend: true },
      compute: (n: unknown) => calls.push(`compute ${(n as { isComputeNode?: boolean }).isComputeNode === true}`),
      computeAsync: () => calls.push("computeAsync"),
      compileComputeAsync: (n: unknown) => (calls.push(`compile ${(n as { isComputeNode?: boolean }).isComputeNode === true}`), Promise.resolve()),
    };
    const gpu = createTrackFlux(gpuRenderer, img, { resolution: 512 });
    check("WebGPU: storage texture path", gpu.webgpu === true && (gpu.texture as { isStorageTexture?: boolean }).isStorageTexture === true && (gpu.texture.image as { width: number }).width === 512);
    await gpu.warm();
    gpu.update(img);
    gpu.refresh();
    check("WebGPU: warmed by compileComputeAsync, dispatched by compute(), never computeAsync", calls.join(",") === "compile true,compute true,compute true", calls.join(","));
    check("WebGPU: a sample node", typeof gpu.sampleTrackFlux(0.25, 0.5) === "object");
    gpu.dispose();
    let threw = false;
    try {
      createTrackFlux(glRenderer, new Float32Array(10));
    } catch {
      threw = true;
    }
    check("a wrong-sized image is refused", threw);
  });

  await run("three r187 rules across src/lib/render/", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir)) {
        const p = path.join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(e)) files.push(p);
      }
    };
    walk(renderDir);
    // Code only: comments out (a `//` after a colon is a URL, not a comment)
    const code = (f: string) =>
      readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
    const banned: [string, RegExp][] = [
      ["new THREE.PostProcessing (RenderPipeline)", /new\s+(THREE\.)?PostProcessing\s*\(/],
      ["PCFSoftShadowMap (PCFShadowMap)", /\bPCFSoftShadowMap\b/],
      ["new THREE.Clock (Timer)", /new\s+(THREE\.)?Clock\s*\(/],
      ["blendColor( (additive SSR)", /\bblendColor\s*\(/],
      ["computeAsync( (no completion fence)", /\bcomputeAsync\s*\(/],
    ];
    const self = path.join(here, "v4-sab-bridge-test.ts");
    // Known and not changeable here: the particles' warm-up awaits the async compute, and the read-only
    // scripts/verify/verify-webgpu-compute-batch.ts pins that line. Listed so no other use can join it, and so the
    // list fails once the line goes
    const knownBanned = new Set(["webgpu/gpu-particles.ts: computeAsync( (no completion fence)"]);
    const hits: string[] = [];
    for (const f of files) {
      if (f === self) continue;
      const c = code(f);
      for (const [name, re] of banned) if (re.test(c)) hits.push(`${path.relative(renderDir, f)}: ${name}`);
    }
    const newHits = hits.filter((h) => !knownBanned.has(h));
    check(`no banned API in ${files.length} files`, files.length > 100 && newHits.length === 0, newHits.join(" | "));
    const staleBanned = [...knownBanned].filter((h) => !hits.includes(h));
    check("the known banned-API list is current", staleBanned.length === 0, `gone: ${staleBanned.join(", ")}`);
    if (hits.length) console.log(`      known: ${hits.join(", ")}`);
    // A compute resource needs the WebGPU backend: the file making one must check for it
    const makes = /\binstancedArray\s*\(|new\s+(THREE\.)?StorageTexture\s*\(/;
    // Known and not ours to change here: post.ts (read-only in this card) makes its exposure meter's 3-float
    // instancedArray without a check of its own. Listed so it can't grow, and so the list fails once it's fixed
    const known: Record<string, string> = { "post.ts": "auto exposure meter state" };
    const webgpuDir = path.join(renderDir, "webgpu");
    const unguarded: string[] = [];
    const makers: string[] = [];
    for (const e of readdirSync(webgpuDir)) {
      const f = path.join(webgpuDir, e);
      if (!e.endsWith(".ts") || statSync(f).isDirectory()) continue;
      const c = code(f);
      if (!makes.test(c)) continue;
      makers.push(e);
      if (!/\bisWebGPUBackend\b/.test(c)) unguarded.push(e);
    }
    console.log(`      compute resources made in webgpu/: ${makers.join(", ")}`);
    check("track-flux.ts and rain-glass.ts are among them", makers.includes("track-flux.ts") && makers.includes("rain-glass.ts"));
    const unknown = unguarded.filter((e) => !(e in known));
    check("every file making one checks isWebGPUBackend", unknown.length === 0, unknown.join(", "));
    const stale = Object.keys(known).filter((e) => !unguarded.includes(e));
    check("the known exception list is current", stale.length === 0, `now guarded or gone: ${stale.join(", ")}`);
    if (unguarded.length) console.log(`      known, unguarded: ${unguarded.map((e) => `${e} (${known[e]})`).join(", ")}`);
    // The bridge stays out of the WebGPU chunk and the DOM
    const bridgeCode = code(path.join(renderDir, "v4-sab-bridge.ts"));
    check("v4-sab-bridge.ts imports no three.js", !/from\s+["']three/.test(bridgeCode) && !/import\(\s*["']three/.test(bridgeCode));
    check("v4-sab-bridge.ts uses no DOM", !/\b(window|document|HTMLElement|navigator|requestAnimationFrame)\b/.test(bridgeCode));
  });

  await run("the V4 track flux on the asphalt (webgpu/asphalt.ts): lap coordinates, binding, the node", async () => {
    const THREE = await import("three/webgpu");
    const asphalt = await import("./webgpu/asphalt");
    // tsx may hand the module either copy of three/tsl (require's or import()'s): the stack is set on both
    const TSL = await import("three/tsl");
    const tslCopies = [TSL, createRequire(path.join(here, "webgpu/asphalt.ts"))("three/tsl") as typeof import("three/tsl")];
    // A round circuit: radius 100 m, 12 m wide, the lap from (100, 0) towards +Z, the binormal pointing out
    const R = 100;
    const N = 240;
    const total = 2 * Math.PI * R;
    const samples = Array.from({ length: N }, (_, i) => {
      const th = (i / N) * 2 * Math.PI;
      return { s: (i / N) * total, position: { x: R * Math.cos(th), z: R * Math.sin(th) }, binormal: { x: Math.cos(th), z: Math.sin(th) }, width: 12 };
    });
    const t0 = performance.now();
    const coords = asphalt.bakeTrackFluxCoords({ samples, totalLengthM: total });
    const bakeMs = performance.now() - t0;
    const tex = coords.texture;
    const { width: w, height: h, data: raw } = tex.image as { width: number; height: number; data: Uint16Array };
    const data = Array.from(raw, (v) => THREE.DataUtils.fromHalfFloat(v));
    const at = (x: number, z: number) => {
      const xi = Math.floor(((x - coords.worldMin.x) / coords.worldSize.x) * w);
      const zi = Math.floor(((z - coords.worldMin.y) / coords.worldSize.y) * h);
      const k = (zi * w + xi) * 4;
      return { s: data[k], lat: data[k + 1], on: data[k + 2] };
    };
    console.log(`      a ${w} × ${h} map (${(coords.worldSize.x / w).toFixed(2)} m a texel) baked in ${bakeMs.toFixed(1)} ms`);
    check("the map: half floats, fetched texel by texel, no mips", tex.type === THREE.HalfFloatType && tex.magFilter === THREE.NearestFilter && tex.minFilter === THREE.NearestFilter && !tex.generateMipmaps && w > 100 && w <= 1024);
    const huge = asphalt.bakeTrackFluxCoords({ samples: samples.map((p) => ({ ...p, position: { x: p.position.x * 40, z: p.position.z * 40 } })), totalLengthM: total * 40 });
    const hw = (huge.texture.image as { width: number }).width;
    check("a 25 km circuit: capped at 1024 a side", hw === 1024 && (huge.texture.image as { height: number }).height === 1024, String(hw));
    huge.texture.dispose();
    const q = at(0, R);
    check("a quarter lap on: s 0.25, on the line, on the road", Math.abs(q.s - 0.25) < 0.01 && Math.abs(q.lat - 0.5) < 0.2 && q.on === 1, JSON.stringify(q));
    const out = at(0, R + 4.5);
    const inn = at(0, R - 4.5);
    check("across the road: out past the line > 0.5, in < 0.5", out.lat > 0.7 && inn.lat < 0.3 && out.on === 1 && inn.on === 1, `${out.lat} ${inn.lat}`);
    check("the infield is off the road, the kerb's gutter on it", at(0, 0).on === 0 && at(0, R - 20).on === 0 && at(-R - 7, 0).on === 1);
    const before = at(R, -3);
    const after = at(R, 3);
    check("either side of the line: the lap's end and its start, not blended", before.s > 0.98 && after.s < 0.02, `${before.s} ${after.s}`);

    // The binding
    const st0 = asphalt.asphaltTrackFluxState();
    check("off until a page asks (no ?sim=: the road's shader has no flux in it)", !st0.enabled && !st0.bound && st0.weight === 0);
    const flux = new THREE.StorageTexture(64, 64);
    check("a WebGL backend's 64 × 4 flux is not read", !asphalt.bindAsphaltTrackFlux({ flux: { texture: new THREE.DataTexture(), webgpu: false }, coords }) && !asphalt.asphaltTrackFluxState().bound);
    asphalt.setAsphaltTrackFluxLive(64);
    check("nothing bound: weight 0 whatever the sectors", asphalt.asphaltTrackFluxState().weight === 0);
    check("the WebGPU backend's expanded flux binds", asphalt.bindAsphaltTrackFlux({ flux: { texture: flux, webgpu: true }, coords }) && asphalt.asphaltTrackFluxState().bound);
    asphalt.setAsphaltTrackFluxLive(0);
    const w0 = asphalt.asphaltTrackFluxState().weight;
    asphalt.setAsphaltTrackFluxLive(64);
    const w1 = asphalt.asphaltTrackFluxState().weight;
    asphalt.bindAsphaltTrackFlux(null);
    check("weight 0 with no sectors, 1 with them, 0 once unbound", w0 === 0 && w1 === 1 && asphalt.asphaltTrackFluxState().weight === 0 && !asphalt.asphaltTrackFluxState().bound);
    asphalt.enableAsphaltTrackFlux();
    check("enable()", asphalt.asphaltTrackFluxState().enabled);
    // Built on a stack of its own, as a material's build would: its branches and the binding's uniform in the graph
    const stack = (TSL.stack as unknown as () => { nodes: unknown[] })();
    const prev = tslCopies.map((t) => t.getCurrentStack());
    for (const t of tslCopies) t.setCurrentStack(stack as never);
    let node: { isNode?: boolean } | null = null;
    try {
      node = asphalt.asphaltTrackFluxAt(TSL.positionWorld.xz as never) as unknown as { isNode?: boolean };
    } finally {
      tslCopies.forEach((t, i) => t.setCurrentStack(prev[i]));
    }
    const seen = new Set<unknown>();
    const refs: unknown[] = [];
    const textures: unknown[] = [];
    const walk = (n: unknown, depth: number): void => {
      if (!n || typeof n !== "object" || seen.has(n) || depth > 60 || ArrayBuffer.isView(n)) return;
      seen.add(n);
      const o = n as Record<string, unknown>;
      if ((o as { isTexture?: boolean }).isTexture) {
        textures.push(o);
        return;
      }
      if (/Reference/.test((o.constructor as { name?: string } | undefined)?.name ?? "")) refs.push(o);
      for (const v of Object.values(o)) walk(v, depth + 1);
    };
    walk(stack, 0);
    check("the flux at a world XZ is a node, its branches on the stack", node?.isNode === true && stack.nodes.length > 0, `${stack.nodes.length}`);
    // (the branches' bodies, with the two textures, are built by the material's build: here only their gate is)
    const names = [...seen].map((o) => ((o as { constructor?: { name?: string } }).constructor?.name ?? "")).filter(Boolean);
    check("the graph: the weight's reference, and the branch it gates on the stack", refs.length >= 1 && names.some((n) => /Conditional|If/.test(n)) && textures.length === 0, `${refs.length} references; ${[...new Set(names)].join(",")}`);

    // The road's shader: the flux only behind `enabled`, every use of it inside that, folded with max (0 changes nothing)
    const src = code(path.join(renderDir, "webgpu/asphalt.ts"));
    check("the asphalt builds the flux only when enabled", /const v4 = v4Flux\.enabled \? asphaltTrackFluxAt\(P\.xz\) : null;/.test(src));
    const uses = src.split("\n").filter((l) => /\bv4\.[xyzw]\b|\bv4Marble\b/.test(l));
    const guarded = src.split("\n").filter((l) => /if \(v4\)/.test(l)).length;
    check("each read of it is guarded and folded by max or a 0-weighted mix", guarded >= 4 && uses.every((l) => /if \(v4\)|max\(|mix\(|v4Marble = float\(0\.0\)/.test(l)), uses.join(" | "));
    tex.dispose();
    flux.dispose();
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 render bridge checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
