import { CRASH_LEAST_MS, type TrafficCrash } from "@/lib/traffic/crash";
import type { CitySamples, CrashLayer } from "./samples";

/**
 * Crashes in a free-roam city, in three layers by how hard they are: the bodies' thud, then metal and plastic that
 * crunch, then glass and parts that fall on the road. The traffic's are heard from where they are, a moment later the
 * further away; the player's own come through the car, whatever the windows keep out.
 */

const LAYERS: readonly { name: CrashLayer; fromMs: number; fullMs: number; level: number }[] = [
  { name: "thud", fromMs: 0, fullMs: 6, level: 0.75 },
  { name: "crunch", fromMs: 2.5, fullMs: 11, level: 0.85 },
  { name: "glass", fromMs: 7, fullMs: 16, level: 0.8 },
];
export const CRASH_REACH_M = 170;
const NEAR_M = 9;
const SOUND_MS = 343;
const VOICES = 5;
const WAITING = 6;
/** Of what comes this soon after a crash (s), only what is louder is heard */
const ECHO_S = 0.09;

/** How loud each layer of a crash is (0..1), by how fast they met */
export const crashLevel = (layer: number, ms: number): number => {
  const { fromMs, fullMs, level } = LAYERS[layer];
  return level * Math.min(Math.max((ms - fromMs) / (fullMs - fromMs), 0), 1) ** 0.7;
};

/** What tyres and brakes do to a car's speed themselves (m/s2) */
const PEDALS_MS2 = 25;
/** The physics tells of a wall a little after the speed is gone (s) */
const LATE_S = 0.2;
const KNOCK_GAP_S = 0.3;

/** How hard the player's car hits what stands there: how much of its speed went at once as it touched a wall */
export class WallKnocks {
  private lastX = NaN;
  private lastZ = 0;
  private jump = 0;
  private ageS = 0;
  private sinceS = 1;
  private lastAgainstS = 0;

  /**
   * Once a frame: how fast it hit something just now (m/s), or 0. `touches`: it touches a wall in the physics' newest
   * step; `againstS`: how long it has in all (s), which a touch between two frames adds to
   */
  step(vx: number, vz: number, touches: boolean, againstS: number, dtS: number): number {
    touches ||= againstS > this.lastAgainstS;
    this.lastAgainstS = againstS;
    const lost = Math.hypot(vx - this.lastX, vz - this.lastZ) - PEDALS_MS2 * dtS;
    this.lastX = vx;
    this.lastZ = vz;
    this.sinceS += dtS;
    this.ageS += dtS;
    if (this.ageS > LATE_S) this.jump = 0;
    if (lost > this.jump) [this.jump, this.ageS] = [lost, 0];
    if (!touches || this.jump < CRASH_LEAST_MS || this.sinceS < KNOCK_GAP_S) return 0;
    const ms = this.jump;
    this.jump = this.sinceS = 0;
    return ms;
  }
}

interface Voice {
  gain: GainNode;
  pan: StereoPannerNode;
  sources: AudioBufferSourceNode[];
  /** Over at (s of the context), and how loud it is */
  until: number;
  level: number;
}

interface Waiting {
  own: boolean;
  heavy: boolean;
  ms: number;
  x: number;
  y: number;
  z: number;
}

export class CrashSounds {
  private readonly voices: Voice[] = [];
  private readonly waiting: Waiting[] = Array.from({ length: WAITING }, () => ({ own: false, heavy: false, ms: 0, x: 0, y: 0, z: 0 }));
  private count = 0;
  private lastAt = -Infinity;
  private lastLevel = 0;

  constructor(
    private readonly ctx: AudioContext,
    /** Where the city's sounds go, and what the driver feels and hears through the car */
    private readonly bus: AudioNode,
    private readonly direct: AudioNode,
    private readonly samples: CitySamples
  ) {
    for (let i = 0; i < VOICES; i++) {
      const gain = new GainNode(ctx, { gain: 0 });
      const pan = new StereoPannerNode(ctx);
      gain.connect(pan);
      this.voices.push({ gain, pan, sources: [], until: 0, level: 0 });
    }
  }

