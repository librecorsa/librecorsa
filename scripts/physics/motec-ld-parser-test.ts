/**
 * motec-ld-parser.ts and v4-telemetry-bench.ts on synthetic logs (built here, byte by byte):
 *
 *   npx tsx scripts/physics/motec-ld-parser-test.ts
 *
 *  1. int16 / int32 / float16 / float32 channels with shift, mul, scale and decimal places decode exactly; the header,
 *     event and channel strings read back
 *  2. `.ldx` beacons: seconds, in order, laps and the fastest lap
 *  3. Truncated, mis-marked, out-of-range, cyclic, over-long and mis-typed files are refused with what is wrong
 *  4. Channel aliases to SI, and the metrics of a drive with known numbers (lateral, braking and throttle g by speed,
 *     top speed, rpm per m/s, limiter, lap time, distance trace)
 *  5. compareAgainstBenchmark: deltas and verdicts; the GT3 benchmark is gt3-reference.ts' numbers
 *  6. The CLI: --list with no logs and with one; --ld on a log, --openf1-out, --strict
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GT3_REF } from "../lib/gt3-reference";
import {
  LD_CHANNEL,
  LD_CHANNEL_HEADER_BYTES,
  LD_HEADER,
  LD_HEADER_BYTES,
  LD_MAX_CHANNELS,
  MotecLdError,
  extractTelemetryMetrics,
  fastestLap,
  lapRangeFromBeacons,
  parseMotecLd,
  parseMotecLdxBeacons,
  resolveStandardChannels,
  toOpenF1Lap,
  type MotecDataType,
} from "./motec-ld-parser";
import { V4_CLASS_BENCHMARKS, benchmarkForCar, compareAgainstBenchmark, discoverLocalTelemetry, main as benchMain } from "./v4-telemetry-bench";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
function run(section: string, fn: () => void): void {
  const before = failures;
  try {
    fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}

// ---- a .ld writer

interface ChanSpec {
  name: string;
  short?: string;
  unit: string;
  freq: number;
  type: Exclude<MotecDataType, "text">;
  shift?: number;
  mul?: number;
  scale?: number;
  dec?: number;
  /** Raw samples as stored */
  raw: ArrayLike<number>;
}
interface LdSpec {
  vehicle?: string;
  venue?: string;
  driver?: string;
  event?: { name: string; session: string; comment: string };
  channels: ChanSpec[];
}
const SIZE: Record<Exclude<MotecDataType, "text">, number> = { int16: 2, int32: 4, float16: 2, float32: 4 };
const EVENT_BYTES = 64 + 64 + 1024 + 2;

function f16bits(x: number): number {
  if (x === 0) return 0;
  const s = x < 0 ? 0x8000 : 0;
  const a = Math.abs(x);
  let e = Math.floor(Math.log2(a));
  let m = a / 2 ** e - 1;
  e += 15;
  if (e <= 0) return s | Math.round(a / 2 ** -24);
  m = Math.round(m * 1024);
  if (m === 1024) {
    m = 0;
    e++;
  }
  return s | (e << 10) | m;
}

