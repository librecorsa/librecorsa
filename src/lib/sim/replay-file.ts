/**
 * A saved replay as one file: versioned, compact and read as untrusted input (anyone can send one). No DOM and no
 * Three.js, so its worker and the verify suite (verify-replay-file.ts) run it as it is.
 *
 *   "LCRP" | u16 version | u16 0 | u32 header length | header (UTF-8 JSON) | u32 payload length unpacked
 *   | u32 payload length packed | payload (gzip)
 *
 * The header says what the recording is, so a list of files needs no unpacking. The payload holds each car's fields one
 * after another (they compress far better than frame by frame), quantised to steps nobody can see (`FIELDS`) and
 * stored as the difference from what the last two samples predict.
 */
import type { PlayerDamageStatus } from "@/types/f1";
import { isVehicleModelId, type VehicleModelId } from "@/types/f1";
import { sanitizeConditions, type SessionConditions } from "@/lib/sim/weather";
import type { ReplayDamageEntry, ReplayEvent } from "./replay-buffer";
import { REPLAY_CAR_STRIDE as STRIDE, REPLAY_CHUNK_SHIFT, REPLAY_CHUNK_SIZE, REPLAY_FIELD, type ReplayPart } from "./replay-fields";

export const REPLAY_FILE_VERSION = 1;
export const REPLAY_FILE_EXT = "lcreplay";
const MAGIC = [0x4c, 0x43, 0x52, 0x50] as const;
const PREFIX_BYTES = 12;

/** Caps on what a file may claim: a full grid for an hour is well inside all of them */
export const REPLAY_FILE_LIMITS = {
  fileBytes: 64 * 1024 * 1024,
  rawBytes: 128 * 1024 * 1024,
  headerBytes: 64 * 1024,
  frames: 72_500,
  cars: 32,
  /** frames × cars: what a desktop holds; a phone is given less (`decodeReplayFile`) */
  carFrames: 2_400_000,
  carFramesPhone: 1_000_000,
  events: 4000,
  damage: 20_000,
  /** How long a recording may span (s) */
  spanS: 2 * 3600,
} as const;

export type ReplaySessionKind = "online" | "ai" | "hotLap" | "hillClimb" | "practice" | "testDay" | "freeRoam";
const KINDS: readonly ReplaySessionKind[] = ["online", "ai", "hotLap", "hillClimb", "practice", "testDay", "freeRoam"];

export interface ReplayLiveryColours {
  primary: string;
  secondary: string;
  accent: string;
}

/** A car id the file keeps as it is: the player's, or an AI driver's (its livery goes by it). Any other is renamed */
export const keptReplayCarId = (id: string): boolean => /^(player|ai_\w{1,8})$/.test(id);

/** One column of the recording: the player ("player"), an AI driver ("ai_…") or another car ("c1"…), as drawn */
export interface SavedReplayCar {
  id: string;
  code: string;
  color: string;
  name?: string;
  vehicle?: VehicleModelId;
  carId?: string;
  liveryId?: string;
  customLivery?: ReplayLiveryColours;
  ai?: boolean;
}

/** The driver who saved it, and the car they were in */
export interface SavedReplayDriver {
  code: string;
  color: string;
  name: string;
  carId: string;
  vehicle?: VehicleModelId;
  liveryId?: string;
  customLivery?: ReplayLiveryColours;
  skinId?: string;
}

export interface ReplayHeader {
  /** The build that saved it ("" from a local build) */
  app: string;
  savedAtMs: number;
  track: {
    id: string;
    name: string;
    layout: string;
    /** `trackGeometryKey`: a circuit changed since is said, not drawn over silently */
    geometry: string;
    mod?: { id: string; name: string; version: string };
  };
  kind: ReplaySessionKind;
  durationS: number;
  hz: number;
  /** The end of a longer run: the window had scrolled */
  windowed: boolean;
  totalLaps: number | null;
  conditions: SessionConditions;
  driver: SavedReplayDriver;
  cars: SavedReplayCar[];
}

export type ReplayFileErrorCode =
  /** Not a LibreCorsa replay at all */
  | "notReplay"
  /** Written by a newer version of the format than this build reads */
  | "newer"
  /** A replay that doesn't hold together: cut short, changed or made up */
  | "damaged"
  /** Past a cap (`REPLAY_FILE_LIMITS`), or more than this device holds */
  | "tooBig"
  /** Too short to watch */
  | "empty";

