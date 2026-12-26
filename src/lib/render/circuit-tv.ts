import * as THREE from "three";
import { CamToolPlayback } from "../replay/camtool/playback";
import type { CamToolDocument, CamToolVec3 } from "../replay/camtool/types";
import { AIM_HEIGHT_M, ASPECT, authoredSources, CircuitCameraPlan, MIN_GLIMPSE_S, type Sight, type TvSource } from "../replay/circuit-cameras";
import { wireCameras } from "../replay/wire-cameras";
import { inDeadZone, type BuiltTrackData, type TracksideTvCameraDef } from "../track-data";
import { carJumped } from "./chase-camera";
import { underGround, type Holed, type SegmentOccluder } from "./segment-occluder";

/** A hit closer than this to the car's end of a sight line counts as clear (the car's own surroundings) */
const CAR_MARGIN_M = 6;
/** The first this much of a sight line is left out: what the camera itself stands on, or is mounted in */
const STAND_MARGIN_M = 1;
/** Sight lines to a car's flank and its roof, from the aim's height (m): either one clear and the car is in the picture */
const SIGHT_HEIGHTS_M = [0.15, 0.7] as const;
/** Behind leaves or wire the car is looked for along its length too (m from its middle), and this much of it shows */
const SIGHT_ALONG_M = [0, 1.5, -1.5] as const;
const SHOWS = 0.5;
/** The car is looked for this often along a stretch (m) */
const SIGHT_STEP_M = 20;
/**
 * A board or a wall beside the camera can take half the picture and still leave the car in view. It does where these
 * places are all behind it, from the car outwards on one side (of half the picture's width, at both heights of half its
 * height), nearer than this share of the way to the car. Leaves don't count: a road through a wood has them on both sides
 */
const HEM_ACROSS = [0.36, 0.6, 0.9] as const;
const HEM_UP = [0.1, 0.6] as const;
const HEM_REACH = 0.5;
/** The picture begins this far in front of the camera (m) */
const NEAR_PLANE_M = 0.12;
/**
 * Wire or a branch where the picture is no wider than this (m) hangs over the car like a curtain. Looked for where the car
 * is in the picture: this far from its middle (of half its width and height)
 */
const CURTAIN_M = 1;
const CURTAIN_ACROSS = [0, 0.13, -0.13, 0.26, -0.26] as const;
const CURTAIN_UP = [0, 0.12, -0.12] as const;
const SIGHTS: readonly Sight[] = ["blind", "hemmed", "clear"];
/** The game's own stations are numbered from here, past the circuit's cameras */
export const STATION_ID = 1000;
export const STATION_MIN_FOV_DEG = 3.5;
export const STATION_MAX_FOV_DEG = 42;
/**
 * Where nobody sees the car (a forest, a cutting), a camera at the roadside does: along the road itself nothing stands in
 * the way. Tried from the middle of the stretch, this far beside the road's edge and over it (m), and again in what is
 * left on either side of it, this many times
 */
export const ROADSIDE_ID = 2000;
const ROADSIDE_M: readonly (readonly [number, number])[] = [
  [2.5, 2.4],
  [1.2, 4.5],
  [6, 5],
];
const ROADSIDE_ROUNDS = 4;
/** In a wood whose leaves hang over the road no sight line is clear, but the car shows between them from close by: a
 *  camera for every so many seconds of it */
const LEAFY_S = 2.6;

const UP: Readonly<THREE.Vector3> = new THREE.Vector3(0, 1, 0);

/** One frame of the trackside TV cameras */
export interface TvShot {
  position: THREE.Vector3;
  /** Unit vector */
  look: THREE.Vector3;
  up: THREE.Vector3;
  fovDeg: number;
  /** Unit vector to the middle of the stretch it films: which way whoever stands beside it faces */
  facing: THREE.Vector3;
  /** The car it films, as drawn, and its velocity (m/s) */
  car: THREE.Vector3;
  velocity: THREE.Vector3;
  /** How far the picture is focused (m) */
  focusM: number;
  /** The camera on air: its id in the document, and its name */
  cameraId: number;
  cameraName: string;
  /** True on the first frame of a shot */
  cut: boolean;
}

/** What it needs to know of the followed car this frame */
export interface TvCar {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  /** Along the lap (m) */
  s: number;
  /** A car it is racing: kept in the picture with it while the two are close */
  beside?: THREE.Vector3 | null;
  inPit?: boolean;
  /** The picture's width over its height */
  aspect?: number;
}

