/**
 * The horns of a free-roam city's traffic (traffic/sim.ts says who sounds one and until when): two reeds a third apart,
 * as cars have them, made here. The nearest few that sound are heard, from where they are.
 */

const VOICES = 3;
const REACH_M = 110;
/** Full level within this (m) */
const NEAR_M = 6;
const LEVEL = 0.16;

interface Voice {
  /** The car that has it (0: none), and until when it may still ring (s of the context) */
  id: number;
  low: OscillatorNode;
  high: OscillatorNode;
  gain: GainNode;
  pan: StereoPannerNode;
}

/** A car that sounds its horn now */
export interface HornCar {
  id: number;
  x: number;
  y: number;
  z: number;
  /** 0..1: every car's horn has a pitch of its own */
  paint: number;
  heavy: boolean;
}

export class TrafficHorns {
  private ctx: AudioContext | null = null;
  private bus: BiquadFilterNode | null = null;
  private readonly voices: Voice[] = [];

  /** Once a frame. `right`: the listener's right (unit, on the ground plane); `inside`: heard through a closed car */
  update(ctx: AudioContext | null, output: AudioNode | null, horns: readonly HornCar[], count: number, x: number, y: number, z: number, rightX: number, rightZ: number, inside: boolean): void {
    if (!ctx || !output || ctx.state !== "running") return;
    if (ctx !== this.ctx) {
      if (count === 0) return;
      this.build(ctx, output);
    }
    const now = ctx.currentTime;
    this.bus!.frequency.setTargetAtTime(inside ? 1900 : 5200, now, 0.05);
    for (const v of this.voices) {
      if (v.id === 0) continue;
      let on: HornCar | null = null;
      for (let i = 0; i < count; i++) if (horns[i].id === v.id) on = horns[i];
      if (on) this.place(v, on, now, x, y, z, rightX, rightZ, inside);
      else {
        v.gain.gain.setTargetAtTime(0, now, 0.025);
        v.id = 0;
      }
    }
    for (let i = 0; i < count; i++) {
      const horn = horns[i];
      if (Math.hypot(horn.x - x, horn.y - y, horn.z - z) > REACH_M || this.voices.some((v) => v.id === horn.id)) continue;
      const v = this.voices.find((o) => o.id === 0);
      if (!v) return;
      v.id = horn.id;
      const pitch = (horn.heavy ? 235 : 385) * (0.92 + 0.2 * horn.paint);
      v.low.frequency.setValueAtTime(pitch, now);
      v.high.frequency.setValueAtTime(pitch * 1.26, now);
      this.place(v, horn, now, x, y, z, rightX, rightZ, inside);
    }
  }

  private place(v: Voice, horn: HornCar, now: number, x: number, y: number, z: number, rightX: number, rightZ: number, inside: boolean): void {
    const d = Math.max(Math.hypot(horn.x - x, horn.y - y, horn.z - z), 1);
    const level = (LEVEL * (inside ? 0.6 : 1) * NEAR_M) / Math.max(d, NEAR_M);
    v.gain.gain.setTargetAtTime(level * Math.max(0, 1 - d / REACH_M), now, 0.012);
    v.pan.pan.setTargetAtTime((((horn.x - x) * rightX + (horn.z - z) * rightZ) / d) * 0.8, now, 0.03);
  }

  private build(ctx: AudioContext, output: AudioNode): void {
    this.dispose();
    this.ctx = ctx;
    this.bus = new BiquadFilterNode(ctx, { type: "lowpass", frequency: 5200, Q: 0.4 });
    this.bus.connect(output);
    for (let i = 0; i < VOICES; i++) {
      const pan = new StereoPannerNode(ctx);
      const gain = new GainNode(ctx, { gain: 0 });
      // (a horn's reed: rich, with little of its lowest tone)
      const body = new BiquadFilterNode(ctx, { type: "bandpass", frequency: 1500, Q: 0.55 });
      const [low, high] = [new OscillatorNode(ctx, { type: "sawtooth", frequency: 400 }), new OscillatorNode(ctx, { type: "sawtooth", frequency: 500 })];
      low.connect(body);
      high.connect(body);
      body.connect(gain).connect(pan).connect(this.bus);
      low.start();
      high.start();
      this.voices.push({ id: 0, low, high, gain, pan });
    }
  }

  dispose(): void {
    for (const v of this.voices) {
      v.low.stop();
      v.high.stop();
      v.pan.disconnect();
    }
    this.voices.length = 0;
    this.bus?.disconnect();
    this.bus = null;
    this.ctx = null;
  }
}