function writeLd(spec: LdSpec): Uint8Array {
  const evAt = spec.event ? LD_HEADER_BYTES : 0;
  const chanAt = LD_HEADER_BYTES + (spec.event ? EVENT_BYTES : 0);
  let dataAt = chanAt + spec.channels.length * LD_CHANNEL_HEADER_BYTES;
  const dataPtrs = spec.channels.map((c) => {
    const p = dataAt;
    dataAt += c.raw.length * SIZE[c.type];
    return p;
  });
  const u8 = new Uint8Array(dataAt);
  const dv = new DataView(u8.buffer);
  const put = (at: number, s: string, len: number) => {
    for (let i = 0; i < Math.min(s.length, len); i++) u8[at + i] = s.charCodeAt(i);
  };
  dv.setUint32(LD_HEADER.marker, 0x40, true);
  dv.setUint32(LD_HEADER.channelMetaPtr, spec.channels.length ? chanAt : 0, true);
  dv.setUint32(LD_HEADER.channelDataPtr, chanAt + spec.channels.length * LD_CHANNEL_HEADER_BYTES, true);
  dv.setUint32(LD_HEADER.eventPtr, evAt, true);
  dv.setUint32(LD_HEADER.deviceSerial, 12007, true);
  put(LD_HEADER.deviceType, "ADL", 8);
  dv.setUint16(LD_HEADER.deviceVersion, 420, true);
  dv.setUint32(LD_HEADER.numChannels, spec.channels.length, true);
  put(LD_HEADER.date, "14/12/2026", 16);
  put(LD_HEADER.time, "10:42:00", 16);
  put(LD_HEADER.driver, spec.driver ?? "Test Driver", 64);
  put(LD_HEADER.vehicle, spec.vehicle ?? "", 64);
  put(LD_HEADER.venue, spec.venue ?? "", 64);
  put(LD_HEADER.shortComment, "synthetic", 64);
  if (spec.event) {
    put(evAt, spec.event.name, 64);
    put(evAt + 64, spec.event.session, 64);
    put(evAt + 128, spec.event.comment, 1024);
  }
  spec.channels.forEach((c, i) => {
    const at = chanAt + i * LD_CHANNEL_HEADER_BYTES;
    const C = LD_CHANNEL;
    dv.setUint32(at + C.prev, i === 0 ? 0 : at - LD_CHANNEL_HEADER_BYTES, true);
    dv.setUint32(at + C.next, i === spec.channels.length - 1 ? 0 : at + LD_CHANNEL_HEADER_BYTES, true);
    dv.setUint32(at + C.dataPtr, dataPtrs[i], true);
    dv.setUint32(at + C.dataLen, c.raw.length, true);
    dv.setUint16(at + C.counter, 0x2ee1 + i, true);
    const float = c.type === "float16" || c.type === "float32";
    dv.setUint16(at + C.typeClass, float ? 0x07 : 0x03, true);
    dv.setUint16(at + C.typeSize, SIZE[c.type], true);
    dv.setUint16(at + C.freq, c.freq, true);
    dv.setInt16(at + C.shift, c.shift ?? 0, true);
    dv.setInt16(at + C.mul, c.mul ?? 1, true);
    dv.setInt16(at + C.scale, c.scale ?? 1, true);
    dv.setInt16(at + C.dec, c.dec ?? 0, true);
    put(at + C.name, c.name, 32);
    put(at + C.shortName, c.short ?? "", 8);
    put(at + C.unit, c.unit, 12);
    for (let k = 0; k < c.raw.length; k++) {
      const p = dataPtrs[i] + k * SIZE[c.type];
      const r = c.raw[k];
      if (c.type === "int16") dv.setInt16(p, r, true);
      else if (c.type === "int32") dv.setInt32(p, r, true);
      else if (c.type === "float32") dv.setFloat32(p, r, true);
      else dv.setUint16(p, f16bits(r), true);
    }
  });
  return u8;
}
/** The first channel header's offset in a file writeLd made */
const chanStart = (u8: Uint8Array) => new DataView(u8.buffer, u8.byteOffset).getUint32(LD_HEADER.channelMetaPtr, true);
const refuses = (bytes: Uint8Array, pattern: RegExp): { ok: boolean; msg: string } => {
  try {
    parseMotecLd(bytes);
    return { ok: false, msg: "parsed" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: e instanceof MotecLdError && pattern.test(msg), msg };
  }
};

// ---- a drive with known numbers: 20 Hz, segments held long enough for the 1 s windows

