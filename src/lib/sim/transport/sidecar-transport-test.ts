/**
 * The sidecar transport (sidecar-transport.ts) and the backend selector (select-transport.ts), over an in-memory
 * WebSocket:
 *
 *   npx tsx src/lib/sim/transport/sidecar-transport-test.ts
 *
 *  1. Hellos: a matching sidecar is taken; a mismatched one is closed (4400) and rejected for good
 *  2. Binary frames into a real SharedArrayBuffer through all three slots: POSES (20 × 192 B, and fewer), HUD
 *     (1536 B), FLUX (2112 B), FFB samples; read back by SabHudRuntime and V4RenderBridge; bad frames refused
 *  3. INPUT out: 144 B on the wire, the InputCommand's bytes, from one transmit buffer
 *  4. ffbStatus and isWebHidSuppressed() (ERROR_BUSY / 0x800700AA); loadTrack / loadCar acks
 *  5. Reconnects back off and stop; dispose() stops with zero force
 *  6. The hot paths' allocation, measured
 *  7. selectSimBackend: lc-desktop, librecorsa.org with and without cross-origin isolation, an unreachable sidecar
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import type { CarTelemetry } from "@/types/f1";
import {
  ABI_MAGIC,
  ABI_VERSION,
  BACKEND_MODE,
  CarPoseFrame,
  CarPoseFrameView,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  HudFrame,
  HudFrameView,
  InputCommand,
  MAX_GRID_CARS,
  POSE_FLAG,
  SimSharedBufferView,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  TrackSectorFluxView,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  decodeWsFrame,
  encodeWsFrame,
  type WsFrameHeader,
  type WsFrameKind,
  SAB_TOTAL_BYTES,
  SAB_FIELD_CMD_OFFSET,
} from "./abi";
import { SabHudRuntime } from "@/components/hud/sab-hud-source";
import { V4RenderBridge } from "@/lib/render/v4-sab-bridge";
import {
  CLOSE_ABI_MISMATCH,
  SIDECAR_URL,
  SidecarAbiMismatchError,
  SidecarTransport,
  isWebHidBusyCode,
  probeSidecar,
  type SidecarTimers,
  type WebSocketLike,
} from "./sidecar-transport";
import { isDesktopShell, selectSimBackend } from "./select-transport";
import { detectWasmCapabilities } from "./wasm-loader";

const here = path.dirname(new URL(import.meta.url).pathname);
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
const flush = () => new Promise<void>((r) => setImmediate(r));

// ---- an in-memory WebSocket and clock

class FakeSocket implements WebSocketLike {
  static all: FakeSocket[] = [];
  /** Copy what is sent, as a real WebSocket does (off for the allocation measurement) */
  static copySends = true;
  binaryType = "blob";
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code?: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: (ArrayBuffer | string)[] = [];
  sentRaw: (ArrayBuffer | string)[] = [];
  closed: { code?: number; reason?: string } | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }
  send(data: ArrayBuffer | string): void {
    if (this.readyState !== 1) throw new Error("send on a socket that is not open");
    if (!FakeSocket.copySends) return;
    this.sentRaw.push(data);
    this.sent.push(typeof data === "string" ? data : data.slice(0));
  }
  close(code?: number, reason?: string): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closed = { code, reason };
    this.onclose?.({ code, reason });
  }
  // The sidecar's side
  accept(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  reply(data: ArrayBuffer | string | object): void {
    this.onmessage?.({ data: typeof data === "object" && !(data instanceof ArrayBuffer) ? JSON.stringify(data) : data });
  }
  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: "dropped" });
  }
  texts(): { type?: string; [k: string]: unknown }[] {
    return this.sent.filter((s): s is string => typeof s === "string").map((s) => JSON.parse(s));
  }
  binaries(): ArrayBuffer[] {
    return this.sent.filter((s): s is ArrayBuffer => s instanceof ArrayBuffer);
  }
}
const lastSocket = () => FakeSocket.all[FakeSocket.all.length - 1];

class FakeTimers implements SidecarTimers {
  queue: { at: number; cb: () => void; id: number }[] = [];
  now = 0;
  private id = 0;
  delays: number[] = [];
  set(cb: () => void, ms: number): unknown {
    const id = ++this.id;
    this.queue.push({ at: this.now + ms, cb, id });
    this.delays.push(ms);
    return id;
  }
  clear(h: unknown): void {
    this.queue = this.queue.filter((t) => t.id !== h);
  }
  /** Runs the next timer due */
  next(): number {
    this.queue.sort((a, b) => a.at - b.at);
    const t = this.queue.shift();
    if (!t) return -1;
    this.now = t.at;
    t.cb();
    return t.at;
  }
}

const sidecarHello = { type: "hello", abiSha256: EXPECTED_ABI_SHA256, abiVersion: ABI_VERSION, sidecar: "lc-desktop test" };

function newTransport(extra: Partial<ConstructorParameters<typeof SidecarTransport>[0]> = {}) {
  const timers = new FakeTimers();
  const t = new SidecarTransport({ WebSocket: FakeSocket, timers, ...extra });
  return { t, timers };
}
async function connected(extra: Partial<ConstructorParameters<typeof SidecarTransport>[0]> = {}) {
  const { t, timers } = newTransport(extra);
  const ready = t.connect();
  const ws = lastSocket();
  ws.accept();
  ws.reply(sidecarHello);
  await ready;
  return { t, timers, ws };
}

// ---- the sim's side: its own shared buffer, written as the native sim would, framed as the sidecar sends it

const sim = SimSharedBufferView.create(true);
const F = HudFrame.f;
const PF = CarPoseFrame.f;
const SF = TrackSectorEntry.f;

