/**
 * A garage setup as bytes, for the Rust sim (WASM worker or native sidecar) to read without parsing JSON.
 *
 * Little-endian, 16-byte header then one f32 per `ChassisSetup` field, in SETUP_WIRE_FIELDS order:
 *
 *   off size  field
 *     0   4   magic, 'LCS4' (0x3453434c, the bytes L C S 4)
 *     4   2   version (SETUP_WIRE_VERSION)
 *     6   2   field count (SETUP_WIRE_FIELDS.length)
 *     8   4   SETUP_WIRE_FIELDS_HASH: FNV-1a 32 of the field names joined by ",", so a reader can tell the order
 *    12   4   reserved, 0
 *    16  4·n  the fields, f32
 *
 * The values are clamped (`clampChassisSetup`) before they're written, and again when read: every value on the
 * wire is on its field's step, and the f32 rounding of a step like 0.01 comes back to the step exactly. The field list
 * is written out here, not taken from the type, so reordering the type can't move the wire: a new field goes at the
 * end with a new version.
 *
 * No DOM and no three.js.
 */
import { clampChassisSetup, type ChassisSetup } from "../car-setup";

export const SETUP_WIRE_MAGIC = 0x3453434c;
export const SETUP_WIRE_VERSION = 1;
export const SETUP_WIRE_HEADER_BYTES = 16;

/** Every ChassisSetup field, in wire order (the type's order as of version 1) */
export const SETUP_WIRE_FIELDS = [
  "frontWingClicks",
  "rearWingClicks",
  "rideHeightFrontMm",
  "rideHeightRearMm",
  "springFrontPct",
  "springRearPct",
  "arbFrontPct",
  "arbRearPct",
  "bumpFrontPct",
  "bumpRearPct",
  "fastBumpFrontPct",
  "fastBumpRearPct",
  "reboundFrontPct",
  "reboundRearPct",
  "fastReboundFrontPct",
  "fastReboundRearPct",
  "toeFrontDeg",
  "toeRearDeg",
  "brakePowerPct",
  "engineBrakingPct",
  "steerRatioDelta",
  "bumpStopRateFrontPct",
  "bumpStopRateRearPct",
  "bumpStopRangeFrontMm",
  "bumpStopRangeRearMm",
  "diffPreloadNm",
  "brakeDuctFront",
  "brakeDuctRear",
  "fuelDeltaKg",
  "heaveSpringFrontPct",
  "heaveSpringRearPct",
  "heavePackerFrontMm",
  "heavePackerRearMm",
  "cornerPackerFrontMm",
  "cornerPackerRearMm",
  "heaveBumpFrontPct",
  "heaveBumpRearPct",
  "heaveFastBumpFrontPct",
  "heaveFastBumpRearPct",
  "heaveReboundFrontPct",
  "heaveReboundRearPct",
  "heaveFastReboundFrontPct",
  "heaveFastReboundRearPct",
  "radiatorTapeSteps",
  "gearRatioSet",
  "tyreBlankets",
  "casterFrontDeg",
  "diffPowerPct",
  "diffCoastPct",
  "finalDrivePct",
  "turboBoostPct",
  "awdCentreLockPct",
  "chassisTorsionPct",
  "trackWidthFrontMm",
  "trackWidthRearMm",
  "heaveInerterFrontPct",
  "heaveInerterRearPct",
  "damperKneeFrontPct",
  "damperKneeRearPct",
  "diffRampPowerDeg",
  "diffRampCoastDeg",
] as const satisfies readonly (keyof ChassisSetup)[];

// Every field of the type is on the wire, once (a compile error otherwise)
type Missing = Exclude<keyof ChassisSetup, (typeof SETUP_WIRE_FIELDS)[number]>;
const allOnWire: [Missing] extends [never] ? true : Missing = true;
void allOnWire;

export const SETUP_WIRE_BYTES = SETUP_WIRE_HEADER_BYTES + SETUP_WIRE_FIELDS.length * 4;

/** FNV-1a (32-bit) of a string's UTF-16 code units (the names are ASCII) */
function fnv1a(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const SETUP_WIRE_FIELDS_HASH = fnv1a(SETUP_WIRE_FIELDS.join(","));

/**
 * Writes `setup` (clamped first: anything missing, NaN or out of range is made safe) into `out` at `offset`, or into a
 * new buffer. Returns the buffer
 */
export function encodeChassisSetupWire(setup: Partial<ChassisSetup> | unknown, out?: ArrayBuffer | SharedArrayBuffer, offset = 0): ArrayBuffer | SharedArrayBuffer {
  const buf = out ?? new ArrayBuffer(SETUP_WIRE_BYTES);
  if (offset < 0 || offset + SETUP_WIRE_BYTES > buf.byteLength) throw new RangeError(`a setup needs ${SETUP_WIRE_BYTES} bytes at ${offset}`);
  const clean = clampChassisSetup(setup);
  const dv = new DataView(buf, offset, SETUP_WIRE_BYTES);
  dv.setUint32(0, SETUP_WIRE_MAGIC, true);
  dv.setUint16(4, SETUP_WIRE_VERSION, true);
  dv.setUint16(6, SETUP_WIRE_FIELDS.length, true);
  dv.setUint32(8, SETUP_WIRE_FIELDS_HASH, true);
  dv.setUint32(12, 0, true);
  for (let i = 0; i < SETUP_WIRE_FIELDS.length; i++) dv.setFloat32(SETUP_WIRE_HEADER_BYTES + i * 4, clean[SETUP_WIRE_FIELDS[i]], true);
  return buf;
}

/** Reads a setup written by `encodeChassisSetupWire`, clamped. Throws on another format, version or field list */
export function decodeChassisSetupWire(buf: ArrayBuffer | SharedArrayBuffer | ArrayBufferView, offset = 0): ChassisSetup {
  const base = ArrayBuffer.isView(buf) ? buf.byteOffset + offset : offset;
  const bytes = ArrayBuffer.isView(buf) ? buf.buffer : buf;
  const avail = (ArrayBuffer.isView(buf) ? buf.byteOffset + buf.byteLength : bytes.byteLength) - base;
  if (offset < 0 || avail < SETUP_WIRE_HEADER_BYTES) throw new RangeError("setup wire: shorter than its header");
  const dv = new DataView(bytes, base, avail);
  if (dv.getUint32(0, true) !== SETUP_WIRE_MAGIC) throw new TypeError("setup wire: magic is not LCS4");
  if (dv.getUint16(4, true) !== SETUP_WIRE_VERSION) throw new TypeError(`setup wire: version ${dv.getUint16(4, true)}, want ${SETUP_WIRE_VERSION}`);
  if (dv.getUint16(6, true) !== SETUP_WIRE_FIELDS.length) throw new TypeError(`setup wire: ${dv.getUint16(6, true)} fields, want ${SETUP_WIRE_FIELDS.length}`);
  if (dv.getUint32(8, true) !== SETUP_WIRE_FIELDS_HASH) throw new TypeError("setup wire: another field order");
  if (dv.getUint32(12, true) !== 0) throw new TypeError("setup wire: reserved word is not 0");
  if (avail < SETUP_WIRE_BYTES) throw new RangeError(`setup wire: ${avail} bytes, want ${SETUP_WIRE_BYTES}`);
  const raw: Record<string, number> = {};
  for (let i = 0; i < SETUP_WIRE_FIELDS.length; i++) raw[SETUP_WIRE_FIELDS[i]] = dv.getFloat32(SETUP_WIRE_HEADER_BYTES + i * 4, true);
  return clampChassisSetup(raw);
}
