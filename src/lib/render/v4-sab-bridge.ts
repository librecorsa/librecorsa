/**
 * The V4 sim's shared buffer, as the renderer reads it: the triple-buffered `CarPoseFrame[20]` and the
 * `TrackSectorFluxBuffer` (src/lib/sim/transport/abi.ts), read once a display frame into records made once.
 *
 * - `pollPoses()` fills 20 `CarPoseSlot`s: the pose, the wheels, the brake discs' glow colour (`brakeDiscBlackbody`)
 *   and each wheel's spray rate.
 * - `pollFlux()` packs the 64 track sectors into one 64 × 4 RGBA float image (`TRACK_FLUX_*` rows below), the data
 *   of webgpu/track-flux.ts's `DataTexture`, or its compute pass's input on WebGPU.
 *
 * No DOM and no three.js: the WebGL players' bundle takes this file without the WebGPU chunk. Nothing here allocates
 * once constructed: the frames are read with `DataView` calls in place (StructView.get() isn't inlined, and a value
 * returned through a call that isn't inlined is boxed), and every record's arrays are typed arrays.
 */
import {
  CarPoseFrame,
  MAX_GRID_CARS,
  POSE_FLAG,
  SAB_FLUX_OFFSET,
  SAB_POSES_OFFSET,
  SAB_TOTAL_BYTES,
  SimSharedBufferView,
  TRACK_FLUX_SECTORS,
  TRIPLE_SECTIONS,
  TrackSectorEntry,
  TrackSectorFluxBuffer,
  type AbiBuffer,
  type AcquiredSlot,
} from "@/lib/sim/transport/abi";

// ---- brake discs

/**
 * A brake disc's glow (linear RGB, emissive: above 1 is brighter than white) at `tempC`, written into
 * `out[offset .. offset + 3)`. Black below 380 °C, a dull cherry red by 550 °C, a bright red-orange by 750 °C and a
 * yellow-white from 1000 °C. Between the keys each channel follows a smoothstep: continuous, with no kinks, and never
 * falling as the disc heats. Not finite: black.
 */
export function brakeDiscBlackbody(tempC: number, out: Float32Array | number[], offset = 0): void {
  let r = 0;
  let g = 0;
  let b = 0;
  if (tempC > GLOW_T[0] && Number.isFinite(tempC)) {
    let k = GLOW_KEYS - 1;
    for (let i = 1; i < GLOW_KEYS; i++) {
      if (tempC < GLOW_T[i]) {
        k = i;
        break;
      }
    }
    if (tempC >= GLOW_T[GLOW_KEYS - 1]) {
      r = GLOW_RGB[k * 3];
      g = GLOW_RGB[k * 3 + 1];
      b = GLOW_RGB[k * 3 + 2];
    } else {
      const x = (tempC - GLOW_T[k - 1]) / (GLOW_T[k] - GLOW_T[k - 1]);
      const s = x * x * (3 - 2 * x);
      const a = (k - 1) * 3;
      const c = k * 3;
      r = GLOW_RGB[a] + (GLOW_RGB[c] - GLOW_RGB[a]) * s;
      g = GLOW_RGB[a + 1] + (GLOW_RGB[c + 1] - GLOW_RGB[a + 1]) * s;
      b = GLOW_RGB[a + 2] + (GLOW_RGB[c + 2] - GLOW_RGB[a + 2]) * s;
    }
  }
  out[offset] = r;
  out[offset + 1] = g;
  out[offset + 2] = b;
}

/** The ramp's keys (°C) and their colours: black, dull cherry, bright red-orange, yellow-white, white-hot */
const GLOW_T = new Float64Array([380, 550, 750, 1000, 1200]);
const GLOW_RGB = new Float64Array([
  0, 0, 0,
  0.42, 0.035, 0.008,
  1.7, 0.48, 0.07,
  3.3, 2.3, 1.05,
  4.2, 3.6, 2.7,
]);
const GLOW_KEYS = 5;

// ---- spray

