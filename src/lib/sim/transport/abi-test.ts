/**
 * Checks the SimTransport ABI mirror (abi.ts) against Rust's pinned layout and over a real SharedArrayBuffer.
 *
 *   npx tsx src/lib/sim/transport/abi-test.ts
 *
 *  1. SHA-256 of `layoutFingerprintText()` equals `crates/lc-sim/src/abi.rs`' pinned digest
 *  2. Every field of every struct round-trips exactly in every slot (f32 through Math.fround, u64 as bigint), each
 *     write lands on exactly its own bytes, and a slot's writes never touch a byte outside it
 *  3. The triple buffers, the input double buffer, the SPSC FFB ring (wraparound, full, empty, u32 index wrap) and the
 *     sidecar frame codec behave as binary-abi.md describes
 *  4. abi.ts imports nothing and touches no DOM or three.js
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ABI_MAGIC,
  ABI_VERSION,
  CarPoseFrame,
  CarPoseFrameView,
  CarStatusEntry,
  EXPECTED_ABI_SHA256,
  FFB_RING_LEN,
  FieldCommand,
  FieldFrame,
  HudFrame,
  HudFrameView,
  IncidentEntry,
  InputCommand,
  InputCommandView,
  MAX_GRID_CARS,
  RadarEntry,
  SAB_CMD_SLOTS,
  SAB_FFB_RING_OFFSET,
  SAB_FIELD_CMD_OFFSET,
  SAB_FIELD_OFFSET,
  SAB_FIELD_SLOTS,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  SimSharedHeader,
  StructView,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  TrackSectorFluxView,
  WS_FRAME_HEADER_BYTES,
  WS_FRAME_KIND,
  decodeWsFrame,
  encodeWsFrame,
  layoutFingerprintText,
  type AbiField,
  type AbiStruct,
  type AcquiredSlot,
  type WsFrameHeader,
} from './abi';

let failures = 0;
let checks = 0;
const check = (name: string, ok: boolean, detail = '') => {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ''}`);
  }
};
const section = (name: string, before: number, beforeChecks: number) =>
  console.log(`${failures === before ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${checks - beforeChecks} checks`);
const run = (name: string, body: () => void) => {
  const f = failures;
  const c = checks;
  body();
  section(name, f, c);
};

// ---- 1. layout fingerprint
run('layout fingerprint SHA-256 equals abi.rs PINNED_LAYOUT_SHA256', () => {
  const text = layoutFingerprintText();
  const sha = createHash('sha256').update(text, 'utf8').digest('hex');
  check('sha256', sha === EXPECTED_ABI_SHA256 && sha === '60e5d51fa10fdb2e77bc06559287b97b41104a40d51da1049685619c5998a8c9', `${sha} (${text.length} bytes)`);
});

// ---- 2. field round trips
const sab = new SharedArrayBuffer(SAB_TOTAL_BYTES);
const bytes = new Uint8Array(sab);
const SENTINEL = 0xa5;

/** A distinct, exactly representable value per (seed, field, element) for the field's kind */
function valueFor(kind: string, seed: number, fi: number, el: number): number | bigint {
  const n = seed * 1009 + fi * 131 + el * 7 + 1;
  switch (kind) {
    case 'f32':
      return Math.fround(n * 0.37 - 123.5);
    case 'f64':
      return n * 1.000001 + 0.5;
    case 'u32':
      return (Math.imul(n, 2654435761) ^ 0x80000000) >>> 0;
    case 'u16':
      return (n * 40503) & 0xffff;
    case 'u8':
      return (n * 37) & 0xff;
    case 'i8':
      return (((n * 37) & 0xff) << 24) >> 24;
    case 'u64':
      // High bit set and both halves busy: beyond 2^53, so only the bigint path holds it
      return (BigInt((Math.imul(n, 0x9e3779b1) | 0x80000000) >>> 0) << 32n) | BigInt(Math.imul(n, 0x85ebca6b) >>> 0);
    default:
      throw new Error(kind);
  }
}

