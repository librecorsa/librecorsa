/**
 * MoTeC `.ld` logs (and their `.ldx` lap beacons), read with nothing but DataView: the channels in SI units, and the
 * handling numbers a real car's log gives (sustained lateral g, threshold braking g and full-throttle g by speed, top
 * speed, rpm per m/s by gear, the limiter, the lap time, a speed trace on distance).
 *
 *   const log = parseMotecLd(readFileSync("lap.ld"));
 *   const laps = parseMotecLdxBeacons(readFileSync("lap.ldx", "utf8"));
 *   const m = extractTelemetryMetrics(log, lapRangeFromBeacons(laps, 2));
 *
 * The file: a 1762-byte header (marker 0x40 at 0, then the first channel's header, the data, the event block, and the
 * device, driver, vehicle and venue strings), a doubly linked list of 124-byte channel headers (prev, next, data
 * pointer, sample count, the data type, the rate in Hz, shift / mul / scale / decimal places, name, short name, unit),
 * and each channel's samples. A raw sample `r` is `(r / scale × 10^−dec + shift) × mul` in the channel's unit.
 *
 * Every offset is checked against the file, the channel list is walked at most 4096 steps and never twice through a
 * header, and a sample block must fit: a truncated or damaged file throws a `MotecLdError` that says what is wrong.
 *
 * Logs are local reference data (`v4-telemetry-bench.ts` finds them under REALISM_REF): never commit or bundle one.
 */

export class MotecLdError extends Error {
  constructor(message: string) {
    super(`MoTeC .ld: ${message}`);
    this.name = "MotecLdError";
  }
}

export const LD_MARKER = 0x40;
export const LD_HEADER_BYTES = 1762;
export const LD_CHANNEL_HEADER_BYTES = 124;
export const LD_MAX_CHANNELS = 4096;

/** Byte offsets of the file header's fields */
export const LD_HEADER = {
  marker: 0,
  channelMetaPtr: 8,
  channelDataPtr: 12,
  eventPtr: 36,
  deviceSerial: 70,
  deviceType: 74,
  deviceVersion: 82,
  numChannels: 86,
  date: 94,
  time: 126,
  driver: 158,
  vehicle: 222,
  venue: 350,
  shortComment: 1572,
} as const;

/** Byte offsets of a channel header's fields */
export const LD_CHANNEL = {
  prev: 0,
  next: 4,
  dataPtr: 8,
  dataLen: 12,
  counter: 16,
  typeClass: 18,
  typeSize: 20,
  freq: 22,
  shift: 24,
  mul: 26,
  scale: 28,
  dec: 30,
  name: 32,
  shortName: 64,
  unit: 72,
} as const;

/** The type class word: 0x07 floats; 0x00, 0x03 and 0x05 integers */
export const LD_TYPE_CLASS_FLOAT = 0x07;
const LD_INT_CLASSES = new Set([0x00, 0x03, 0x05]);

/** `text`: a channel of a MoTeC CSV export (decimal text, no stored type) */
export type MotecDataType = "int16" | "int32" | "float16" | "float32" | "text";

export interface MotecChannel {
  name: string;
  shortName: string;
  unit: string;
  /** Samples a second */
  freq: number;
  dataType: MotecDataType;
  shift: number;
  mul: number;
  scale: number;
  decPlaces: number;
  /** In the channel's own unit */
  data: Float64Array;
}

export interface MotecLog {
  date: string;
  time: string;
  driver: string;
  vehicle: string;
  venue: string;
  shortComment: string;
  device: { serial: number; type: string; version: number };
  /** The event block, when the file has one */
  event: { name: string; session: string; comment: string } | null;
  channels: MotecChannel[];
  /** By name and by short name (the first channel of a name wins) */
  channel(name: string): MotecChannel | undefined;
}

// ---- reading

const latin1 = new TextDecoder("latin1");

function str(u8: Uint8Array, at: number, len: number): string {
  let end = at;
  while (end < at + len && u8[end] !== 0) end++;
  return latin1.decode(u8.subarray(at, end)).trim();
}

function float16(bits: number): number {
  const s = bits & 0x8000 ? -1 : 1;
  const e = (bits >> 10) & 0x1f;
  const f = bits & 0x3ff;
  if (e === 0) return s * f * 2 ** -24;
  if (e === 31) return f ? Number.NaN : s * Infinity;
  return s * (1 + f / 1024) * 2 ** (e - 15);
}