/** Spray particles a second for a wheel throwing one unit of `wheel_water_flux` (kg/s of water off the tread) */
export const SPRAY_PER_FLUX = 900;
/** A wheel's spray rate never passes this (particles a second) */
export const SPRAY_MAX_RATE = 2400;
/** Below this speed a wheel throws no spray (km/h) */
export const SPRAY_MIN_KMH = 8;

// ---- poses

export interface CarPoseSlot {
  /** `car_index` as the sim wrote it */
  carIndex: number;
  /** `POSE_FLAG.VALID` is set: the rest is this car's */
  valid: boolean;
  flags: number;
  /** World position (m), f64 */
  readonly pos: Float64Array;
  /** Orientation `[x, y, z, w]`, f64 */
  readonly quat: Float64Array;
  /** World velocity (m/s) */
  readonly vel: Float32Array;
  yawRate: number;
  steerAngle: number;
  speedKmh: number;
  trackS: number;
  rpm: number;
  throttle: number;
  brake: number;
  gear: number;
  activeAeroMode: number;
  diffuserVelMs: number;
  /** Per wheel, FL FR RL RR */
  readonly wheelSpinRad: Float32Array;
  readonly wheelHubY: Float32Array;
  readonly wheelSlipNorm: Float32Array;
  readonly wheelWaterFlux: Float32Array;
  readonly brakeDiscTempC: Float32Array;
  readonly surfaceCodes: Uint8Array;
  /** Each disc's glow, `[wheel][r, g, b]`: views over `brakeGlowFlat` */
  readonly brakeGlowRgb: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  /** The four glows back to back (12 floats), for one uniform upload */
  readonly brakeGlowFlat: Float32Array;
  /** Spray particles a second per wheel */
  readonly sprayEmitRate: Float32Array;
}

function newPoseSlot(): CarPoseSlot {
  const glow = new Float32Array(12);
  return {
    carIndex: 0,
    valid: false,
    flags: 0,
    pos: new Float64Array(3),
    quat: new Float64Array([0, 0, 0, 1]),
    vel: new Float32Array(3),
    yawRate: 0,
    steerAngle: 0,
    speedKmh: 0,
    trackS: 0,
    rpm: 0,
    throttle: 0,
    brake: 0,
    gear: 0,
    activeAeroMode: 0,
    diffuserVelMs: 0,
    wheelSpinRad: new Float32Array(4),
    wheelHubY: new Float32Array(4),
    wheelSlipNorm: new Float32Array(4),
    wheelWaterFlux: new Float32Array(4),
    brakeDiscTempC: new Float32Array(4),
    surfaceCodes: new Uint8Array(4),
    brakeGlowRgb: [glow.subarray(0, 3), glow.subarray(3, 6), glow.subarray(6, 9), glow.subarray(9, 12)],
    brakeGlowFlat: glow,
    sprayEmitRate: new Float32Array(4),
  };
}

// ---- the flux image

/** The flux image: one texel a sector along x, four rows */
export const TRACK_FLUX_WIDTH = TRACK_FLUX_SECTORS;
export const TRACK_FLUX_HEIGHT = 4;
/** Row 0: [rubber on the line, wetness on the line, wetness off it, marbles off it], each 0..1 */
export const TRACK_FLUX_ROW_SURFACE = 0;
/** Row 1: [track temperature (°C), standing water (mm), rain ripple energy 0..1, 1] */
export const TRACK_FLUX_ROW_WATER = 1;
/** Row 2: row 0 minus row 0 at the flux publish before: `previous + delta · blend` eases between publishes */
export const TRACK_FLUX_ROW_DELTA = 2;
/** Row 3: [1 for a sector the track has (0 past `sector_count`), the sector's centre along the lap 0..1, 0, 0] */
export const TRACK_FLUX_ROW_META = 3;
/** Standing water (mm) at which a surface counts as fully wet */
export const WET_FULL_MM = 1.5;

export interface TrackFluxMeta {
  /** The flux buffer's own sequence (`seq`) */
  seq: number;
  sectorCount: number;
  trackLengthM: number;
  rainIntensity: number;
  ambientTempC: number;
  baseTrackTempC: number;
  windX: number;
  windZ: number;
}

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);

