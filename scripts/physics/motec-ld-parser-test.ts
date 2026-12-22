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
 *  7. Real-world log shapes: `.ldx` sector beacons with the laps in Details, MoTeC CSV exports (the same numbers as
 *     the `.ld`), a lap's length from its beacons
 *  8. IMSA time cards, circuit numbers in the comparison, venue names to circuits, what discovery takes for a log,
 *     and the CLI on a CSV, a time cards file and the ~/Downloads bundle
 *  9. The v2 bundle: Sebring and dry Road America windows, the Le Mans top speed, chequered-flag laps, v2 looked in
 *     ahead of v1
 *
 * Every fixture is made up here: no third-party telemetry is read or kept.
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
  lapRangesFromLdx,
  parseMotecCsv,
  parseMotecLd,
  parseMotecLdx,
  parseMotecLdxBeacons,
  resolveStandardChannels,
  toOpenF1Lap,
  type MotecDataType,
} from "./motec-ld-parser";
import {
  V4_CLASS_BENCHMARKS,
  benchmarkForCar,
  circuitOf,
  compareAgainstBenchmark,
  discoverLocalTelemetry,
  imsaTimeS,
  main as benchMain,
  parseImsaTimeCards,
  sniffTelemetry,
  summarizeImsaClasses,
  telemetryDirs,
} from "./v4-telemetry-bench";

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
  check("5. classes and their cars", V4_CLASS_BENCHMARKS.map((b) => b.id).join() === "f1-2026,f1-2025,gt3,gte,lmdh" && benchmarkForCar("lc26")?.id === "f1-2026" && benchmarkForCar("lc25")?.id === "f1-2025" && benchmarkForCar("porsche-911-rsr")?.id === "gte" && benchmarkForCar("ferrari-488-gte")?.id === "gte" && benchmarkForCar("bmw-m6-gt3")?.id === "gt3" && benchmarkForCar("lc-lmdh")?.id === "lmdh" && benchmarkForCar("ka100") === undefined);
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
    process.env.HOME = join(tmp, "home");
    delete process.env.MOTEC_DIR;
    const empty = capture(() => benchMain(["--list"]));
    check("6. --list with no logs: exit 0, every class, nothing found", empty.code === 0 && /Formula 1, 2026/.test(empty.out) && /Formula 1, 2025/.test(empty.out) && /\nGT3 \[gt3\]/.test(empty.out) && /\nGTE \[gte\]/.test(empty.out) && /LMDh/.test(empty.out) && /0 log file\(s\) found/.test(empty.out) && /\(missing\)/.test(empty.out), empty.out.slice(-200));

    // One log under MOTEC_DIR, one OpenF1 lap under REALISM_REF/telemetry
    const motec = join(tmp, "motec");
    mkdirSync(join(motec, "spa"), { recursive: true });
    mkdirSync(join(tmp, "ref", "telemetry"), { recursive: true });
    const ld = join(motec, "spa", "spa_lmdh_run1.ld");
    writeFileSync(ld, writeLd({ vehicle: "LMDh", venue: "Spa", channels: driveChannels() }));
    writeFileSync(join(motec, "spa", "spa_lmdh_run1.ldx"), `<LDXFile><MarkerGroup Name="Beacons"><Marker Time="1000000"/><Marker Time="8000000"/><Marker Time="9900000"/></MarkerGroup></LDXFile>`);
    writeFileSync(join(tmp, "ref", "telemetry", "las-vegas_2026_Q.json"), `{"lap":{},"car_data":[]}`);
    // JSON that is no OpenF1 lap, and a CSV of nothing known: not logs
    writeFileSync(join(tmp, "ref", "telemetry", "monaco_notes.json"), `{"notes":1}`);
    writeFileSync(join(tmp, "ref", "telemetry", "monaco_setup.csv"), "a,b\n1,2\n");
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
    const stdout = execFileSync(process.execPath, ["--import", "tsx", "scripts/physics/v4-telemetry-bench.ts", "--list"], { env: { ...env, REALISM_REF: join(tmp, "none"), MOTEC_DIR: join(tmp, "nonexistent"), HOME: join(tmp, "home") }, encoding: "utf8" });
    check("6. the CLI as a process: --list exits 0", /0 log file\(s\) found/.test(stdout));
  } finally {
    console.log = log;
    process.env.REALISM_REF = env.REALISM_REF;
    if (env.REALISM_REF === undefined) delete process.env.REALISM_REF;
    if (env.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = env.HOME;
    if (env.MOTEC_DIR === undefined) delete process.env.MOTEC_DIR;
    else process.env.MOTEC_DIR = env.MOTEC_DIR;
    rmSync(tmp, { recursive: true, force: true });
  }
  const tracked = execFileSync("git", ["ls-files", "*.ld", "*.ldx", "**/*.ld", "**/*.ldx"], { encoding: "utf8" }).trim();
  check("6. no MoTeC log in the repository", tracked === "", tracked);
});

// ---- real-world log shapes (all made up here)