const HZ = 20;
interface Seg {
  s: number;
  kmh: number;
  lat: number;
  lon: number;
  thr: number;
  brk: number;
  rpm: number;
  gear: number;
}
const RPM5 = 100.8;
const V5 = (7899 / RPM5) * 3.6;
const SEGS: Seg[] = [
  { s: 2, kmh: 60, lat: 0, lon: 0, thr: 30, brk: 0, rpm: 3000, gear: 2 },
  // Cornering at 99 km/h: 1.8 g held 3 s
  { s: 3, kmh: 99, lat: 1.8, lon: 0, thr: 40, brk: 0, rpm: 4000, gear: 2 },
  // Full throttle at 135 km/h: 0.64 g
  { s: 2, kmh: 135, lat: 0.2, lon: 0.64, thr: 100, brk: 0, rpm: 5000, gear: 3 },
  // Third gear at 108 km/h: 4239 rpm (141.3 a m/s), full throttle 0.7 g
  { s: 2, kmh: 108, lat: -0.3, lon: 0.7, thr: 100, brk: 0, rpm: 4239, gear: 3 },
  // Fifth on the limiter: 7899 rpm at 7899 / 100.8 m/s
  { s: 3, kmh: V5, lat: 0, lon: 0.25, thr: 100, brk: 0, rpm: 7899, gear: 5 },
  // Threshold braking at 189 km/h: 2.03 g
  { s: 2, kmh: 189, lat: 0, lon: -2.03, thr: 0, brk: 85, rpm: 6000, gear: 4 },
  { s: 1, kmh: 80, lat: -1.1, lon: 0, thr: 20, brk: 0, rpm: 4500, gear: 2 },
];
function driveChannels(): ChanSpec[] {
  const cols = { kmh: [] as number[], lat: [] as number[], lon: [] as number[], thr: [] as number[], brk: [] as number[], rpm: [] as number[], gear: [] as number[] };
  for (const seg of SEGS) {
    for (let i = 0; i < seg.s * HZ; i++) {
      cols.kmh.push(seg.kmh);
      cols.lat.push(seg.lat);
      cols.lon.push(seg.lon);
      cols.thr.push(seg.thr * 10);
      cols.brk.push(seg.brk * 10);
      cols.rpm.push(seg.rpm);
      cols.gear.push(seg.gear);
    }
  }
  return [
    { name: "Ground Speed", short: "Speed", unit: "km/h", freq: HZ, type: "float32", raw: cols.kmh },
    { name: "G Force Lat", short: "LatG", unit: "G", freq: HZ, type: "float32", raw: cols.lat },
    { name: "G Force Long", short: "LongG", unit: "G", freq: HZ, type: "float32", raw: cols.lon },
    // Percent with one decimal place, as loggers keep pedals
    { name: "Throttle Pos", short: "TPS", unit: "%", freq: HZ, type: "int16", dec: 1, raw: cols.thr },
    { name: "Brake Pos", short: "BPS", unit: "%", freq: HZ, type: "int16", dec: 1, raw: cols.brk },
    { name: "Engine RPM", short: "RPM", unit: "rpm", freq: HZ, type: "int32", raw: cols.rpm },
    { name: "Gear", short: "Gear", unit: "", freq: 10, type: "int16", raw: cols.gear.filter((_, i) => i % 2 === 0) },
  ];
}
const DRIVE_SECONDS = SEGS.reduce((a, s) => a + s.s, 0);
const near = (a: number, b: number, eps: number) => Math.abs(a - b) <= eps;
const binAt = (bins: [number, number][], kmh: number) => bins.find(([k]) => k === kmh)?.[1];

run("1. channels decode exactly, metadata reads back", () => {
  const i16 = [0, 1, -1, 1234, -32768, 32767];
  const i32 = [0, 1, -1, 123456789, -2147483648, 2147483647];
  const f32 = [0, 1.5, -2.25, 3.14159, 1e-6, 1e6];
  const f16 = [0, 1, -2, 0.5, 65504, 0.000061035156];
  const bytes = writeLd({
    vehicle: "Test GT3",
    venue: "Valencia",
    event: { name: "Test day", session: "Run 2", comment: "synthetic log" },
    channels: [
      { name: "Damper Pos FL", short: "DPFL", unit: "mm", freq: 200, type: "int16", shift: 5, mul: 2, scale: 10, dec: 1, raw: i16 },
      { name: "Counter", unit: "", freq: 1, type: "int32", shift: -3, mul: 3, scale: 4, dec: -2, raw: i32 },
      { name: "Oil Temp", unit: "C", freq: 10, type: "float32", raw: f32 },
      { name: "Half", unit: "", freq: 5, type: "float16", mul: 2, raw: f16 },
    ],
  });
  const log = parseMotecLd(bytes);
  check("1. four channels, in order", log.channels.map((c) => c.name).join("|") === "Damper Pos FL|Counter|Oil Temp|Half");
  const want = (raw: number, scale: number, dec: number, shift: number, mul: number) => (raw / scale * 10 ** -dec + shift) * mul;
  const d = log.channel("Damper Pos FL")!;
  check("1. int16 with scale 10, dec 1, shift 5, mul 2: (raw / scale × 10^-dec + shift) × mul", d.dataType === "int16" && d.freq === 200 && i16.every((r, k) => near(d.data[k], want(r, 10, 1, 5, 2), 1e-9)), Array.from(d.data).join(","));
  const c = log.channel("Counter")!;
  check("1. int32 with scale 4, dec -2, shift -3, mul 3", c.dataType === "int32" && i32.every((r, k) => near(c.data[k], want(r, 4, -2, -3, 3), 1e-9 * Math.max(1, Math.abs(want(r, 4, -2, -3, 3))))));
  const o = log.channel("Oil Temp")!;
  check("1. float32 exact to the float", o.dataType === "float32" && f32.every((r, k) => o.data[k] === Math.fround(r)));
  const h = log.channel("Half")!;
  check("1. float16 (with mul 2)", h.dataType === "float16" && near(h.data[0], 0, 1e-12) && near(h.data[1], 2, 1e-12) && near(h.data[2], -4, 1e-12) && near(h.data[3], 1, 1e-12) && near(h.data[4], 131008, 1e-9) && near(h.data[5], 2 * 0.000061035156, 1e-9), Array.from(h.data).join(","));
  check("1. names, short names and units", d.shortName === "DPFL" && d.unit === "mm" && log.channel("DPFL") === d && o.unit === "C");
  check("1. header strings", log.vehicle === "Test GT3" && log.venue === "Valencia" && log.driver === "Test Driver" && log.date === "14/12/2026" && log.time === "10:42:00" && log.shortComment === "synthetic" && log.device.type === "ADL" && log.device.serial === 12007 && log.device.version === 420);
  check("1. the event block", log.event?.name === "Test day" && log.event.session === "Run 2" && log.event.comment === "synthetic log");
  const none = parseMotecLd(writeLd({ channels: [] }));
  check("1. a log with no channels and no event", none.channels.length === 0 && none.event === null);
  const si = resolveStandardChannels(log);
  check("1. a damper in mm to m", si.damperM.FL !== undefined && near(si.damperM.FL.data[3], want(1234, 10, 1, 5, 2) / 1000, 1e-12));
});