// ---- offsets (bytes, within a struct)

const PF = CarPoseFrame.f;
const POSE_SIZE = CarPoseFrame.size;
const POSE_SLOT_STRIDE = TRIPLE_SECTIONS.pose.stride;
const FLUX_SLOT_STRIDE = TRIPLE_SECTIONS.flux.stride;
const FF = TrackSectorFluxBuffer.f;
const SF = TrackSectorEntry.f;
const SECTOR_SIZE = TrackSectorEntry.size;

/**
 * The renderer's side of the shared buffer. Give it the sim's `SharedArrayBuffer` (or a plain `ArrayBuffer` of the
 * same layout, or its `SimSharedBufferView`); call `pollPoses()` and `pollFlux()` once a display frame.
 */
export class V4RenderBridge {
  /** One record a grid slot, made once: `pollPoses()` writes into them */
  readonly poses: readonly CarPoseSlot[];
  /** Cars with `POSE_FLAG.VALID` at the last read */
  validCount = 0;
  /** The 64 × 4 RGBA flux image (`TRACK_FLUX_*`), made once: `pollFlux()` writes into it */
  readonly fluxTexels = new Float32Array(TRACK_FLUX_WIDTH * TRACK_FLUX_HEIGHT * 4);
  readonly fluxMeta: TrackFluxMeta = {
    seq: 0,
    sectorCount: 0,
    trackLengthM: 0,
    rainIntensity: 0,
    ambientTempC: 0,
    baseTrackTempC: 0,
    windX: 0,
    windZ: 0,
  };
  readonly stats = { posePolls: 0, poseUpdates: 0, fluxPolls: 0, fluxUpdates: 0, torn: 0 };

  private readonly sab: SimSharedBufferView;
  private readonly dv: DataView;
  private readonly taken: AcquiredSlot = { slot: 0, seq: 0 };
  private lastPoseSeq = 0;
  private lastFluxSeq = 0;
  /** Row 0 as the publish before left it, for row 2 */
  private readonly prevSurface = new Float32Array(TRACK_FLUX_WIDTH * 4);
  private fluxSeen = false;
  /** `fluxTexels` holds a whole frame (false after a dropped read) */
  private fluxClean = true;

  constructor(buffer: AbiBuffer | SimSharedBufferView) {
    if (buffer instanceof SimSharedBufferView) this.sab = buffer;
    else {
      if (buffer.byteLength < SAB_TOTAL_BYTES) throw new RangeError(`the shared buffer needs ${SAB_TOTAL_BYTES} bytes, got ${buffer.byteLength}`);
      this.sab = new SimSharedBufferView(buffer);
    }
    this.dv = this.sab.view;
    const poses: CarPoseSlot[] = [];
    for (let i = 0; i < MAX_GRID_CARS; i++) poses.push(newPoseSlot());
    this.poses = poses;
  }

  /** The sequence of the pose frame last read into `poses` (0 before the first) */
  get poseSeq(): number {
    return this.lastPoseSeq;
  }

  /**
   * Reads the newest pose frame into `poses`. True when the sim published since the last read; false when it hasn't
   * or before its first publish (nothing written), or when the writer overtook the read twice: then `poses` may hold
   * parts of two frames until the next publish is read.
   */
  pollPoses(): boolean {
    this.stats.posePolls++;
    const sab = this.sab;
    const taken = this.taken;
    if (!sab.acquire("pose", taken) || taken.seq === this.lastPoseSeq) return false;
    this.readPoses(SAB_POSES_OFFSET + taken.slot * POSE_SLOT_STRIDE);
    if (!sab.stillValid("pose", taken)) {
      this.stats.torn++;
      if (!sab.acquire("pose", taken)) return false;
      this.readPoses(SAB_POSES_OFFSET + taken.slot * POSE_SLOT_STRIDE);
      if (!sab.stillValid("pose", taken)) {
        this.stats.torn++;
        return false;
      }
    }
    this.lastPoseSeq = taken.seq;
    this.stats.poseUpdates++;
    return true;
  }