/** An `.ldx` with these beacons (s) and Details strings */
const ldxXml = (beaconsS: readonly number[], details: Record<string, string> = {}) =>
  `<?xml version="1.0"?>\n<LDXFile Version="1.6"><Layers><Layer><MarkerBlock><MarkerGroup Name="Beacons" Index="3">${beaconsS
    .map((t, i) => `<Marker Version="100" ClassName="BCN" Name="Manual.${i}" Flags="77" Time="${(t * 1e6).toFixed(2)}"/>`)
    .join("")}</MarkerGroup></MarkerBlock></Layer></Layers><Details>${Object.entries(details)
    .map(([k, v]) => `<String Id="${k}" Value="${v}"/>`)
    .join("")}</Details></LDXFile>`;

/** The drive's columns, every channel at HZ and exact as float32: one .ld and one CSV can hold the same numbers */
function driveColumns(): { name: string; unit: string; values: number[] }[] {
  const cols = { kmh: [] as number[], lat: [] as number[], lon: [] as number[], thr: [] as number[], brk: [] as number[], rpm: [] as number[], gear: [] as number[] };
  for (const seg of SEGS) {
    for (let i = 0; i < seg.s * HZ; i++) {
      cols.kmh.push(Math.fround(seg.kmh));
      cols.lat.push(Math.fround(seg.lat));
      cols.lon.push(Math.fround(seg.lon));
      cols.thr.push(seg.thr);
      cols.brk.push(seg.brk);
      cols.rpm.push(seg.rpm);
      cols.gear.push(seg.gear);
    }
  }
  return [
    { name: "Ground Speed", unit: "km/h", values: cols.kmh },
    { name: "G Force Lat", unit: "G", values: cols.lat },
    { name: "G Force Long", unit: "G", values: cols.lon },
    { name: "Throttle Pos", unit: "%", values: cols.thr },
    { name: "Brake Pos", unit: "%", values: cols.brk },
    { name: "Engine RPM", unit: "rpm", values: cols.rpm },
    { name: "Gear", unit: "", values: cols.gear },
  ];
}

interface CsvSpec {
  venue?: string;
  beacons?: readonly number[];
  rate?: number;
  format?: string;
  /** Changes the data lines before they are joined */
  rows?: (rows: string[]) => string[];
}

/** A MoTeC CSV export of the drive: metadata, names, units, then a row a sample */
function writeCsv(spec: CsvSpec = {}): string {
  const cols = driveColumns();
  const rate = spec.rate ?? HZ;
  const n = cols[0].values.length;
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const meta = [
    [spec.format ?? "MoTeC CSV File"].map(q).join(","),
    ["Venue", spec.venue ?? "Valencia"],
    ["Vehicle", "Test GT3"],
    ["Driver", "Test Driver"],
    ["Device", "Synthetic"],
    ["Comment", "Lap 1 (7.500s)"],
    ["Date", "14/12/2026"],
    ["Time", "10:42:00"],
    ["Sample Rate", rate.toFixed(3), "Hz"],
    ["Duration", (n / rate).toFixed(3), "s"],
    ["Beacon Markers", ...(spec.beacons ?? [5, 12.5]).map((b) => b.toFixed(3))],
  ].map((r) => (typeof r === "string" ? `"Format",${r}` : r.map(q).join(",")));
  let rows = Array.from({ length: n }, (_, k) => [(k / rate).toFixed(6), ...cols.map((c) => String(c.values[k]))].join(","));
  if (spec.rows) rows = spec.rows(rows);
  return [...meta, "", ["Time", ...cols.map((c) => c.name)].map(q).join(","), ["s", ...cols.map((c) => c.unit)].map(q).join(","), "", ...rows, ""].join("\r\n");
}

const throwsMatch = (fn: () => unknown, re: RegExp): { ok: boolean; msg: string } => {
  try {
    fn();
    return { ok: false, msg: "did not throw" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: re.test(msg), msg };
  }
};

