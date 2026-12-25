/**
 * The trackside TV cameras' microphones (src/lib/sim/trackside-mics.ts) on a stand-in audio context that keeps every
 * drawn line: the followed car's mix goes straight through in any other view; under a trackside camera it is heard from
 * where the camera stands (later, quieter and duller with distance, on its own side, its pitch rising as it comes and
 * falling as it goes); a cut leaves the last microphone open for a moment and brings the new one in after it; a seek or
 * another car leaves nothing behind. And CarAudioEngine's wiring of them.
 *
 * Run: npx tsx scripts/verify/verify-trackside-audio.ts
 */
import { airCutoffHz, distanceLevel, fadeInLevel, fadeOutLevel, TracksideMics, type TracksideHearing } from "../../src/lib/sim/trackside-mics";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
  } else {
    failed++;
    console.error(`FAIL ${name} ${detail}`);
  }
}

/** An AudioParam as a list of what was drawn on it, read back at any time */
class Param {
  private readonly marks: { t: number; v: number; ramp: boolean }[] = [];
  private from = 0;
  private target = 0;
  private startedAt = 0;
  private tau = 0;
  constructor(
    private readonly ctx: Ctx,
    v = 0
  ) {
    this.from = v;
    this.target = v;
  }
  set value(v: number) {
    this.from = v;
    this.target = v;
    this.tau = 0;
  }
  get value(): number {
    return this.at(this.ctx.currentTime);
  }
  setValueAtTime(v: number, t: number) {
    this.marks.push({ t, v, ramp: false });
    return this;
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.marks.push({ t, v, ramp: true });
    return this;
  }
  setTargetAtTime(v: number, t: number, tau: number) {
    this.from = this.at(t);
    this.startedAt = t;
    this.target = v;
    this.tau = tau;
    return this;
  }
  cancelScheduledValues(t: number) {
    while (this.marks.length && this.marks[this.marks.length - 1].t >= t) this.marks.pop();
    return this;
  }
  at(t: number): number {
    if (this.marks.length === 0) return this.tau > 0 ? this.target + (this.from - this.target) * Math.exp(-Math.max(0, t - this.startedAt) / this.tau) : this.target;
    let i = this.marks.length - 1;
    while (i >= 0 && this.marks[i].t > t) i--;
    if (i < 0) return this.marks[0].v;
    const a = this.marks[i];
    const b = this.marks[i + 1];
    return b?.ramp ? a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t) : a.v;
  }
}
class Node {
  outs: unknown[] = [];
  gain: Param;
  delayTime: Param;
  frequency: Param;
  Q: Param;
  pan: Param;
  buffer: unknown = null;
  normalize = true;
  type = "";
  constructor(
    readonly ctx: Ctx,
    readonly kind: string
  ) {
    this.gain = new Param(ctx, 1);
    this.delayTime = new Param(ctx);
    this.frequency = new Param(ctx, 350);
    this.Q = new Param(ctx, 1);
    this.pan = new Param(ctx);
    ctx.nodes.push(this);
  }
  connect<T>(to: T): T {
    this.outs.push(to);
    return to;
  }
  disconnect(from?: unknown): void {
    this.outs = from === undefined ? [] : this.outs.filter((n) => n !== from);
  }
}
class Ctx {
  currentTime = 0;
  sampleRate = 8000;
  nodes: Node[] = [];
  createGain = () => new Node(this, "gain");
  createDelay = () => new Node(this, "delay");
  createBiquadFilter = () => new Node(this, "filter");
  createStereoPanner = () => new Node(this, "panner");
  createConvolver = () => new Node(this, "convolver");
  createBuffer = (_: number, length: number) => {
    const data = [new Float32Array(length), new Float32Array(length)];
    return { getChannelData: (c: number) => data[c] };
  };
}
const of = (ctx: Ctx, kind: string) => ctx.nodes.filter((n) => n.kind === kind);

console.log("What distance does");
check("a car beside the microphone is at full level", distanceLevel(5) === 1 && distanceLevel(9) === 1);
check("and still heard 400 m away", distanceLevel(400) > 0.05 && distanceLevel(400) < 0.2, distanceLevel(400).toFixed(3));
check("the air takes the top end", airCutoffHz(5) > 15000 && airCutoffHz(400) < 4500, `${airCutoffHz(400).toFixed(0)} Hz at 400 m`);
check("the new microphone waits a moment, then comes in", fadeInLevel(0.29) === 0 && fadeInLevel(0.8) > 0.2 && fadeInLevel(1.31) === 1);
check("the old one holds, then goes", fadeOutLevel(1.9) === 1 && fadeOutLevel(3) > 0.5 && fadeOutLevel(4.01) < 1e-9);

