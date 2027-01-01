/**
 * The trackside TV cameras of a circuit as a CamTool document (replay/camtool): which camera films which stretch of the
 * lap, how it zooms as the car goes by, and how far its aim leads the car.
 *
 * The cameras are the circuit's own, where its author placed them (track data `cameras`). A stretch they leave out, or
 * where theirs can't see the road, goes to the stations the game places itself (render/camera-rig.ts), and a shot too
 * short to watch goes to a neighbour. No DOM and no three.js in here.
 */
import { decodeFov, encodeFov } from "./camtool/fov";
import { interpolateSin } from "./camtool/interpolation";
import { newDocument } from "./camtool/data";
import { SMOOTHNESS } from "./camtool/tracking";
import type { CamToolCamera, CamToolDocument, CamToolKeyframe, CamToolVec3 } from "./camtool/types";

/** A place on the lap, evenly spaced from the start line (a BuiltTrackData sample) */
export interface LapPoint {
  position: Readonly<CamToolVec3>;
  tangent: Readonly<CamToolVec3>;
  optimalSpeedKmh: number;
}

/** A camera the plan can put on air. Places are in the world (y up) */
export interface TvSource {
  id: number;
  name: string;
  /** Placed by the circuit's author, for this stretch: goes before the game's own */
  authored: boolean;
  /** The stretch it is there for (m along the lap); a `toM` short of `fromM` is across the start line */
  fromM: number;
  toM: number;
  /** Where it stands: one place, or the points of a dolly, evenly spaced over its stretch */
  stand: readonly Readonly<CamToolVec3>[];
  minFovDeg: number;
  maxFovDeg: number;
  /** How much more than the car it shows: its picture is this many times as wide as another camera's (default 1) */
  loose?: number;
}

/** What a source sees at a cell of the lap: the car, the car with much of the picture behind something nearer, or no car */
export type Sight = "clear" | "hemmed" | "blind";
/** Null when that was not tested */
export type SightLines = (source: TvSource, cell: number) => Sight | null;

/** The lap is planned in steps about this long */
const CELL_M = 10;
/** A car further than this is not worth a shot, however long the lens: the shot starts when it gets nearer */
const MAX_SHOT_M = 450;
/** No shot is shorter than this, at the speed of the lap's own fast car */
const MIN_SHOT_S = 2;
/** But for one that no other camera can stand in for: then it may be as short as this */
export const MIN_GLIMPSE_S = 1;
/** A camera may lose the car for this long and still take a stretch over */
const LOST_S = 0.25;
/** In the middle of its own shot it may for longer: a post or a tree in passing is part of the picture */
const PASSING_S = 0.8;
/** A camera that sees less of its stretch than this is left out */
const MIN_CLEAR_SHARE = 0.6;
/** How much further than its stretch a camera is tested, for the shots it may take over from a neighbour (m) */
const REACH_MARGIN_M = 80;

/** The aim, over the road under the car (m) */
export const AIM_HEIGHT_M = 0.55;
/** How hard a car leaves a standing start (m/s²), over the whole of it */
const LAUNCH_MSS = 7;
/** A racing car, seen from the side and from the front (m) */
const CAR_LENGTH_M = 5.2;
const CAR_WIDTH_M = 2;
/** How much of the picture's width it takes up, coming at the camera and going past it */
const FRAME_SHARE_ENDS = 0.27;
const FRAME_SHARE_SIDE = 0.36;
export const ASPECT = 16 / 9;
/** Close to the road the lens opens at least this wide, whatever the circuit's file says: the car goes by in one piece */
const CLOSE_M = 25;
const CLOSE_MAX_FOV_DEG = 42;

/** Every camera can zoom in this far: the circuits' files stop at 5 degrees or wider, which leaves a far car a speck */
const LONGEST_LENS_DEG = 3;

