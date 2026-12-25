/**
 * `.lcv3`: the Physics V3 differential-oracle checkpoint trace. A compact little-endian binary file the Rust side
 * (`lc-oracle`) reads and diffs channel by channel, with no JSON in the hot path.
 *
 * Layout (all integers u32 LE, all floats IEEE 754 f64 LE):
 *
 *   off  size  field
 *     0     4  magic "LCV3"
 *     4     4  version (1)
 *     8     8  fixed_dt_s (0.002: one record per 500 Hz fixed step)
 *    16     4  substeps per fixed step of the full-detail engine (4: the 2 kHz inner loop); a car stepped on fewer
 *              (an AI car on the lite tier) says so in its own `substeps` channel
 *    20     4  car_count
 *    24     4  frame_count
 *    28     4  channel_count (per car, per frame)
 *    32    32  scenario_id, ASCII, NUL-padded
 *    64     4  channel_table_bytes: the channel names, ASCII, joined by '\n' (no trailing '\n')
 *    68     4  data_offset: where the records start (8-byte aligned)
 *    72     …  channel table, then NUL padding up to data_offset
 *
 *   data_offset + ((frame · car_count + car) · channel_count + channel) · 8  →  f64
 *
 * Every record is written after the fixed step it describes. Every value is finite: no NaN or ∞ stands for "missing".
 * The file length is exactly data_offset + frame_count · car_count · channel_count · 8.
 */
import { createHash } from 'node:crypto';

export const LCV3_MAGIC = 'LCV3';
export const LCV3_VERSION = 1;
export const LCV3_FIXED_DT_S = 0.002;
export const LCV3_SUBSTEPS = 4;
const SCENARIO_ID_BYTES = 32;
const FIXED_HEADER_BYTES = 72;

export const WHEEL_TAGS = ['lf', 'rf', 'lr', 'rr'] as const;

/** Per-wheel channels, in record order, for each wheel LF, RF, LR, RR */
export const WHEEL_CHANNELS = [
  'slip_ratio',
  'slip_angle_rad',
  'fx_n',
  'fy_n',
  'fz_n',
  'mz_nm',
  'compression_m',
  'compression_vel_ms',
  'susp_force_n',
  'omega_rads',
  'grip_state',
] as const;

/**
 * The channels of one car's record, in order: the inputs the step ran on, then the causal chain the oracle diffs
 * (slip → corner force → suspension reaction → body pose / velocity / acceleration → rack torque), then drivetrain / aero
 */
export const LCV3_CHANNELS: readonly string[] = [
  // Segment of the scenario (each segment starts from its own reset) and time since the segment started (s)
  'seg',
  't_s',
  // Deterministic inputs applied this step
  'in_throttle',
  'in_brake',
  'in_steer',
  'in_water_mm',
  'in_drs_press',
  // Body (world frame; CG)
  'pos_x',
  'pos_y',
  'pos_z',
  'quat_x',
  'quat_y',
  'quat_z',
  'quat_w',
  'vel_x',
  'vel_y',
  'vel_z',
  'angvel_x',
  'angvel_y',
  'angvel_z',
  // Δvelocity / fixed_dt over this step (m/s², world)
  'accel_x',
  'accel_y',
  'accel_z',
  'lon_g',
  'lat_g',
  'speed_ms',
  // Per wheel
  ...WHEEL_TAGS.flatMap((w) => WHEEL_CHANNELS.map((c) => `${w}_${c}`)),
  // Steering rack
  'ffb_torque_norm',
  'lf_mz_rack_nm',
  'rf_mz_rack_nm',
  'lf_mz_twist_rack_nm',
  'rf_mz_twist_rack_nm',
  'lf_gyro_steer_nm',
  'rf_gyro_steer_nm',
  // Drivetrain and aero
  'gear',
  'rpm',
  'drs_open',
  'downforce_n',
  'drag_n',
  // The substeps this car ran in this fixed step and its AI physics tier (1 near, 2 mid, 3 kinematic rail; 1 = full)
  'substeps',
  'lod_tier',
];

export const LCV3_CHANNEL_INDEX: Readonly<Record<string, number>> = Object.fromEntries(LCV3_CHANNELS.map((c, i) => [c, i]));

export interface Lcv3Header {
  version: number;
  fixedDtS: number;
  substeps: number;
  carCount: number;
  frameCount: number;
  channelCount: number;
  scenarioId: string;
  channels: string[];
  dataOffset: number;
}

const align8 = (n: number) => (n + 7) & ~7;

/** Streams records into one buffer sized up front */
export class Lcv3Writer {
  private readonly buf: Buffer;
  private readonly view: DataView;
  private readonly dataOffset: number;
  private cursor: number;
  private written = 0;
  private readonly total: number;