/** A camera set to no depth of field is focused this far off (m): all of it is sharp */
const ALL_SHARP_M = 1e4;
/** Two cars this close (m) share the middle of the picture; from this far apart the followed one has it alone */
const BOTH_WITHIN_M = 28;
const BOTH_UNTIL_M = 80;
/** Room beyond the outer ends of the two cars (m) */
const BOTH_ROOM_M = 4.5;
/** Never opened wider than this for the second car (degrees) */
const BOTH_MAX_FOV_DEG = 42;

/**
 * The circuit's trackside TV cameras on air: the plan of replay/circuit-cameras.ts played by CamTool's own engine
 * (replay/camtool). It aims, zooms and trembles as an operator does, the same at any frame rate and replay speed.
 */
export class CircuitTv {
  private readonly plan: CircuitCameraPlan;
  private readonly authored: TvSource[];
  private stations: TvSource[] = [];
  private readonly seen = new Map<TvSource, Int8Array>();
  private readonly playback = new CamToolPlayback();
  private doc: CamToolDocument | null = null;
  /** The player's own cameras for this circuit, which play in the place of the plan's */
  private ownDoc: CamToolDocument | null = null;
  private readonly lengthM: number;
  private readonly lastCar = new THREE.Vector3();
  private primed = false;
  private onAir = -1;
  private lastReplayS: number | null = null;
  private clock = 0;
  private mode: CamToolDocument["interpolation_mode"] = "fixed";
  /** The cameras changed under a paused picture: it is taken again */
  private stale = false;
  private readonly car: CamToolVec3 = { x: 0, y: 0, z: 0 };
  private readonly out: TvShot = {
    position: new THREE.Vector3(),
    look: new THREE.Vector3(0, 0, 1),
    up: new THREE.Vector3(0, 1, 0),
    facing: new THREE.Vector3(0, 0, 1),
    car: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    fovDeg: 20,
    focusM: 50,
    cameraId: -1,
    cameraName: "",
    cut: false,
  };

  constructor(
    private readonly track: BuiltTrackData,
    cameras: readonly TracksideTvCameraDef[]
  ) {
    this.lengthM = track.totalLengthM;
    this.plan = new CircuitCameraPlan(track.samples, track.totalLengthM, track.pointToPoint?.startS);
    this.authored = [...authoredSources(cameras, track.totalLengthM), ...wireCameras(track.id)];
    this.playback.setMode("fixed");
  }

  /** The cameras playing; null on a lap nobody can film */
  get document(): CamToolDocument | null {
    return this.ownDoc ?? this.doc;
  }

  get own(): boolean {
    return this.ownDoc !== null;
  }

  /** Plays the player's own set of cameras (replay/camera-desk.ts), or the circuit's again. It may change as it plays */
  setOwn(doc: CamToolDocument | null): void {
    const mode = doc?.interpolation_mode ?? "fixed";
    if (doc !== this.ownDoc || mode !== this.mode) {
      this.mode = mode;
      this.playback.setMode(mode);
      this.reset();
    }
    this.ownDoc = doc && doc.pos.length > 0 ? doc : null;
    this.stale = true;
  }

  /** The game's own stations, for the stretches the circuit's cameras leave */
  setStations(stations: readonly TvSource[]): void {
    this.stations = [...stations];
    this.replan();
  }

  private replan(): void {
    this.doc = this.plan.document(this.sources(), this.sees);
  }

  private sources(): TvSource[] {
    return [...this.authored, ...this.stations];
  }

  private readonly sees = (source: TvSource, cell: number): Sight | null => {
    const seen = this.seen.get(source);
    if (this.noRoad(cell)) return "clear";
    // (past the reach it was looked along, nobody knows: it isn't sent there)
    return seen ? SIGHTS[Math.max(1, seen[cell]) - 1] : null;
  };

  /**
   * Finds out what each camera can see of its stretch, then plans the lap again on it: yields after each sight line, for
   * the caller to spread over idle time. `stations` are the game's own as its occlusion pass left them. Each may be given
   * as a dolly: it stands still in the middle of it when it sees its stretch from there too
   */
  *sightLines(occluder: SegmentOccluder, stations: readonly TvSource[]): Generator<void, void, void> {
    for (const source of this.authored) yield* this.look(source, occluder);
    const chosen: TvSource[] = [];
    for (const station of stations) {
      const mid = station.stand[station.stand.length >> 1];
      const still: TvSource = { ...station, stand: [mid] };
      yield* this.look(still, occluder);
      if (station.stand.length === 1 || this.share(still) >= 0.85) {
        chosen.push(still);
        continue;
      }
      yield* this.look(station, occluder);
      const better = this.share(station) > this.share(still) ? station : still;
      this.seen.delete(better === station ? still : station);
      chosen.push(better);
    }
    this.setStations(chosen);
    yield* this.roadside(occluder);
  }