function simHud(i: number): void {
  const v = new HudFrameView(sim.view, sim.hudOffset(0));
  const s = i / 60;
  v.set(F.abi_magic, ABI_MAGIC);
  v.set(F.tick_seq, i + 1);
  v.set(F.sim_time_s, s);
  v.set(F.speed_kmh, 100 + 150 * Math.abs(Math.sin(s)));
  v.set(F.rpm, 7000 + 4000 * Math.sin(s * 2));
  v.set(F.throttle, 0.5 + 0.5 * Math.sin(s * 3));
  v.set(F.brake, Math.max(0, -Math.sin(s * 3)));
  v.set(F.steer_norm, 0.3 * Math.sin(s));
  v.set(F.lat_g, 2.2 * Math.sin(s));
  v.set(F.lon_g, -1.5 * Math.cos(s));
  v.set(F.gear, 1 + (i % 8));
  v.set(F.last_lap_ms, i > 30 ? 92345.5 : 0);
  for (let c = 0; c < 4; c++) {
    for (let k = 0; k < 3; k++) v.set(F.tyre_surface_temp_c, 85 + c + k * 2 + Math.sin(s), c * 3 + k);
    v.set(F.brake_disc_temp_c, 400 + 300 * Math.abs(Math.sin(s + c)), c);
  }
  // The native sim writes its own mode; the transport stamps it as the sidecar's either way
  v.set(F.backend_mode, BACKEND_MODE.WASM_MT);
}
function simPoses(i: number, n: number): void {
  const v = new CarPoseFrameView(sim.view, 0);
  for (let car = 0; car < n; car++) {
    v.base = sim.poseOffset(0, car);
    v.set(PF.flags, POSE_FLAG.VALID | (car === 0 ? POSE_FLAG.PLAYER : 0));
    v.set(PF.car_index, car);
    v.set(PF.pos, 100.123456789 + car * 5 + i, 0);
    v.set(PF.pos, 2.5, 1);
    v.set(PF.pos, -50.5 - car * 3 - i * 0.5, 2);
    v.set(PF.quat, 1, 3);
    v.set(PF.speed_kmh, 150 + car + i * 0.25);
    v.set(PF.rpm, 9000 + car);
    for (let w = 0; w < 4; w++) v.set(PF.brake_disc_temp_c, 500 + 40 * w + i, w);
  }
}
function simFlux(i: number): void {
  const v = new TrackSectorFluxView(sim.view, sim.fluxOffset(0));
  v.set(TrackSectorFluxBuffer.f.seq, i + 1);
  v.set(TrackSectorFluxBuffer.f.sector_count, 64);
  v.set(TrackSectorFluxBuffer.f.base_track_temp_c, 30 + i * 0.01);
  v.set(TrackSectorFluxBuffer.f.rain_intensity, 0.5);
  for (let s = 0; s < 64; s++) {
    v.setSector(s, SF.rubber, 0.3 + 0.005 * s + i * 0.001);
    v.setSector(s, SF.water_depth_mm, 0.1 * (s % 10));
    v.setSector(s, SF.marbles, 0.2);
  }
}
/** A wire message of `kind` from the sim buffer's bytes at `at` */
function frame(kind: WsFrameKind, seq: number, at: number, len: number): ArrayBuffer {
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + len);
  encodeWsFrame(out, 0, kind, seq, sim.buffer, at, len);
  return out;
}
function ffbFrame(samples: number[]): ArrayBuffer {
  const out = new ArrayBuffer(WS_FRAME_HEADER_BYTES + samples.length * 4);
  const src = new ArrayBuffer(samples.length * 4);
  const dv = new DataView(src);
  samples.forEach((x, k) => dv.setFloat32(k * 4, x, true));
  encodeWsFrame(out, 0, WS_FRAME_KIND.FFB, 1, src, 0, samples.length * 4);
  return out;
}
const bytesEqual = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, k) => x === b[k]);

function baseTelemetry(): CarTelemetry {
  const q = (): [number, number, number, number] => [0, 0, 0, 0];
  return {
    speedKmh: 0, speedMs: 0, rpm: 0, gear: 0, throttle: 0, brake: 0, clutch: 1, steering: 0,
    longitudinalG: 0, lateralG: 0, verticalG: 0, altitudeM: 0, trackElevationM: 0, airDensityKgM3: 1.2,
    activeAeroMode: "Z_MODE", autoXMode: false, downforceN: 0, downforceKgf: 0, frontDownforceN: 0, rearDownforceN: 0,
    groundEffectFactor: 0, dragN: 0, icePowerKw: 0, mgukPowerKw: 0, totalPowerKw: 0, ersBatteryPercent: 0,
    manualOverrideActive: false, boostRemainingS: 0, turboBoostBar: 0, fuelKg: 0,
    tireSlipRatio: q(), wheelSlipRatios: q(), wheelSlipAnglesDeg: q(), wheelLoadsN: q(), wheelRideHeightsMm: q(),
    suspensionTravelMm: q(), suspensionVelocityMs: q(), tireTempsC: q(), tireWearPct: q(), tireGripFactor: q(), brakeTempsC: q(),
    wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"], onKerbLeft: false, onKerbRight: false, offTrack: false, surface: "asphalt",
    trackDistanceM: 0, trackProgress: 0, lateralOffsetM: 0, gapToRacingLineM: 0, headingErrorRad: 0, targetCornerSpeedKmh: 0,
    brakingUrgency: 0, currentSector: 1, currentTurnNumber: 0, currentTurnName: "", bankingDeg: 0, slopePercent: 0,
    lapCount: 0, currentLapTimeMs: 0, lastLapTimeMs: null, bestLapTimeMs: null, sectorTimesMs: [0, 0, 0],
    bestSectorTimesMs: [null, null, null], topSpeedThisLapKmh: 0, allTimeTopSpeedKmh: 0, aiAutopilot: false,
  };
}

