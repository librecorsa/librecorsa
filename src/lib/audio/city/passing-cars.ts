import type { TrafficCar } from "@/lib/traffic/car";
import type { CitySamples } from "./samples";

/**
 * The traffic's cars as they go by: the nearest few each carry the sound of a car rolling past, from where they are.
 * One recording for all of them: how loud and how high it plays is the car's own speed, its size, and how fast it
 * comes nearer.
 */
export const PASSING_VOICES = 6;
export const PASSING_REACH_M = 100;
/** Full level within this (m) */
const NEAR_M = 4;
const LEVEL = 0.5;
/** The speed the recording's cars go at (m/s) */
const RECORDED_MS = 13.9;
const SOUND_MS = 343;

/**
 * A car's level at `d` metres, 1 at its loudest and at the recording's speed. Tyres on the road grow louder by about
 * 33 dB for ten times the speed; an engine that pulls away adds its own, and standing still is next to nothing
 */
export function passingLevel(speedMs: number, accelMs2: number, d: number, heavy: boolean, wet: number): number {
  const tyres = Math.min(speedMs / RECORDED_MS, 2) ** 1.65;
  const pull = 0.12 * Math.min(Math.max(accelMs2, 0) / 2, 1);
  const loud = (tyres * (1 + 0.5 * wet) + pull) * (heavy ? 1.7 : 1);
  return ((loud * NEAR_M) / Math.max(d, NEAR_M)) * Math.max(0, 1 - d / PASSING_REACH_M);
}

interface Voice {
  /** The car that has it (0: none), and when it may take another (s of the context): the last one's sound fades first */
  id: number;
  freeAt: number;
  /** How far the car was the frame before (m, NaN: this is its first), and how fast it comes nearer (m/s) */
  d: number;
  closing: number;
  source: AudioBufferSourceNode;
  air: BiquadFilterNode;
  gain: GainNode;
  pan: StereoPannerNode;
}

export class PassingCars {
  private readonly voices: Voice[] = [];
  /** This frame's loudest cars, loudest first */
  private readonly top: { car: TrafficCar | null; level: number }[] = Array.from({ length: PASSING_VOICES }, () => ({ car: null, level: 0 }));

  constructor(
    private readonly ctx: AudioContext,
    private readonly bus: AudioNode,
    private readonly samples: CitySamples
  ) {}

  /** Once a frame. `right`: the listener's right (unit, on the ground plane) */
  update(cars: readonly TrafficCar[], count: number, x: number, y: number, z: number, rightX: number, rightZ: number, wet: number, dt: number): void {
    const { top, voices } = this;
    for (const t of top) {
      t.car = null;
      t.level = 0;
    }
    for (let i = 0; i < count; i++) {
      const car = cars[i];
      const speed = speedOf(car);
      if (speed < 0.3 && car.a <= 0) continue;
      let level = passingLevel(speed, car.a, Math.hypot(car.x - x, car.y - y, car.z - z), isHeavy(car), wet);
      // (one that has a voice keeps it against another as loud)
      if (voices.some((v) => v.id === car.id)) level *= 1.3;
      if (level < 0.004) continue;
      for (let k = 0; k < top.length; k++) {
        if (level <= top[k].level) continue;
        const last = top[top.length - 1];
        for (let m = top.length - 1; m > k; m--) top[m] = top[m - 1];
        top[k] = last;
        last.car = car;
        last.level = level;
        break;
      }
    }
    if (voices.length === 0) {
      const buffer = top[0].car ? this.samples.want(this.ctx, "roll") : null;
      if (!buffer) return;
      this.build(buffer);
    }
    const now = this.ctx.currentTime;
    for (const v of voices) {
      if (v.id === 0 || top.some((t) => t.car?.id === v.id)) continue;
      v.gain.gain.setTargetAtTime(0, now, 0.06);
      v.id = 0;
      v.freeAt = now + 0.25;
    }
    for (const { car } of top) {
      if (!car) break;
      const v = voices.find((o) => o.id === car.id) ?? voices.find((o) => o.id === 0 && now >= o.freeAt);
      if (!v) continue;
      const first = v.id !== car.id;
      if (first) {
        v.id = car.id;
        v.d = NaN;
        v.closing = 0;
      }
      const d = Math.max(Math.hypot(car.x - x, car.y - y, car.z - z), 1);
      const speed = speedOf(car);
      const heavy = isHeavy(car);
      // From one frame to the next; a jump is the camera's, not the car's
      const closing = (v.d - d) / Math.max(dt, 1e-3);
      if (Math.abs(closing) < 90) v.closing += (closing - v.closing) * Math.min(1, dt / 0.08);
      v.d = d;
      const pitch = (0.82 + 0.18 * Math.min(speed / RECORDED_MS, 2)) * (heavy ? 0.72 : 0.94 + 0.12 * car.paint);
      const side = ((car.x - x) * rightX + (car.z - z) * rightZ) / d;
      const glide = first ? 0.001 : 0.03;
      v.gain.gain.setTargetAtTime(LEVEL * passingLevel(speed, car.a, d, heavy, wet), now, first ? 0.12 : 0.03);
      v.pan.pan.setTargetAtTime(side * 0.85, now, glide);
      v.source.playbackRate.setTargetAtTime((pitch * SOUND_MS) / (SOUND_MS - Math.min(Math.max(v.closing, -60), 60)), now, glide);
      // The air takes the top off a far one; a wet road hisses
      v.air.frequency.setTargetAtTime((heavy ? 5000 : 7500) * (1 + wet) / (1 + d / 45), now, glide);
    }
  }

  private build(buffer: AudioBuffer): void {
    for (let i = 0; i < PASSING_VOICES; i++) {
      const source = new AudioBufferSourceNode(this.ctx, { buffer, loop: true });
      const air = new BiquadFilterNode(this.ctx, { type: "lowpass", frequency: 6000, Q: 0.4 });
      const gain = new GainNode(this.ctx, { gain: 0 });
      const pan = new StereoPannerNode(this.ctx);
      source.connect(air).connect(gain).connect(pan).connect(this.bus);
      // (each from a place of its own: no two cars sound the same at once)
      source.start(0, ((i + Math.random()) / PASSING_VOICES) * buffer.duration);
      this.voices.push({ id: 0, freeAt: 0, d: NaN, closing: 0, source, air, gain, pan });
    }
  }

  dispose(): void {
    for (const v of this.voices) {
      v.source.stop();
      v.pan.disconnect();
    }
    this.voices.length = 0;
  }
}

/** (a struck car slides at a velocity of its own) */
const speedOf = (car: TrafficCar): number => Math.max(car.v, Math.hypot(car.vx, car.vz));
const isHeavy = (car: TrafficCar): boolean => car.kind === "truck" || car.kind === "bus";