  /** No car gets there: the line that closes a hill climb's loop */
  private noRoad(cell: number): boolean {
    const { pointToPoint } = this.track;
    return pointToPoint !== undefined && inDeadZone(pointToPoint, (cell % this.plan.cells) * this.plan.cellM);
  }

  /** Cameras by the road where the plan has none that sees the car */
  private *roadside(occluder: SegmentOccluder): Generator<void, void, void> {
    const { plan } = this;
    let id = ROADSIDE_ID;
    for (let round = 0; round < ROADSIDE_ROUNDS; round++) {
      const added: TvSource[] = [];
      for (const gap of plan.unseen(this.sources(), this.sees)) {
        const middle = gap.first + (gap.count >> 1);
        let best: TvSource | null = null;
        let most = 0;
        for (const [beside, up] of ROADSIDE_M) {
          for (const side of [1, -1]) {
            const at = this.besideRoad(middle, side, beside, up);
            const buried = underGround(occluder, at);
            yield;
            if (buried) continue;
            const source = this.roadsideSource(id, at, gap.first, gap.count);
            yield* this.look(source, occluder);
            const seen = this.seen.get(source)!;
            // What it sees without a break either side of itself
            let from = middle;
            let to = middle;
            while (from > gap.first && seen[(from - 1) % plan.cells] === 3) from--;
            while (to < gap.first + gap.count && seen[to % plan.cells] === 3) to++;
            this.seen.delete(source);
            if (to - from <= most) continue;
            if (best) this.seen.delete(best);
            most = to - from;
            best = this.roadsideSource(id, at, from, to - from);
            this.seen.set(best, seen);
          }
          if (most >= gap.count) break;
        }
        if (!best) continue;
        if (plan.lasts(Math.round(best.fromM / plan.cellM), most) < MIN_GLIMPSE_S) {
          this.seen.delete(best);
          continue;
        }
        added.push(best);
        id++;
      }
      if (added.length === 0) break;
      this.setStations([...this.stations, ...added]);
    }
    const last: TvSource[] = [];
    for (const { first, count } of plan.unseen(this.sources(), this.sees)) {
      const n = Math.max(1, Math.floor(plan.lasts(first, count) / LEAFY_S));
      const each = count / n;
      for (let i = 0; i < n; i++) {
        const [beside, up] = ROADSIDE_M[1];
        const source = this.roadsideSource(id++, this.besideRoad(first + Math.floor((i + 0.5) * each), i % 2 ? -1 : 1, beside, up), first + Math.round(i * each), Math.round(each));
        this.seen.set(source, new Int8Array(plan.cells).fill(1));
        last.push(source);
      }
    }
    if (last.length > 0) this.setStations([...this.stations, ...last]);
  }

  private sampleAt(cell: number): BuiltTrackData["samples"][number] {
    const { samples } = this.track;
    return samples[Math.round(((cell % this.plan.cells) / this.plan.cells) * samples.length) % samples.length];
  }

  private besideRoad(cell: number, side: number, beside: number, up: number): THREE.Vector3 {
    const { position, binormal, width } = this.sampleAt(cell);
    const out = (side * (width / 2 + beside)) / Math.max(1e-6, Math.hypot(binormal.x, binormal.z));
    return new THREE.Vector3(position.x + binormal.x * out, position.y + up, position.z + binormal.z * out);
  }

  private roadsideSource(id: number, at: THREE.Vector3, first: number, count: number): TvSource {
    const { cellM } = this.plan;
    return {
      id,
      name: "",
      authored: false,
      fromM: (first * cellM) % this.lengthM,
      toM: ((first + count) * cellM) % this.lengthM,
      stand: [{ x: at.x, y: at.y, z: at.z }],
      minFovDeg: STATION_MIN_FOV_DEG,
      maxFovDeg: STATION_MAX_FOV_DEG,
    };
  }