run("2. .ldx beacons", () => {
  const xml = `<?xml version="1.0"?>
<LDXFile Locale="English_United Kingdom.1252" DefaultLocale="C" Version="1.6">
 <Layers>
  <Layer>
   <MarkerBlock>
    <MarkerGroup Name="Beacons" Index="3">
     <Marker Version="100" ClassName="BCN" Name="Manual.3" Flags="77" Time="19000000.00"/>
     <Marker Version="100" ClassName="BCN" Name="Manual.1" Flags="77" Time="5000000.00"/>
     <Marker Version="100" ClassName="BCN" Name="Manual.2" Flags="77" Time="12500000.00"/>
    </MarkerGroup>
    <MarkerGroup Name="Notes" Index="4">
     <Marker Version="100" ClassName="NOTE" Name="Pit" Flags="0" Time="99000000.00"/>
    </MarkerGroup>
   </MarkerBlock>
  </Layer>
 </Layers>
 <Details><String Id="Total Laps" Value="3"/></Details>
</LDXFile>`;
  const b = parseMotecLdxBeacons(xml);
  check("2. three beacons in seconds, in order, notes left out", b.length === 3 && b[0] === 5 && b[1] === 12.5 && b[2] === 19, b.join(","));
  const lap1 = lapRangeFromBeacons(b, 1);
  check("2. lap 1 and 2; lap 3 has no end", lap1?.startS === 5 && lap1.endS === 12.5 && lapRangeFromBeacons(b, 2)?.endS === 19 && lapRangeFromBeacons(b, 3) === null && lapRangeFromBeacons(b, 0) === null);
  const best = fastestLap(b);
  check("2. the fastest lap is 2 (6.5 s, lap 1 7.5 s)", best?.lap === 2 && best.range.endS - best.range.startS === 6.5);
  check("2. no beacons: nothing", parseMotecLdxBeacons("<LDXFile/>").length === 0 && fastestLap([]) === null);
});