/** Parses a `.ld` file's bytes */
export function parseMotecLd(bytes: ArrayBuffer | ArrayBufferView): MotecLog {
  const u8 = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = u8.byteLength;
  if (size < LD_HEADER_BYTES) throw new MotecLdError(`truncated: ${size} bytes, the header alone is ${LD_HEADER_BYTES}`);
  const dv = new DataView(u8.buffer, u8.byteOffset, size);
  const u32 = (at: number) => dv.getUint32(at, true);
  const marker = u32(LD_HEADER.marker);
  if (marker !== LD_MARKER) throw new MotecLdError(`not a log: marker 0x${marker.toString(16)}, expected 0x40`);

  const H = LD_HEADER;
  const firstChannel = u32(H.channelMetaPtr);
  const declared = u32(H.numChannels);
  const eventPtr = u32(H.eventPtr);

  let event: MotecLog["event"] = null;
  if (eventPtr !== 0) {
    if (eventPtr + 64 * 2 + 1024 > size) throw new MotecLdError(`event block at ${eventPtr} runs past the end (${size} bytes)`);
    event = { name: str(u8, eventPtr, 64), session: str(u8, eventPtr + 64, 64), comment: str(u8, eventPtr + 128, 1024) };
  }

  const channels: MotecChannel[] = [];
  const seen = new Set<number>();
  let ptr = firstChannel;
  let prev = 0;
  while (ptr !== 0) {
    if (channels.length >= LD_MAX_CHANNELS) throw new MotecLdError(`more than ${LD_MAX_CHANNELS} channels: a damaged channel list`);
    if (seen.has(ptr)) throw new MotecLdError(`channel list loops back to the header at ${ptr}`);
    seen.add(ptr);
    if (ptr < LD_HEADER_BYTES || ptr + LD_CHANNEL_HEADER_BYTES > size) {
      throw new MotecLdError(`channel header ${channels.length} at ${ptr} lies outside the file (${size} bytes)`);
    }
    channels.push(readChannel(u8, dv, ptr, size, channels.length));
    const back = u32(ptr + LD_CHANNEL.prev);
    if (back !== 0 && back !== prev && channels.length > 1) throw new MotecLdError(`channel header at ${ptr} points back to ${back}, not ${prev}`);
    prev = ptr;
    ptr = u32(ptr + LD_CHANNEL.next);
  }
  if (declared !== 0 && declared !== channels.length) {
    throw new MotecLdError(`the header counts ${declared} channels, the list holds ${channels.length}`);
  }

  const byName = new Map<string, MotecChannel>();
  for (const c of channels) {
    if (!byName.has(c.name)) byName.set(c.name, c);
  }
  for (const c of channels) {
    if (c.shortName && !byName.has(c.shortName)) byName.set(c.shortName, c);
  }

  return {
    date: str(u8, H.date, 16),
    time: str(u8, H.time, 16),
    driver: str(u8, H.driver, 64),
    vehicle: str(u8, H.vehicle, 64),
    venue: str(u8, H.venue, 64),
    shortComment: str(u8, H.shortComment, 64),
    device: { serial: u32(H.deviceSerial), type: str(u8, H.deviceType, 8), version: dv.getUint16(H.deviceVersion, true) },
    event,
    channels,
    channel: (name) => byName.get(name),
  };
}

