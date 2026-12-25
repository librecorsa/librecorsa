import * as THREE from "three";
import { CamToolPlayback } from "../replay/camtool/playback";
import type { CamToolDocument, CamToolVec3 } from "../replay/camtool/types";
import { AIM_HEIGHT_M, authoredSources, CircuitCameraPlan, type TvSource } from "../replay/circuit-cameras";
import type { BuiltTrackData, TracksideTvCameraDef } from "../track-data";
import { carJumped } from "./chase-camera";
import type { SegmentOccluder } from "./segment-occluder";

/** A hit closer than this to the car's end of a sight line counts as clear (the car's own surroundings) */
const CAR_MARGIN_M = 6;
/** The first this much of a sight line is left out: what the camera itself stands on, or is mounted in */
const STAND_MARGIN_M = 1;
/** Sight lines to a car's flank and its roof, from the aim's height (m): either one clear and the car is in the picture */
const SIGHT_HEIGHTS_M = [0.15, 0.7] as const;
/** The car is looked for this often along a stretch (m) */
const SIGHT_STEP_M = 20;
/** The game's own stations are numbered from here, past the circuit's cameras */
export const STATION_ID = 1000;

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

  constructor(track: BuiltTrackData, cameras: readonly TracksideTvCameraDef[]) {
    this.lengthM = track.totalLengthM;
    this.plan = new CircuitCameraPlan(track.samples, track.totalLengthM);
    this.authored = authoredSources(cameras, track.totalLengthM);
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
    this.doc = this.plan.document([...this.authored, ...this.stations], (source, cell) => {
      const seen = this.seen.get(source)?.[cell] ?? 0;
      return seen === 0 ? null : seen > 0;
    });
  }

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
  }

  private *look(source: TvSource, occluder: SegmentOccluder): Generator<void, void, void> {
    const { plan } = this;
    const seen = new Int8Array(plan.cells);
    const from = new THREE.Vector3();
    const to = new THREE.Vector3();
    const dir = new THREE.Vector3();
    const car: CamToolVec3 = { x: 0, y: 0, z: 0 };
    const stand: CamToolVec3 = { x: 0, y: 0, z: 0 };
    const { first, count } = plan.reach(source);
    const step = Math.max(1, Math.round(SIGHT_STEP_M / plan.cellM));
    for (let i = 0; i < count; i += step) {
      const cell = (first + i) % plan.cells;
      plan.standAt(source, cell, stand);
      plan.carAt(cell, car);
      let clear = false;
      for (const up of SIGHT_HEIGHTS_M) {
        from.set(stand.x, stand.y, stand.z);
        dir.subVectors(to.set(car.x, car.y + up, car.z), from);
        const distance = dir.length();
        dir.divideScalar(Math.max(1e-6, distance));
        from.addScaledVector(dir, STAND_MARGIN_M);
        clear = !occluder.blocked(from, dir, distance - STAND_MARGIN_M - CAR_MARGIN_M);
        yield;
        if (clear) break;
      }
      for (let j = 0; j < step && i + j < count; j++) seen[(cell + j) % plan.cells] = clear ? 1 : -1;
    }
    this.seen.set(source, seen);
  }

  /** How much of what was looked at a source sees (0..1) */
  private share(source: TvSource): number {
    let clear = 0;
    let looked = 0;
    for (const s of this.seen.get(source) ?? []) {
      if (s !== 0) looked++;
      if (s > 0) clear++;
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