run("3. damaged files are refused with what is wrong", () => {
  const good = writeLd({ channels: driveChannels() });
  const at = chanStart(good);
  const mutate = (f: (dv: DataView, u8: Uint8Array) => void, from = good) => {
    const u8 = from.slice();
    f(new DataView(u8.buffer), u8);
    return u8;
  };
  const cases: [string, Uint8Array, RegExp][] = [
    ["empty", new Uint8Array(0), /truncated: 0 bytes/],
    ["short of the header", good.slice(0, 1000), /truncated: 1000 bytes/],
    ["another marker", mutate((dv) => dv.setUint32(0, 0x41, true)), /marker 0x41/],
    ["the first channel past the end", mutate((dv) => dv.setUint32(LD_HEADER.channelMetaPtr, good.length - 10, true)), /outside the file/],
    ["a channel inside the header", mutate((dv) => dv.setUint32(LD_HEADER.channelMetaPtr, 100, true)), /outside the file/],
    ["a channel pointing to itself", mutate((dv) => dv.setUint32(at + LD_CHANNEL.next, at, true)), /loops back/],
    ["a loop over three channels", mutate((dv) => dv.setUint32(at + 2 * LD_CHANNEL_HEADER_BYTES + LD_CHANNEL.next, at, true)), /loops back/],
    ["a broken back pointer", mutate((dv) => dv.setUint32(at + LD_CHANNEL_HEADER_BYTES + LD_CHANNEL.prev, 4242, true)), /points back to 4242/],
    ["data past the end", mutate((dv) => dv.setUint32(at + LD_CHANNEL.dataLen, 1e6, true)), /run past the end/],
    ["cut short in the data", good.slice(0, good.length - 7), /run past the end/],
    ["an unknown data type", mutate((dv) => dv.setUint16(at + LD_CHANNEL.typeSize, 8, true)), /unknown data type/],
    ["a scale of 0", mutate((dv) => dv.setInt16(at + LD_CHANNEL.scale, 0, true)), /scale of 0/],
    ["a rate of 0", mutate((dv) => dv.setUint16(at + LD_CHANNEL.freq, 0, true)), /0 Hz/],
    ["the header's count off", mutate((dv) => dv.setUint32(LD_HEADER.numChannels, 9, true)), /counts 9 channels, the list holds 7/],
    ["the event block past the end", mutate((dv) => dv.setUint32(LD_HEADER.eventPtr, good.length - 100, true)), /event block/],
  ];
  for (const [name, bytes, re] of cases) {
    const r = refuses(bytes, re);
    check(`3. ${name}`, r.ok, r.msg);
  }
  // More channels than any log has: a list of 4097 headers, each with no samples
  const many = writeLd({ channels: Array.from({ length: LD_MAX_CHANNELS + 1 }, (_, i) => ({ name: `c${i}`, unit: "", freq: 1, type: "int16" as const, raw: [] })) });
  const r = refuses(many, /more than 4096 channels/);
  check("3. more than 4096 channels", r.ok, r.msg);
  check("3. 4096 channels still read", parseMotecLd(writeLd({ channels: Array.from({ length: LD_MAX_CHANNELS }, (_, i) => ({ name: `c${i}`, unit: "", freq: 1, type: "int16" as const, raw: [i] })) })).channels.length === LD_MAX_CHANNELS);
});