function readChannel(u8: Uint8Array, dv: DataView, at: number, size: number, index: number): MotecChannel {
  const C = LD_CHANNEL;
  const name = str(u8, at + C.name, 32);
  const label = name ? `channel "${name}"` : `channel ${index}`;
  const typeClass = dv.getUint16(at + C.typeClass, true);
  const typeSize = dv.getUint16(at + C.typeSize, true);
  let dataType: MotecDataType;
  if (typeClass === LD_TYPE_CLASS_FLOAT && (typeSize === 2 || typeSize === 4)) dataType = typeSize === 2 ? "float16" : "float32";
  else if (LD_INT_CLASSES.has(typeClass) && (typeSize === 2 || typeSize === 4)) dataType = typeSize === 2 ? "int16" : "int32";
  else throw new MotecLdError(`${label}: unknown data type (class 0x${typeClass.toString(16)}, ${typeSize} bytes)`);

  const freq = dv.getUint16(at + C.freq, true);
  if (freq === 0) throw new MotecLdError(`${label}: a rate of 0 Hz`);
  const shift = dv.getInt16(at + C.shift, true);
  const mul = dv.getInt16(at + C.mul, true);
  const scale = dv.getInt16(at + C.scale, true);
  const decPlaces = dv.getInt16(at + C.dec, true);
  if (scale === 0) throw new MotecLdError(`${label}: a scale of 0`);

  const dataPtr = dv.getUint32(at + C.dataPtr, true);
  const n = dv.getUint32(at + C.dataLen, true);
  const bytes = n * typeSize;
  if (dataPtr < LD_HEADER_BYTES || dataPtr + bytes > size || !Number.isSafeInteger(dataPtr + bytes)) {
    throw new MotecLdError(`${label}: ${n} samples at ${dataPtr} run past the end of the file (${size} bytes)`);
  }

  // Divided, not multiplied by 0.1: 400 with one decimal place is 40, not 40.00000000000001
  const div = decPlaces >= 0 ? scale * 10 ** decPlaces : scale / 10 ** -decPlaces;
  const data = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const p = dataPtr + i * typeSize;
    let raw: number;
    if (dataType === "float32") raw = dv.getFloat32(p, true);
    else if (dataType === "float16") raw = float16(dv.getUint16(p, true));
    else if (dataType === "int32") raw = dv.getInt32(p, true);
    else raw = dv.getInt16(p, true);
    data[i] = (raw / div + shift) * mul;
  }
  return { name, shortName: str(u8, at + C.shortName, 8), unit: str(u8, at + C.unit, 12), freq, dataType, shift, mul, scale, decPlaces, data };
}

/**
 * The lap beacons of an `.ldx` (the `Beacons` marker group; `Time` in microseconds), in seconds from the log's
 * start, in order
 */
export function parseMotecLdxBeacons(xml: string): number[] {
  const out: number[] = [];
  const group = /<MarkerGroup\b[^>]*\bName\s*=\s*"Beacons"[^>]*>([\s\S]*?)<\/MarkerGroup>/i.exec(xml);
  const body = group ? group[1] : xml;
  const marker = /<Marker\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = marker.exec(body)) !== null) {
    const time = /\bTime\s*=\s*"([^"]+)"/i.exec(m[1]);
    if (!time) continue;
    const us = Number(time[1]);
    if (Number.isFinite(us) && us >= 0) out.push(us / 1e6);
  }
  return out.sort((a, b) => a - b);
}

export interface LapRange {
  startS: number;
  endS: number;
}

/** Lap `lap` (1 = from the first beacon to the second) of a beacon list, or null */
export function lapRangeFromBeacons(beacons: readonly number[], lap: number): LapRange | null {
  if (lap < 1 || lap >= beacons.length) return null;
  return { startS: beacons[lap - 1], endS: beacons[lap] };
}

/** The fastest complete lap (its number and range): of a beacon list (each gap a lap), or of laps already split */
export function fastestLap(beaconsOrLaps: readonly number[] | readonly LapRange[]): { lap: number; range: LapRange } | null {
  const laps: LapRange[] =
    beaconsOrLaps.length && typeof beaconsOrLaps[0] === "object"
      ? [...(beaconsOrLaps as readonly LapRange[])]
      : (beaconsOrLaps as readonly number[]).slice(1).map((endS, i) => ({ startS: (beaconsOrLaps as readonly number[])[i], endS }));
  let best: { lap: number; range: LapRange } | null = null;
  laps.forEach((range, i) => {
    if (!best || range.endS - range.startS < best.range.endS - best.range.startS) best = { lap: i + 1, range };
  });
  return best;
}

/** An `.ldx`: its beacons (s), and what its Details say about the laps */
export interface MotecLdx {
  beacons: number[];
  /** `Total Laps`, when given */
  totalLaps: number | null;
  /** `Fastest Time` (s), when given */
  fastestTimeS: number | null;
  /** `Fastest Lap` (the session's lap number), when given */
  fastestLapNumber: number | null;
  /** Every `<String Id Value>` of the Details */
  details: Record<string, string>;
}

