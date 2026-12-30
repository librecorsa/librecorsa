/**
 * A rival's run up the hill as it is filmed on Sunday: the car on its line at the speed its calculated run has there,
 * over each gate and the finish at the times the board gives it. Nothing drives it and nothing is simulated: the run is
 * a table of clock, place and speed, and the car is put where the table says.
 *
 * A film shows the run in clips, as a broadcast cuts between its cameras: the launch, the two gates, the finish. It
 * stays with a car that may take the lead, and shows the run right before the player's whole.
 *
 * No React or DOM. The session (drive-session.ts) draws the car and points the circuit's TV cameras at it.
 */
import type { CarId } from "@/lib/cars/car-registry";
import type { VehicleModelId } from "@/types/f1";
import { runClockMs, type HillRunPlan } from "./hill-solver";

export interface HillFilmCar {
  /** The driver's id in the weekend */
  id: string;
  code: string;
  color: string;
  car: CarId;
  physics: VehicleModelId;
}

/** What a film is made of: the run as the board has it, and the car's calculated one between its lines */
export interface HillFilmSource {
  car: HillFilmCar;
  /** Start to finish (ms); null for a car that is out on the way */
  ms: number | null;
  splits: readonly [number | null, number | null];
  plan: HillRunPlan;
  finishS: number;
  /** The end of the road past the finish (m) */
  endS: number;
  /** How far short of the start line the car stands (m) */
  runUpM: number;
  gates: readonly [number, number];
  /** Its line across the road (m, + right) */
  offsetM: (s: number) => number;
  /** How the spectators take it as it comes home (0 to 1) */
  applause: number;
  /** All of it, not only its clips */
  whole?: boolean;
  /** It goes off right in front of the player, who waits behind it: seen from their car until it is away */
  queue?: boolean;
  /** The run to beat so far: a car that may beat it is stayed with */
  lead?: { ms: number; splits: readonly (number | null)[] } | null;
}

/** The car at one moment of its run */
export interface HillFilmState {
  /** Along the road from the start line (m), negative on the launch */
  s: number;
  speedMs: number;
  /** Along the road (m/s²) */
  accelMs2: number;
}

/** The launch where the plan has the car on the start line already at speed from nothing: at least this much run-up (m) */
const RUN_UP_MIN_M = 1;
/** Past the finish the car is braked over the road it has, this much of it kept (m), within these limits (m/s²) */
const RUN_OFF_KEEP_M = 40;
const RUN_OFF_DECEL: readonly [number, number] = [2.5, 14];
/** A car that is out rolls to a stop at this rate (m/s²), from this far past the last gate it got to (m) */
const OUT_DECEL = 4;
const OUT_AFTER_M = 120;
/** Points along a slowing car's way to its stop */
const STOP_STEPS = 24;

/** The whole run as a table over the clock (ms from the start line) */
export class HillFilmRun {
  private readonly t: number[] = [];
  private readonly s: number[] = [];
  private readonly v: number[] = [];
  /** The clock when the car leaves its box (ms, negative) and when it stands again */
  readonly fromMs: number;
  readonly toMs: number;
  /** The clock at the gates and the finish (ms); null where the car didn't get to */
  readonly marksMs: readonly [number | null, number | null, number | null];