const NESTED: Record<string, AbiStruct> = { RadarEntry, TrackSectorEntry, CarStatusEntry, IncidentEntry };
const scratch = new DataView(new ArrayBuffer(8));
/** The little-endian bytes a value of this kind encodes to */
function encoded(kind: string, v: number | bigint): number[] {
  const len = { f32: 4, f64: 8, u32: 4, u16: 2, u8: 1, i8: 1, u64: 8 }[kind]!;
  if (kind === 'f32') scratch.setFloat32(0, v as number, true);
  else if (kind === 'f64') scratch.setFloat64(0, v as number, true);
  else if (kind === 'u32') scratch.setUint32(0, v as number, true);
  else if (kind === 'u16') scratch.setUint16(0, v as number, true);
  else if (kind === 'u8') scratch.setUint8(0, v as number);
  else if (kind === 'i8') scratch.setInt8(0, v as number);
  else scratch.setBigUint64(0, v as bigint, true);
  return Array.from(new Uint8Array(scratch.buffer, 0, len));
}

/** Writes every field (nested structs included) of the struct at `base`, checking each write's bytes in place */
function fill(layout: AbiStruct, base: number, seed: number, label: string): void {
  const v = new StructView(layout, sab, base);
  layout.fields.forEach((f: AbiField, fi) => {
    if (NESTED[f.kind]) {
      for (let el = 0; el < f.count; el++) fill(NESTED[f.kind], v.offsetOf(f, el), seed * 31 + fi * 97 + el, `${label}.${f.name}[${el}]`);
      return;
    }
    for (let el = 0; el < f.count; el++) {
      const val = valueFor(f.kind, seed, fi, el);
      if (f.kind === 'u64') v.setU64(f, val as bigint, el);
      else v.set(f, val as number, el);
      const at = v.offsetOf(f, el);
      const want = encoded(f.kind, val);
      const got = Array.from(bytes.subarray(at, at + want.length));
      check(`${label}.${f.name}[${el}] bytes`, got.every((b, k) => b === want[k]), `at ${at}: ${got} vs ${want}`);
    }
  });
}

/** Reads every field back and checks it is exactly what `fill` wrote with this seed */
function verify(layout: AbiStruct, base: number, seed: number, label: string): void {
  const v = new StructView(layout, sab, base);
  layout.fields.forEach((f: AbiField, fi) => {
    if (NESTED[f.kind]) {
      for (let el = 0; el < f.count; el++) verify(NESTED[f.kind], v.offsetOf(f, el), seed * 31 + fi * 97 + el, `${label}.${f.name}[${el}]`);
      return;
    }
    for (let el = 0; el < f.count; el++) {
      const want = valueFor(f.kind, seed, fi, el);
      const got = f.kind === 'u64' ? v.getU64(f, el) : v.get(f, el);
      check(`${label}.${f.name}[${el}]`, Object.is(got, want), `${String(got)} != ${String(want)}`);
    }
  });
}

/** Fills one slot on a sentinel background: every byte outside the slot must keep the sentinel */
function isolated(layout: AbiStruct, base: number, seed: number, label: string): void {
  bytes.fill(SENTINEL);
  fill(layout, base, seed, label);
  verify(layout, base, seed, label);
  let stray = -1;
  for (let i = 0; i < bytes.length && stray < 0; i++) if ((i < base || i >= base + layout.size) && bytes[i] !== SENTINEL) stray = i;
  check(`${label} writes stay inside [${base}, ${base + layout.size})`, stray < 0, `byte ${stray} changed`);
}

const sv = new SimSharedBufferView(sab);
const slots: { layout: AbiStruct; base: number; label: string }[] = [
  { layout: SimSharedHeader, base: 0, label: 'header' },
  ...Array.from({ length: SAB_CMD_SLOTS }, (_, s) => ({ layout: InputCommand, base: sv.cmdOffset(s), label: `cmd[${s}]` })),
  ...Array.from({ length: 3 * MAX_GRID_CARS }, (_, k) => ({ layout: CarPoseFrame, base: sv.poseOffset(Math.floor(k / MAX_GRID_CARS), k % MAX_GRID_CARS), label: `poses[${Math.floor(k / MAX_GRID_CARS)}][${k % MAX_GRID_CARS}]` })),
  ...Array.from({ length: 3 }, (_, s) => ({ layout: HudFrame, base: sv.hudOffset(s), label: `hud[${s}]` })),
  ...Array.from({ length: 3 }, (_, s) => ({ layout: TrackSectorFluxBuffer, base: sv.fluxOffset(s), label: `flux[${s}]` })),
  ...Array.from({ length: SAB_FIELD_SLOTS }, (_, s) => ({ layout: FieldFrame, base: sv.fieldOffset(s), label: `field[${s}]` })),
  { layout: FieldCommand, base: SAB_FIELD_CMD_OFFSET, label: 'field_cmd' },
];