export class ReplayFileError extends Error {
  constructor(
    readonly code: ReplayFileErrorCode,
    detail = ""
  ) {
    super(`replay file: ${code}${detail ? ` (${detail})` : ""}`);
    this.name = "ReplayFileError";
  }
}

const bad = (detail: string): never => {
  throw new ReplayFileError("damaged", detail);
};

// ---- Quantisation ----

interface FieldSpec {
  /** Steps per unit */
  scale: number;
  min: number;
  max: number;
  /** "motion": predicted from the last two samples' rate; "delta": from the last sample; "bits": XOR with it */
  predict: "motion" | "delta" | "bits";
}

const motion = (scale: number, limit: number): FieldSpec => ({ scale, min: -limit, max: limit, predict: "motion" });
const delta = (scale: number, min: number, max: number): FieldSpec => ({ scale, min, max, predict: "delta" });

/** By field index (`REPLAY_FIELD`). Steps: 1 mm, 0.0018°, 0.1 km/h, 1/4096 rad, 0.5 % of a pedal, 4 rpm, 1 cm */
const FIELDS: readonly FieldSpec[] = (() => {
  const out: FieldSpec[] = [];
  out[REPLAY_FIELD.x] = motion(1000, 1e5);
  out[REPLAY_FIELD.y] = motion(1000, 1e5);
  out[REPLAY_FIELD.z] = motion(1000, 1e5);
  for (const f of [REPLAY_FIELD.qx, REPLAY_FIELD.qy, REPLAY_FIELD.qz, REPLAY_FIELD.qw]) out[f] = motion(32767, 1.01);
  out[REPLAY_FIELD.speedKmh] = delta(10, -2000, 2000);
  out[REPLAY_FIELD.steer] = delta(4096, -16, 16);
  out[REPLAY_FIELD.throttle] = delta(200, -0.05, 1.05);
  out[REPLAY_FIELD.brake] = delta(200, -0.05, 1.05);
  out[REPLAY_FIELD.gear] = delta(1, -2, 30);
  out[REPLAY_FIELD.rpm] = delta(0.25, 0, 60000);
  out[REPLAY_FIELD.s] = motion(100, 2e7);
  out[REPLAY_FIELD.lap] = delta(1, -1, 100_000);
  out[REPLAY_FIELD.distM] = motion(100, 2e7);
  out[REPLAY_FIELD.flags] = { scale: 1, min: 0, max: 0xffffff, predict: "bits" };
  return out;
})();

/** Largest error a stored value can have, by field (half a step) */
export const replayFieldError = (field: number): number => (FIELDS[field].predict === "bits" ? 0 : 0.5 / FIELDS[field].scale);
/** Times are stored in steps of this (s) */
export const REPLAY_TIME_STEP_S = 1e-5;
const TIME_SCALE = 1 / REPLAY_TIME_STEP_S;

/** What the two samples before (`n` of them there) say the next one is, in steps */
function predict(spec: FieldSpec, n: number, v1: number, v2: number, t: number, t1: number, t2: number): number {
  if (n === 0) return 0;
  // A car gone for a while comes back where it may: no rate to carry across
  if (spec.predict !== "motion" || n === 1 || t - t1 > 4 * (t1 - t2)) return v1;
  return v1 + Math.round(((v1 - v2) * (t - t1)) / (t1 - t2));
}

// ---- Bytes ----

class Writer {
  private buf = new Uint8Array(1 << 16);
  length = 0;

  private need(n: number): void {
    if (this.length + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
    next.set(this.buf.subarray(0, this.length));
    this.buf = next;
  }

  u8(v: number): void {
    this.need(1);
    this.buf[this.length++] = v;
  }

  f32(v: number): void {
    this.need(4);
    new DataView(this.buf.buffer).setFloat32(this.length, v, true);
    this.length += 4;
  }

  f64(v: number): void {
    this.need(8);
    new DataView(this.buf.buffer).setFloat64(this.length, v, true);
    this.length += 8;
  }

  /** A whole number of 0 or more, seven bits a byte */
  uint(v: number): void {
    this.need(9);
    while (v >= 128) {
      this.buf[this.length++] = (v % 128) | 128;
      v = Math.floor(v / 128);
    }
    this.buf[this.length++] = v;
  }

  /** A signed whole number, its sign in the lowest bit */
  int(v: number): void {
    this.uint(v >= 0 ? v * 2 : -v * 2 - 1);
  }

  bytes(): Uint8Array {
    return this.buf.subarray(0, this.length);
  }
}

class Reader {
  at = 0;
  private readonly view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  u8(): number {
    if (this.at >= this.buf.length) bad("cut short");
    return this.buf[this.at++];
  }