  constructor(readonly source: HillFilmSource) {
    const { plan, splits, finishS, gates } = source;
    const course = { finishS, sectors: gates };
    // A car that is out ran as its car does as far as it got, at the pace of the last time it set
    const reached = source.ms !== null ? 3 : splits[1] !== null ? 2 : splits[0] !== null ? 1 : 0;
    const planAt = (s: number) => runClockMs(course, plan, plan.timeS * 1000, [null, null], s)!;
    const pace = reached === 2 ? splits[1]! / planAt(gates[1]) : reached === 1 ? splits[0]! / planAt(gates[0]) : 1;
    const outAt = reached === 3 ? finishS : Math.min(finishS - 60, (reached === 0 ? 0 : gates[reached - 1]) + OUT_AFTER_M);
    // (at the times it set itself: the time the whole run would have come to only carries it on past the last one)
    const wholeMs = source.ms ?? (reached === 2 ? splits[1]! : 0) + (plan.timeS * 1000 - (reached === 2 ? planAt(gates[1]) : 0)) * pace;
    const clock = (s: number): number => runClockMs(course, plan, wholeMs, reached >= 2 ? splits : [null, null], s)!;

    // The course, in the plan's own steps, its speed read off the clock and smoothed: the times at the gates scale each
    // part of the run by itself, which a car's speed must not show as a step
    const step = plan.stepM;
    const n = Math.max(2, Math.round(outAt / step));
    const s: number[] = [];
    const t: number[] = [];
    for (let i = 0; i <= n; i++) {
      s.push((outAt * i) / n);
      t.push(clock(s[i]));
    }
    let v = s.map((_, i) => {
      const a = Math.max(0, i - 1);
      const b = Math.min(n, i + 1);
      return ((s[b] - s[a]) / Math.max(1e-3, t[b] - t[a])) * 1000;
    });
    for (let pass = 0; pass < 3; pass++) v = v.map((x, i) => (i === 0 || i === n ? x : 0.25 * v[i - 1] + 0.5 * x + 0.25 * v[i + 1]));

    // The launch, from standing in the box to the speed the run has over the line
    const runUp = Math.max(RUN_UP_MIN_M, source.runUpM);
    const upMs = (2000 * runUp) / v[0];
    for (let k = 0; k < 10; k++) {
      const u = k / 10;
      this.push(-upMs * (1 - u), -runUp * (1 - u * u), v[0] * u);
    }
    for (let i = 0; i <= n; i++) this.push(t[i], s[i], v[i]);

    // ... and to a stop: on the road past the finish, or where a car that is out leaves the run
    const vEnd = v[n];
    const room = Math.max(20, source.endS - finishS - RUN_OFF_KEEP_M);
    const decel = reached === 3 ? Math.min(RUN_OFF_DECEL[1], Math.max(RUN_OFF_DECEL[0], (vEnd * vEnd) / (2 * room))) : OUT_DECEL;
    const stopS = vEnd / decel;
    for (let k = 1; k <= STOP_STEPS; k++) {
      const u = (stopS * k) / STOP_STEPS;
      this.push(t[n] + 1000 * u, s[n] + vEnd * u - 0.5 * decel * u * u, vEnd - decel * u);
    }
    this.fromMs = this.t[0];
    this.toMs = this.t[this.t.length - 1];
    this.marksMs = [reached >= 1 ? clock(gates[0]) : null, reached >= 2 ? clock(gates[1]) : null, source.ms];
  }

  private push(t: number, s: number, v: number): void {
    this.t.push(t);
    this.s.push(s);
    this.v.push(Math.max(0, v));
  }

  /** The car at `ms` on its clock, standing before and after its run */
  at(ms: number, out: HillFilmState): HillFilmState {
    const { t, s, v } = this;
    const last = t.length - 1;
    if (ms <= t[0] || ms >= t[last]) {
      out.s = ms <= t[0] ? s[0] : s[last];
      out.speedMs = 0;
      out.accelMs2 = 0;
      return out;
    }
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid] <= ms) lo = mid;
      else hi = mid;
    }
    // A cubic through both places with the speeds there, which never runs backwards between them
    const h = (t[hi] - t[lo]) / 1000;
    const d = s[hi] - s[lo];
    const most = (3 * d) / h;
    const m0 = Math.min(v[lo], most) * h;
    const m1 = Math.min(v[hi], most) * h;
    const u = (ms - t[lo]) / (t[hi] - t[lo]);
    const u2 = u * u;
    const u3 = u2 * u;
    out.s = s[lo] + (u3 - 2 * u2 + u) * m0 + (3 * u2 - 2 * u3) * d + (u3 - u2) * m1;
    out.speedMs = v[lo] + (v[hi] - v[lo]) * u;
    out.accelMs2 = (v[hi] - v[lo]) / h;
    return out;
  }

  /** The clock (ms) as the car passes `s` */
  msAt(s: number): number {
    let lo = 0;
    let hi = this.s.length - 1;
    if (s <= this.s[lo]) return this.t[lo];
    if (s >= this.s[hi]) return this.t[hi];
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.s[mid] <= s) lo = mid;
      else hi = mid;
    }
    return this.t[lo] + ((this.t[hi] - this.t[lo]) * (s - this.s[lo])) / Math.max(1e-6, this.s[hi] - this.s[lo]);
  }
}