/** A zoom keyframe is added while the lens is off by more than this (a ratio of picture sizes)... */
const ZOOM_TOLERANCE = 1.22;
/** ...up to this many, no closer together than an operator turns the ring (s) */
const MAX_ZOOM_KEYS = 6;
const MIN_ZOOM_S = 0.9;
/** The lens changes the picture's size by no more than this much a second (a natural log: 0.9 is ×2.5) */
const MAX_ZOOM_RATE = 0.9;

/** The room in front of the car: this share of the picture's width, and never more than this far along the road (m) */
const LEAD_SHARE = 0.09;
const MAX_LEAD_M = 4;
/** How long the mean of the car's last places is behind it (tracking.ts) */
const LAG_S = (SMOOTHNESS - 1) / 2 / 60;

/**
 * Every other place a dolly is keyframed at is this far on towards the next. CamTool's curve has a cubic to solve between
 * two keyframes, whose first term is all but nothing where they are evenly spaced: the camera then sticks and jumps
 */
const UNEVEN = 0.2;

/**
 * The operator's hands: the tremble of a shot that never zooms in past this field of view (degrees). One that does gets
 * less, as the longer lens shows every move that much larger: it moves the picture by at most 0.2 % of its height. A
 * fixed tremble moved it by 2 % through the longest lens, and CamTool's wander of the aim along the road
 * (`camera_offset_shake_strength`) swung the car across a third of the picture's height as it went by, 1.4 times a
 * second: the cameras looked as if they bounced
 */
const SHAKE = 0.35;
const SHAKE_FOV_DEG = 30;

/** What the plan gave every camera until January 2027, for the sets players made from it */
const OLD_SHAKE = 0.35;
const OLD_WANDER = 0.2;

/** A set made from the circuit's cameras of then, its bounce taken out: a camera whose player set either value keeps both */
export function withoutOldSway(doc: CamToolDocument): CamToolDocument {
  for (const camera of doc.pos) {
    if (camera.camera_shake_strength !== OLD_SHAKE || camera.camera_offset_shake_strength !== OLD_WANDER) continue;
    const lenses = camera.keyframes.flatMap(({ interpolation: { camera_fov: fov } }) => (fov ? [fov] : []));
    camera.camera_shake_strength = shakeFor(lenses);
    camera.camera_offset_shake_strength = 0;
  }
  return doc;
}

/** The tremble of a shot with these lenses (degrees) */
function shakeFor(fovDeg: readonly number[]): number {
  return (SHAKE * Math.min(SHAKE_FOV_DEG, ...fovDeg)) / SHAKE_FOV_DEG;
}

interface Run {
  source: TvSource;
  first: number;
  count: number;
}

export class CircuitCameraPlan {
  readonly cells: number;
  readonly cellM: number;
  private readonly seconds: Float64Array;

  /** `launchM`: where a hill climb's cars wait for their start, on a road that is driven once and from rest */
  constructor(
    private readonly lap: readonly LapPoint[],
    private readonly lengthM: number,
    private readonly launchM: number | null = null
  ) {
    this.cells = Math.max(12, Math.round(lengthM / CELL_M));
    this.cellM = lengthM / this.cells;
    this.seconds = Float64Array.from({ length: this.cells }, (_, c) => this.cellM / this.speedAt(c));
  }

  /** The cells a source may film, its stretch and a little either side: the ones worth testing its sight lines over */
  reach(source: TvSource): { first: number; count: number } {
    const margin = Math.ceil(REACH_MARGIN_M / this.cellM);
    const count = Math.min(this.cells, this.span(source) + 2 * margin);
    return { first: this.wrap(Math.round(source.fromM / this.cellM) - margin), count };
  }

  /** The car at a cell: on the centreline, at the height the cameras aim */
  carAt(cell: number, out: CamToolVec3 = { x: 0, y: 0, z: 0 }): CamToolVec3 {
    const { position } = this.pointAt(cell);
    out.x = position.x;
    out.y = position.y + AIM_HEIGHT_M;
    out.z = position.z;
    return out;
  }