const xmlUnescape = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/** Parses an `.ldx`: the beacons and the Details */
export function parseMotecLdx(xml: string): MotecLdx {
  const details: Record<string, string> = {};
  const block = /<Details\b[^>]*>([\s\S]*?)<\/Details>/i.exec(xml);
  if (block) {
    const item = /<String\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = item.exec(block[1])) !== null) {
      const id = /\bId\s*=\s*"([^"]*)"/i.exec(m[1]);
      const value = /\bValue\s*=\s*"([^"]*)"/i.exec(m[1]);
      if (id && value) details[xmlUnescape(id[1])] = xmlUnescape(value[1]);
    }
  }
  const num = (k: string) => {
    const v = details[k];
    if (v === undefined) return null;
    // A lap time may be written m:ss.sss
    const parts = v.trim().split(":").map(Number);
    const x = parts.reduce((a, p) => a * 60 + p, 0);
    return parts.every(Number.isFinite) && parts.length <= 3 ? x : null;
  };
  return { beacons: parseMotecLdxBeacons(xml), totalLaps: num("Total Laps"), fastestTimeS: num("Fastest Time"), fastestLapNumber: num("Fastest Lap"), details };
}

/**
 * The laps of an `.ldx`. Each gap between beacons is a lap, unless the Details say there are fewer laps than gaps: then
 * the beacons are split markers and every `gaps / laps` of them make one lap (a one-lap log with sector beacons at 0,
 * S1, S2 and the line is one lap, not three). A `Fastest Time` that only the whole span matches makes it one lap too.
 */
export function lapRangesFromLdx(ldx: MotecLdx): LapRange[] {
  const b = ldx.beacons;
  const gaps = b.length - 1;
  if (gaps < 1) return [];
  const each = b.slice(1).map((endS, i) => ({ startS: b[i], endS }));
  const laps = ldx.totalLaps;
  if (laps !== null && laps >= 1 && laps < gaps && gaps % laps === 0) {
    const k = gaps / laps;
    return Array.from({ length: laps }, (_, i) => ({ startS: b[i * k], endS: b[(i + 1) * k] }));
  }
  const ft = ldx.fastestTimeS;
  if (ft !== null && gaps > 1) {
    const matches = (r: LapRange) => Math.abs(r.endS - r.startS - ft) <= 0.05;
    const whole = { startS: b[0], endS: b[gaps] };
    if (!each.some(matches) && matches(whole)) return [whole];
  }
  return each;
}

// ---- MoTeC CSV exports

/** One CSV line's fields (`"` quoting, `""` inside quotes) */
function csvFields(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((f) => f.trim());
}

export interface MotecCsv {
  log: MotecLog;
  /** `Beacon Markers` (s) */
  beacons: number[];
}

/**
 * A MoTeC CSV export: `"Key","Value"` lines (Venue, Vehicle, Driver, Comment, Date, Time, Sample Rate, Beacon Markers),
 * a blank line, the channel names (the first `Time`), their units, a blank line, then one row a sample. The rows must
 * keep one time step (the sample rate's); the `Time` column is not a channel
 */