export interface HillClip {
  fromMs: number;
  toMs: number;
}

/** What of a run is shown (s): standing in the box, away from it, before and after a gate, before and after the finish */
export const CLIP_S = { staged: 1.2, launch: 3.4, before: 2.8, after: 1.4, home: 3.4, over: 3.2 } as const;

/** The car ahead in the queue: it stands through the marshal's count, and is watched this long as it goes (s) */
export const QUEUE_CLIP_S = { staged: 4.6, launch: 4.8 } as const;

/** From the second gate on a car on course to finish no further than this behind the lead is stayed with (ms) */
export const THREAT_MS = 500;
/** A stretch between two gates longer than this is never shown whole, nor is a run longer than `WHOLE_RUN_S` (s) */
const STAY_MAX_S = 60;
const WHOLE_RUN_S = 150;

/**
 * Whether the cameras stay with the car from each gate to what comes next. Decided by what the gate shows, so that it
 * tells nobody how the run ends. The field is close together at the first: there only a car ahead of the lead
 */
export function staysFrom(marksMs: readonly (number | null)[], lead: HillFilmSource["lead"]): [boolean, boolean] {
  const stays = (gate: 0 | 1): boolean => {
    const at = marksMs[gate];
    const best = lead?.splits[gate] ?? null;
    if (!lead || at === null || best === null) return false;
    const next = marksMs[gate + 1];
    if (next !== null && next - at > 1000 * STAY_MAX_S) return false;
    return gate === 0 ? at < best : at - best <= THREAT_MS * (best / lead.ms);
  };
  return [stays(0), stays(1)];
}

/**
 * The clips of a run, in order and apart: a run short enough for them to meet is shown as one
 */
export function clipsOf(run: HillFilmRun): HillClip[] {
  const end = Math.min(run.toMs, (run.marksMs[2] ?? run.toMs - 1000 * CLIP_S.over) + 1000 * CLIP_S.over);
  const first = run.source.queue ? QUEUE_CLIP_S : CLIP_S;
  const start = run.fromMs - 1000 * first.staged;
  if (run.source.whole && end - start <= 1000 * WHOLE_RUN_S) return [{ fromMs: start, toMs: end }];
  const stays = staysFrom(run.marksMs, run.source.lead);
  const clips: HillClip[] = [{ fromMs: start, toMs: run.fromMs + 1000 * first.launch }];
  const add = (fromMs: number, toMs: number, stay = false) => {
    const prev = clips[clips.length - 1];
    // (cut only where there is something to leave out)
    if (stay || fromMs <= prev.toMs + 1500) prev.toMs = Math.max(prev.toMs, Math.min(end, toMs));
    else if (fromMs < end) clips.push({ fromMs, toMs: Math.min(end, toMs) });
  };
  const [gate1, gate2, home] = run.marksMs;
  if (gate1 !== null) add(gate1 - 1000 * CLIP_S.before, gate1 + 1000 * CLIP_S.after);
  if (gate2 !== null) add(gate2 - 1000 * CLIP_S.before, gate2 + 1000 * CLIP_S.after, stays[0]);
  const stayed = gate2 !== null ? stays[1] : stays[0];
  if (home !== null) add(home - 1000 * CLIP_S.home, end, stayed);
  // A car that is out: the last of it, rolling to its stop
  else add(run.toMs - 5000, end + 1000 * CLIP_S.over, stayed);
  return clips;
}