run("7. real-world log shapes: .ldx Details, MoTeC CSV, lap lengths", () => {
  // A one-lap log: beacons at the line, the two splits and the line again; Details say one lap
  const one = parseMotecLdx(ldxXml([0, 17.25, 47.5, 67.75], { "Total Laps": "1", "Fastest Time": "1:07.750", "Fastest Lap": "1" }));
  check("7. .ldx Details: total laps, fastest time (m:ss) and lap", one.totalLaps === 1 && one.fastestTimeS === 67.75 && one.fastestLapNumber === 1 && one.beacons.length === 4 && one.details["Total Laps"] === "1", JSON.stringify(one));
  const oneLaps = lapRangesFromLdx(one);
  check("7. sector beacons and 1 lap in Details: one lap, line to line (not the 17.25 s first sector)", oneLaps.length === 1 && oneLaps[0].startS === 0 && oneLaps[0].endS === 67.75 && fastestLap(oneLaps)?.lap === 1, JSON.stringify(oneLaps));
  const two = lapRangesFromLdx(parseMotecLdx(ldxXml([0, 20, 45, 65, 85, 110, 130.5], { "Total Laps": "2" })));
  check("7. two laps of three sectors each: two laps, the first the faster", two.length === 2 && two[0].endS === 65 && two[1].startS === 65 && two[1].endS === 130.5 && fastestLap(two)?.lap === 1, JSON.stringify(two));
  const ftOnly = lapRangesFromLdx(parseMotecLdx(ldxXml([0, 17.25, 47.5, 67.75], { "Fastest Time": "1:07.750" })));
  check("7. no lap count, a fastest time only the whole span matches: one lap", ftOnly.length === 1 && ftOnly[0].endS === 67.75, JSON.stringify(ftOnly));
  const gapLaps = lapRangesFromLdx(parseMotecLdx(ldxXml([0, 60, 121], { "Fastest Time": "1:00.000" })));
  check("7. a fastest time one gap matches: each gap a lap", gapLaps.length === 2 && fastestLap(gapLaps)?.lap === 1);
  check("7. as many laps as gaps, or a count that doesn't divide them: each gap a lap", lapRangesFromLdx(parseMotecLdx(ldxXml([0, 60, 121], { "Total Laps": "2" }))).length === 2 && lapRangesFromLdx(parseMotecLdx(ldxXml([0, 10, 20, 30, 40, 50], { "Total Laps": "2" }))).length === 5);
  check("7. one beacon, or none: no laps", lapRangesFromLdx(parseMotecLdx(ldxXml([5], { "Total Laps": "1" }))).length === 0 && lapRangesFromLdx(parseMotecLdx("<LDXFile/>")).length === 0);

  // A lap's length is its beacons' gap, not the samples inside it (one sample short)
  const ld = parseMotecLd(writeLd({ channels: driveChannels() }));
  const lap = extractTelemetryMetrics(ld, { startS: 2, endS: 5 });
  const tail = extractTelemetryMetrics(ld, { startS: DRIVE_SECONDS - 2, endS: DRIVE_SECONDS + 3 });
  check("7. a lap range's length: its beacons' (3 s; the samples from one beacon to the next, both in: 61); past the log's end: to the last sample's end", near(lap.lapDurationS, 3, 1e-12) && lap.samples === 61 && near(tail.lapDurationS, 2, 1e-9), `${lap.lapDurationS} ${lap.samples} ${tail.lapDurationS}`);

  // A MoTeC CSV export: quoting, a clock line that starts with "Time", CRLF
  const csv = parseMotecCsv(writeCsv({ venue: 'Circuit "Test", East' }));
  check("7. CSV metadata: a quoted venue with a comma and quotes, the clock line is not the header", csv.log.venue === 'Circuit "Test", East' && csv.log.vehicle === "Test GT3" && csv.log.time === "10:42:00" && csv.log.date === "14/12/2026" && csv.log.device.type === "Synthetic", JSON.stringify({ venue: csv.log.venue, time: csv.log.time }));
  check("7. CSV channels: the seven, their units, 20 Hz; Time is not one", csv.log.channels.length === 7 && csv.log.channel("Ground Speed")?.unit === "km/h" && csv.log.channels.every((c) => c.freq === HZ && c.dataType === "text") && csv.log.channel("Time") === undefined);
  check("7. CSV beacon markers", csv.beacons.join() === "5,12.5");
  // The same drive as a .ld (float32, every channel at 20 Hz): the same numbers
  const asLd = parseMotecLd(writeLd({ vehicle: "Test GT3", venue: "Valencia", channels: driveColumns().map((c) => ({ name: c.name, unit: c.unit, freq: HZ, type: "float32" as const, raw: c.values })) }));
  const fromLd = extractTelemetryMetrics(asLd);
  const fromCsv = extractTelemetryMetrics(csv.log);
  check("7. the CSV and the .ld of one drive measure the same", JSON.stringify(fromCsv) === JSON.stringify(fromLd) && near(binAt(fromCsv.lateralG, 99) ?? Number.NaN, 1.8, 1e-4) && fromCsv.limiterRpm === 7899 && near(fromCsv.lapDurationS, DRIVE_SECONDS, 1e-9));
  const csvLap = extractTelemetryMetrics(csv.log, { startS: 5, endS: 12.5 });
  check("7. a CSV lap from its beacon markers: 7.5 s", near(csvLap.lapDurationS, 7.5, 1e-12) && csvLap.samples === 151);

  const bad: [string, string, RegExp][] = [
    ["a row short of a field", writeCsv({ rows: (r) => r.map((x, k) => (k === 7 ? x.split(",").slice(0, -1).join(",") : x)) }), /line \d+ has 7 fields, the header 8/],
    ["text where a number goes", writeCsv({ rows: (r) => r.map((x, k) => (k === 3 ? x.replace(/,[^,]+$/, ",N/A") : x)) }), /"Gear": not a number \("N\/A"\)/],
    ["an uneven time step", writeCsv({ rows: (r) => r.filter((_, k) => k !== 40) }), /uneven time step at 1\.95 s/],
    ["a rate that is not whole", writeCsv({ rate: 20.5 }), /20\.5 Hz \(whole Hz only\)/],
    ["another program's CSV", writeCsv({ format: "Other CSV" }), /not a MoTeC export/],
    ["no channel header", `"Format","MoTeC CSV File"\r\n"Time","10:42:00"\r\n`, /no channel header/],
    ["one sample", writeCsv({ rows: (r) => r.slice(0, 1) }), /fewer than two samples/],
  ];
  for (const [name, text, re] of bad) {
    const r = throwsMatch(() => parseMotecCsv(text), re);
    check(`7. CSV refused: ${name}`, r.ok, r.msg);
  }
});