  /**
   * Reads the newest flux buffer into `fluxTexels` and `fluxMeta`. True when it was published since the last read;
   * false otherwise, as `pollPoses()` (after a twice-torn read the image may be torn until the next one; its deltas
   * then run from the last whole frame).
   */
  pollFlux(): boolean {
    this.stats.fluxPolls++;
    const sab = this.sab;
    const taken = this.taken;
    if (!sab.acquire("flux", taken) || taken.seq === this.lastFluxSeq) return false;
    // Row 0 as it stands is the previous publish's: keep it for the deltas. Not after a dropped read: the image then
    // holds a torn frame, and the last good row 0 is already kept. (A loop, not set(subarray()): a subarray is an object)
    if (this.fluxClean) {
      const prev = this.prevSurface;
      const texels = this.fluxTexels;
      for (let k = 0; k < prev.length; k++) prev[k] = texels[k];
    }
    this.readFlux(SAB_FLUX_OFFSET + taken.slot * FLUX_SLOT_STRIDE);
    if (!sab.stillValid("flux", taken)) {
      this.stats.torn++;
      if (!sab.acquire("flux", taken)) return false;
      this.readFlux(SAB_FLUX_OFFSET + taken.slot * FLUX_SLOT_STRIDE);
      if (!sab.stillValid("flux", taken)) {
        this.stats.torn++;
        this.fluxClean = false;
        return false;
      }
    }
    this.fluxClean = true;
    this.fluxSeen = true;
    this.lastFluxSeq = taken.seq;
    this.stats.fluxUpdates++;
    return true;
  }

  private readPoses(slotBase: number): void {
    const dv = this.dv;
    const poses = this.poses;
    let valid = 0;
    for (let car = 0; car < MAX_GRID_CARS; car++) {
      const b = slotBase + car * POSE_SIZE;
      const p = poses[car];
      const flags = dv.getUint32(b + PF.flags.offset, true);
      p.flags = flags;
      p.valid = (flags & POSE_FLAG.VALID) !== 0;
      if (p.valid) valid++;
      p.carIndex = dv.getUint16(b + PF.car_index.offset, true);
      for (let k = 0; k < 3; k++) p.pos[k] = dv.getFloat64(b + PF.pos.offset + k * 8, true);
      for (let k = 0; k < 4; k++) p.quat[k] = dv.getFloat64(b + PF.quat.offset + k * 8, true);
      for (let k = 0; k < 3; k++) p.vel[k] = dv.getFloat32(b + PF.vel.offset + k * 4, true);
      p.yawRate = dv.getFloat32(b + PF.yaw_rate.offset, true);
      p.steerAngle = dv.getFloat32(b + PF.steer_angle.offset, true);
      const kmh = dv.getFloat32(b + PF.speed_kmh.offset, true);
      p.speedKmh = kmh;
      p.trackS = dv.getFloat32(b + PF.track_s.offset, true);
      p.rpm = dv.getFloat32(b + PF.rpm.offset, true);
      p.throttle = dv.getFloat32(b + PF.throttle.offset, true);
      p.brake = dv.getFloat32(b + PF.brake.offset, true);
      p.gear = dv.getInt8(b + PF.gear.offset);
      p.activeAeroMode = dv.getUint8(b + PF.active_aero_mode.offset);
      p.diffuserVelMs = dv.getFloat32(b + PF.diffuser_vel_ms.offset, true);
      const sprayOn = kmh >= SPRAY_MIN_KMH;
      for (let w = 0; w < 4; w++) {
        const o = w * 4;
        p.wheelSpinRad[w] = dv.getFloat32(b + PF.wheel_spin_rad.offset + o, true);
        p.wheelHubY[w] = dv.getFloat32(b + PF.wheel_hub_y.offset + o, true);
        p.wheelSlipNorm[w] = dv.getFloat32(b + PF.wheel_slip_norm.offset + o, true);
        const flux = dv.getFloat32(b + PF.wheel_water_flux.offset + o, true);
        p.wheelWaterFlux[w] = flux;
        const disc = dv.getFloat32(b + PF.brake_disc_temp_c.offset + o, true);
        p.brakeDiscTempC[w] = disc;
        p.surfaceCodes[w] = dv.getUint8(b + PF.surface_codes.offset + w);
        brakeDiscBlackbody(disc, p.brakeGlowFlat, w * 3);
        const rate = sprayOn && flux > 0 ? flux * SPRAY_PER_FLUX : 0;
        p.sprayEmitRate[w] = rate < SPRAY_MAX_RATE ? rate : SPRAY_MAX_RATE;
      }
    }
    this.validCount = valid;
  }