  /** Where a source stands while the car is at a cell */
  standAt(source: TvSource, cell: number, out: CamToolVec3 = { x: 0, y: 0, z: 0 }): CamToolVec3 {
    const { stand } = source;
    const along = stand.length > 1 ? Math.min(1, Math.max(0, this.into(source, cell) / Math.max(1, this.span(source)))) * (stand.length - 1) : 0;
    const i = Math.min(stand.length - 1, Math.floor(along));
    const a = stand[i];
    const b = stand[Math.min(stand.length - 1, i + 1)];
    const w = along - i;
    out.x = a.x + (b.x - a.x) * w;
    out.y = a.y + (b.y - a.y) * w;
    out.z = a.z + (b.z - a.z) * w;
    return out;
  }

  /** The lap's cameras. Null when no source can film any of it */
  document(sources: readonly TvSource[], sees: SightLines = () => null): CamToolDocument | null {
    const runs = this.runs(sources, sees);
    if (runs.length === 0) return null;
    const doc = newDocument();
    doc.pos = runs.map((run) => this.camera(run, runs.length)).sort((a, b) => a.camera_in - b.camera_in);
    doc.next_camera_id = Math.max(...doc.pos.map((c) => c.id ?? 0)) + 1;
    return doc;
  }

  /** The stretches of the lap on which the camera on air can't see the car, longer than a thing in passing */
  unseen(sources: readonly TvSource[], sees: SightLines): { first: number; count: number }[] {
    return this.runs(sources, sees)
      .flatMap((run) => this.stretches(run.first, run.count, (cell) => sees(run.source, cell) === "blind"))
      .filter(({ first, count }) => this.lasts(first, count) > PASSING_S);
  }

  private stretches(first: number, count: number, counts: (cell: number) => boolean): { first: number; count: number }[] {
    const out: { first: number; count: number }[] = [];
    let n = 0;
    for (let i = 0; i <= count; i++) {
      if (i < count && counts(this.wrap(first + i))) n++;
      else if (n > 0) {
        out.push({ first: this.wrap(first + i - n), count: n });
        n = 0;
      }
    }
    return out;
  }

  private runs(sources: readonly TvSource[], sees: SightLines): Run[] {
    const near = (source: TvSource, cell: number) => this.distanceAt(source, cell) <= MAX_SHOT_M;
    const clear = (source: TvSource, cell: number) => (sees(source, cell) ?? "clear") === "clear";
    const good = (source: TvSource, cell: number) => near(source, cell) && clear(source, cell);
    const visible = (source: TvSource, cell: number) => near(source, cell) && sees(source, cell) !== "blind";
    const usable = sources.filter((source) => {
      let seen = 0;
      const span = Math.max(1, this.span(source));
      const first = Math.round(source.fromM / this.cellM);
      for (let i = 0; i < span; i++) if (clear(source, this.wrap(first + i))) seen++;
      return seen / span >= MIN_CLEAR_SHARE;
    });

    // The circuit's own first. Where two overlap, the one that came on last
    const owner: (TvSource | null)[] = Array.from({ length: this.cells }, (_, cell) => {
      let best: TvSource | null = null;
      let bestInto = Infinity;
      for (const source of usable) {
        if (!source.authored) continue;
        const into = this.into(source, cell);
        if (into >= 0 && into < Math.max(1, this.span(source)) && into < bestInto) {
          best = source;
          bestInto = into;
        }
      }
      return best;
    });
    // A camera doesn't go on air before it can see the car, nor stay on past it: the ends of its stretch it is blind to,
    // or too far from, are open again, and so is a stretch in the middle of it hidden for longer than a thing in passing
    for (const run of runsOf(owner)) {
      let from = 0;
      let to = run.count;
      while (from < to && !good(run.source, this.wrap(run.first + from))) from++;
      while (to > from && !good(run.source, this.wrap(run.first + to - 1))) to--;
      for (let i = 0; i < run.count; i++) if (i < from || i >= to) owner[this.wrap(run.first + i)] = null;
      for (const lost of this.stretches(run.first + from, to - from, (cell) => !good(run.source, cell)))
        if (this.lasts(lost.first, lost.count) > PASSING_S) for (let i = 0; i < lost.count; i++) owner[this.wrap(lost.first + i)] = null;
    }
    // Then whoever stands nearest: a neighbour that still sees the car, or one of the game's own
    const own = usable.filter((source) => !source.authored);
    for (let cell = 0; cell < this.cells; cell++) {
      if (owner[cell]) continue;
      let best: TvSource | null = null;
      let bestOff = Infinity;
      for (const source of own) {
        if (!good(source, cell)) continue;
        const off = Math.abs(this.into(source, cell) - this.span(source) / 2);
        if (off < bestOff) {
          best = source;
          bestOff = off;
        }
      }
      if (best && bestOff <= this.span(best)) owner[cell] = best;
    }
    // What is left nobody films well (a forest over the road, a cutting): whichever camera sees the car there from
    // nearest, however little it sees of the rest, and failing one the nearest there is
    for (const passes of [good, visible, () => true]) {
      for (let cell = 0; cell < this.cells; cell++) {
        if (owner[cell]) continue;
        let nearest = Infinity;
        for (const source of sources) {
          const distanceM = this.distanceAt(source, cell);
          if (distanceM < nearest && passes(source, cell)) {
            owner[cell] = source;
            nearest = distanceM;
          }
        }
      }
    }
    this.dropShort(owner, good);
    return runsOf(owner);
  }