  /** Looks along a source's reach; `seen` keeps 0 for a cell not looked at, else 1 + its place in SIGHTS */
  private *look(source: TvSource, occluder: SegmentOccluder): Generator<void, void, void> {
    const { plan } = this;
    const seen = new Int8Array(plan.cells);
    const from = new THREE.Vector3();
    const start = new THREE.Vector3();
    const to = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const car: CamToolVec3 = { x: 0, y: 0, z: 0 };
    const stand: CamToolVec3 = { x: 0, y: 0, z: 0 };
    const { first, count } = plan.reach(source);
    const { fovDeg } = plan.lenses(source, first, count);
    const step = Math.max(1, Math.round(SIGHT_STEP_M / plan.cellM));
    let before = 0;
    for (let i = 0; ; i = Math.min(count - 1, i + step)) {
      const cell = (first + i) % plan.cells;
      plan.standAt(source, cell, stand);
      plan.carAt(cell, car);
      from.set(stand.x, stand.y, stand.z);
      let level = this.noRoad(cell) ? 3 : 1;
      let shown = 0;
      let leafy = false;
      const { tangent } = this.sampleAt(cell);
      for (const along of level === 3 ? [] : SIGHT_ALONG_M) {
        for (const up of SIGHT_HEIGHTS_M) {
          dir.subVectors(to.set(car.x, car.y + up, car.z).addScaledVector(tangent, along), from);
          const distance = dir.length();
          dir.divideScalar(Math.max(1e-6, distance));
          start.copy(from).addScaledVector(dir, STAND_MARGIN_M);
          const open = !occluder.blocked(start, dir, distance - STAND_MARGIN_M - CAR_MARGIN_M);
          yield;
          if (open) shown++;
          if (occluder.throughHole) leafy = true;
          else if (open) level = 3;
          if (level === 3) break;
        }
        // Nothing with holes in the way: it is seen or it isn't
        if (level === 3 || !leafy) break;
      }
      if (level === 1 && shown >= SHOWS * SIGHT_ALONG_M.length * SIGHT_HEIGHTS_M.length) level = 3;
      if (level === 3 && !this.noRoad(cell) && (yield* this.hemmed(from, to.set(car.x, car.y, car.z), fovDeg[i], occluder))) level = 2;
      seen[cell] = level;
      // Between two looks, the worse of them
      for (let j = i - 1; j > i - step && j > 0 && seen[(first + j) % plan.cells] === 0; j--) seen[(first + j) % plan.cells] = Math.min(before, level);
      before = level;
      if (i >= count - 1) break;
    }
    this.seen.set(source, seen);
  }

  /**
   * Whether something near the camera covers one side of the picture of a car at `to`, or hangs over the middle of it;
   * yields after each ray
   */
  private *hemmed(from: THREE.Vector3, to: THREE.Vector3, fovDeg: number, occluder: SegmentOccluder): Generator<void, boolean, void> {
    const look = to.clone().sub(from);
    const reach = look.length() * HEM_REACH - NEAR_PLANE_M;
    if (reach <= 0) return false;
    look.normalize();
    const right = new THREE.Vector3().crossVectors(look, UP).normalize();
    const up = new THREE.Vector3().crossVectors(right, look);
    const half = Math.tan((fovDeg * Math.PI) / 360);
    const start = new THREE.Vector3();
    const dir = new THREE.Vector3();
    /** Whether something covers this place in the picture (-1..1 either way) within `far` */
    const covered = (across: number, high: number, far: number, holed: Holed) => {
      dir.copy(look).addScaledVector(right, across * half * ASPECT).addScaledVector(up, high * half).normalize();
      return occluder.blocked(start.copy(from).addScaledVector(dir, NEAR_PLANE_M), dir, far, holed);
    };
    sides: for (const side of [-1, 1]) {
      for (const across of HEM_ACROSS) {
        for (const high of HEM_UP) {
          const open = !covered(side * across, high, reach, "solid");
          yield;
          if (open) continue sides;
        }
      }
      return true;
    }
    const near = Math.min(reach, CURTAIN_M / (2 * half * ASPECT));
    for (const across of CURTAIN_ACROSS) {
      for (const high of CURTAIN_UP) {
        const wire = covered(across, high, near, "wire") && !covered(across, high, near, "solid");
        yield;
        if (wire) return true;
        // (what has holes is a surface all the same: with none in the middle, none hangs there)
        if (across === 0 && high === 0 && !occluder.throughHole) return false;
      }
    }
    return false;
  }

  /** How much of what was looked at a source sees well (0..1) */
  private share(source: TvSource): number {
    let clear = 0;
    let looked = 0;
    for (const s of this.seen.get(source) ?? []) {
      if (s !== 0) looked++;
      if (s === 3) clear++;
    }
    return looked > 0 ? clear / looked : 0;
  }

  /** The car or the view moved elsewhere: the next frame starts a new shot */
  reset(): void {
    this.primed = false;
    this.lastReplayS = null;
  }