export function parseMotecCsv(text: string): MotecCsv {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const meta: Record<string, string[]> = {};
  let i = 0;
  let names: string[] | null = null;
  for (; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const f = csvFields(lines[i], ",");
    // The channel names start with Time; so does the metadata's clock line ("Time","14:59:40"), which is not them
    if (f[0] === "Time" && f.length > 1 && (f.length > 2 || !/^\d{1,2}:\d{2}/.test(f[1]))) {
      names = f;
      i++;
      break;
    }
    meta[f[0]] = f.slice(1);
  }
  if (!names) throw new MotecLdError("CSV: no channel header line (one starting with Time)");
  if (meta.Format && !/motec/i.test(meta.Format[0] ?? "")) throw new MotecLdError(`CSV: not a MoTeC export (Format "${meta.Format[0]}")`);
  const units = csvFields(lines[i] ?? "", ",");
  i++;
  const cols = names.map(() => [] as number[]);
  for (; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const f = csvFields(lines[i], ",");
    if (f.length !== names.length) throw new MotecLdError(`CSV: line ${i + 1} has ${f.length} fields, the header ${names.length}`);
    for (let c = 0; c < f.length; c++) {
      const v = f[c] === "" ? Number.NaN : Number(f[c]);
      if (f[c] !== "" && !Number.isFinite(v)) throw new MotecLdError(`CSV: line ${i + 1}, "${names[c]}": not a number ("${f[c]}")`);
      cols[c].push(v);
    }
  }
  const time = cols[0];
  if (time.length < 2) throw new MotecLdError("CSV: fewer than two samples");
  const stated = Number(meta["Sample Rate"]?.[0]);
  const step = time[1] - time[0];
  const freq = Number.isFinite(stated) && stated > 0 ? stated : 1 / step;
  for (let k = 1; k < time.length; k++) {
    if (Math.abs(time[k] - time[k - 1] - 1 / freq) > 0.25 / freq) throw new MotecLdError(`CSV: an uneven time step at ${time[k - 1]} s (the rate is ${freq} Hz)`);
  }
  if (Math.abs(freq - Math.round(freq)) > 1e-6) throw new MotecLdError(`CSV: a sample rate of ${freq} Hz (whole Hz only)`);
  const channels: MotecChannel[] = names.slice(1).map((name, c) => ({
    name,
    shortName: "",
    unit: units[c + 1] ?? "",
    freq: Math.round(freq),
    dataType: "text",
    shift: 0,
    mul: 1,
    scale: 1,
    decPlaces: 0,
    data: Float64Array.from(cols[c + 1]),
  }));
  const m0 = (k: string) => meta[k]?.[0] ?? "";
  const beacons = (meta["Beacon Markers"] ?? []).map(Number).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  return {
    log: withLookup({ date: m0("Date"), time: m0("Time"), driver: m0("Driver"), vehicle: m0("Vehicle"), venue: m0("Venue"), shortComment: m0("Comment"), device: { serial: 0, type: m0("Device"), version: 0 }, event: null, channels }),
    beacons,
  };
}

/** Adds `channel(name)`: by name, then by short name (the first channel of a name wins) */
function withLookup(log: Omit<MotecLog, "channel">): MotecLog {
  const byName = new Map<string, MotecChannel>();
  for (const c of log.channels) if (!byName.has(c.name)) byName.set(c.name, c);
  for (const c of log.channels) if (c.shortName && !byName.has(c.shortName)) byName.set(c.shortName, c);
  return { ...log, channel: (name) => byName.get(name) };
}

// ---- standard channels, in SI

/** A channel resolved to SI: speeds m/s, accelerations g, angles deg, pedals 0..1, lengths m, temperatures °C */
export interface StandardChannel {
  source: string;
  freq: number;
  unit: string;
  data: Float64Array;
}

export type CornerKey = "FL" | "FR" | "RL" | "RR";

export interface StandardChannels {
  speed?: StandardChannel;
  latG?: StandardChannel;
  longG?: StandardChannel;
  steeringDeg?: StandardChannel;
  throttle?: StandardChannel;
  /** Pedal position, or brake pressure as a share of the log's highest */
  brake?: StandardChannel;
  rpm?: StandardChannel;
  gear?: StandardChannel;
  damperM: Partial<Record<CornerKey, StandardChannel>>;
  tyreTempC: Partial<Record<CornerKey, StandardChannel>>;
  brakeTempC: Partial<Record<CornerKey, StandardChannel>>;
}

const G0 = 9.80665;
const CORNERS: CornerKey[] = ["FL", "FR", "RL", "RR"];

const find = (log: MotecLog, names: readonly string[]): MotecChannel | undefined => {
  for (const n of names) {
    const c = log.channel(n);
    if (c) return c;
  }
  const lower = new Map(log.channels.map((c) => [c.name.toLowerCase(), c] as const));
  for (const n of names) {
    const c = lower.get(n.toLowerCase());
    if (c) return c;
  }
  return undefined;
};

const unitOf = (c: MotecChannel) => c.unit.toLowerCase().replace(/\s+/g, "");
const mapped = (c: MotecChannel, unit: string, f: (v: number) => number): StandardChannel => ({ source: c.name, freq: c.freq, unit, data: c.data.map(f) });
const maxAbs = (d: Float64Array) => d.reduce((m, v) => (Number.isFinite(v) ? Math.max(m, Math.abs(v)) : m), 0);