  /**
   * No shot is over before it can be watched: a short one goes to the cameras either side when they see the car there,
   * else it runs on into theirs; one that can do neither stays short rather than hide the car
   */
  private dropShort(owner: (TvSource | null)[], good: (source: TvSource, cell: number) => boolean): void {
    const kept = new Set<string>();
    const keyOf = (run: Run) => `${run.source.id}:${run.first}:${run.count}`;
    for (let guard = 0; guard < this.cells; guard++) {
      const runs = runsOf(owner);
      if (runs.length <= 2) return;
      const short = runs.map((run) => ({ run, s: this.lasts(run.first, run.count) })).filter(({ run, s }) => s < MIN_SHOT_S && !kept.has(keyOf(run)));
      if (short.length === 0) return;
      const { run, s } = short.reduce((a, b) => (b.s < a.s ? b : a));
      const i = runs.indexOf(run);
      const before = runs[(i - 1 + runs.length) % runs.length];
      const after = runs[(i + 1) % runs.length];
      if (this.share(owner, run, before.source, after.source, good, 0)) continue;
      if (this.stretch(owner, run, before, after, good)) continue;
      if (this.share(owner, run, before.source, after.source, good, LOST_S)) continue;
      const seenS = this.lasts(run.first, run.count, (cell) => good(run.source, cell));
      if (s >= MIN_GLIMPSE_S && s - seenS <= LOST_S) kept.add(keyOf(run));
      else this.share(owner, run, before.source, after.source, good, Infinity);
    }
  }

  /** How long the car takes over a stretch, or over the cells of it that count (s) */
  lasts(first: number, count: number, counts: (cell: number) => boolean = () => true): number {
    let s = 0;
    for (let i = 0; i < count; i++) {
      const cell = this.wrap(first + i);
      if (counts(cell)) s += this.seconds[cell];
    }
    return s;
  }

  /**
   * Hands a stretch to the camera before it and the one after it, cut where the two see most of it, and between equals
   * where they are nearest; false when they lose the car for longer than `lostS`
   */
  private share(owner: (TvSource | null)[], { first, count }: Run, before: TvSource, after: TvSource, good: (source: TvSource, cell: number) => boolean, lostS: number): boolean {
    let cut = count;
    let lost = Infinity;
    let far = Infinity;
    for (let c = count; c >= 0; c--) {
      let l = 0;
      let d = 0;
      for (let i = 0; i < count; i++) {
        const cell = this.wrap(first + i);
        const source = i < c ? before : after;
        if (!good(source, cell)) l += this.seconds[cell];
        d += this.distanceAt(source, cell);
      }
      if (l < lost - 1e-9 || (l < lost + 1e-9 && d < far)) {
        lost = l;
        far = d;
        cut = c;
      }
    }
    if (lost > lostS) return false;
    for (let i = 0; i < count; i++) owner[this.wrap(first + i)] = i < cut ? before : after;
    return true;
  }