  private readFlux(base: number): void {
    const dv = this.dv;
    const m = this.fluxMeta;
    const t = this.fluxTexels;
    const prev = this.prevSurface;
    m.seq = dv.getUint32(base + FF.seq.offset, true);
    const count = Math.min(dv.getUint32(base + FF.sector_count.offset, true), TRACK_FLUX_SECTORS);
    m.sectorCount = count;
    m.trackLengthM = dv.getFloat32(base + FF.track_length_m.offset, true);
    const rain = dv.getFloat32(base + FF.rain_intensity.offset, true);
    m.rainIntensity = rain;
    m.ambientTempC = dv.getFloat32(base + FF.ambient_temp_c.offset, true);
    const baseTemp = dv.getFloat32(base + FF.base_track_temp_c.offset, true);
    m.baseTrackTempC = baseTemp;
    m.windX = dv.getFloat32(base + FF.wind_xz_ms.offset, true);
    m.windZ = dv.getFloat32(base + FF.wind_xz_ms.offset + 4, true);
    const rain01 = clamp01(rain);
    const first = !this.fluxSeen;
    const r0 = TRACK_FLUX_ROW_SURFACE * TRACK_FLUX_WIDTH * 4;
    const r1 = TRACK_FLUX_ROW_WATER * TRACK_FLUX_WIDTH * 4;
    const r2 = TRACK_FLUX_ROW_DELTA * TRACK_FLUX_WIDTH * 4;
    const r3 = TRACK_FLUX_ROW_META * TRACK_FLUX_WIDTH * 4;
    for (let i = 0; i < TRACK_FLUX_SECTORS; i++) {
      const o = i * 4;
      if (i >= count) {
        // Past the track's sectors: nothing, and marked so
        for (let c = 0; c < 4; c++) {
          t[r0 + o + c] = 0;
          t[r1 + o + c] = 0;
          t[r2 + o + c] = 0;
          t[r3 + o + c] = 0;
        }
        continue;
      }
      const s = base + FF.sectors.offset + i * SECTOR_SIZE;
      const rubber = dv.getFloat32(s + SF.rubber.offset, true);
      const marbles = dv.getFloat32(s + SF.marbles.offset, true);
      const waterMm = dv.getFloat32(s + SF.water_depth_mm.offset, true);
      const ribbon = dv.getFloat32(s + SF.drying_ribbon.offset, true);
      const tempDelta = dv.getFloat32(s + SF.temp_delta_c.offset, true);
      const wetOff = clamp01(waterMm / WET_FULL_MM);
      // The drying ribbon is the share of the line the cars have dried
      const wetLine = wetOff * (1 - clamp01(ribbon));
      t[r0 + o] = clamp01(rubber);
      t[r0 + o + 1] = wetLine;
      t[r0 + o + 2] = wetOff;
      t[r0 + o + 3] = clamp01(marbles);
      t[r1 + o] = baseTemp + tempDelta;
      t[r1 + o + 1] = waterMm > 0 ? waterMm : 0;
      t[r1 + o + 2] = rain01 * wetOff;
      t[r1 + o + 3] = 1;
      for (let c = 0; c < 4; c++) t[r2 + o + c] = first ? 0 : t[r0 + o + c] - prev[o + c];
      t[r3 + o] = 1;
      t[r3 + o + 1] = (i + 0.5) / count;
      t[r3 + o + 2] = 0;
      t[r3 + o + 3] = 0;
    }
  }
}