function speedSi(c: MotecChannel): StandardChannel {
  const u = unitOf(c);
  if (u === "m/s") return mapped(c, "m/s", (v) => v);
  if (u === "mph") return mapped(c, "m/s", (v) => v * 0.44704);
  if (u === "kph" || u === "km/h" || u === "") return mapped(c, "m/s", (v) => v / 3.6);
  throw new MotecLdError(`speed channel "${c.name}" in an unknown unit "${c.unit}"`);
}
function gSi(c: MotecChannel): StandardChannel {
  const u = unitOf(c);
  if (u === "m/s/s" || u === "m/s²" || u === "m/s^2") return mapped(c, "g", (v) => v / G0);
  return mapped(c, "g", (v) => v);
}
function degSi(c: MotecChannel): StandardChannel {
  return unitOf(c) === "rad" ? mapped(c, "deg", (v) => (v * 180) / Math.PI) : mapped(c, "deg", (v) => v);
}
/** A pedal: `%` (or a log whose values pass 1.5) to 0..1 */
function pedalSi(c: MotecChannel): StandardChannel {
  const pct = unitOf(c) === "%" || maxAbs(c.data) > 1.5;
  return mapped(c, "0..1", (v) => Math.min(1, Math.max(0, pct ? v / 100 : v)));
}
/** A pressure as a share of the log's highest (0..1) */
function pressureShare(c: MotecChannel): StandardChannel {
  const top = maxAbs(c.data);
  return mapped(c, "0..1", (v) => (top > 0 ? Math.min(1, Math.max(0, v / top)) : 0));
}
function lengthSi(c: MotecChannel): StandardChannel {
  const u = unitOf(c);
  if (u === "mm") return mapped(c, "m", (v) => v / 1000);
  if (u === "in") return mapped(c, "m", (v) => v * 0.0254);
  return mapped(c, "m", (v) => v);
}
function tempC(c: MotecChannel): StandardChannel {
  const u = unitOf(c);
  if (u === "f" || u === "°f" || u === "degf") return mapped(c, "°C", (v) => ((v - 32) * 5) / 9);
  if (u === "k") return mapped(c, "°C", (v) => v - 273.15);
  return mapped(c, "°C", (v) => v);
}

/** The usual channels under their common names, in SI */
export function resolveStandardChannels(log: MotecLog): StandardChannels {
  const out: StandardChannels = { damperM: {}, tyreTempC: {}, brakeTempC: {} };
  const speed = find(log, ["Ground Speed", "Corr Speed", "Vehicle Speed", "Speed", "GPS Speed"]);
  if (speed) out.speed = speedSi(speed);
  const lat = find(log, ["G Force Lat", "Lat G", "Lateral G", "G Lat"]);
  if (lat) out.latG = gSi(lat);
  const lon = find(log, ["G Force Long", "Long G", "Longitudinal G", "G Long"]);
  if (lon) out.longG = gSi(lon);
  const steer = find(log, ["Steering Angle", "Steered Angle", "Steering Wheel Angle"]);
  if (steer) out.steeringDeg = degSi(steer);
  const thr = find(log, ["Throttle Pos", "Throttle Position", "Throttle Pedal", "Throttle"]);
  if (thr) out.throttle = pedalSi(thr);
  const brkPos = find(log, ["Brake Pos", "Brake Position", "Brake Pedal"]);
  const brkPres = find(log, ["Brake Pres F", "Brake Pres Front", "Brake Pressure Front", "Brake Pres"]);
  if (brkPos) out.brake = pedalSi(brkPos);
  else if (brkPres) out.brake = pressureShare(brkPres);
  const rpm = find(log, ["Engine RPM", "RPM", "Engine Speed"]);
  if (rpm) out.rpm = mapped(rpm, "rpm", (v) => v);
  const gear = find(log, ["Gear", "Gear Pos", "Gear Position"]);
  if (gear) out.gear = mapped(gear, "gear", (v) => Math.round(v));
  for (const k of CORNERS) {
    const damper = find(log, [`Damper Pos ${k}`, `Damper Position ${k}`, `Susp Pos ${k}`]);
    if (damper) out.damperM[k] = lengthSi(damper);
    const tyre = find(log, [`Tyre Temp ${k}`, `Tyre Temp ${k} Centre`, `Tyre Temp ${k} Center`, `Tire Temp ${k}`, `Tyre Surface Temp ${k}`]);
    if (tyre) out.tyreTempC[k] = tempC(tyre);
    const brake = find(log, [`Brake Temp ${k}`, `Brake Disc Temp ${k}`]);
    if (brake) out.brakeTempC[k] = tempC(brake);
  }
  return out;
}