run('every field of every slot round-trips on its own bytes, nothing outside its slot', () => {
  slots.forEach((s, i) => isolated(s.layout, s.base, i + 1, s.label));
});

run('all slots written together read back intact (no aliasing between neighbours)', () => {
  bytes.fill(0);
  slots.forEach((s, i) => fill(s.layout, s.base, 1000 + i, s.label));
  slots.forEach((s, i) => verify(s.layout, s.base, 1000 + i, s.label));
  const covered = slots.reduce((a, s) => a + s.layout.size, 0) + FFB_RING_LEN * 4;
  check('slots + FFB ring tile the whole buffer', covered === SAB_TOTAL_BYTES && sv.fluxOffset(3) === SAB_FFB_RING_OFFSET && SAB_FFB_RING_OFFSET + FFB_RING_LEN * 4 === SAB_FIELD_OFFSET && sv.fieldOffset(3) === SAB_FIELD_CMD_OFFSET, `${covered}`);
});

run('typed views: V4 HUD channels, 12-strip tyre temps, radar, u64 state hash, sectors', () => {
  bytes.fill(0);
  const hud = new HudFrameView(sab, sv.hudOffset(1));
  const F = HudFrame.f;
  for (let c = 0; c < 4; c++) for (let s = 0; s < 3; s++) hud.set(F.tyre_surface_temp_c, 80 + c * 3 + s, c * 3 + s);
  for (let c = 0; c < 4; c++) for (let s = 0; s < 3; s++) hud.set(F.tyre_bulk_temp_c, 95.5 + c * 3 + s, c * 3 + s);
  check('tyreSurfaceTempC(3, 2)', hud.tyreSurfaceTempC(3, 2) === 91 && hud.tyreSurfaceTempC(0, 0) === 80);
  check('tyreBulkTempC(2, 1)', hud.tyreBulkTempC(2, 1) === 102.5);
  for (const [field, v] of [[F.wake_df_deficit, 0.25], [F.hydroplane_lift_frac, 0.5], [F.chassis_twist_rad, -0.125], [F.drs_or_aero_queue, 0b10101]] as const) {
    hud.set(field, v, 0);
    check(`V4 channel ${field.name}`, hud.get(field, 0) === v);
  }
  const radar = new StructView(RadarEntry, sab, hud.radarOffset(0));
  for (let i = 0; i < 20; i++) {
    radar.at(hud.radarOffset(i));
    radar.set(RadarEntry.f.rel_x_m, i - 10);
    radar.set(RadarEntry.f.flags_and_pos, (1 << 8) | (i + 1));
  }
  let radarOk = true;
  for (let i = 0; i < 20; i++) {
    radar.at(hud.radarOffset(i));
    radarOk &&= radar.get(RadarEntry.f.rel_x_m) === i - 10 && radar.get(RadarEntry.f.flags_and_pos) === ((1 << 8) | (i + 1));
  }
  check('20 radar entries', radarOk && hud.radarOffset(19) + RadarEntry.size === hud.base + F.sim_step_us.offset);
  const hash = 0xfedcba9876543210n;
  hud.setU64(F.state_hash_lo, hash);
  check('state_hash_lo u64 (bigint, > 2^53)', hud.getU64(F.state_hash_lo) === hash);
  hud.set(F.state_hash_lo, 2 ** 40 + 7);
  check('state_hash_lo u64 (number path, < 2^53)', hud.get(F.state_hash_lo) === 2 ** 40 + 7 && hud.getU64(F.state_hash_lo) === BigInt(2 ** 40 + 7));
  const flux = new TrackSectorFluxView(sab, sv.fluxOffset(2));
  for (let i = 0; i < 64; i++) flux.setSector(i, TrackSectorEntry.f.water_depth_mm, i * 0.25);
  let fluxOk = true;
  for (let i = 0; i < 64; i++) fluxOk &&= flux.sector(i, TrackSectorEntry.f.water_depth_mm) === i * 0.25;
  check('64 flux sectors', fluxOk);
  const pose = new CarPoseFrameView(sab, sv.poseOffset(2, 19));
  pose.set(CarPoseFrame.f.quat, 0.5, 3);
  pose.set(CarPoseFrame.f.gear, -1);
  check('pose quat w (index 3) and i8 reverse gear', pose.get(CarPoseFrame.f.quat, 3) === 0.5 && pose.get(CarPoseFrame.f.gear) === -1);
  const cmd = new InputCommandView(sab, sv.cmdOffset(1));
  cmd.set(InputCommand.f.steer, -0.75);
  check('input steer', cmd.get(InputCommand.f.steer) === -0.75);
  let threw = false;
  try {
    pose.at(SAB_TOTAL_BYTES - 100);
  } catch {
    threw = true;
  }
  check('a view never reaches past the buffer', threw);
});