run("4. channel aliases to SI, and the metrics of a known drive", () => {
  const aliases = parseMotecLd(
    writeLd({
      channels: [
        { name: "Vehicle Speed", unit: "mph", freq: 10, type: "float32", raw: [100] },
        { name: "Lat G", unit: "m/s/s", freq: 10, type: "float32", raw: [9.80665] },
        { name: "Long G", unit: "G", freq: 10, type: "float32", raw: [-1.5] },
        { name: "Steered Angle", unit: "rad", freq: 10, type: "float32", raw: [0.5] },
        { name: "Throttle Pos", unit: "%", freq: 10, type: "int16", raw: [55] },
        { name: "Brake Pres F", unit: "bar", freq: 10, type: "float32", raw: [20, 80, 40] },
        { name: "Tyre Temp RL", unit: "F", freq: 10, type: "float32", raw: [212] },
        { name: "Brake Temp FR", unit: "C", freq: 10, type: "float32", raw: [650] },
      ],
    })
  );
  const si = resolveStandardChannels(aliases);
  check("4. mph to m/s, m/s² to g, rad to deg, % to 0..1", near(si.speed!.data[0], Math.fround(100) * 0.44704, 1e-9) && near(si.latG!.data[0], Math.fround(9.80665) / 9.80665, 1e-7) && si.longG!.data[0] === -1.5 && near(si.steeringDeg!.data[0], (Math.fround(0.5) * 180) / Math.PI, 1e-9) && near(si.throttle!.data[0], 0.55, 1e-12));
  check("4. brake pressure as a share of the log's highest; °F to °C; brake temps", si.brake!.source === "Brake Pres F" && near(si.brake!.data[1], 1, 1e-12) && near(si.brake!.data[2], 0.5, 1e-12) && near(si.tyreTempC.RL!.data[0], 100, 1e-9) && si.brakeTempC.FR!.data[0] === 650);
  check("4. km/h also from Corr Speed", near(resolveStandardChannels(parseMotecLd(writeLd({ channels: [{ name: "Corr Speed", unit: "km/h", freq: 1, type: "float32", raw: [36] }] }))).speed!.data[0], 10, 1e-9));

  const log = parseMotecLd(writeLd({ vehicle: "AMG GT3", venue: "Valencia", channels: driveChannels() }));
  const m = extractTelemetryMetrics(log);
  check("4. sustained lateral g at 99 km/h: 1.8", near(binAt(m.lateralG, 99) ?? Number.NaN, 1.8, 1e-4), JSON.stringify(m.lateralG));
  check("4. braking g at 189 km/h: 2.03", near(binAt(m.brakingG, 189) ?? Number.NaN, 2.03, 1e-4) && m.brakingG.length === 1, JSON.stringify(m.brakingG));
  check("4. full-throttle g at 135 and 117 km/h: 0.64, 0.7; at 279 km/h 0.25", near(binAt(m.throttleG, 135) ?? Number.NaN, 0.64, 1e-4) && near(binAt(m.throttleG, 117) ?? Number.NaN, 0.7, 1e-4) && near(binAt(m.throttleG, 279) ?? Number.NaN, 0.25, 1e-4), JSON.stringify(m.throttleG));
  check("4. top speed", near(m.topSpeedKmh, Math.fround(V5), 1e-3), String(m.topSpeedKmh));
  check("4. rpm per m/s: 141.3 in 3rd (the 108 km/h half), 100.8 in 5th", near(m.rpmPerMs[5], RPM5, 1e-3) && m.rpmPerMs[3] !== undefined && m.rpmPerMs[2] === undefined, JSON.stringify(m.rpmPerMs));
  check("4. limiter 7899 rpm", m.limiterRpm === 7899, String(m.limiterRpm));
  check("4. the whole log: its length (to the end of its last sample), one sample each", near(m.lapDurationS, DRIVE_SECONDS, 1e-9) && m.samples === DRIVE_SECONDS * HZ && m.rateHz === HZ);
  const dEnd = m.trace[m.trace.length - 1].d;
  let dWant = 0;
  for (let k = 1; k < m.trace.length; k++) dWant += ((m.trace[k].v + m.trace[k - 1].v) / 2 / 3.6) * (1 / HZ);
  check("4. the trace: distance by trapezoids, pedals 0..100, gears", near(dEnd, dWant, 1e-6) && m.trace[0].d === 0 && near(m.trace[45].thr, 40, 1e-9) && near(m.trace[260].brk, 85, 1e-9) && m.trace[260].gear === 4 && m.trace[200].gear === 5);

  // The third-gear segment alone, as a lap range: exactly 141.3 rpm per m/s
  const third = extractTelemetryMetrics(log, { startS: 7, endS: 8.95 });
  check("4. a lap range: 141.3 in 3rd, its length and samples", near(third.rpmPerMs[3], 141.3, 1e-3) && near(third.lapDurationS, 1.95, 1e-9) && third.samples === 40 && third.topSpeedKmh === 108, JSON.stringify(third.rpmPerMs));
  const json = toOpenF1Lap(third, "2026-12-14T10:00:00.000Z");
  check("4. as an OpenF1 lap for compare-real-lap.ts", json.lap.lap_duration === 1.95 && json.car_data.length === 40 && json.car_data[0].speed === 108 && json.car_data[0].throttle === 100 && json.car_data[0].n_gear === 3 && json.car_data[1].date === "2026-12-14T10:00:00.050Z");
  const noSpeed = (() => {
    try {
      extractTelemetryMetrics(parseMotecLd(writeLd({ channels: [{ name: "Engine RPM", unit: "rpm", freq: 1, type: "int32", raw: [1] }] })));
      return false;
    } catch (e) {
      return e instanceof MotecLdError && /no speed channel/.test(e.message);
    }
  })();
  check("4. no speed channel: refused", noSpeed);
});