// ---- IMSA time cards, circuits, discovery

const IMSA_HEAD = "NUMBER; DRIVER_NUMBER; LAP_NUMBER; LAP_TIME; LAP_IMPROVEMENT; CROSSING_FINISH_LINE_IN_PIT; S1; S1_IMPROVEMENT; S2; S2_IMPROVEMENT; S3; S3_IMPROVEMENT; KPH; ELAPSED; HOUR;S1_LARGE;S2_LARGE;S3_LARGE;TOP_SPEED;DRIVER_NAME;PIT_TIME;CLASS;GROUP;TEAM;MANUFACTURER;FLAG_AT_FL;";
/** One lap's line: car, lap, time, pit ("B" or ""), sectors, kph, class, team, maker, flag */
const imsaRow = (num: string, lap: number, time: string, pit: string, s: [string, string, string], kph: number, cls: string, team: string, maker: string, flag = "GF") =>
  [num, 1, lap, time, 0, pit, s[0], 0, s[1], 0, s[2], 0, kph, "", "", "", "", "", "", "Test Driver", "", cls, "", team, maker, flag, ""].join(";");
const IMSA_TEXT = `﻿${[
  IMSA_HEAD,
  imsaRow("7", 1, "1:36.500", "", ["23.300", "45.600", "27.600"], 212.4, "GTP", "Team A", "Porsche"),
  imsaRow("7", 2, "1:35.900", "", ["23.250", "45.500", "27.150"], 213.8, "GTP", "Team A", "Porsche"),
  // Under yellow, and into the pit lane: faster sectors, both left out
  imsaRow("7", 3, "1:34.000", "", ["22.000", "44.000", "28.000"], 218.0, "GTP", "Team A", "Porsche", "FCY"),
  imsaRow("7", 4, "1:33.000", "B", ["22.500", "44.000", "26.500"], 220.0, "GTP", "Team A", "Porsche"),
  imsaRow("01", 1, "1:35.700", "", ["23.100", "45.400", "27.200"], 214.2, "GTP", "Team B", "Cadillac"),
  // A spin: over 1.25 × the best, not pace
  imsaRow("01", 2, "2:05.000", "", ["20.000", "70.000", "35.000"], 164.0, "GTP", "Team B", "Cadillac"),
  imsaRow("80", 1, "1:48.512", "", ["25.402", "50.611", "32.499"], 190.1, "GTD", "Team C", "Mercedes AMG"),
  imsaRow("80", 2, "", "", ["", "", ""], 0, "GTD", "Team C", "Mercedes AMG"),
  imsaRow("9", 1, "1:48.300", "", ["25.300", "50.400", "32.600"], 190.4, "GTDPRO", "Team D", "McLaren"),
].join("\r\n")}\r\n`;