// ---- 3. protocols
run('header: magic, version, compatibility', () => {
  const v = SimSharedBufferView.create(true);
  check('shared', v.buffer instanceof SharedArrayBuffer);
  check('magic + version', v.load('abi_magic') === ABI_MAGIC && v.load('abi_version') === ABI_VERSION && v.compatible());
  check('magic bytes read "LCV4" big-endian', new DataView(v.buffer).getUint32(0, true) === 0x4c435634);
  const plain = SimSharedBufferView.create(false);
  check('plain ArrayBuffer fallback', !(plain.buffer instanceof SharedArrayBuffer) && plain.compatible());
});

run('triple buffers: publish / acquire / validity', () => {
  for (const sharedBuf of [true, false]) {
    const v = SimSharedBufferView.create(sharedBuf);
    const taken: AcquiredSlot = { slot: -1, seq: -1 };
    check('nothing published yet', !v.acquire('hud', taken));
    const hud = new HudFrameView(v.buffer);
    const seen: number[] = [];
    for (let k = 1; k <= 7; k++) {
      const back = v.backSlot('hud');
      check('back slot is never the front', back !== v.load('hud_front_idx') || k === 1);
      hud.at(v.hudOffset(back)).set(HudFrame.f.tick_seq, k);
      v.publish('hud', back);
      v.acquire('hud', taken);
      seen.push(taken.slot);
      check(`publish ${k}: reader sees the newest frame`, taken.seq === k && hud.at(v.hudOffset(taken.slot)).get(HudFrame.f.tick_seq) === k);
    }
    check('slots rotate 1,2,0,…', seen.join(',') === '1,2,0,1,2,0,1');
    v.acquire('pose', taken);
    const held = { ...taken };
    v.acquire('hud', taken);
    const h = { ...taken };
    check('still valid right after the take', v.stillValid('hud', h));
    v.publish('hud', v.backSlot('hud'));
    check('still valid one publish later (its slot not yet reused)', v.stillValid('hud', h) && v.hudOffset(h.slot) !== v.hudOffset(v.backSlot('hud')));
    v.publish('hud', v.backSlot('hud'));
    check('invalid two publishes later (its slot is being rewritten)', !v.stillValid('hud', h));
    check('sections keep separate words', held.seq === 0 && v.load('pose_seq') === 0 && v.load('flux_seq') === 0);
    check('every publish moves the wake word', v.load('wake_word') === 9);
    if (sharedBuf) {
      const seen = v.load('wake_word');
      check('wait on a moved word returns at once', v.waitWake(seen - 1, 0) === 'not-equal' && v.waitWake(seen, 1) === 'timed-out');
    }
  }
});

run('input commands: double buffer', () => {
  const v = SimSharedBufferView.create(true);
  const cmd = new InputCommandView(v.buffer);
  check('none pending', v.pendingCommands() === 0);
  for (let k = 1; k <= 3; k++) {
    cmd.at(v.cmdOffset(v.nextCommandSlot())).set(InputCommand.f.throttle, k / 4);
    cmd.set(InputCommand.f.seq, k);
    v.commitCommand();
  }
  check('three pending', v.pendingCommands() === 3);
  const slot = v.takeLatestCommand();
  cmd.at(v.cmdOffset(slot));
  check('the newest is taken', cmd.get(InputCommand.f.seq) === 3 && cmd.get(InputCommand.f.throttle) === 0.75);
  check('all read', v.pendingCommands() === 0);
});

