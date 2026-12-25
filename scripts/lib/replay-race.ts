/**
 * A made-up race recorded as the game records one, for the suites of what is built on a replay: every car's distance is
 * known to the hundredth of a second, so an answer can be held to the truth.
 */
import { ReplayBuffer } from "../../src/lib/sim/replay-buffer";
import type { ReplayCarState } from "../../src/lib/sim/lap-types";

/** A car: where it starts (m short of the line) and its speed (m/s) at a time since the lights (s) */
export interface CarPlan {
  id: string;
  grid: number;
  speed: (t: number) => number;
  /** In the pit lane between these times since the lights (s) */
  pit?: [number, number];
}

const STEP = 0.01;

export class MadeUpRace {
  readonly ids: string[];
  private readonly truth = new Map<string, Float64Array>();

  constructor(
    readonly plans: readonly CarPlan[],
    readonly lengthM: number,
    readonly lightsS: number,
    readonly endS: number
  ) {
    this.ids = plans.map((p) => p.id);
    for (const plan of plans) {
      const d = new Float64Array(Math.round(endS / STEP) + 1);
      d[0] = -plan.grid;
      for (let i = 1; i < d.length; i++) {
        const t = i * STEP - lightsS;
        d[i] = d[i - 1] + (t > 0 ? plan.speed(t) * STEP : 0);
      }
      this.truth.set(plan.id, d);
    }
  }

  /** How far a car has gone (m) */
  distOf(id: string, t: number): number {
    const d = this.truth.get(id)!;
    return d[Math.max(0, Math.min(d.length - 1, Math.round(t / STEP)))];
  }

  /** When a car has gone that far (s) */
  timeAt(id: string, m: number): number {
    return this.truth.get(id)!.findIndex((d) => d >= m) * STEP;
  }

  private state(plan: CarPlan, t: number, race: boolean): ReplayCarState {
    const { lengthM } = this;
    const d = this.distOf(plan.id, t);
    const since = t - this.lightsS;
    // Round a circle, so that the cars turn as they would
    const at = (d / lengthM) * Math.PI * 2;
    const r = lengthM / (Math.PI * 2);
    return {
      id: plan.id,
      x: Math.cos(at) * r,
      y: 0,
      z: Math.sin(at) * r,
      qx: 0,
      qy: Math.sin(-at / 2),
      qz: 0,
      qw: Math.cos(-at / 2),
      speedKmh: since > 0 ? plan.speed(since) * 3.6 : 0,
      steer: 0,
      throttle: 1,
      brake: 0,
      gear: 5,
      rpm: 9000,
      s: ((d % lengthM) + lengthM) % lengthM,
      lap: Math.floor(d / lengthM) + 1,
      ...(race ? { distM: d } : {}),
      ...(plan.pit && since > plan.pit[0] && since < plan.pit[1] ? { pit: true } : {}),
    };
  }

  /**
   * Records it at the game's 20 Hz; without `race` the cars have no race distance, as in practice. `roughM`: the other
   * cars' distances jump about by up to this, as over a network
   */
  record(race = true, ids: readonly string[] = this.ids, untilS = this.endS, roughM = 0): ReplayBuffer {
    const buffer = new ReplayBuffer();
    const plans = this.plans.filter((p) => ids.includes(p.id));
    for (let i = 0; i <= untilS * 20; i++) {
      const cars = plans.map((p) => this.state(p, i / 20, race));
      cars.forEach((car, k) => {
        if (car.distM !== undefined && car.id !== "player" && car.speedKmh > 0) car.distM += roughM * Math.sin(i * 12.9898 + k * 78.233);
      });
      buffer.push(i / 20, cars);
    }
    return buffer;
  }
}