/** Drives the car past cameras along x at `speed`, `frameS(i)` seconds a frame, and calls `each` after every frame */
function drive(mics: TracksideMics, ctx: Ctx, opts: { fromX: number; speed: number; seconds: number; frameS: (i: number) => number; camera: (x: number) => { id: number; x: number; z: number }; playRate?: number }, each?: (x: number, i: number) => void): number {
  let x = opts.fromX;
  const end = ctx.currentTime + opts.seconds;
  for (let i = 0; ctx.currentTime < end; i++) {
    const dt = opts.frameS(i);
    const cam = opts.camera(x);
    const h: TracksideHearing = {
      camera: cam.id,
      at: { x: cam.x, y: 4, z: cam.z },
      facing: { x: 0, y: 0, z: -Math.sign(cam.z) },
      car: { x, y: 0.5, z: 0 },
      velocity: { x: opts.speed, y: 0, z: 0 },
      playRate: opts.playRate ?? 1,
      jumped: false,
      dt,
    };
    mics.update(h);
    each?.(x, i);
    ctx.currentTime += dt;
    x += opts.speed * (opts.playRate ?? 1) * dt;
  }
  return x;
}

console.log("A car going by");
{
  const ctx = new Ctx();
  const out = new Node(ctx, "out");
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, out as unknown as AudioNode);
  const direct = of(ctx, "gain")[1];
  mics.update(null);
  check("in any other view the mix goes straight through", direct.gain.value === 1);
  check("and there are no microphones yet", of(ctx, "delay").length === 0 && of(ctx, "convolver").length === 0);
  // Frames of 8 to 40 ms, as an uneven screen gives them
  const uneven = (i: number) => [0.016, 0.009, 0.033, 0.016, 0.04, 0.008][i % 6];
  drive(mics, ctx, { fromX: -320, speed: 80, seconds: 8, frameS: uneven, camera: () => ({ id: 1, x: 0, z: 20 }) });
  const delay = of(ctx, "delay")[0].delayTime;
  const pitch: number[] = [];
  for (let t = 0.3; t < 7.7; t += 0.02) pitch.push(1 - (delay.at(t + 0.02) - delay.at(t)) / 0.02);
  const coming = pitch[Math.round(1.5 / 0.02)];
  const going = pitch[Math.round(6.5 / 0.02)];
  const mach = 80 / 343;
  check("its pitch is up as it comes", Math.abs(coming - (1 + mach)) < 0.02, `×${coming.toFixed(3)}, ${(1 + mach).toFixed(3)} by its speed`);
  check("and down as it goes", Math.abs(going - (1 - mach)) < 0.02, `×${going.toFixed(3)}, ${(1 - mach).toFixed(3)} by its speed`);
  let bend = 0;
  for (let i = 1; i < pitch.length; i++) if (Math.abs(0.3 + i * 0.02 - 4) > 1.2) bend = Math.max(bend, Math.abs(pitch[i] - pitch[i - 1]));
  check("uneven frames don't bend it", bend < 0.004, `at most ${(bend * 100).toFixed(2)} % between two looks`);
  let slowest = 0;
  for (let i = 1; i < pitch.length; i++) slowest = Math.max(slowest, Math.abs(pitch[i] - pitch[i - 1]));
  check("nor does it click going past", slowest < 0.06, `at most ${(slowest * 100).toFixed(1)} % in 20 ms`);
  check("the car's own mix is off while the microphones are on", direct.gain.at(ctx.currentTime) < 1e-6);
  mics.update(null);
  ctx.currentTime += 0.5;
  check("and back at once in another view", direct.gain.value > 0.999 && mics.state.every((m) => m.camera === null));
}
{
  const ctx = new Ctx();
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, new Node(ctx, "out") as unknown as AudioNode);
  const pans: number[] = [];
  // The camera south of the road (z 20) looks north: a car going to +x crosses from left to right
  drive(mics, ctx, { fromX: -100, speed: 60, seconds: 3.4, frameS: () => 1 / 60, camera: () => ({ id: 1, x: 0, z: 20 }) }, () => pans.push(of(ctx, "panner")[0].pan.at(ctx.currentTime + 0.05)));
  check("it crosses the speakers as it crosses the picture", pans[30] < -0.3 && pans[pans.length - 1] > 0.3, `${pans[30].toFixed(2)} to ${pans[pans.length - 1].toFixed(2)}`);
}
{
  const ctx = new Ctx();
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, new Node(ctx, "out") as unknown as AudioNode);
  drive(mics, ctx, { fromX: -200, speed: 80, seconds: 4, frameS: () => 1 / 60, camera: () => ({ id: 1, x: 0, z: 20 }), playRate: 0.25 });
  const delay = of(ctx, "delay")[0].delayTime;
  const pitch = 1 - (delay.at(2.02) - delay.at(2)) / 0.02;
  check("in quarter speed its pitch moves a quarter as much", Math.abs(pitch - (1 + 20 / 343)) < 0.01, `×${pitch.toFixed(3)}`);
}