  f32(): number {
    if (this.at + 4 > this.buf.length) bad("cut short");
    const v = this.view.getFloat32(this.at, true);
    this.at += 4;
    return v;
  }

  f64(): number {
    if (this.at + 8 > this.buf.length) bad("cut short");
    const v = this.view.getFloat64(this.at, true);
    this.at += 8;
    return v;
  }

  uint(): number {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.u8();
      v += (b & 127) * mul;
      if (b < 128) return v;
      mul *= 128;
    }
    return bad("number too long");
  }

  int(): number {
    const v = this.uint();
    return v % 2 === 0 ? v / 2 : -(v + 1) / 2;
  }

  count(max: number, what: string): number {
    const n = this.uint();
    if (n > max) bad(`too many ${what}`);
    return n;
  }

  get done(): boolean {
    return this.at === this.buf.length;
  }
}

async function pipe(bytes: Uint8Array, through: GenericTransformStream, cap: number): Promise<Uint8Array> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(through as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    // Stopped as soon as it passes: a small file can unpack to any size
    if (total > cap) {
      void reader.cancel().catch(() => {});
      throw new ReplayFileError("tooBig", "unpacks past the cap");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

// ---- The header ----

/** Text from a file: no control, bidi or zero-width characters, no angle brackets, and no longer than asked */
function cleanText(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  const flat = v
    .replace(/[\u0000-\u001f\u007f-\u009f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff<>]/g, " ")
    // More marks on one letter than any script writes run over the lines round it
    .replace(/(\p{M}{4})\p{M}+/gu, "$1");
  return Array.from(flat.replace(/\s+/g, " ").trim()).slice(0, max).join("");
}

const ID = /^[\w.:/-]{1,80}$/;
const cleanId = (v: unknown): string | undefined => (typeof v === "string" && ID.test(v) ? v : undefined);
const cleanColour = (v: unknown, fallback: string): string => (typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v) ? v : fallback);
const num = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
const obj = (v: unknown, what: string): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : bad(what);

function cleanLivery(v: unknown): ReplayLiveryColours | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const c = v as Record<string, unknown>;
  const [primary, secondary, accent] = [c.primary, c.secondary, c.accent].map((x) => cleanColour(x, ""));
  return primary && secondary && accent ? { primary, secondary, accent } : undefined;
}

const optional = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  value === undefined ? {} : ({ [key]: value } as Record<K, V>);

function cleanCar(v: unknown): SavedReplayCar {
  const c = obj(v, "car");
  const id = typeof c.id === "string" && (keptReplayCarId(c.id) || /^c\d{1,3}$/.test(c.id)) ? c.id : bad("car id");
  const name = cleanText(c.name, 32);
  return {
    id,
    code: cleanText(c.code, 4),
    color: cleanColour(c.color, "#E10600"),
    ...(name ? { name } : {}),
    ...(isVehicleModelId(c.vehicle) ? { vehicle: c.vehicle } : {}),
    ...optional("carId", cleanId(c.carId)),
    ...optional("liveryId", cleanId(c.liveryId)),
    ...optional("customLivery", cleanLivery(c.customLivery)),
    ...(c.ai === true ? { ai: true } : {}),
  };
}