/** Plays a run's clips on the page's clock */
export class HillReel {
  private clip = 0;
  /** On the run's clock (ms) */
  ms: number;

  constructor(readonly run: HillFilmRun, readonly clips: readonly HillClip[] = clipsOf(run)) {
    this.ms = clips[0].fromMs;
  }

  get over(): boolean {
    return this.clip >= this.clips.length;
  }

  /** Its car stands in front of the player's, or has just left: the picture is still the player's own */
  get fromCar(): boolean {
    return this.run.source.queue === true && this.ms < this.run.fromMs + 1000 * QUEUE_CLIP_S.launch;
  }

  /** The gates (and the finish) passed so far, 0 to 3 */
  get passed(): number {
    return this.run.marksMs.filter((m) => m !== null && this.ms >= m).length;
  }

  /** Moves on by `dtS` of film; whether it cut to another part of the run (or ended) */
  advance(dtS: number): boolean {
    if (this.over) return false;
    this.ms += Math.max(0, dtS) * 1000;
    if (this.ms < this.clips[this.clip].toMs) return false;
    this.clip++;
    if (this.over) this.ms = this.clips[this.clips.length - 1].toMs;
    else this.ms = this.clips[this.clip].fromMs;
    return true;
  }
}

export interface HillEngine {
  gear: number;
  rpm: number;
  throttle: number;
  brake: number;
}

/** The car's engine and gearbox, for the sound of the run */
export interface HillDriveline {
  idleRpm: number;
  limiterRpm: number;
  /** The speed at the limiter in each forward gear (m/s) */
  topsMs: readonly number[];
}

/** What the driver and the engine do at this moment of the run, for the car's sound and its lamps */
export function engineAt(state: HillFilmState, car: HillDriveline, out: HillEngine): HillEngine {
  const { topsMs: tops, idleRpm, limiterRpm } = car;
  const v = state.speedMs;
  let g = 0;
  while (g < tops.length - 1 && v > tops[g] * 0.96) g++;
  out.gear = g + 1;
  // Off the line the clutch slips: the engine is up before the wheels are
  const locked = (limiterRpm * v) / tops[g];
  const slip = state.accelMs2 > 0.5 && g === 0 ? limiterRpm * 0.62 : idleRpm;
  out.rpm = Math.min(limiterRpm, Math.max(slip, locked));
  const a = state.accelMs2;
  out.brake = a < -2 ? Math.min(1, -a / 14) : 0;
  out.throttle = out.brake > 0 ? 0 : v < 0.2 && a <= 0 ? 0 : Math.min(1, Math.max(0, 0.32 + a / 3.5));
  return out;
}

/** What the screen is told: only as it changes */
export interface HillFilmShown {
  id: string;
  /** The hill itself still loading, the car's model on its way, the film running, the film over, or no film of this run */
  state: "hill" | "loading" | "playing" | "over" | "none";
  /** Gates (and the finish) behind the car */
  passed: number;
  /** Which of its clips is on: a new one is a cut */
  cut: number;
}

export const hillFilmShown = (() => {
  let shown: HillFilmShown | null = null;
  const listeners = new Set<() => void>();
  return {
    set(next: HillFilmShown | null): void {
      if (next === shown || (next && shown && next.id === shown.id && next.state === shown.state && next.passed === shown.passed && next.cut === shown.cut)) return;
      shown = next;
      listeners.forEach((listener) => listener());
    },
    get: (): HillFilmShown | null => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();

/** The leader's spot has the picture (render/leader-spot.ts), told to the screen as it changes */
export const leaderSpotShown = (() => {
  let shown = false;
  const listeners = new Set<() => void>();
  return {
    set(next: boolean): void {
      if (next === shown) return;
      shown = next;
      listeners.forEach((listener) => listener());
    },
    get: (): boolean => shown,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
})();

/** The film's clock and the car's speed, written every frame and read by the screen on its own clock (as `soloRunAt`) */
export const hillFilmAt = { ms: 0, speedKmh: 0 };