run('FFB ring: SPSC push/drain, full, empty, wraparound, u32 index wrap', () => {
  for (const start of [0, 0xffffff00]) {
    const v = SimSharedBufferView.create(true);
    v.store('ffb_write_idx', start);
    v.store('ffb_read_idx', start);
    const out = new Float32Array(FFB_RING_LEN + 8);
    check('empty drains nothing', v.ffbCount() === 0 && v.ffbDrain(out) === 0);
    let pushed = 0;
    for (let i = 0; i < FFB_RING_LEN; i++) pushed += v.ffbPush(i / 512) ? 1 : 0;
    check('fills to exactly 256', pushed === FFB_RING_LEN && v.ffbCount() === FFB_RING_LEN);
    check('full: the 257th is refused', !v.ffbPush(9) && v.ffbCount() === FFB_RING_LEN);
    const part = new Float32Array(100);
    check('partial drain of 100', v.ffbDrain(part) === 100 && part[0] === 0 && part[99] === Math.fround(99 / 512));
    for (let i = 0; i < 100; i++) v.ffbPush(-(i + 1) / 512);
    check('refilled across the end of the array', v.ffbCount() === FFB_RING_LEN && !v.ffbPush(1));
    const n = v.ffbDrain(out);
    let order = n === FFB_RING_LEN;
    for (let i = 0; i < 156; i++) order &&= out[i] === Math.fround((100 + i) / 512);
    for (let i = 0; i < 100; i++) order &&= out[156 + i] === Math.fround(-(i + 1) / 512);
    check(`oldest first through the wrap (start ${start.toString(16)})`, order);
    check('empty again', v.ffbCount() === 0 && v.ffbDrain(out) === 0);
    check('indices moved by 356 mod 2^32', v.load('ffb_write_idx') === ((start + 356) >>> 0) && v.load('ffb_read_idx') === ((start + 356) >>> 0));
  }
  const v = SimSharedBufferView.create(true);
  const ring = new Float32Array(v.buffer, SAB_FFB_RING_OFFSET, FFB_RING_LEN);
  v.ffbPush(0.5);
  check('the field frames follow the ring, the field command ends the buffer', ring[0] === 0.5 && SAB_FFB_RING_OFFSET + FFB_RING_LEN * 4 === SAB_FIELD_OFFSET && SAB_FIELD_CMD_OFFSET + FieldCommand.size === SAB_TOTAL_BYTES);
});

run('sidecar frames: encode / decode / reject', () => {
  const v = SimSharedBufferView.create(true);
  const hud = new HudFrameView(v.buffer, v.hudOffset(2));
  hud.set(HudFrame.f.speed_kmh, 287.5);
  hud.setU64(HudFrame.f.state_hash_lo, 0x0123456789abcdefn);
  const msg = new ArrayBuffer(WS_FRAME_HEADER_BYTES + HudFrame.size);
  const len = encodeWsFrame(msg, 0, WS_FRAME_KIND.HUD, 42, v.buffer, v.hudOffset(2), HudFrame.size);
  const head: WsFrameHeader = { kind: 0, seq: 0, payloadLen: 0, payloadOffset: 0 };
  decodeWsFrame(msg, head);
  check('header round-trips', len === msg.byteLength && head.kind === WS_FRAME_KIND.HUD && head.seq === 42 && head.payloadLen === HudFrame.size);
  const back = new HudFrameView(msg, head.payloadOffset);
  check('payload is the struct image', back.get(HudFrame.f.speed_kmh) === 287.5 && back.getU64(HudFrame.f.state_hash_lo) === 0x0123456789abcdefn);
  const poses = new ArrayBuffer(WS_FRAME_HEADER_BYTES + 3 * CarPoseFrame.size);
  encodeWsFrame(poses, 0, WS_FRAME_KIND.POSES, 1, v.buffer, v.poseOffset(0, 0), 3 * CarPoseFrame.size);
  check('a pose frame of 3 cars', decodeWsFrame(new Uint8Array(poses), head).payloadLen === 3 * CarPoseFrame.size);
  const bad = msg.slice(0);
  new DataView(bad).setUint32(0, 0, true);
  const throws = (fn: () => unknown) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check('wrong magic refused', throws(() => decodeWsFrame(bad, head)));
  check('truncated frame refused', throws(() => decodeWsFrame(msg.slice(0, 100), head)));
  check('payload not a whole struct refused', throws(() => encodeWsFrame(msg, 0, WS_FRAME_KIND.HUD, 1, v.buffer, 0, 100)));
});

// ---- 4. worker safety
run('abi.ts has no imports and no DOM / three.js', () => {
  const src = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'abi.ts'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  check('no import statements', !/^\s*import\b/m.test(code) && !/\bimport\(/.test(code) && !/\brequire\(/.test(code));
  check('no three.js', !/three/i.test(code));
  check('no DOM globals', !/\b(window|document|navigator|HTMLElement|requestAnimationFrame|localStorage)\b/.test(code));
});

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} ABI checks passed.`);
process.exit(failures ? 1 : 0);