  /** Runs a shot on into its neighbours' until it is long enough, as far as it sees the car and leaves them long enough; false when it can't */
  private stretch(owner: (TvSource | null)[], run: Run, before: Run, after: Run, good: (source: TvSource, cell: number) => boolean): boolean {
    let from = run.first;
    let to = run.first + run.count;
    let s = this.lasts(from, run.count);
    const spare = [before, after].map((r) => this.lasts(r.first, r.count) - MIN_SHOT_S);
    while (s < MIN_SHOT_S) {
      const sides = [this.wrap(from - 1), this.wrap(to)].map((cell, side) => ({ cell, side, s: this.seconds[cell] })).filter((x) => x.s <= spare[x.side] && good(run.source, x.cell));
      if (sides.length === 0) return false;
      const next = sides.reduce((a, b) => (this.distanceAt(run.source, b.cell) < this.distanceAt(run.source, a.cell) ? b : a));
      spare[next.side] -= next.s;
      s += next.s;
      if (next.side === 0) from--;
      else to++;
    }
    for (let i = from; i < to; i++) owner[this.wrap(i)] = run.source;
    return true;
  }

  private camera(run: Run, runCount: number): CamToolCamera {
    const { source, first, count } = run;
    // Track positions of the shot, a lap back when it runs on across the start line (CamTool's way of storing one)
    const across = runCount > 1 && first + count > this.cells ? 1 : 0;
    const at = (i: number) => (first + i) / this.cells - across;

    const zoom = this.zoom(run);
    const keyframes: CamToolKeyframe[] = zoom.keys.map((i) => ({
      keyframe: at(i),
      interpolation: { camera_fov: zoom.fovDeg[i], tracking_offset: this.leadOffset(source, this.wrap(first + i), zoom.fovDeg[i]) },
    }));

    const place = (p: Readonly<CamToolVec3>) => ({ loc_x: p.x, loc_y: p.z, loc_z: p.y });
    if (source.stand.length === 1) Object.assign(keyframes[0].interpolation, place(source.stand[0]));
    else {
      // A dolly runs over its own stretch, wherever the shot begins and ends, and stands still past either end of it
      const start = this.into(source, first);
      const last = source.stand.length - 1;
      const key = (j: number, p: Readonly<CamToolVec3>) => keyframes.push({ keyframe: at((j / last) * this.span(source) - start), interpolation: place(p) });
      key(-1, source.stand[0]);
      for (let j = 0; j <= last; j++) {
        const a = source.stand[j];
        const b = source.stand[Math.min(last, j + 1)];
        const w = j % 2 === 1 && j < last ? UNEVEN : 0;
        key(j + w, { x: a.x + (b.x - a.x) * w, y: a.y + (b.y - a.y) * w, z: a.z + (b.z - a.z) * w });
      }
      key(last + 1, source.stand[last]);
      keyframes.sort((a, b) => a.keyframe - b.keyframe);
    }

    return {
      id: source.id,
      // (one that is only numbered goes by its place in the list)
      ...(/^(TV )?\d+$/.test(source.name) ? {} : { name: source.name }),
      camera_in: runCount > 1 ? first / this.cells : 0,
      camera_use_tracking_point: 1,
      tracking_strength_heading: 1,
      tracking_strength_pitch: 1,
      camera_shake_strength: shakeFor(zoom.keys.map((i) => zoom.fovDeg[i])),
      keyframes,
    };
  }