async function main(): Promise<void> {
  await run("hello: a matching sidecar is taken", async () => {
    const { t } = newTransport();
    check("idle until connect()", t.state === "idle" && FakeSocket.all.length === 0);
    const ready = t.connect();
    const ws = lastSocket();
    check("the pinned address, binary as ArrayBuffer", ws.url === SIDECAR_URL && SIDECAR_URL === "ws://127.0.0.1:47826/sim" && ws.binaryType === "arraybuffer");
    ws.accept();
    const hello = ws.texts()[0];
    check("the page says hello with its fingerprint", hello?.type === "hello" && hello.abiSha256 === EXPECTED_ABI_SHA256 && hello.abiVersion === ABI_VERSION);
    ws.reply(sidecarHello);
    const h = await ready;
    check("ready with the sidecar's hello", t.state === "ready" && h.sidecar === "lc-desktop test" && t.sidecarHello === h);
    check("a shared buffer of the ABI's size", t.sab.buffer.byteLength === SAB_TOTAL_BYTES && SAB_TOTAL_BYTES === 27_648 && t.sab.buffer instanceof SharedArrayBuffer);
    t.dispose();
    // Without SharedArrayBuffer (a page that isn't cross-origin isolated): a plain ArrayBuffer, the same frames
    const plain = await connected({ buffer: SimSharedBufferView.create(false) });
    simHud(3);
    plain.ws.reply(frame(WS_FRAME_KIND.HUD, 3, sim.hudOffset(0), HudFrame.size));
    const rt = new SabHudRuntime(plain.t.sab, baseTelemetry(), { scheduler: null });
    check("a plain ArrayBuffer works the same", !(plain.t.sab.buffer instanceof SharedArrayBuffer) && rt.poll() === true && rt.raw.tickSeq === 4);
    plain.t.dispose();
  });

  await run("hello: a mismatched sidecar is closed and rejected for good", async () => {
    const { t, timers } = newTransport();
    const ready = t.connect();
    const ws = lastSocket();
    ws.accept();
    ws.reply({ ...sidecarHello, abiSha256: "0".repeat(64) });
    let err: unknown = null;
    await ready.catch((e) => (err = e));
    check("rejected with SidecarAbiMismatchError", err instanceof SidecarAbiMismatchError && /fingerprint/.test((err as Error).message));
    check("closed at once with 4400", ws.closed?.code === CLOSE_ABI_MISMATCH && t.state === "rejected");
    check("no reconnect scheduled", timers.queue.length === 0 && FakeSocket.all[FakeSocket.all.length - 1] === ws);
    check("binary frames from it are not taken", (ws.reply(frame(WS_FRAME_KIND.HUD, 1, sim.hudOffset(0), HudFrame.size)), t.stats.hud === 0));
    let again: unknown = null;
    await t.connect().catch((e) => (again = e));
    check("connect() after a rejection fails", again instanceof Error);
    // An older ABI version with the right hash is refused too
    const second = newTransport();
    const r2 = second.t.connect();
    lastSocket().accept();
    lastSocket().reply({ ...sidecarHello, abiVersion: ABI_VERSION + 1 });
    let e2: unknown = null;
    await r2.catch((e) => (e2 = e));
    check("a different ABI version is refused", e2 instanceof SidecarAbiMismatchError && second.t.state === "rejected");
  });

  await run("binary frames into the shared buffer, read by the HUD and the renderer", async () => {
    const { t, ws } = await connected();
    const hud = new SabHudRuntime(t.sab, baseTelemetry(), { scheduler: null });
    const bridge = new V4RenderBridge(t.sab);
    const shared = new Uint8Array(t.sab.buffer);
    const simBytes = new Uint8Array(sim.buffer);
    const slots = { pose: new Set<number>(), hud: new Set<number>(), flux: new Set<number>() };
    const errors: string[] = [];
    for (let i = 0; i < 600; i++) {
      simHud(i);
      simPoses(i, MAX_GRID_CARS);
      const poseLen = CarPoseFrame.size * MAX_GRID_CARS;
      ws.reply(frame(WS_FRAME_KIND.POSES, i, sim.poseOffset(0, 0), poseLen));
      ws.reply(frame(WS_FRAME_KIND.HUD, i, sim.hudOffset(0), HudFrame.size));
      const ps = t.sab.load("pose_front_idx");
      const hs = t.sab.load("hud_front_idx");
      slots.pose.add(ps);
      slots.hud.add(hs);
      if (!bytesEqual(shared.subarray(t.sab.poseOffset(ps, 0), t.sab.poseOffset(ps, 0) + poseLen), simBytes.subarray(sim.poseOffset(0, 0), sim.poseOffset(0, 0) + poseLen))) errors.push(`tick ${i}: pose bytes`);
      // The HUD's bytes as sent, but for backend_mode
      const got = shared.slice(t.sab.hudOffset(hs), t.sab.hudOffset(hs) + HudFrame.size);
      const want = simBytes.slice(sim.hudOffset(0), sim.hudOffset(0) + HudFrame.size);
      const mode = new DataView(got.buffer).getUint32(F.backend_mode.offset, true);
      new DataView(got.buffer).setUint32(F.backend_mode.offset, 0, true);
      new DataView(want.buffer).setUint32(F.backend_mode.offset, 0, true);
      if (!bytesEqual(got, want)) errors.push(`tick ${i}: HUD bytes`);
      if (mode !== BACKEND_MODE.NATIVE_SIDECAR) errors.push(`tick ${i}: backend_mode ${mode}`);
      if (i % 3 === 0) {
        simFlux(i);
        ws.reply(frame(WS_FRAME_KIND.FLUX, i, sim.fluxOffset(0), TrackSectorFluxBuffer.size));
        const fs = t.sab.load("flux_front_idx");
        slots.flux.add(fs);
        if (!bytesEqual(shared.subarray(t.sab.fluxOffset(fs), t.sab.fluxOffset(fs) + TrackSectorFluxBuffer.size), simBytes.subarray(sim.fluxOffset(0), sim.fluxOffset(0) + TrackSectorFluxBuffer.size))) errors.push(`tick ${i}: flux bytes`);
        if (!bridge.pollFlux()) errors.push(`tick ${i}: pollFlux`);
        else if (bridge.fluxMeta.seq !== i + 1 || bridge.fluxTexels[0] !== Math.fround(Math.min(1, 0.3 + i * 0.001))) errors.push(`tick ${i}: flux read ${bridge.fluxTexels[0]}`);
      }
      // The consumers see it as they would the WASM sim's
      if (!hud.poll()) errors.push(`tick ${i}: HUD poll`);
      const tel = hud.getSnapshot();
      const hv = new HudFrameView(sim.view, sim.hudOffset(0));
      if (tel.speedKmh !== hv.get(F.speed_kmh) || tel.rpm !== hv.get(F.rpm) || tel.gear !== hv.get(F.gear) || hud.raw.backendMode !== BACKEND_MODE.NATIVE_SIDECAR) errors.push(`tick ${i}: HUD mapping`);
      if (!bridge.pollPoses()) errors.push(`tick ${i}: pollPoses`);
      const pv = new CarPoseFrameView(sim.view, sim.poseOffset(0, 7));
      const p = bridge.poses[7];
      if (p.pos[0] !== pv.get(PF.pos, 0) || p.pos[2] !== pv.get(PF.pos, 2) || p.speedKmh !== pv.get(PF.speed_kmh) || !p.valid) errors.push(`tick ${i}: pose read`);
    }
    check("all three slots of each section used", slots.pose.size === 3 && slots.hud.size === 3 && slots.flux.size === 3);
    check("every byte, publish and read as sent", errors.length === 0, errors.slice(0, 5).join(" | "));
    check("counted", t.stats.poses === 600 && t.stats.hud === 600 && t.stats.flux === 200 && t.stats.badFrames === 0);
    // Fewer cars: the ones not sent are off the grid
    simPoses(700, 12);
    ws.reply(frame(WS_FRAME_KIND.POSES, 700, sim.poseOffset(0, 0), CarPoseFrame.size * 12));
    bridge.pollPoses();
    check("12 cars: 12 valid, the rest zeroed", bridge.validCount === 12 && !bridge.poses[12].valid && bridge.poses[19].pos[0] === 0 && bridge.poses[11].valid);
    t.dispose();
  });

  await run("FFB samples into the ring; bad frames refused", async () => {
    const { t, ws } = await connected();
    ws.reply(ffbFrame([0.1, -0.25, 0.5, 1]));
    const out = new Float32Array(16);
    const n = t.sab.ffbDrain(out);
    check("four samples, in order", n === 4 && out[0] === Math.fround(0.1) && out[1] === -0.25 && out[3] === 1);
    ws.reply(ffbFrame(new Array(FFB_RING_LEN).fill(0.3)));
    ws.reply(ffbFrame([0.7, 0.8]));
    check("a full ring drops (counted)", t.stats.ffbDropped === 2 && t.sab.ffbCount() === FFB_RING_LEN);
    const before = { hud: t.stats.hud, seq: t.sab.load("hud_seq") };
    const good = frame(WS_FRAME_KIND.HUD, 1, sim.hudOffset(0), HudFrame.size);
    const badMagic = good.slice(0);
    new DataView(badMagic).setUint32(0, 0x1234, true);
    const badLen = good.slice(0, good.byteLength - 4);
    const badKind = good.slice(0);
    new DataView(badKind).setUint8(6, 9);
    const input = new ArrayBuffer(WS_FRAME_HEADER_BYTES + InputCommand.size);
    encodeWsFrame(input, 0, WS_FRAME_KIND.INPUT, 1, sim.buffer, sim.cmdOffset(0), InputCommand.size);
    for (const b of [badMagic, badLen, badKind, input, new ArrayBuffer(3), new ArrayBuffer(9000)]) ws.reply(b);
    ws.onmessage?.({ data: new Uint8Array(4) });
    check("each refused, nothing published", t.stats.badFrames === 7 && t.stats.hud === before.hud && t.sab.load("hud_seq") === before.seq, String(t.stats.badFrames));
    // Frames before the hello are not taken
    const early = newTransport();
    early.t.connect().catch(() => {});
    lastSocket().accept();
    lastSocket().reply(good);
    check("frames before the hello are not taken", early.t.stats.earlyFrames === 1 && early.t.sab.load("hud_seq") === 0);
    early.t.dispose();
    t.dispose();
  });

  await run("INPUT out: one 144-byte frame of the command's bytes", async () => {
    const { t, ws } = await connected();
    const sentBefore = ws.binaries().length;
    const write = (c: import("./abi").InputCommandView) => {
      c.set(InputCommand.f.throttle, 0.75);
      c.set(InputCommand.f.brake, 0.125);
      c.set(InputCommand.f.steer, -0.3);
      c.set(InputCommand.f.wall_ms, 123456.789);
      c.set(InputCommand.f.car_id, 7);
    };
    check("sent", t.sendInput(write) === true);
    const msgs = ws.binaries().slice(sentBefore);
    check("one binary message of 144 bytes", msgs.length === 1 && msgs[0].byteLength === 144);
    const h: WsFrameHeader = { kind: 0, seq: 0, payloadLen: 0, payloadOffset: 0 };
    decodeWsFrame(msgs[0], h);
    check("an INPUT frame, seq = the command's", h.kind === WS_FRAME_KIND.INPUT && h.payloadLen === 128 && h.seq === t.sab.load("cmd_write_seq"));
    const payload = new Uint8Array(msgs[0], h.payloadOffset, 128);
    const slot = (t.sab.load("cmd_write_seq") - 1) % 2;
    check("the payload is the shared buffer's command", bytesEqual(payload, new Uint8Array(t.sab.buffer, t.sab.cmdOffset(slot), 128)));
    const dv = new DataView(msgs[0], h.payloadOffset);
    check("fields as written", dv.getFloat32(InputCommand.f.throttle.offset, true) === 0.75 && dv.getFloat64(InputCommand.f.wall_ms.offset, true) === 123456.789 && dv.getUint32(InputCommand.f.seq.offset, true) === h.seq);
    check("nothing new: flushInput sends nothing", t.flushInput() === false && ws.binaries().length === sentBefore + 1);
    // Another writer (the input worker) puts a command straight into the buffer: flushInput forwards it
    const s = t.sab.nextCommandSlot();
    new DataView(t.sab.buffer).setFloat32(t.sab.cmdOffset(s) + InputCommand.f.throttle.offset, 0.5, true);
    t.sab.commitCommand();
    check("a command another writer committed goes out", t.flushInput() === true && new DataView(ws.binaries().at(-1)!, WS_FRAME_HEADER_BYTES).getFloat32(InputCommand.f.throttle.offset, true) === 0.5);
    t.sendInput(write);
    t.sendInput(write);
    check("one transmit buffer for every send", new Set(ws.sentRaw.filter((x) => x instanceof ArrayBuffer)).size === 1);
    // Not connected: kept in the buffer, sent once the link is back
    ws.drop();
    check("while down: not sent", t.sendInput(write) === false);
    t.dispose();
  });

  await run("FIELD in, FIELD_CMD out: the field's status and the page's racecraft over the wire", async () => {
    const { t, ws } = await connected();
    const { FieldFrame, FieldFrameView, CarStatusEntry, CarStatusEntryView, FieldCommand } = await import("./abi");
    // The sidecar's frame: seq and pose_seq left 0 (the page's to stamp)
    const src = new FieldFrameView(sim.view, sim.fieldOffset(0));
    new Uint8Array(sim.buffer, sim.fieldOffset(0), FieldFrame.size).fill(0);
    src.set(FieldFrame.f.step_lo, 4242);
    src.set(FieldFrame.f.cars_live, 0b111);
    new CarStatusEntryView(sim.view).at(src.carOffset(2)).set(CarStatusEntry.f.fuel_kg, 61.5);
    ws.reply(frame(WS_FRAME_KIND.POSES, 1, sim.poseOffset(0, 0), CarPoseFrame.size * 3));
    const fieldSeq = t.sab.load("field_seq");
    ws.reply(frame(WS_FRAME_KIND.FIELD, 9, sim.fieldOffset(0), FieldFrame.size));
    check("taken and published", t.stats.field === 1 && t.sab.load("field_seq") === fieldSeq + 1, JSON.stringify(t.stats));
    const at = t.sab.fieldOffset(t.sab.load("field_front_idx"));
    const got = new FieldFrameView(t.sab.view, at);
    check("stamped: the next field seq, the pose publish before it", got.get(FieldFrame.f.seq) === fieldSeq + 1 && got.get(FieldFrame.f.pose_seq) === t.sab.load("pose_seq") && t.sab.load("pose_seq") > 0);
    check("the rest as sent", got.get(FieldFrame.f.step_lo) === 4242 && got.get(FieldFrame.f.cars_live) === 7 && new CarStatusEntryView(t.sab.view).at(got.carOffset(2)).get(CarStatusEntry.f.fuel_kg) === 61.5);
    const bad = t.stats.badFrames;
    const short = new ArrayBuffer(WS_FRAME_HEADER_BYTES + 64);
    new Uint8Array(short).set(new Uint8Array(frame(WS_FRAME_KIND.FIELD, 1, sim.fieldOffset(0), FieldFrame.size), 0, WS_FRAME_HEADER_BYTES));
    new DataView(short).setUint32(12, 64, true);
    ws.reply(short);
    check("a FIELD frame of another length is refused", t.stats.badFrames > bad && t.stats.field === 1);

    const before = ws.binaries().length;
    const write = (c: import("./abi").FieldCommandView) => {
      c.set(FieldCommand.f.cap_ms, 30, 3);
      c.set(FieldCommand.f.line_bias_m, -1.5, 4);
    };
    check("sent", t.sendFieldCommand(write) === true);
    const msgs = ws.binaries().slice(before);
    check("one binary message of 208 bytes", msgs.length === 1 && msgs[0].byteLength === 208);
    const h: WsFrameHeader = { kind: 0, seq: 0, payloadLen: 0, payloadOffset: 0 };
    decodeWsFrame(msgs[0], h);
    const dv = new DataView(msgs[0], h.payloadOffset);
    const seq = dv.getUint32(FieldCommand.f.seq.offset, true);
    check("a FIELD_CMD frame, seq = the command's = its seq_end, never 0", h.kind === WS_FRAME_KIND.FIELD_CMD && h.payloadLen === 192 && seq === 1 && h.seq === seq && dv.getUint32(FieldCommand.f.seq_end.offset, true) === seq);
    check("fields as written", dv.getFloat32(FieldCommand.f.cap_ms.offset + 12, true) === 30 && dv.getFloat32(FieldCommand.f.line_bias_m.offset + 16, true) === -1.5);
    check("the payload is the shared buffer's command", bytesEqual(new Uint8Array(msgs[0], h.payloadOffset, 192), new Uint8Array(t.sab.buffer, SAB_FIELD_CMD_OFFSET, 192)));
    t.sendFieldCommand(write);
    check("the next one: seq 2", new DataView(ws.binaries().at(-1)!, WS_FRAME_HEADER_BYTES).getUint32(FieldCommand.f.seq.offset, true) === 2);
    ws.drop();
    check("while down: not sent", t.sendFieldCommand(write) === false && t.stats.fieldCmdsSent === 2);
    t.dispose();
  });

  await run("ffbStatus and WebHID suppression; track and car loads", async () => {
    const { t, ws } = await connected();
    const seen: boolean[] = [];
    const off = t.onFfbStatus(() => seen.push(t.isWebHidSuppressed()));
    check("not suppressed at first", t.isWebHidSuppressed() === false);
    ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: true });
    check("suppressWebHid", t.isWebHidSuppressed() === true && t.ffbStatus.nativeFfbActive === true);
    ws.reply({ type: "ffbStatus", nativeFfbActive: false, suppressWebHid: false, errorCode: "0x800700AA" });
    check("Windows 0x800700AA suppresses on its own", t.isWebHidSuppressed() === true && t.ffbStatus.errorCode === "0x800700AA");
    ws.reply({ type: "ffbStatus", nativeFfbActive: false, suppressWebHid: false, errorCode: "ERROR_BUSY" });
    check("ERROR_BUSY too", t.isWebHidSuppressed() === true);
    ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: false });
    check("cleared", t.isWebHidSuppressed() === false && t.ffbStatus.errorCode === undefined);
    off();
    ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: true });
    check("listener told each time, then unsubscribed", seen.join(",") === "true,true,true,false");
    check("busy codes", ["ERROR_BUSY", "error_busy", "0x800700aa", "800700AA", 170, "170", "-2147024726"].every(isWebHidBusyCode) && !["", "0x80070005", 5, null, undefined].some(isWebHidBusyCode));
    const load = t.loadTrack({ trackId: "istanbul_park", layout: "gp" });
    const req = ws.texts().at(-1)!;
    check("loadTrack request", req.type === "loadTrack" && req.trackId === "istanbul_park" && typeof req.id === "number");
    ws.reply({ type: "ack", id: req.id });
    check("acked", ((await load) as { type: string }).type === "ack");
    const car = t.loadCar({ carId: "lc25" });
    const creq = ws.texts().at(-1)!;
    ws.reply({ type: "error", id: creq.id, message: "no such car" });
    let err = "";
    await car.catch((e: Error) => (err = e.message));
    check("an error rejects with its message", err === "no such car");
    const hanging = t.loadTrack({ trackId: "x" });
    ws.drop();
    let dropped = false;
    await hanging.catch(() => (dropped = true));
    check("a drop rejects what's waiting", dropped);
    t.dispose();
  });

  await run("reconnects back off, are bounded, and reset on a hello", async () => {
    const { t, timers, ws } = await connected({ reconnect: { baseMs: 250, maxMs: 2000, maxAttempts: 6 } });
    const states: string[] = [];
    t.onStateChange((s) => states.push(s));
    ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: true });
    ws.reply(ffbFrame([0.6, 0.6]));
    ws.drop();
    check("reconnecting after a drop", t.state === "reconnecting");
    const ring = new Float32Array(8);
    const queued = t.sab.ffbDrain(ring);
    check("a drop queues a zero force after the last samples", queued === 3 && ring[2] === 0, `${queued}: ${Array.from(ring.subarray(0, queued)).join(",")}`);
    check("WebHID stays suppressed while reconnecting", t.isWebHidSuppressed() === true);
    // Five failed tries in a row: 250, 500, 1000, 2000, 2000
    for (let k = 0; k < 5; k++) {
      timers.next();
      lastSocket().drop();
    }
    check("delays double to the cap", timers.delays.slice(-6).join(",") === "250,500,1000,2000,2000,2000", timers.delays.join(","));
    // The sixth gets through: attempts reset
    timers.next();
    const back = lastSocket();
    back.accept();
    back.reply(sidecarHello);
    check("ready again", t.state === "ready");
    back.drop();
    check("the first delay again after a good hello", timers.delays.at(-1) === 250);
    // A hello that never comes: closed (4408) and retried
    timers.next();
    const mute = lastSocket();
    mute.accept();
    timers.next();
    check("no hello: closed and retried", mute.closed?.code === 4408 && t.state === "reconnecting");
    t.dispose();
    check("dispose stops the retries", timers.queue.length === 0 && t.state === "closed");
    // Run out: connect() rejects
    const lone = newTransport({ reconnect: { baseMs: 10, maxAttempts: 2 } });
    const p = lone.t.connect();
    lastSocket().drop();
    lone.timers.next();
    lastSocket().drop();
    lone.timers.next();
    lastSocket().drop();
    let why = "";
    await p.catch((e: Error) => (why = e.message));
    check("bounded: gives up after maxAttempts", /unreachable/.test(why) && lone.t.state === "closed" && lone.timers.queue.length === 0, why);
    // Suppressed when it gave up: cleared, so the page's own WebHID FFB may take the wheel
    const quits = await connected({ reconnect: { baseMs: 10, maxAttempts: 0 } });
    quits.ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: false, errorCode: "ERROR_BUSY" });
    const told: boolean[] = [];
    quits.t.onFfbStatus(() => told.push(quits.t.isWebHidSuppressed()));
    quits.ws.drop();
    check("given up: WebHID suppression cleared (and listeners told)", quits.t.state === "closed" && quits.t.isWebHidSuppressed() === false && told.join(",") === "false");
    check("states seen", states.includes("reconnecting") && states.includes("ready") && states.at(-1) === "closed");
  });

  await run("dispose(): a zero-force stop, then closed", async () => {
    let zeroed = 0;
    const { t, ws } = await connected({ onZeroForce: () => zeroed++ });
    ws.reply({ type: "ffbStatus", nativeFfbActive: true, suppressWebHid: true });
    ws.reply(ffbFrame([0.9, 0.9, 0.9]));
    t.dispose();
    const last = ws.texts().at(-1);
    check("the sidecar is told to stop with zero force", last?.type === "stop" && last.zeroForce === true);
    check("socket closed 1000", ws.closed?.code === 1000);
    const out = new Float32Array(8);
    const n = t.sab.ffbDrain(out);
    check("the queued samples, then one zero (the consumer's index untouched)", n === 4 && out[2] === Math.fround(0.9) && out[3] === 0, `${n}: ${Array.from(out.subarray(0, n)).join(",")}`);
    check("the local writer is told", zeroed === 1);
    check("WebHID no longer suppressed once closed", t.isWebHidSuppressed() === false);
    let rejected = false;
    await t.connect().catch(() => (rejected = true));
    check("closed for good", rejected && t.state === "closed");
    t.dispose();
    check("dispose twice is harmless", zeroed === 1);
  });

  await run("hot paths: allocation", async () => {
    v8.setFlagsFromString("--expose-gc");
    const gc = vm.runInNewContext("gc") as () => void;
    FakeSocket.copySends = false;
    const { t, ws } = await connected();
    simHud(5);
    simPoses(5, MAX_GRID_CARS);
    simFlux(5);
    // Messages and events made up front: what is measured is the transport's own work
    const events = [
      { data: frame(WS_FRAME_KIND.POSES, 1, sim.poseOffset(0, 0), CarPoseFrame.size * MAX_GRID_CARS) },
      { data: frame(WS_FRAME_KIND.HUD, 1, sim.hudOffset(0), HudFrame.size) },
      { data: frame(WS_FRAME_KIND.FLUX, 1, sim.fluxOffset(0), TrackSectorFluxBuffer.size) },
      { data: ffbFrame([0.1, 0.2]) },
    ];
    const onmessage = ws.onmessage!;
    const out = new Float32Array(256);
    const write = (c: import("./abi").InputCommandView) => c.set(InputCommand.f.throttle, 0.5);
    const N = 2000;
    const least = (fn: () => void): number => {
      let best = Infinity;
      for (let r = 0; r < 15; r++) {
        gc();
        const b = process.memoryUsage().heapUsed;
        for (let k = 0; k < N; k++) fn();
        const g = (process.memoryUsage().heapUsed - b) / N;
        if (g >= 0) best = Math.min(best, g);
      }
      return best;
    };
    let k = 0;
    const inbound = () => {
      onmessage(events[k++ & 3]);
      if ((k & 63) === 0) t.sab.ffbDrain(out);
    };
    const outbound = () => void t.sendInput(write);
    for (let w = 0; w < 3; w++) {
      least(inbound);
      least(outbound);
    }
    const inB = least(inbound);
    const outB = least(outbound);
    console.log(`      per binary message in: ${inB.toFixed(1)} B (one byte view of the message); per sendInput(): ${outB.toFixed(2)} B`);
    check("a binary message in: at most the one byte view (< 128 B)", inB < 128, `${inB.toFixed(1)} B`);
    check("sendInput(): nothing (< 2 B)", outB < 2, `${outB.toFixed(2)} B`);
    check("they did the work", t.stats.poses > N * 10 && t.stats.inputsSent > N * 10);
    FakeSocket.copySends = true;
    t.dispose();
  });

  await run("probeSidecar", async () => {
    const timers = new FakeTimers();
    const ok = probeSidecar(SIDECAR_URL, { WebSocket: FakeSocket, timers });
    let ws = lastSocket();
    ws.accept();
    check("probe says hello", ws.texts()[0]?.abiSha256 === EXPECTED_ABI_SHA256);
    ws.reply(sidecarHello);
    const r = await ok;
    check("a matching sidecar: ok, socket closed", r.ok === true && ws.closed !== null);
    const bad = probeSidecar(SIDECAR_URL, { WebSocket: FakeSocket, timers });
    ws = lastSocket();
    ws.accept();
    ws.reply({ ...sidecarHello, abiSha256: "f".repeat(64) });
    const rb = await bad;
    check("a mismatch: not ok, why, closed 4400", rb.ok === false && /fingerprint/.test(rb.reason) && ws.closed?.code === CLOSE_ABI_MISMATCH);
    const down = probeSidecar(SIDECAR_URL, { WebSocket: FakeSocket, timers });
    lastSocket().drop();
    check("refused: not ok", (await down).ok === false);
    const silent = probeSidecar(SIDECAR_URL, { WebSocket: FakeSocket, timers, timeoutMs: 500 });
    lastSocket().accept();
    timers.next();
    const rs = await silent;
    check("silent: times out", rs.ok === false && /in time/.test(rs.reason));
    const Throwing = class {
      constructor() {
        throw new Error("blocked by the page");
      }
    } as unknown as typeof FakeSocket;
    const thrown = await probeSidecar(SIDECAR_URL, { WebSocket: Throwing, timers });
    check("a constructor that throws: not ok, why", thrown.ok === false && /blocked/.test(thrown.reason));
    // No WebSocket in the context at all (the global hidden for the call; never a real connection from this test)
    const g = globalThis as { WebSocket?: unknown };
    const real = g.WebSocket;
    g.WebSocket = undefined;
    try {
      const none = await probeSidecar(SIDECAR_URL, { timers });
      check("no WebSocket: not ok", none.ok === false && /no WebSocket/.test(none.reason));
    } finally {
      g.WebSocket = real;
    }
  });

  await run("selectSimBackend", async () => {
    const coi = detectWasmCapabilities({ crossOriginIsolated: true, SharedArrayBuffer, Atomics, validate: () => true, hardwareConcurrency: 8 });
    const nonCoi = detectWasmCapabilities({ crossOriginIsolated: false, SharedArrayBuffer: undefined, Atomics, validate: () => true, hardwareConcurrency: 8 });
    let probes = 0;
    const up = async () => (probes++, { ok: true as const, hello: { abiSha256: EXPECTED_ABI_SHA256, abiVersion: ABI_VERSION } });
    const down = async () => (probes++, { ok: false as const, reason: "sidecar unreachable" });
    const desk = await selectSimBackend({ location: "http://127.0.0.1:47826/play", probeSidecar: up, capabilities: coi });
    check("lc-desktop + a sidecar: native-sidecar", desk.backend === "native-sidecar" && desk.backendMode === BACKEND_MODE.NATIVE_SIDECAR && desk.sidecarUrl === SIDECAR_URL && !desk.fallbackReason);
    const deskLocal = await selectSimBackend({ location: { hostname: "localhost", port: "47826" }, probeSidecar: up, capabilities: coi });
    check("localhost:47826 too", deskLocal.backend === "native-sidecar");
    const deskDown = await selectSimBackend({ location: "http://127.0.0.1:47826/", probeSidecar: down, capabilities: coi });
    check("lc-desktop, sidecar down: wasm-mt with the reason", deskDown.backend === "wasm-mt" && /native sidecar unavailable: sidecar unreachable/.test(deskDown.fallbackReason ?? ""), deskDown.fallbackReason);
    const deskDownSt = await selectSimBackend({ location: "http://127.0.0.1:47826/", probeSidecar: down, capabilities: nonCoi });
    check("…and no threads: wasm-st with both reasons", deskDownSt.backend === "wasm-st" && /sidecar/.test(deskDownSt.fallbackReason ?? "") && /not cross-origin isolated/.test(deskDownSt.fallbackReason ?? ""));
    const throwing = await selectSimBackend({ location: "http://127.0.0.1:47826/", probeSidecar: () => Promise.reject(new Error("boom")), capabilities: coi });
    check("a probe that throws is a fallback, not a failure", throwing.backend === "wasm-mt" && /boom/.test(throwing.fallbackReason ?? ""));
    probes = 0;
    const web = await selectSimBackend({ location: "https://librecorsa.org/play", probeSidecar: up, capabilities: coi });
    check("librecorsa.org, isolated: wasm-mt, sidecar not probed", web.backend === "wasm-mt" && web.backendMode === BACKEND_MODE.WASM_MT && probes === 0 && !web.fallbackReason);
    const webSt = await selectSimBackend({ location: "https://librecorsa.org/play", probeSidecar: up, capabilities: nonCoi });
    check("librecorsa.org, not isolated: wasm-st, why", webSt.backend === "wasm-st" && webSt.backendMode === BACKEND_MODE.WASM_ST && /not cross-origin isolated/.test(webSt.fallbackReason ?? "") && /no SharedArrayBuffer/.test(webSt.fallbackReason ?? ""));
    const devPort = await selectSimBackend({ location: "http://127.0.0.1:3000/play", probeSidecar: up, capabilities: coi });
    check("127.0.0.1 on another port is not lc-desktop", devPort.backend === "wasm-mt" && probes === 0);
    const forced = await selectSimBackend({ location: "https://librecorsa.org/", override: "native-sidecar", probeSidecar: up, capabilities: coi });
    check("override: native-sidecar on the web", forced.backend === "native-sidecar" && probes === 1);
    const forcedSt = await selectSimBackend({ location: "http://127.0.0.1:47826/", override: "wasm-st", probeSidecar: up, capabilities: coi });
    check("override: wasm-st, even on lc-desktop", forcedSt.backend === "wasm-st" && probes === 1 && !forcedSt.fallbackReason);
    const forcedMt = await selectSimBackend({ location: "https://librecorsa.org/", override: "wasm-mt", capabilities: nonCoi });
    check("override: wasm-mt where it can't run → wasm-st, why", forcedMt.backend === "wasm-st" && /threaded WASM unavailable/.test(forcedMt.fallbackReason ?? ""));
    const again = await selectSimBackend({ location: "http://127.0.0.1:47826/", probeSidecar: down, capabilities: coi });
    check("deterministic", JSON.stringify(again) === JSON.stringify(deskDown));
    check("isDesktopShell", isDesktopShell("http://127.0.0.1:47826") && isDesktopShell({ hostname: "LOCALHOST", port: "47826" }) && !isDesktopShell("https://librecorsa.org") && !isDesktopShell("not a url") && !isDesktopShell(undefined));
  });

  await run("no DOM, no three.js in the transport files", () => {
    for (const f of ["sidecar-transport.ts", "select-transport.ts"]) {
      const code = readFileSync(path.join(here, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      check(`${f}: no DOM`, !/\b(window|document|HTMLElement|localStorage)\b/.test(code));
      check(`${f}: no three.js or React`, !/from\s+["'](three|react)/.test(code));
    }
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} sidecar transport checks passed.`);
  process.exit(failures ? 1 : 0);
}

void flush;
void main();