// ---- metrics

/** [speed bin centre km/h, value] */
export type SpeedBins = [number, number][];

export interface TelemetryMetrics {
  /** The most lateral g held for 1 s, by 18 km/h speed bin */
  lateralG: SpeedBins;
  /** Deceleration (g, positive) above 60 % brake, 95th percentile, by speed bin */
  brakingG: SpeedBins;
  /** Acceleration (g) at full throttle (≥ 98 %, no brake), median, by speed bin */
  throttleG: SpeedBins;
  topSpeedKmh: number;
  /** Engine rpm per m/s of road speed, median, by gear (above 36 km/h, throttle above half) */
  rpmPerMs: Record<number, number>;
  /** The 99.5th percentile of engine rpm */
  limiterRpm: number;
  /** The lap range's length (its beacons' times), or the whole log's (samples ÷ rate) */
  lapDurationS: number;
  /** Time, speed (km/h), throttle and brake (0..100), distance (m) and gear: compare-real-lap.ts' real-lap samples */
  trace: { t: number; v: number; thr: number; brk: number; d: number; gear: number }[];
  samples: number;
  rateHz: number;
}

/** The speed bins' width (km/h): 81, 99, 117... as the GT3 reference */
export const SPEED_BIN_KMH = 18;
const binOf = (kmh: number) => SPEED_BIN_KMH * Math.floor(kmh / SPEED_BIN_KMH) + SPEED_BIN_KMH / 2;

const quantile = (xs: number[], q: number): number => {
  if (!xs.length) return Number.NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};

/** A channel's value at time `t` (s from the log's start), linear between samples */
function at(c: StandardChannel | undefined, t: number): number {
  if (!c || !c.data.length) return Number.NaN;
  const x = t * c.freq;
  if (x <= 0) return c.data[0];
  const i = Math.floor(x);
  if (i >= c.data.length - 1) return c.data[c.data.length - 1];
  const f = x - i;
  return c.data[i] + (c.data[i + 1] - c.data[i]) * f;
}

const bins = (by: Map<number, number[]>, stat: (xs: number[]) => number, minSamples: number): SpeedBins =>
  [...by.entries()]
    .filter(([, xs]) => xs.length >= minSamples)
    .sort((a, b) => a[0] - b[0])
    .map(([k, xs]) => [k, Number(stat(xs).toFixed(4))]);

const push = (m: Map<number, number[]>, k: number, v: number) => {
  const xs = m.get(k);
  if (xs) xs.push(v);
  else m.set(k, [v]);
};

/**
 * The handling numbers of a log (or of `lapRange` of it), sampled at the speed channel's rate. Needs a speed channel;
 * the rest is measured where its channels are there
 */