  /** The lens at each cell of a stretch filmed by one source (degrees, upright), and when the car is there (s) */
  lenses(source: TvSource, first: number, count: number): { fovDeg: number[]; clock: number[] } {
    const fovDeg: number[] = [];
    const clock: number[] = [];
    let t = 0;
    for (let i = 0; i < count; i++) {
      const cell = this.wrap(first + i);
      fovDeg.push(this.framing(source, cell));
      clock.push(t);
      t += this.seconds[cell];
    }
    // An operator sees the car coming: the lens is wide in time for it, and closes in again behind it
    for (let i = 1; i < count; i++) fovDeg[i] = Math.max(fovDeg[i], tighter(fovDeg[i - 1], clock[i] - clock[i - 1]));
    for (let i = count - 2; i >= 0; i--) fovDeg[i] = Math.max(fovDeg[i], tighter(fovDeg[i + 1], clock[i + 1] - clock[i]));
    return { fovDeg, clock };
  }

  /** The lens that frames the car at a cell */
  private framing(source: TvSource, cell: number): number {
    // No two cameras frame alike: some keep the car small in its corner, some fill the picture with it
    const variety = source.loose ?? 0.74 + 0.48 * ((source.id * 0.618034) % 1);
    const { distanceM, across } = this.lookAt(source, cell);
    const seenM = CAR_WIDTH_M + (CAR_LENGTH_M - CAR_WIDTH_M) * across;
    const widthM = (seenM / (FRAME_SHARE_ENDS + (FRAME_SHARE_SIDE - FRAME_SHARE_ENDS) * across)) * variety;
    const want = (2 * Math.atan(widthM / ASPECT / 2 / Math.max(1, distanceM)) * 180) / Math.PI;
    const widest = distanceM < CLOSE_M ? Math.max(source.maxFovDeg, CLOSE_MAX_FOV_DEG) : source.maxFovDeg;
    return Math.min(widest, Math.max(source.minFovDeg, want));
  }

  /** The lens over a shot: the field of view it wants at each cell, and the few it is keyframed at */
  private zoom({ source, first, count }: Run): { fovDeg: number[]; keys: number[] } {
    const { fovDeg, clock } = this.lenses(source, first, count);

    // Keyframes where the lens is furthest off, as CamTool will play it between the ones there are
    const keys = count > 1 ? [0, count - 1] : [0];
    const offBy = (i: number) => {
      const stored = interpolateSin(i, keys, keys.map((k) => encodeFov(fovDeg[k])))!;
      const size = (deg: number) => Math.tan((deg * Math.PI) / 360);
      return Math.abs(Math.log(size(decodeFov(stored)) / size(fovDeg[i])));
    };
    while (keys.length > 1 && keys.length < MAX_ZOOM_KEYS) {
      let worst = -1;
      let worstOff = Math.log(ZOOM_TOLERANCE);
      for (let i = 1; i < count - 1; i++) {
        if (keys.some((k) => Math.abs(clock[k] - clock[i]) < MIN_ZOOM_S)) continue;
        const off = offBy(i);
        if (off > worstOff) {
          worst = i;
          worstOff = off;
        }
      }
      if (worst < 0) break;
      keys.push(worst);
      keys.sort((a, b) => a - b);
    }
    return { fovDeg, keys };
  }

  /** CamTool's tracking offset that leaves the car its room in front, in this lens, at the lap's speed */
  private leadOffset(source: TvSource, cell: number, fovDeg: number): number {
    const { distanceM, across } = this.lookAt(source, cell);
    const widthM = 2 * distanceM * Math.tan((fovDeg * Math.PI) / 360) * ASPECT;
    const leadM = Math.min(MAX_LEAD_M, (LEAD_SHARE * widthM) / Math.max(0.35, across));
    return -leadM / (this.speedAt(cell) * LAG_S);
  }

  /** How far the car is from a source's camera at a cell, and how much of its side it shows (0 end on, 1 side on) */
  private lookAt(source: TvSource, cell: number): { distanceM: number; across: number } {
    const car = this.carAt(cell);
    const cam = this.standAt(source, cell);
    const { tangent: t } = this.pointAt(cell);
    const dx = car.x - cam.x;
    const dy = car.y - cam.y;
    const dz = car.z - cam.z;
    const distanceM = Math.hypot(dx, dy, dz);
    const along = distanceM > 0 ? Math.abs(dx * t.x + dy * t.y + dz * t.z) / distanceM : 0;
    return { distanceM, across: Math.sqrt(Math.max(0, 1 - along * along)) };
  }

