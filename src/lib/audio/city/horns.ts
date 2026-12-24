import type { TrafficCar } from "@/lib/traffic/car";
import { type CitySamples, HORN_LOOP } from "./samples";

/**
 * The horns of a free-roam city's traffic (traffic/sim.ts says who sounds one and until when): one recorded horn, at a
 * pitch of each car's own. The nearest few that sound are heard, from where they are.
 */

const VOICES = 3;
export const HORN_REACH_M = 110;
/** Full level within this (m) */
const NEAR_M = 6;
const LEVEL = 0.5;
/** Let go, a horn still echoes in the street for this long (s) */
const ECHO_S = 0.3;

interface Voice {
  /** The car that has it (0: none), and when it may take another (s of the context) */
  id: number;
  freeAt: number;
  source: AudioBufferSourceNode | null;
  gain: GainNode;
  pan: StereoPannerNode;
}

export class TrafficHorns {
  private readonly voices: Voice[] = [];

  constructor(
    private readonly ctx: AudioContext,
    bus: AudioNode,
    private readonly samples: CitySamples
  ) {
    for (let i = 0; i < VOICES; i++) {
      const gain = new GainNode(ctx, { gain: 0 });
      const pan = new StereoPannerNode(ctx);
      gain.connect(pan).connect(bus);
      this.voices.push({ id: 0, freeAt: 0, source: null, gain, pan });
    }
  }

  /** Once a frame, with the traffic's cars near the listener. `right`: the listener's right (unit, on the ground plane) */
  update(cars: readonly TrafficCar[], count: number, timeS: number, x: number, y: number, z: number, rightX: number, rightZ: number): void {
    const { ctx, voices } = this;
    const now = ctx.currentTime;
    for (const v of voices) {
      if (v.id === 0) continue;
      let on: TrafficCar | null = null;
      for (let i = 0; i < count; i++) if (cars[i].id === v.id && cars[i].hornUntil > timeS) on = cars[i];
      if (on) {
        this.place(v, on, x, y, z, rightX, rightZ);
        continue;
      }
      // (it plays on from where it is to the end of the recording)
      if (v.source) v.source.loop = false;
      v.id = 0;
      v.freeAt = now + ECHO_S;
    }
    for (let i = 0; i < count; i++) {
      const car = cars[i];
      if (car.hornUntil <= timeS || Math.hypot(car.x - x, car.y - y, car.z - z) > HORN_REACH_M || voices.some((v) => v.id === car.id)) continue;
      const buffer = this.samples.want(ctx, "horn");
      const v = voices.find((o) => o.id === 0 && now >= o.freeAt);
      if (!v || !buffer) return;
      v.id = car.id;
      v.source?.stop();
      v.source?.disconnect();
      const heavy = car.kind === "truck" || car.kind === "bus";
      v.source = new AudioBufferSourceNode(ctx, { buffer, loop: true, loopStart: HORN_LOOP.start, loopEnd: HORN_LOOP.end, playbackRate: (heavy ? 0.62 : 1) * (0.9 + 0.22 * car.paint) });
      v.source.connect(v.gain);
      v.source.start(now);
      this.place(v, car, x, y, z, rightX, rightZ);
    }
  }

  private place(v: Voice, car: TrafficCar, x: number, y: number, z: number, rightX: number, rightZ: number): void {
    const now = this.ctx.currentTime;
    const d = Math.max(Math.hypot(car.x - x, car.y + 0.7 - y, car.z - z), 1);
    v.gain.gain.setTargetAtTime(((LEVEL * NEAR_M) / Math.max(d, NEAR_M)) * Math.max(0, 1 - d / HORN_REACH_M), now, 0.006);
    v.pan.pan.setTargetAtTime((((car.x - x) * rightX + (car.z - z) * rightZ) / d) * 0.8, now, 0.03);
  }

  dispose(): void {
    for (const v of this.voices) {
      v.source?.stop();
      v.pan.disconnect();
    }
    this.voices.length = 0;
  }
}