console.log("A cut");
{
  const ctx = new Ctx();
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, new Node(ctx, "out") as unknown as AudioNode);
  const camera = (x: number) => (x < 0 ? { id: 1, x: -100, z: 20 } : { id: 2, x: 300, z: -20 });
  const levels: { since: number; old: number; fresh: number; others: number }[] = [];
  drive(mics, ctx, { fromX: -160, speed: 80, seconds: 7, frameS: () => 1 / 60, camera }, (x) => {
    if (x < 0) return;
    const old = mics.state.find((m) => m.camera === 1)?.fade ?? 0;
    levels.push({ since: x / 80, old, fresh: mics.state.find((m) => m.camera === 2)!.fade, others: of(ctx, "gain")[2].gain.at(ctx.currentTime + 0.1) });
  });
  const at = (s: number) => levels.reduce((a, b) => (Math.abs(b.since - s) < Math.abs(a.since - s) ? b : a));
  check("the car is still heard going away from the last camera", at(0.1).old > 0.99 && at(1.9).old > 0.99);
  check("the next one comes in under it", at(0.2).fresh === 0 && at(1.6).fresh > 0.99);
  check("then the last one is gone", at(4.2).old === 0 && at(3).old < 0.8, `${at(3).old.toFixed(2)} after 3 s`);
  check("the other cars come in with the new camera", at(0.2).others < 0.05 && at(1.8).others > 0.95, `${at(0.2).others.toFixed(2)}, ${at(1.8).others.toFixed(2)}`);
}
{
  const ctx = new Ctx();
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, new Node(ctx, "out") as unknown as AudioNode);
  // Four cameras in two seconds: more than there are microphones
  drive(mics, ctx, { fromX: 0, speed: 80, seconds: 2, frameS: () => 1 / 60, camera: (x) => ({ id: Math.floor(x / 40), x: x + 10, z: 20 }) });
  const state = mics.state;
  check("cuts faster than the microphones keep the camera on air", state.filter((m) => m.onAir).length === 1 && state.find((m) => m.onAir)!.camera! >= 3);
  mics.update({ camera: 9, at: { x: 0, y: 4, z: 20 }, facing: { x: 0, y: 0, z: -1 }, car: { x: 10, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, playRate: 1, jumped: true, dt: 1 / 60 });
  check("a seek leaves nothing of the shot before in the air", mics.state.filter((m) => m.camera !== null).length === 1 && mics.state.find((m) => m.onAir)!.fade === 1);
  mics.dispose();
  check("thrown away, nothing is left connected", ctx.nodes.every((n) => n.outs.length === 0));
}

console.log("After the last trackside view");
{
  const ctx = new Ctx();
  const out = new Node(ctx, "out");
  const mics = new TracksideMics(ctx as unknown as BaseAudioContext, out as unknown as AudioNode);
  const input = mics.input as unknown as Node;
  const { others } = mics;
  const shot = () => drive(mics, ctx, { fromX: -100, speed: 60, seconds: 3, frameS: () => 1 / 60, camera: () => ({ id: 1, x: 0, z: 20 }) });
  const elsewhere = (seconds: number) => {
    for (const end = ctx.currentTime + seconds; ctx.currentTime < end; ctx.currentTime += 1 / 60) mics.update(null);
  };
  /** What still sends sound on, apart from the three gains the mix always goes through */
  const wired = () => ctx.nodes.slice(4).filter((n) => n.outs.length > 0).length;
  shot();
  const up = wired();
  elsewhere(8);
  shot();
  check("a shot from a car in between keeps the same microphones", wired() === up && of(ctx, "convolver").length === 1);
  elsewhere(25);
  check("the replay over, they are taken down", up > 0 && wired() === 0 && input.outs.length === 1 && mics.state.length === 0, `${up} nodes, then ${wired()}`);
  check("the mix still goes straight through", of(ctx, "gain")[1].gain.value > 0.999 && of(ctx, "gain")[1].outs[0] === out);
  shot();
  check("the next replay puts them up again", wired() === up && mics.state.some((m) => m.onAir));
  check("and the other cars keep their way out", mics.others === others && (others as unknown as Node).outs[0] === out);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