  /** One of the traffic's cars was hit */
  crash(c: TrafficCrash): void {
    const heavy = c.car.kind === "truck" || c.car.kind === "bus" || c.other?.kind === "truck" || c.other?.kind === "bus";
    this.put(c.own, heavy, c.ms, c.x, c.y + 0.6, c.z);
  }

  /** The player's car hit something that stands there, this fast (m/s) */
  knock(ms: number): void {
    this.put(true, false, ms, 0, 0, 0);
  }

  private put(own: boolean, heavy: boolean, ms: number, x: number, y: number, z: number): void {
    if (this.count < WAITING) Object.assign(this.waiting[this.count++], { own, heavy, ms, x, y, z });
  }

  /** Once a frame: what has happened since the last one. `right`: the listener's right (unit, on the ground plane) */
  update(x: number, y: number, z: number, rightX: number, rightZ: number): void {
    // (asked for before the first crash: it could not wait for them)
    for (const { name } of LAYERS) this.samples.want(this.ctx, name);
    for (let i = 0; i < this.count; i++) this.play(this.waiting[i], x, y, z, rightX, rightZ);
    this.count = 0;
  }

  /** Nobody hears what has happened */
  skip(): void {
    this.count = 0;
  }

  private play(c: Waiting, x: number, y: number, z: number, rightX: number, rightZ: number): void {
    const { ctx, voices } = this;
    const d = c.own ? 0 : Math.max(Math.hypot(c.x - x, c.y - y, c.z - z), 1);
    if (d > CRASH_REACH_M) return;
    const far = c.own ? 1 : (NEAR_M / Math.max(d, NEAR_M)) * (1 - d / CRASH_REACH_M);
    const level = far * crashLevel(0, c.ms);
    const now = ctx.currentTime;
    if (now - this.lastAt < ECHO_S && level <= this.lastLevel) return;
    // The first that is over, else the quietest
    let voice = voices[0];
    for (const v of voices) if ((v.until <= now ? -1 : v.level) < (voice.until <= now ? -1 : voice.level)) voice = v;
    if (voice.until > now && voice.level > level) return;
    this.end(voice);
    const at = now + d / SOUND_MS;
    // Lower the harder it was and the heavier the cars, and never twice the same
    const rate = (1.08 - 0.3 * Math.min(c.ms / 16, 1)) * (c.heavy ? 0.82 : 1) * (0.94 + 0.12 * Math.random());
    voice.until = at;
    LAYERS.forEach(({ name }, i) => {
      const loud = crashLevel(i, c.ms);
      const buffer = loud > 0.01 ? this.samples.want(ctx, name) : null;
      if (!buffer) return;
      const playbackRate = i === 0 ? rate : 0.5 + rate / 2;
      const source = new AudioBufferSourceNode(ctx, { buffer, playbackRate });
      const gain = new GainNode(ctx, { gain: loud });
      source.connect(gain).connect(voice.gain);
      source.start(at);
      voice.sources.push(source);
      voice.until = Math.max(voice.until, at + buffer.duration / playbackRate);
    });
    voice.level = level;
    voice.gain.gain.value = far;
    voice.pan.pan.value = c.own ? 0 : (((c.x - x) * rightX + (c.z - z) * rightZ) / d) * 0.8;
    voice.pan.connect(c.own ? this.direct : this.bus);
    this.lastAt = now;
    this.lastLevel = level;
  }

  private end(v: Voice): void {
    for (const source of v.sources) {
      source.stop();
      source.disconnect();
    }
    v.sources.length = 0;
    v.pan.disconnect();
  }

  dispose(): void {
    for (const v of this.voices) this.end(v);
    this.voices.length = 0;
  }
}