run("8. IMSA time cards, circuit numbers, venues, discovery and the CLI", () => {
  check("8. lap times: m:ss, h:mm:ss, seconds; to the millisecond", imsaTimeS("1:48.512") === 108.512 && imsaTimeS("1:02:03.4") === 3723.4 && imsaTimeS("95.589") === 95.589 && Number.isNaN(imsaTimeS("")) && Number.isNaN(imsaTimeS("a:1")) && imsaTimeS("0:23.291") === 23.291);
  const laps = parseImsaTimeCards(IMSA_TEXT);
  check("8. time cards: a BOM, spaces in the header; a lap with no time left out", laps.length === 8 && laps[0].number === "7" && laps[0].lapTimeS === 96.5 && laps[0].sectorsS[2] === 27.6 && laps[3].inPit && laps[2].flag === "FCY" && laps[0].team === "Team A", JSON.stringify(laps[0]));
  check("8. Mercedes AMG as Mercedes-AMG", laps.find((l) => l.number === "80")?.manufacturer === "Mercedes-AMG");
  const r = throwsMatch(() => parseImsaTimeCards(IMSA_TEXT.replace("CLASS;", "KLASSE;")), /no CLASS column/);
  check("8. a time cards file without a column it needs: refused", r.ok, r.msg);
  const sum = summarizeImsaClasses(laps);
  const gtp = sum.find((c) => c.class === "GTP")!;
  check("8. classes in order", sum.map((c) => c.class).join() === "GTD,GTDPRO,GTP");
  check("8. GTP: the best green lap not into the pits (the yellow and pit laps are quicker), its car", gtp.bestLapS === 95.7 && gtp.bestCar === "#01 Cadillac" && gtp.laps === 3, JSON.stringify(gtp));
  check("8. GTP: best sectors of pace laps only, theoretical best their sum", gtp.bestSectorsS.join() === "23.1,45.4,27.15" && gtp.theoreticalBestS === 95.65, JSON.stringify(gtp.bestSectorsS));
  check("8. GTP: each maker's best", gtp.byMaker.Porsche?.lapTimeS === 95.9 && gtp.byMaker.Porsche.car === "#7" && gtp.byMaker.Cadillac?.lapTimeS === 95.7 && Object.keys(gtp.byMaker).length === 2);
  check("8. GTD and GTD Pro", sum[0].bestLapS === 108.512 && sum[0].bestCar === "#80 Mercedes-AMG" && sum[1].bestCar === "#9 McLaren");

  // Venue names and paths to circuits: whole words only
  const venues: [string, string | null][] = [
    ["Red Bull Ring", "spielberg"],
    ["Circuit de Monaco", "monaco"],
    ["Las Vegas Strip Circuit", "las_vegas"],
    ["Jeddah Corniche Circuit", "jeddah"],
    ["Daytona International Speedway", "daytona"],
    ["Watkins Glen International", "watkins_glen"],
    ["/logs/imsa_csv/2024_vir/time_cards.csv", "vir"],
    ["/logs/imsa_csv/2021_road_america_gtlm/time_cards.csv", "road_america"],
    ["2026_spielberg.csv", "spielberg"],
    ["virtual_test_day.ld", null],
    ["Nowhere Raceway", null],
  ];
  for (const [v, want] of venues) check(`8. circuitOf("${v}") = ${want}`, circuitOf(v) === want, String(circuitOf(v)));

  // The benchmark tables: real laps by circuit, each with its source
  const f26 = benchmarkForCar("lc26")!.ref.circuits!;
  const f25 = benchmarkForCar("lc25")!.ref.circuits!;
  const lapOf = (c: { lapTimeS?: { value: number } | { min: number; max: number } } | undefined) => (c?.lapTimeS && "value" in c.lapTimeS ? c.lapTimeS.value : Number.NaN);
  check("8. F1 2026 laps: Spielberg 66.113, Monaco 72.051, Las Vegas 93.893", lapOf(f26.spielberg) === 66.113 && lapOf(f26.monaco) === 72.051 && lapOf(f26.las_vegas) === 93.893);
  check("8. F1 2025 laps: Jeddah 87.294, Las Vegas 93.602, Monaco 69.954, Spielberg 63.971", lapOf(f25.jeddah) === 87.294 && lapOf(f25.las_vegas) === 93.602 && lapOf(f25.monaco) === 69.954 && lapOf(f25.spielberg) === 63.971);
  let tablesOk = true;
  for (const b of V4_CLASS_BENCHMARKS) {
    for (const [id, c] of Object.entries(b.ref.circuits ?? {})) {
      const w = c.lapTimeS;
      if (!b.circuits.includes(id) || !c.source || (!w && !c.topSpeedKmh) || (w && "min" in w && !(w.min < w.max))) tablesOk = false;
    }
  }
  check("8. every circuit entry: one of its class's circuits, a lap time (or a top speed), a source", tablesOk);
  check("8. GT3 keeps gt3-reference.ts as its g, gear and limiter numbers", benchmarkForCar("amg-gt3")!.ref.lateralG === GT3_REF.lateralG && benchmarkForCar("lc-gt3")!.ref.rpmPerMs === GT3_REF.rpmPerMs);

  // Circuit numbers in place of the class's, and the lap time
  const measured = { lapDurationS: 66.9, topSpeedKmh: 325, lateralG: [[171, 3.9]] as [number, number][], brakingG: [[279, 3.7]] as [number, number][], limiterRpm: 12400 };
  const atSpielberg = compareAgainstBenchmark(measured, benchmarkForCar("lc26")!.ref, "spielberg");
  const sRow = (m: string) => atSpielberg.find((x) => x.metric === m)!;
  check("8. at Spielberg: lap time against 66.113 (+1.19 %), passes, noted", sRow("lapTimeS").reference === 66.113 && near(sRow("lapTimeS").deltaPct, ((66.9 - 66.113) / 66.113) * 100, 1e-9) && sRow("lapTimeS").pass && sRow("lapTimeS").note === "spielberg");
  check("8. at Spielberg: top speed, g and limiter against that lap's", sRow("topSpeedKmh").reference === 329 && sRow("peakLateralG").reference === 4.01 && sRow("peakBrakingG").reference === 3.81 && sRow("limiterRpm").reference === 12474 && atSpielberg.every((x) => x.pass) && atSpielberg.length === 5);
  const slow = compareAgainstBenchmark({ ...measured, lapDurationS: 70 }, benchmarkForCar("lc26")!.ref, "spielberg");
  check("8. 3.9 s off the Spielberg lap: fails", slow.find((x) => x.metric === "lapTimeS")?.pass === false);
  const anywhere = compareAgainstBenchmark(measured, benchmarkForCar("lc26")!.ref);
  const monza = compareAgainstBenchmark(measured, benchmarkForCar("lc26")!.ref, "monza");
  check("8. no circuit, or one without numbers: the class's ranges, no lap time", anywhere.find((x) => x.metric === "lapTimeS") === undefined && anywhere.find((x) => x.metric === "topSpeedKmh")?.note === "range 275–365" && JSON.stringify(monza) === JSON.stringify(anywhere));
  const lmdh = benchmarkForCar("lc-lmdh")!.ref;
  const day = compareAgainstBenchmark({ lapDurationS: 96 }, lmdh, "daytona")[0];
  const dayOut = compareAgainstBenchmark({ lapDurationS: 98 }, lmdh, "daytona")[0];
  check("8. LMDh at Daytona: inside 94.633–97.368, and over it", day.metric === "lapTimeS" && day.pass && day.note === "daytona, range 94.633–97.368" && !dayOut.pass && dayOut.reference === 97.368, JSON.stringify([day, dayOut]));
  const gte = compareAgainstBenchmark({ lapDurationS: 101 }, benchmarkForCar("porsche-911-rsr")!.ref, "watkins_glen")[0];
  check("8. GTE at Watkins Glen: 1:41.0 inside its window", gte?.metric === "lapTimeS" && gte.pass);

  // What discovery takes for a log
  check("8. sniff: .ld, MoTeC CSV, time cards, OpenF1 JSON; not .ldx, weather or results CSVs, other JSON", sniffTelemetry("a.ld") === "motec-ld" && sniffTelemetry("a.ldx") === null && sniffTelemetry("a.csv", '"Format","MoTeC CSV File"\r\n') === "motec-csv" && sniffTelemetry("t.csv", IMSA_TEXT.slice(0, 200)) === "imsa-timecards" && sniffTelemetry("w.csv", "﻿TIME_UTC_SECONDS;TIME_UTC_STR;AIR_TEMP;") === null && sniffTelemetry("r.csv", "﻿POS;NUMBER;LAP;TIME;") === null && sniffTelemetry("x.json", '{"lap":{},"car_data":[]}') === "openf1-json" && sniffTelemetry("y.json", '{"targets":[]}') === null);
  const dirs = telemetryDirs({ MOTEC_DIR: "/m", REALISM_REF: "/r" }, "/h");
  check("8. where logs are looked for: MOTEC_DIR, REALISM_REF, then the ~/Downloads bundles; each once", dirs.join() === "/m,/r/motec,/r/telemetry,/h/Downloads/librecorsa-motec-telemetry-bundle-v2,/h/Downloads/librecorsa-motec-telemetry-bundle" && telemetryDirs({ MOTEC_DIR: "/h/Downloads/librecorsa-motec-telemetry-bundle", REALISM_REF: "/r" }, "/h").length === 4);

  // The CLI on a bundle laid out as the real one, in a made-up home
  const tmp = mkdtempSync(join(tmpdir(), "lc-bundle-"));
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
    const bundle = join(tmp, "home", "Downloads", "librecorsa-motec-telemetry-bundle");
    mkdirSync(join(bundle, "motec", "csv"), { recursive: true });
    mkdirSync(join(bundle, "imsa_csv", "2024_daytona"), { recursive: true });
    const csvPath = join(bundle, "motec", "csv", "2026_spielberg.csv");
    writeFileSync(csvPath, writeCsv({ venue: "Red Bull Ring" }));
    const cards = join(bundle, "imsa_csv", "2024_daytona", "time_cards.csv");
    writeFileSync(cards, IMSA_TEXT);
    writeFileSync(join(bundle, "imsa_csv", "2024_daytona", "weather.csv"), "﻿TIME_UTC_SECONDS;TIME_UTC_STR;AIR_TEMP;\r\n1;x;80;\r\n");
    process.env.HOME = join(tmp, "home");
    process.env.REALISM_REF = join(tmp, "none");
    delete process.env.MOTEC_DIR;
    const found = discoverLocalTelemetry();
    check("8. discovery in ~/Downloads: the CSV at Spielberg and the time cards at Daytona, not the weather", found.length === 2 && found.some((f) => f.kind === "motec-csv" && f.circuit === "spielberg") && found.some((f) => f.kind === "imsa-timecards" && f.circuit === "daytona"), JSON.stringify(found));
    const listed = capture(() => benchMain(["--list"]));
    check("8. --list: the logs under their classes, the time cards summed up", listed.code === 0 && /2 log file\(s\) found/.test(listed.out) && /IMSA time cards/.test(listed.out) && /GTP {5}best 1:35\.700 #01 Cadillac/.test(listed.out) && /Porsche 1:35\.900/.test(listed.out) && /spielberg {5}lap 1:06\.113 {2}#63, 2026 Austrian GP qualifying/.test(listed.out), listed.out.slice(0, 600));
    const onCsv = capture(() => benchMain(["--ld", csvPath, "--car", "lc26"]));
    check("8. --ld on a CSV: the lap from its beacon markers, Spielberg from its venue, the lap time row", onCsv.code === 0 && /lap 1 7\.500 s/.test(onCsv.out) && /circuit: spielberg, #63/.test(onCsv.out) && /FAIL {2}lapTimeS/.test(onCsv.out), onCsv.out.slice(0, 500));
    const other = capture(() => benchMain(["--ld", csvPath, "--car", "lc25", "--circuit", "monaco"]));
    check("8. --circuit over the venue", other.code === 0 && /circuit: monaco, #4, 2025 Monaco GP/.test(other.out) && /ref +69\.95/.test(other.out), other.out.slice(0, 500));
    const strict = capture(() => benchMain(["--ld", csvPath, "--car", "lc26", "--strict"]));
    check("8. --strict on a 7.5 s 'lap' of Spielberg: exit 1", strict.code === 1);
    const noLap = throwsMatch(() => capture(() => benchMain(["--ld", csvPath, "--car", "lc26", "--lap", "2"])), /lap 2: the log has 1 complete lap/);
    check("8. --lap past the log's laps: refused", noLap.ok, noLap.msg);
    const imsa = capture(() => benchMain(["--imsa", cards]));
    check("8. --imsa: each class's best and its makers'", imsa.code === 0 && /GTDPRO +best 1:48\.300 #9 McLaren/.test(imsa.out) && /GTD +best 1:48\.512 #80 Mercedes-AMG/.test(imsa.out), imsa.out);
    check("8. --imsa with no file: exit 2", capture(() => benchMain(["--imsa"])).code === 2);
    // With the bundle gone from ~/Downloads too
    process.env.HOME = join(tmp, "nobody");
    const none = capture(() => benchMain(["--list"]));
    check("8. --list with no bundle anywhere: exit 0", none.code === 0 && /0 log file\(s\) found/.test(none.out) && /librecorsa-motec-telemetry-bundle \(missing\)/.test(none.out));
  } finally {
    console.log = log;
    for (const k of ["HOME", "REALISM_REF", "MOTEC_DIR"] as const) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
    rmSync(tmp, { recursive: true, force: true });
  }
  const tracked = execFileSync("git", ["ls-files", "*time_cards*", "*librecorsa-motec-telemetry-bundle*", "*imsa_csv*"], { encoding: "utf8" }).trim();
  let csvs = "";
  try {
    csvs = execFileSync("git", ["grep", "-l", "-e", "MoTeC CSV File", "-e", "DRIVER_NUMBER; LAP_NUMBER", "--", "*.csv", "*.CSV"], { encoding: "utf8" }).trim();
  } catch {
    // git grep exits 1 when nothing matches
  }
  check("8. no telemetry export or time cards file in the repository", tracked === "" && csvs === "", tracked + csvs);
});


run("9. the v2 bundle: Sebring, dry Road America, Le Mans top speed, v2 before v1", () => {
  // Every IMSA track in the game, by class (GTP never raced at VIR)
  const imsa = ["daytona", "sebring", "road_america", "vir", "watkins_glen"];
  const has = (car: string) => imsa.filter((c) => benchmarkForCar(car)!.ref.circuits?.[c]?.lapTimeS !== undefined);
  check("9. GT3 (GTD Pro) and GTE (GTLM) at all five IMSA tracks, LMDh (GTP) at all but VIR", has("amg-gt3").join() === imsa.join() && has("porsche-911-rsr").join() === imsa.join() && has("lc-lmdh").join() === "daytona,sebring,road_america,watkins_glen", `${has("amg-gt3")} | ${has("porsche-911-rsr")} | ${has("lc-lmdh")}`);
  check("9. sebring among each IMSA class's circuits", ["amg-gt3", "porsche-911-rsr", "lc-lmdh"].every((car) => benchmarkForCar(car)!.circuits.includes("sebring")));
  const win = (car: string, c: string) => {
    const w = benchmarkForCar(car)!.ref.circuits?.[c]?.lapTimeS;
    return w && "min" in w ? `${w.min}-${w.max}` : "";
  };
  check("9. GTE windows: Sebring 113.761–117.28, Road America (dry) 120.625–123.655", win("ferrari-488-gte", "sebring") === "113.761-117.28" && win("ferrari-488-gte", "road_america") === "120.625-123.655", `${win("ferrari-488-gte", "sebring")} ${win("ferrari-488-gte", "road_america")}`);
  check("9. GT3 Sebring 117.527–121.115, LMDh Sebring 106.958–114.71", win("lc-gt3", "sebring") === "117.527-121.115" && win("lc-lmdh", "sebring") === "106.958-114.71");
  const ra = compareAgainstBenchmark({ lapDurationS: 122.0 }, benchmarkForCar("porsche-911-rsr")!.ref, "road_america")[0];
  check("9. a GTE 2:02.0 at Road America: inside the dry window", ra?.metric === "lapTimeS" && ra.pass && ra.note === "road_america, range 120.625–123.655");

  // Le Mans: top speed only, against the speed traps
  const lm = benchmarkForCar("lc-lmdh")!.ref.circuits!.le_mans;
  check("9. LMDh at Le Mans: 339 km/h ±3 %, no lap time, its source named", lm.lapTimeS === undefined && lm.topSpeedKmh !== undefined && "value" in lm.topSpeedKmh && lm.topSpeedKmh.value === 339 && lm.topSpeedKmh.tolPct === 3 && /Porsche 963 338\.9/.test(lm.source) && /Alpine A424 339\.1/.test(lm.source));
  const fast = compareAgainstBenchmark({ topSpeedKmh: 334, lapDurationS: 210 }, benchmarkForCar("lc-lmdh")!.ref, "le_mans");
  const slow = compareAgainstBenchmark({ topSpeedKmh: 325 }, benchmarkForCar("lc-lmdh")!.ref, "le_mans");
  check("9. 334 km/h at Le Mans passes (−1.5 %), 325 fails (−4.1 %); no lap time row", fast.length === 1 && fast[0].metric === "topSpeedKmh" && fast[0].pass && fast[0].note === "le_mans" && !slow[0].pass && near(slow[0].deltaPct, ((325 - 339) / 339) * 100, 1e-9), JSON.stringify(fast));
  const elsewhere = compareAgainstBenchmark({ topSpeedKmh: 325 }, benchmarkForCar("lc-lmdh")!.ref)[0];
  check("9. elsewhere the LMDh envelope (300–350) still holds", elsewhere.pass && elsewhere.note === "range 300–350");

  // Sebring by venue and by path
  const venues: [string, string | null][] = [
    ["Sebring International Raceway", "sebring"],
    ["/logs/imsa_csv/2024_sebring/time_cards.csv", "sebring"],
    ["/logs/imsa_csv/2021_sebring_gtlm/time_cards.csv", "sebring"],
    ["sebringx_test.ld", null],
  ];
  for (const [v, want] of venues) check(`9. circuitOf("${v}") = ${want}`, circuitOf(v) === want, String(circuitOf(v)));

  // A lap that ends at the chequered flag counts; one under a full course yellow does not
  const text = `﻿${[
    IMSA_HEAD,
    imsaRow("10", 4, "1:50.250", "", ["10.100", "69.800", "30.350"], 199.0, "GTP", "Team E", "Acura"),
    imsaRow("10", 5, "1:49.900", "", ["10.050", "69.600", "30.250"], 199.6, "GTP", "Team E", "Acura", "FF"),
    imsaRow("31", 5, "1:49.400", "", ["9.900", "69.400", "30.100"], 200.5, "GTP", "Team F", "Cadillac", "FCY"),
  ].join("\r\n")}\r\n`;
  const gtp = summarizeImsaClasses(parseImsaTimeCards(text))[0];
  check("9. a chequered-flag lap is a lap; a yellow one is not", gtp.bestLapS === 109.9 && gtp.bestCar === "#10 Acura" && gtp.laps === 2 && gtp.byMaker.Cadillac === undefined, JSON.stringify(gtp));

  // v2 is looked in ahead of v1, both after MOTEC_DIR and REALISM_REF
  const dirs = telemetryDirs({ MOTEC_DIR: "/m", REALISM_REF: "/r" }, "/h");
  check("9. where logs are looked for: MOTEC_DIR, REALISM_REF, then ~/Downloads v2, then v1", dirs.join() === "/m,/r/motec,/r/telemetry,/h/Downloads/librecorsa-motec-telemetry-bundle-v2,/h/Downloads/librecorsa-motec-telemetry-bundle", dirs.join());
  check("9. a MOTEC_DIR that is one of them is looked in once", telemetryDirs({ MOTEC_DIR: "/h/Downloads/librecorsa-motec-telemetry-bundle-v2", REALISM_REF: "/r" }, "/h").length === 4);
  const tmp = mkdtempSync(join(tmpdir(), "lc-bundle-v2-"));
  const env = { ...process.env };
  try {
    const home = join(tmp, "home");
    for (const [b, file] of [["librecorsa-motec-telemetry-bundle", "2021_sebring_gtlm"], ["librecorsa-motec-telemetry-bundle-v2", "2024_sebring"]]) {
      mkdirSync(join(home, "Downloads", b, "imsa_csv", file), { recursive: true });
      writeFileSync(join(home, "Downloads", b, "imsa_csv", file, "time_cards.csv"), text);
    }
    process.env.HOME = home;
    process.env.REALISM_REF = join(tmp, "none");
    delete process.env.MOTEC_DIR;
    const found = discoverLocalTelemetry();
    check("9. discovery: the v2 bundle's files come first, both at Sebring", found.length === 2 && /bundle-v2\/imsa_csv\/2024_sebring/.test(found[0].path) && /bundle\/imsa_csv\/2021_sebring_gtlm/.test(found[1].path) && found.every((f) => f.kind === "imsa-timecards" && f.circuit === "sebring"), JSON.stringify(found));
  } finally {
    for (const k of ["HOME", "REALISM_REF", "MOTEC_DIR"] as const) {
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
    rmSync(tmp, { recursive: true, force: true });
  }
});

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} MoTeC parser and telemetry bench checks passed.`);
process.exit(failures ? 1 : 0);