  constructor(
    readonly scenarioId: string,
    readonly carCount: number,
    readonly frameCount: number,
    readonly channels: readonly string[] = LCV3_CHANNELS
  ) {
    if (!/^[\x20-\x7e]{1,32}$/.test(scenarioId)) throw new Error(`scenario id must be 1-32 printable ASCII chars: ${scenarioId}`);
    if (channels.some((c) => !/^[a-z0-9_]+$/.test(c))) throw new Error('channel names must be [a-z0-9_]+');
    const table = Buffer.from(channels.join('\n'), 'ascii');
    this.dataOffset = align8(FIXED_HEADER_BYTES + table.length);
    this.total = carCount * frameCount * channels.length;
    this.buf = Buffer.alloc(this.dataOffset + this.total * 8);
    this.view = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
    this.buf.write(LCV3_MAGIC, 0, 'ascii');
    this.view.setUint32(4, LCV3_VERSION, true);
    this.view.setFloat64(8, LCV3_FIXED_DT_S, true);
    this.view.setUint32(16, LCV3_SUBSTEPS, true);
    this.view.setUint32(20, carCount, true);
    this.view.setUint32(24, frameCount, true);
    this.view.setUint32(28, channels.length, true);
    this.buf.write(scenarioId, 32, SCENARIO_ID_BYTES, 'ascii');
    this.view.setUint32(64, table.length, true);
    this.view.setUint32(68, this.dataOffset, true);
    table.copy(this.buf, FIXED_HEADER_BYTES);
    this.cursor = this.dataOffset;
  }

  /** One car's record for the current frame (cars in order, frame after frame) */
  push(record: ArrayLike<number>): void {
    if (record.length !== this.channels.length) throw new Error(`record has ${record.length} values, want ${this.channels.length}`);
    if (this.written + record.length > this.total) throw new Error('more records than the header announced');
    const frame = Math.floor(this.written / (this.carCount * this.channels.length));
    for (let i = 0; i < record.length; i++) {
      const v = record[i];
      if (!Number.isFinite(v)) throw new Error(`${this.scenarioId}: non-finite ${this.channels[i]} = ${v} at frame ${frame}`);
      this.view.setFloat64(this.cursor, v, true);
      this.cursor += 8;
    }
    this.written += record.length;
  }

  finish(): Buffer {
    if (this.written !== this.total) throw new Error(`${this.scenarioId}: wrote ${this.written} of ${this.total} values`);
    return this.buf;
  }
}

export interface Lcv3Trace {
  header: Lcv3Header;
  /** Little-endian decoded values, [frame][car][channel] flattened */
  data: Float64Array;
  /** Value of a channel by name */
  get(frame: number, car: number, channel: string): number;
}

/** Parses and validates a trace; throws on any structural fault */
export function readLcv3(bytes: Uint8Array): Lcv3Trace {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < FIXED_HEADER_BYTES) throw new Error('lcv3: file shorter than the header');
  const magic = Buffer.from(bytes.subarray(0, 4)).toString('ascii');
  if (magic !== LCV3_MAGIC) throw new Error(`lcv3: bad magic ${JSON.stringify(magic)}`);
  const version = view.getUint32(4, true);
  if (version !== LCV3_VERSION) throw new Error(`lcv3: unsupported version ${version}`);
  const fixedDtS = view.getFloat64(8, true);
  const substeps = view.getUint32(16, true);
  const carCount = view.getUint32(20, true);
  const frameCount = view.getUint32(24, true);
  const channelCount = view.getUint32(28, true);
  const scenarioId = Buffer.from(bytes.subarray(32, 64)).toString('ascii').replace(/\0+$/, '');
  const tableBytes = view.getUint32(64, true);
  const dataOffset = view.getUint32(68, true);
  if (dataOffset !== align8(FIXED_HEADER_BYTES + tableBytes)) throw new Error('lcv3: data offset does not follow the channel table');
  const channels = Buffer.from(bytes.subarray(FIXED_HEADER_BYTES, FIXED_HEADER_BYTES + tableBytes)).toString('ascii').split('\n');
  if (channels.length !== channelCount) throw new Error(`lcv3: ${channels.length} channel names, header says ${channelCount}`);
  const n = frameCount * carCount * channelCount;
  if (bytes.byteLength !== dataOffset + n * 8) throw new Error(`lcv3: ${bytes.byteLength} bytes, want ${dataOffset + n * 8}`);
  const data = new Float64Array(n);
  for (let i = 0; i < n; i++) data[i] = view.getFloat64(dataOffset + i * 8, true);
  const index = Object.fromEntries(channels.map((c, i) => [c, i]));
  const header: Lcv3Header = { version, fixedDtS, substeps, carCount, frameCount, channelCount, scenarioId, channels, dataOffset };
  return {
    header,
    data,
    get(frame, car, channel) {
      const k = index[channel];
      if (k === undefined) throw new Error(`lcv3: no channel ${channel}`);
      return data[(frame * carCount + car) * channelCount + k];
    },
  };
}

export interface Lcv3Check {
  ok: boolean;
  problems: string[];
  nonFinite: number;
}

/** Structural and numeric checks of a parsed trace: the expected fixed step and substeps, every value finite */
export function verifyLcv3(trace: Lcv3Trace): Lcv3Check {
  const problems: string[] = [];
  const h = trace.header;
  if (h.fixedDtS !== LCV3_FIXED_DT_S) problems.push(`fixed_dt_s ${h.fixedDtS} != ${LCV3_FIXED_DT_S}`);
  if (h.substeps !== LCV3_SUBSTEPS) problems.push(`substeps ${h.substeps} != ${LCV3_SUBSTEPS}`);
  if (h.frameCount === 0 || h.carCount === 0) problems.push('empty trace');
  let nonFinite = 0;
  for (let i = 0; i < trace.data.length; i++) if (!Number.isFinite(trace.data[i])) nonFinite++;
  if (nonFinite) problems.push(`${nonFinite} non-finite values`);
  return { ok: problems.length === 0, problems, nonFinite };
}

export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