  private distanceAt(source: TvSource, cell: number): number {
    return this.lookAt(source, cell).distanceM;
  }

  private pointAt(cell: number): LapPoint {
    return this.lap[Math.round((this.wrap(cell) / this.cells) * this.lap.length) % this.lap.length];
  }

  private speedAt(cell: number): number {
    const fast = Math.max(14, this.pointAt(cell).optimalSpeedKmh / 3.6);
    if (this.launchM === null) return fast;
    const goneM = (this.wrap(cell) + 0.5) * this.cellM - this.launchM;
    return Math.min(fast, Math.sqrt(2 * LAUNCH_MSS * Math.max(0.5 * this.cellM, goneM < 0 ? goneM + this.lengthM : goneM)));
  }

  /** A source's stretch in cells */
  private span(source: TvSource): number {
    const m = (((source.toM - source.fromM) % this.lengthM) + this.lengthM) % this.lengthM;
    // The whole lap, from the line to the line
    return Math.round((m === 0 && source.toM !== source.fromM ? this.lengthM : m) / this.cellM);
  }

  /** Cells from the start of a source's stretch to a cell, negative ahead of it (by up to half of what is not its own) */
  private into(source: TvSource, cell: number): number {
    const d = this.wrap(cell - Math.round(source.fromM / this.cellM));
    const span = this.span(source);
    return d > span + (this.cells - span) / 2 ? d - this.cells : d;
  }

  private wrap(cell: number): number {
    return ((cell % this.cells) + this.cells) % this.cells;
  }
}

/** The longest lens reached from this one in `seconds` */
function tighter(fovDeg: number, seconds: number): number {
  return (2 * Math.atan(Math.tan((fovDeg * Math.PI) / 360) * Math.exp(-MAX_ZOOM_RATE * seconds)) * 180) / Math.PI;
}

/** The stretches of the lap by who films them, the one across the start line in one piece */
function runsOf(owner: readonly (TvSource | null)[]): Run[] {
  const n = owner.length;
  let start = 0;
  while (start < n && owner[start] === owner[(start - 1 + n) % n]) start++;
  if (start === n) return owner[0] ? [{ source: owner[0], first: 0, count: n }] : [];
  const runs: Run[] = [];
  for (let i = 0; i < n; ) {
    const first = (start + i) % n;
    let count = 1;
    while (i + count < n && owner[(first + count) % n] === owner[first]) count++;
    const source = owner[first];
    if (source) runs.push({ source, first, count });
    i += count;
  }
  return runs;
}

/** A trackside camera as the circuits' data has it (track-data.ts TracksideTvCameraDef) */
interface CameraDef {
  name: string;
  position: readonly [number, number, number];
  minFov: number;
  maxFov: number;
  inPoint: number;
  outPoint: number;
}

/**
 * The circuit's own cameras. The ones its import made up for a circuit that came without any are left out ("TV 1" and
 * on, evenly spaced, one lens for all): the stations the game places itself are better placed, and checked for sight lines
 */
export function authoredSources(cameras: readonly CameraDef[], lengthM: number): TvSource[] {
  return cameras
    .filter((c) => !(/^TV \d+$/.test(c.name) && c.minFov === 12 && c.maxFov === 48))
    .map((c, i) => ({
      id: i + 1,
      name: c.name,
      authored: true,
      fromM: c.inPoint * lengthM,
      toM: c.outPoint * lengthM,
      stand: [{ x: c.position[0], y: c.position[1], z: c.position[2] }],
      minFovDeg: Math.min(c.minFov, LONGEST_LENS_DEG),
      maxFovDeg: c.maxFov,
    }));
}