/** A header read from a file: every field checked, the ones that can be done without dropped or given a default */
export function cleanReplayHeader(raw: unknown): ReplayHeader {
  const h = obj(raw, "header");
  const t = obj(h.track, "track");
  const d = obj(h.driver, "driver");
  const trackId = cleanId(t.id) ?? bad("track id");
  const carId = cleanId(d.carId) ?? bad("car id");
  if (!Array.isArray(h.cars) || h.cars.length < 1 || h.cars.length > REPLAY_FILE_LIMITS.cars) bad("cars");
  const cars = (h.cars as unknown[]).map(cleanCar);
  if (new Set(cars.map((c) => c.id)).size !== cars.length || !cars.some((c) => c.id === "player")) bad("cars");
  const mod = t.mod && typeof t.mod === "object" ? (t.mod as Record<string, unknown>) : null;
  const laps = num(h.totalLaps, 1, 5000);
  return {
    app: cleanText(h.app, 16),
    savedAtMs: num(h.savedAtMs, 0, 4e12) ?? 0,
    track: {
      id: trackId,
      name: cleanText(t.name, 80) || trackId,
      layout: cleanText(t.layout, 80),
      geometry: typeof t.geometry === "string" && /^[0-9a-f]{8}$/.test(t.geometry) ? t.geometry : "",
      ...(mod && cleanId(mod.id) ? { mod: { id: mod.id as string, name: cleanText(mod.name, 80), version: cleanText(mod.version, 32) } } : {}),
    },
    kind: KINDS.includes(h.kind as ReplaySessionKind) ? (h.kind as ReplaySessionKind) : "practice",
    durationS: num(h.durationS, 0, REPLAY_FILE_LIMITS.spanS) ?? bad("duration"),
    hz: num(h.hz, 1, 120) ?? bad("rate"),
    windowed: h.windowed === true,
    totalLaps: laps === null ? null : Math.round(laps),
    conditions: sanitizeConditions(h.conditions),
    driver: {
      code: cleanText(d.code, 4) || "YOU",
      color: cleanColour(d.color, "#CCFF00"),
      name: cleanText(d.name, 32),
      carId,
      ...(isVehicleModelId(d.vehicle) ? { vehicle: d.vehicle } : {}),
      ...optional("liveryId", cleanId(d.liveryId)),
      ...optional("customLivery", cleanLivery(d.customLivery)),
      ...optional("skinId", cleanId(d.skinId)),
    },
    cars,
  };
}

// ---- Writing ----

export interface ReplayEncodeInput {
  /** `cars[i]` describes the recording's column `keep[i]` */
  header: ReplayHeader;
  /** The recording's column ids (`ReplayBuffer.snapshot`), which its events name */
  ids: readonly string[];
  keep: readonly number[];
  parts: readonly ReplayPart[];
  damage: readonly ReplayDamageEntry[];
  events: readonly ReplayEvent[];
}

/** A value in steps, held to the field's range; null when there is none to store */
function quantise(spec: FieldSpec, v: number): number | null {
  if (!Number.isFinite(v)) return null;
  if (spec.predict === "bits") return Math.min(spec.max, Math.max(spec.min, Math.trunc(v)));
  return Math.round(Math.min(spec.max, Math.max(spec.min, v)) * spec.scale);
}

const EVENT_KINDS: readonly ReplayEvent["kind"][] = ["contact", "wall", "best", "lap"];

function writePayload(input: ReplayEncodeInput, durationOut: { s: number }): Uint8Array {
  const { parts, keep, ids } = input;
  const w = new Writer();
  let frames = 0;
  for (const p of parts) frames += p.times.length;
  if (frames < 2) throw new ReplayFileError("empty");
  w.uint(frames);
  const t0 = parts[0].times[0];
  w.f64(t0);
  const times = new Array<number>(frames);
  let i = 0;
  let last = 0;
  let step = 0;
  for (const p of parts) {
    for (const time of p.times) {
      const t = Math.round((time - t0) * TIME_SCALE);
      // Steps of the rate, not of the clock: a frame's length barely changes from one to the next
      w.int(i === 0 ? 0 : t - last - step);
      if (i > 0) step = t - last;
      last = t;
      times[i++] = t;
    }
  }
  durationOut.s = last * REPLAY_TIME_STEP_S;
  for (const col of keep) {
    for (let field = 0; field < STRIDE; field++) {
      const spec = FIELDS[field];
      const values = new Array<number | null>(frames);
      let f = 0;
      for (const p of parts) {
        for (let k = 0; k < p.times.length; k++, f++) values[f] = col < p.cols ? quantise(spec, p.data[(k * p.cols + col) * STRIDE + field]) : null;
      }
      // Which frames have a value: run lengths, absent first
      const runs: number[] = [];
      let present = false;
      let run = 0;
      for (const v of values) {
        if ((v !== null) !== present) {
          runs.push(run);
          present = !present;
          run = 0;
        }
        run++;
      }
      runs.push(run);
      w.uint(runs.length);
      for (const r of runs) w.uint(r);
      let n = 0;
      let v1 = 0;
      let v2 = 0;
      let t1 = 0;
      let t2 = 0;
      for (let k = 0; k < frames; k++) {
        const v = values[k];
        if (v === null) continue;
        if (spec.predict === "bits") w.uint((v ^ v1) >>> 0);
        else w.int(v - predict(spec, n, v1, v2, times[k], t1, t2));
        v2 = v1;
        v1 = v;
        t2 = t1;
        t1 = times[k];
        n++;
      }
    }
  }
  const column = (id: string | undefined): number => {
    if (id === undefined) return -1;
    return keep.indexOf(ids.indexOf(id));
  };
  // An event of a car the recording doesn't hold names nobody a viewer could be shown
  const events = input.events.filter((e) => column(e.a) >= 0).slice(-REPLAY_FILE_LIMITS.events);
  w.uint(events.length);
  for (const e of events) {
    w.int(Math.round((e.tS - t0) * 1000));
    w.u8(EVENT_KINDS.indexOf(e.kind));
    w.u8(column(e.a));
    w.u8(column(e.b) + 1);
    w.f32(Number.isFinite(e.value) ? e.value : 0);
  }
  const damage = input.damage.slice(-REPLAY_FILE_LIMITS.damage);
  w.uint(damage.length);
  for (const { tS, damage: d } of damage) {
    w.int(Math.round((tS - t0) * 1000));
    w.u8(d ? 1 : 0);
    if (!d) continue;
    for (const v of [d.front, d.rear, d.left, d.right, d.overall, ...d.suspension]) w.f32(v);
    w.u8(d.punctured.reduce((bits, p, k) => bits | (p ? 1 << k : 0), 0) | (d.terminal ? 16 : 0));
    w.u8(d.steerPull === "left" ? 1 : d.steerPull === "right" ? 2 : 0);
  }
  return w.bytes();
}