  /** The camera on air this frame; null when there is none. `replayS`: the replay's own clock, null while live */
  update(dt: number, car: TvCar, replayS: number | null): TvShot | null {
    const { out, playback } = this;
    const doc = this.document;
    if (!doc) return null;
    // The time the car has moved over, not the screen's: a paused replay holds the shot, slow motion keeps its framing
    const moved = replayS === null ? dt : this.lastReplayS === null ? 0 : Math.abs(replayS - this.lastReplayS);
    this.lastReplayS = replayS;
    this.clock = replayS ?? this.clock + dt;
    // Paused: the picture as it was, to the last tremble
    if (!this.stale && this.primed && this.onAir >= 0 && replayS !== null && moved === 0 && this.lastCar.distanceToSquared(car.position) < 1e-6) {
      out.cut = false;
      return out;
    }
    if (!this.primed || carJumped(this.lastCar, car.position, car.velocity, Math.max(dt, moved))) {
      playback.jumped();
      this.onAir = -1;
      this.primed = true;
    }
    this.stale = false;
    this.lastCar.copy(car.position);
    out.car.copy(car.position);
    out.velocity.copy(car.velocity);

    this.car.x = car.position.x;
    this.car.y = car.position.z;
    this.car.z = car.position.y + AIM_HEIGHT_M;
    const apart = car.beside ? car.beside.distanceTo(car.position) : Infinity;
    const both = car.beside ? 1 - THREE.MathUtils.smoothstep(apart, BOTH_WITHIN_M, BOTH_UNTIL_M) : 0;
    if (car.beside && both > 0) {
      this.car.x += (car.beside.x - car.position.x) * 0.5 * both;
      this.car.y += (car.beside.z - car.position.z) * 0.5 * both;
      this.car.z += (car.beside.y - car.position.y) * 0.5 * both;
    }
    const frame = playback.frame(doc, {
      trackPos: (((car.s / this.lengthM) % 1) + 1) % 1,
      car: this.car,
      inPitLane: car.inPit ?? false,
      replayRate: dt > 0 ? Math.min(4, moved / dt) : 0,
      dt: moved,
      clock: this.clock,
    });
    if (!frame.active) return null;
    out.position.set(frame.position.x, frame.position.z, frame.position.y);
    out.look.set(frame.look.x, frame.look.y, frame.look.z);
    out.up.set(frame.up.x, frame.up.y, frame.up.z);
    out.fovDeg = frame.fovDeg ?? out.fovDeg;
    if (car.beside && both > 0) out.fovDeg = Math.max(out.fovDeg, THREE.MathUtils.lerp(out.fovDeg, this.fovForBoth(car.position, car.beside, car.aspect ?? 16 / 9), both));
    if (frame.focusM !== null) out.focusM = frame.focusFactor > 0 ? frame.focusM : ALL_SHARP_M;
    const camera = doc.pos[frame.camera];
    out.cameraId = camera.id ?? frame.camera;
    out.cameraName = camera.name ?? "";
    out.cut = out.cameraId !== this.onAir;
    this.onAir = out.cameraId;
    if (out.cut) this.face(doc, frame.camera);
    return out;
  }

  /** The lens (degrees, upright) that has both cars in the picture from where the camera stands */
  private fovForBoth(a: THREE.Vector3, b: THREE.Vector3, aspect: number): number {
    const at = this.out.position;
    const ax = a.x - at.x;
    const az = a.z - at.z;
    const bx = b.x - at.x;
    const bz = b.z - at.z;
    const da = Math.max(1, Math.hypot(ax, az));
    const db = Math.max(1, Math.hypot(bx, bz));
    const between = Math.acos(THREE.MathUtils.clamp((ax * bx + az * bz) / (da * db), -1, 1));
    const across = Math.min(Math.PI * 0.8, between + 2 * Math.atan(BOTH_ROOM_M / Math.min(da, db)));
    return Math.min(BOTH_MAX_FOV_DEG, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(across / 2) / Math.max(0.4, aspect))));
  }

  private face(doc: CamToolDocument, camera: number): void {
    const from = doc.pos[camera].camera_in;
    const length = (doc.pos[(camera + 1) % doc.pos.length].camera_in - from + 1) % 1 || 1;
    const middle = this.plan.carAt(Math.round((from + length / 2) * this.plan.cells) % this.plan.cells, this.car);
    this.out.facing.set(middle.x, middle.y, middle.z).sub(this.out.position).setY(0).normalize();
  }
}