run("5. compareAgainstBenchmark", () => {
  const gt3 = benchmarkForCar("amg-gt3")!;
  check("5. the GT3 benchmark is gt3-reference.ts' numbers", gt3.ref.lateralG === GT3_REF.lateralG && gt3.ref.brakingG === GT3_REF.brakingG && gt3.ref.throttleG === GT3_REF.throttleG && gt3.ref.rpmPerMs === GT3_REF.rpmPerMs && "value" in gt3.ref.limiterRpm! && gt3.ref.limiterRpm.value === GT3_REF.limiterRpm);
  check("5. classes and their cars", V4_CLASS_BENCHMARKS.map((b) => b.id).join() === "f1,gt3-gte,lmdh" && benchmarkForCar("lc26")?.id === "f1" && benchmarkForCar("lc25")?.id === "f1" && benchmarkForCar("porsche-911-rsr")?.id === "gt3-gte" && benchmarkForCar("ferrari-488-gte")?.id === "gt3-gte" && benchmarkForCar("bmw-m6-gt3")?.id === "gt3-gte" && benchmarkForCar("lc-lmdh")?.id === "lmdh" && benchmarkForCar("ka100") === undefined);
  check("5. F1 circuits and sources", ["las_vegas", "monaco", "spielberg", "monza"].every((c) => benchmarkForCar("lc26")!.circuits.includes(c)) && benchmarkForCar("lc26")!.sources.includes("openf1-json") && ["daytona", "sebring", "spa", "le_mans"].every((c) => benchmarkForCar("lc-lmdh")!.circuits.includes(c)));

  const m = extractTelemetryMetrics(parseMotecLd(writeLd({ channels: driveChannels() })));
  const rows = compareAgainstBenchmark(m, gt3.ref);
  const row = (metric: string, at?: number) => rows.find((r) => r.metric === metric && r.at === at);
  const lat99 = row("lateralG", 99)!;
  check("5. lateral g at 99: 1.8 vs 1.79, +0.56 %, passes", lat99 && near(lat99.deltaPct, ((1.8 - 1.79) / 1.79) * 100, 1e-6) && lat99.pass, JSON.stringify(lat99));
  check("5. braking at 189 and throttle at 135: exact", row("brakingG", 189)?.deltaPct === 0 && row("throttleG", 135)?.deltaPct === 0 && row("brakingG", 189)!.pass);
  check("5. gears and limiter", near(row("rpmPerMs", 5)!.deltaPct, 0, 0.01) && row("limiterRpm")!.deltaPct === 0 && row("limiterRpm")!.pass && row("rpmPerMs", 2) === undefined);
  check("5. top speed inside its range: 0 %, passes", row("topSpeedKmh")!.deltaPct === 0 && row("topSpeedKmh")!.pass && row("topSpeedKmh")!.note === "range 250–300");
  // Braked only at 189 km/h, flat out at 135 of the reference's throttle bins: no rows for the others
  check("5. bins the log has no samples of are left out", rows.filter((r) => r.metric === "brakingG").map((r) => r.at).join() === "189" && rows.filter((r) => r.metric === "throttleG").map((r) => r.at).join() === "135" && row("lateralG", 99) !== undefined);

  const bad = compareAgainstBenchmark({ lateralG: [[99, 1.4]], topSpeedKmh: 320, limiterRpm: 7000, rpmPerMs: { 3: 160 } }, gt3.ref);
  const badRow = (metric: string, at?: number) => bad.find((r) => r.metric === metric && r.at === at)!;
  check("5. too little grip: −21.8 %, fails", !badRow("lateralG", 99).pass && near(badRow("lateralG", 99).deltaPct, ((1.4 - 1.79) / 1.79) * 100, 1e-9));
  check("5. above the range: against its top, fails", !badRow("topSpeedKmh").pass && badRow("topSpeedKmh").reference === 300 && near(badRow("topSpeedKmh").deltaPct, (20 / 300) * 100, 1e-9));
  check("5. limiter and gear off: fail", !badRow("limiterRpm").pass && !badRow("rpmPerMs", 3).pass && bad.length === 4);
  const lmdh = compareAgainstBenchmark(m, benchmarkForCar("lc-lmdh")!.ref);
  check("5. this GT3 log against the LMDh envelope: top speed and limiter low, cornering low", lmdh.find((r) => r.metric === "topSpeedKmh")?.pass === false && lmdh.find((r) => r.metric === "peakLateralG")?.pass === false && lmdh.find((r) => r.metric === "limiterRpm")?.pass === true && benchmarkForCar("lc-lmdh")!.ref.maxSystemPowerKw === 500);
});