export async function encodeReplayFile(input: ReplayEncodeInput): Promise<{ bytes: Uint8Array; header: ReplayHeader }> {
  const duration = { s: 0 };
  const raw = writePayload(input, duration);
  if (raw.length > REPLAY_FILE_LIMITS.rawBytes) throw new ReplayFileError("tooBig");
  // The header as a reader will see it: what `cleanReplayHeader` would change never gets written
  const header = cleanReplayHeader({ ...input.header, durationS: duration.s });
  if (header.cars.length !== input.keep.length) bad("cars");
  const head = new TextEncoder().encode(JSON.stringify(header));
  if (head.length > REPLAY_FILE_LIMITS.headerBytes) throw new ReplayFileError("tooBig", "header");
  const packed = await pipe(raw, new CompressionStream("gzip"), REPLAY_FILE_LIMITS.fileBytes);
  const out = new Uint8Array(PREFIX_BYTES + head.length + 8 + packed.length);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  view.setUint16(4, REPLAY_FILE_VERSION, true);
  view.setUint16(6, 0, true);
  view.setUint32(8, head.length, true);
  out.set(head, PREFIX_BYTES);
  view.setUint32(PREFIX_BYTES + head.length, raw.length, true);
  view.setUint32(PREFIX_BYTES + head.length + 4, packed.length, true);
  out.set(packed, PREFIX_BYTES + head.length + 8);
  return { bytes: out, header };
}

// ---- Reading ----

/** The file's header and where its payload starts, without unpacking anything */
function readPrefix(bytes: Uint8Array): { header: ReplayHeader; at: number } {
  if (bytes.length < PREFIX_BYTES || MAGIC.some((m, i) => bytes[i] !== m)) throw new ReplayFileError("notReplay");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint16(4, true);
  if (version > REPLAY_FILE_VERSION) throw new ReplayFileError("newer", `version ${version}`);
  if (version < 1) bad("version");
  if (bytes.length > REPLAY_FILE_LIMITS.fileBytes) throw new ReplayFileError("tooBig");
  const length = view.getUint32(8, true);
  if (length > REPLAY_FILE_LIMITS.headerBytes || PREFIX_BYTES + length > bytes.length) bad("header length");
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(PREFIX_BYTES, PREFIX_BYTES + length)));
  } catch {
    bad("header");
  }
  return { header: cleanReplayHeader(parsed), at: PREFIX_BYTES + length };
}

export const readReplayHeader = (bytes: Uint8Array): ReplayHeader => readPrefix(bytes).header;

export interface DecodedReplay {
  header: ReplayHeader;
  /** Frames recorded; the parts are REPLAY_CHUNK_SIZE long, the last one padded */
  frames: number;
  parts: ReplayPart[];
  damage: ReplayDamageEntry[];
  events: ReplayEvent[];
}