export function extractTelemetryMetrics(log: MotecLog, lapRange?: LapRange | null): TelemetryMetrics {
  const ch = resolveStandardChannels(log);
  const speed = ch.speed;
  if (!speed) throw new MotecLdError("no speed channel (Ground Speed, Corr Speed, Vehicle Speed, Speed)");
  const rate = speed.freq;
  const logEnd = (speed.data.length - 1) / rate;
  const startS = Math.max(0, lapRange?.startS ?? 0);
  const endS = Math.min(logEnd, lapRange?.endS ?? logEnd);
  if (!(endS > startS)) throw new MotecLdError(`an empty lap range (${startS} s to ${endS} s)`);
  const i0 = Math.ceil(startS * rate - 1e-9);
  const i1 = Math.floor(endS * rate + 1e-9);
  const n = i1 - i0 + 1;

  const t = new Float64Array(n);
  const v = new Float64Array(n);
  const lat = new Float64Array(n);
  const lon = new Float64Array(n);
  const thr = new Float64Array(n);
  const brk = new Float64Array(n);
  const rpm = new Float64Array(n);
  const gear = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const ts = (i0 + k) / rate;
    t[k] = ts;
    v[k] = speed.data[i0 + k];
    lat[k] = at(ch.latG, ts);
    lon[k] = at(ch.longG, ts);
    thr[k] = at(ch.throttle, ts);
    brk[k] = ch.brake ? at(ch.brake, ts) : 0;
    rpm[k] = at(ch.rpm, ts);
    // A gear holds until the next sample of it (no blend between gears)
    gear[k] = ch.gear ? ch.gear.data[Math.min(ch.gear.data.length - 1, Math.max(0, Math.floor(ts * ch.gear.freq + 1e-9)))] : Number.NaN;
  }

  // Sustained lateral g: the least |g| over the 1 s window ending at each sample, the most of those per bin
  const win = Math.max(1, Math.round(rate));
  const latBy = new Map<number, number[]>();
  if (ch.latG) {
    for (let k = win - 1; k < n; k++) {
      let held = Infinity;
      let vSum = 0;
      for (let j = k - win + 1; j <= k; j++) {
        held = Math.min(held, Math.abs(lat[j]));
        vSum += v[j];
      }
      if (Number.isFinite(held)) push(latBy, binOf((vSum / win) * 3.6), held);
    }
  }
  const brakeBy = new Map<number, number[]>();
  const throttleBy = new Map<number, number[]>();
  const ratioBy = new Map<number, number[]>();
  let top = 0;
  const rpms: number[] = [];
  for (let k = 0; k < n; k++) {
    const kmh = v[k] * 3.6;
    top = Math.max(top, kmh);
    if (ch.longG && Number.isFinite(lon[k])) {
      if (brk[k] > 0.6) push(brakeBy, binOf(kmh), -lon[k]);
      else if (ch.throttle && thr[k] >= 0.98 && brk[k] < 0.02) push(throttleBy, binOf(kmh), lon[k]);
    }
    if (ch.rpm && Number.isFinite(rpm[k])) {
      rpms.push(rpm[k]);
      if (ch.gear && gear[k] >= 1 && v[k] > 10 && (!ch.throttle || thr[k] > 0.5)) push(ratioBy, gear[k], rpm[k] / v[k]);
    }
  }
  const rpmPerMs: Record<number, number> = {};
  for (const [g, xs] of [...ratioBy.entries()].sort((a, b) => a[0] - b[0])) {
    if (xs.length >= 3) rpmPerMs[g] = Number(quantile(xs, 0.5).toFixed(3));
  }

  const trace: TelemetryMetrics["trace"] = [];
  let d = 0;
  for (let k = 0; k < n; k++) {
    if (k > 0) d += ((v[k] + v[k - 1]) / 2) * (t[k] - t[k - 1]);
    trace.push({
      t: Number((t[k] - t[0]).toFixed(6)),
      v: v[k] * 3.6,
      thr: Number.isFinite(thr[k]) ? thr[k] * 100 : 0,
      brk: brk[k] * 100,
      d,
      gear: Number.isFinite(gear[k]) ? gear[k] : 0,
    });
  }

  return {
    lateralG: bins(latBy, (xs) => Math.max(...xs), 1),
    brakingG: bins(brakeBy, (xs) => quantile(xs, 0.95), 3),
    throttleG: bins(throttleBy, (xs) => quantile(xs, 0.5), 3),
    topSpeedKmh: Number(top.toFixed(3)),
    rpmPerMs,
    limiterRpm: rpms.length ? Math.round(quantile(rpms, 0.995)) : Number.NaN,
    // The lap as its beacons time it: the last sample falls up to one step short of the line
    lapDurationS: Number(((lapRange ? Math.min(lapRange.endS, logEnd + 1 / rate) : logEnd + 1 / rate) - startS).toFixed(6)),
    trace,
    samples: n,
    rateHz: rate,
  };
}

/**
 * A lap trace in the OpenF1 shape compare-real-lap.ts reads (`--ref`): `lap` and `car_data` (speed km/h, throttle and
 * brake 0..100), timed from `startIso`
 */
export function toOpenF1Lap(m: TelemetryMetrics, startIso = "2026-01-01T00:00:00.000Z") {
  const t0 = Date.parse(startIso);
  return {
    lap: { lap_duration: m.lapDurationS, date_start: new Date(t0).toISOString() },
    car_data: m.trace.map((s) => ({
      date: new Date(t0 + Math.round(s.t * 1000)).toISOString(),
      speed: Number(s.v.toFixed(2)),
      throttle: Math.round(s.thr),
      brake: s.brk > 5 ? 100 : 0,
      n_gear: s.gear,
    })),
  };
}