run("6. the CLI", () => {
  const tmp = mkdtempSync(join(tmpdir(), "lc-motec-"));
  const env = { ...process.env };
  const logs: string[] = [];
  const log = console.log;
  const capture = (fn: () => number): { code: number; out: string } => {
    logs.length = 0;
    console.log = (...a: unknown[]) => void logs.push(a.join(" "));
    try {
      return { code: fn(), out: logs.join("\n") };
    } finally {
      console.log = log;
    }
  };
  try {
    process.env.REALISM_REF = join(tmp, "none");
    delete process.env.MOTEC_DIR;
    const empty = capture(() => benchMain(["--list"]));
    check("6. --list with no logs: exit 0, every class, nothing found", empty.code === 0 && /Formula 1/.test(empty.out) && /GT3 \/ GTE/.test(empty.out) && /LMDh/.test(empty.out) && /0 log file\(s\) found/.test(empty.out) && /\(missing\)/.test(empty.out), empty.out.slice(-200));

    // One log under MOTEC_DIR, one OpenF1 lap under REALISM_REF/telemetry
    const motec = join(tmp, "motec");
    mkdirSync(join(motec, "spa"), { recursive: true });
    mkdirSync(join(tmp, "ref", "telemetry"), { recursive: true });
    const ld = join(motec, "spa", "spa_lmdh_run1.ld");
    writeFileSync(ld, writeLd({ vehicle: "LMDh", venue: "Spa", channels: driveChannels() }));
    writeFileSync(join(motec, "spa", "spa_lmdh_run1.ldx"), `<LDXFile><MarkerGroup Name="Beacons"><Marker Time="1000000"/><Marker Time="8000000"/><Marker Time="9900000"/></MarkerGroup></LDXFile>`);
    writeFileSync(join(tmp, "ref", "telemetry", "las-vegas_2026_Q.json"), "{}");
    process.env.MOTEC_DIR = motec;
    process.env.REALISM_REF = join(tmp, "ref");
    const found = discoverLocalTelemetry();
    check("6. discovery: the .ld (spa) and the OpenF1 lap (las_vegas), not the .ldx", found.length === 2 && found.some((f) => f.kind === "motec-ld" && f.circuit === "spa") && found.some((f) => f.kind === "openf1-json" && f.circuit === "las_vegas"), JSON.stringify(found));
    const listed = capture(() => benchMain(["--list"]));
    check("6. --list shows them under their classes", listed.code === 0 && /2 log file\(s\) found/.test(listed.out) && /spa_lmdh_run1\.ld/.test(listed.out) && /las-vegas_2026_Q\.json/.test(listed.out));

    const out = join(tmp, "lap.json");
    const gt3 = capture(() => benchMain(["--ld", ld, "--car", "amg-gt3", "--openf1-out", out]));
    const lap = JSON.parse(readFileSync(out, "utf8")) as ReturnType<typeof toOpenF1Lap>;
    check("6. --ld on a GT3: the fastest lap from the .ldx (lap 2, 1.9 s), its rows, exit 0 without --strict", gt3.code === 0 && /lap 2 1\.900 s/.test(gt3.out) && /rpmPerMs @3/.test(gt3.out) && /within tolerance/.test(gt3.out), gt3.out.slice(0, 400));
    check("6. --openf1-out wrote the lap", lap.lap.lap_duration === 1.9 && lap.car_data.length === 39);
    const strict = capture(() => benchMain(["--ld", ld, "--car", "lc-lmdh", "--lap", "1", "--strict"]));
    check("6. --strict against the LMDh envelope: exit 1", strict.code === 1 && /FAIL/.test(strict.out), strict.out.slice(-300));
    const usage = capture(() => benchMain(["--ld", ld, "--car", "ka100"]));
    check("6. a car with no benchmark: exit 2", usage.code === 2);

    // And as a process, with no logs anywhere
    const stdout = execFileSync(process.execPath, ["--import", "tsx", "scripts/physics/v4-telemetry-bench.ts", "--list"], { env: { ...env, REALISM_REF: join(tmp, "none"), MOTEC_DIR: "" }, encoding: "utf8" });
    check("6. the CLI as a process: --list exits 0", /0 log file\(s\) found/.test(stdout));
  } finally {
    console.log = log;
    process.env.REALISM_REF = env.REALISM_REF;
    if (env.REALISM_REF === undefined) delete process.env.REALISM_REF;
    if (env.MOTEC_DIR === undefined) delete process.env.MOTEC_DIR;
    else process.env.MOTEC_DIR = env.MOTEC_DIR;
    rmSync(tmp, { recursive: true, force: true });
  }
  const tracked = execFileSync("git", ["ls-files", "*.ld", "*.ldx", "**/*.ld", "**/*.ldx"], { encoding: "utf8" }).trim();
  check("6. no MoTeC log in the repository", tracked === "", tracked);
});

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} MoTeC parser and telemetry bench checks passed.`);
process.exit(failures ? 1 : 0);