/** What a car in a frame can't be drawn without, and what is 0 when it isn't known (s, lap and distM may be missing) */
const PLACE_FIELDS = [REPLAY_FIELD.y, REPLAY_FIELD.z, REPLAY_FIELD.qx, REPLAY_FIELD.qy, REPLAY_FIELD.qz, REPLAY_FIELD.qw];
const DRIVE_FIELDS = [REPLAY_FIELD.speedKmh, REPLAY_FIELD.steer, REPLAY_FIELD.throttle, REPLAY_FIELD.brake, REPLAY_FIELD.gear, REPLAY_FIELD.rpm, REPLAY_FIELD.flags];

/** How far a recording may say a car went: this fast (m/s) all the way, and a few of the longest laps for a count put right */
const DIST_MAX_MS = 200;
const DIST_SLACK_M = 100_000;

function readPayload(raw: Uint8Array, header: ReplayHeader, maxCarFrames: number): Omit<DecodedReplay, "header"> {
  const r = new Reader(raw);
  const cols = header.cars.length;
  const frames = r.count(REPLAY_FILE_LIMITS.frames, "frames");
  if (frames < 2) throw new ReplayFileError("empty");
  if (frames * cols > maxCarFrames) throw new ReplayFileError("tooBig", "too much for this device");
  // A frame costs at least a byte of time, a car at least two bytes a field: a file can't claim more than it carries
  if (raw.length < frames + cols * STRIDE * 2) bad("cut short");
  const t0 = r.f64();
  if (!Number.isFinite(t0) || t0 < 0 || t0 > 1e7) bad("clock");
  const times = new Array<number>(frames);
  let last = 0;
  let step = 0;
  for (let i = 0; i < frames; i++) {
    const d = r.int();
    if (i === 0) {
      if (d !== 0) bad("clock");
    } else {
      step += d;
      // Time only goes forwards
      if (step <= 0) bad("clock");
      last += step;
      if (last > REPLAY_FILE_LIMITS.spanS * TIME_SCALE) bad("too long");
    }
    times[i] = last;
  }
  const parts: ReplayPart[] = [];
  for (let k = 0; k * REPLAY_CHUNK_SIZE < frames; k++) {
    const data = new Float32Array(REPLAY_CHUNK_SIZE * cols * STRIDE);
    data.fill(Number.NaN);
    const part = { times: new Float64Array(REPLAY_CHUNK_SIZE), data, cols };
    for (let i = 0; i < REPLAY_CHUNK_SIZE && k * REPLAY_CHUNK_SIZE + i < frames; i++) part.times[i] = t0 + times[k * REPLAY_CHUNK_SIZE + i] * REPLAY_TIME_STEP_S;
    parts.push(part);
  }
  for (let col = 0; col < cols; col++) {
    for (let field = 0; field < STRIDE; field++) {
      const spec = FIELDS[field];
      const lo = spec.predict === "bits" ? spec.min : Math.floor(spec.min * spec.scale) - 1;
      const hi = spec.predict === "bits" ? spec.max : Math.ceil(spec.max * spec.scale) + 1;
      const runs = r.count(frames + 1, "runs");
      const lengths = new Array<number>(runs);
      let total = 0;
      for (let i = 0; i < runs; i++) total += lengths[i] = r.count(frames, "frames in a run");
      if (total !== frames) bad("runs");
      let at = 0;
      let n = 0;
      let v1 = 0;
      let v2 = 0;
      let t1 = 0;
      let t2 = 0;
      for (let i = 0; i < runs; i++) {
        const end = at + lengths[i];
        if (i % 2 === 0) {
          at = end;
          continue;
        }
        for (; at < end; at++) {
          const v = spec.predict === "bits" ? (r.uint() ^ v1) >>> 0 : predict(spec, n, v1, v2, times[at], t1, t2) + r.int();
          if (v < lo || v > hi) bad("value out of range");
          v2 = v1;
          v1 = v;
          t2 = t1;
          t1 = times[at];
          n++;
          parts[at >>> REPLAY_CHUNK_SHIFT].data[((at % REPLAY_CHUNK_SIZE) * cols + col) * STRIDE + field] = spec.predict === "bits" ? v : v / spec.scale;
        }
      }
    }
    // A car is there where its x is: it has a place then, and the rest is at rest where the file says nothing
    let least = Infinity;
    let most = -Infinity;
    for (let i = 0; i < frames; i++) {
      const { data } = parts[i >>> REPLAY_CHUNK_SHIFT];
      const o = ((i % REPLAY_CHUNK_SIZE) * cols + col) * STRIDE;
      if (Number.isNaN(data[o])) continue;
      for (const f of PLACE_FIELDS) if (Number.isNaN(data[o + f])) bad("a car with no place");
      for (const f of DRIVE_FIELDS) if (Number.isNaN(data[o + f])) data[o + f] = 0;
      const dist = data[o + REPLAY_FIELD.distM];
      if (dist < least) least = dist;
      if (dist > most) most = dist;
    }
    // More laps than a car could have driven would keep the timing busy for seconds
    if (most - least > DIST_SLACK_M + DIST_MAX_MS * last * REPLAY_TIME_STEP_S) bad("further than a car can drive");
  }
  const events: ReplayEvent[] = [];
  const count = r.count(REPLAY_FILE_LIMITS.events, "events");
  for (let i = 0; i < count; i++) {
    const tS = t0 + r.int() / 1000;
    const kind = EVENT_KINDS[r.u8()] ?? bad("event kind");
    const a = header.cars[r.u8()]?.id ?? bad("event car");
    const b = r.u8();
    if (b > cols) bad("event car");
    const value = r.f32();
    if (!Number.isFinite(value) || Math.abs(value) > 1e9 || Math.abs(tS) > 2e7) bad("event");
    events.push({ tS, kind, a, ...(b > 0 ? { b: header.cars[b - 1].id } : {}), value });
  }
  const damage: ReplayDamageEntry[] = [];
  const changes = r.count(REPLAY_FILE_LIMITS.damage, "damage");
  for (let i = 0; i < changes; i++) {
    const tS = t0 + r.int() / 1000;
    if (Math.abs(tS) > 2e7) bad("damage");
    if (r.u8() === 0) {
      damage.push({ tS, damage: undefined });
      continue;
    }
    const v = Array.from({ length: 9 }, () => {
      const x = r.f32();
      return Number.isFinite(x) && x >= -1 && x <= 1000 ? x : bad("damage");
    });
    const bits = r.u8();
    const pull = r.u8();
    const d: PlayerDamageStatus = {
      front: v[0],
      rear: v[1],
      left: v[2],
      right: v[3],
      overall: v[4],
      suspension: [v[5], v[6], v[7], v[8]],
      punctured: [(bits & 1) > 0, (bits & 2) > 0, (bits & 4) > 0, (bits & 8) > 0],
      terminal: (bits & 16) > 0,
      steerPull: pull === 1 ? "left" : pull === 2 ? "right" : null,
    };
    damage.push({ tS, damage: d });
  }
  if (!r.done) bad("bytes left over");
  return { frames, parts, damage, events };
}

export async function decodeReplayFile(bytes: Uint8Array, opts: { maxCarFrames?: number } = {}): Promise<DecodedReplay> {
  const { header, at } = readPrefix(bytes);
  if (at + 8 > bytes.length) bad("cut short");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawLength = view.getUint32(at, true);
  const packedLength = view.getUint32(at + 4, true);
  const maxCarFrames = opts.maxCarFrames ?? REPLAY_FILE_LIMITS.carFrames;
  // A device that holds fewer frames unpacks as much less
  if (rawLength > REPLAY_FILE_LIMITS.rawBytes * Math.min(1, maxCarFrames / REPLAY_FILE_LIMITS.carFrames)) throw new ReplayFileError("tooBig", "unpacked size");
  if (at + 8 + packedLength !== bytes.length) bad("cut short");
  let raw: Uint8Array;
  try {
    raw = await pipe(bytes.subarray(at + 8), new DecompressionStream("gzip"), rawLength);
  } catch (err) {
    // Past its own stated size (the cap here) or not gzip at all
    if (err instanceof ReplayFileError && err.code === "tooBig") bad("longer than it says");
    throw err instanceof ReplayFileError ? err : new ReplayFileError("damaged", "unpacking");
  }
  if (raw.length !== rawLength) bad("shorter than it says");
  try {
    return { header, ...readPayload(raw, header, maxCarFrames) };
  } catch (err) {
    // Anything else a made-up payload could trip over is a damaged file too
    throw err instanceof ReplayFileError ? err : new ReplayFileError("damaged", String(err));
  }
}
