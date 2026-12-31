/**
 * Checks what the game does with sound stopped from outside. The car's sound (src/lib/sim/CarAudio.ts) on a stand-in
 * audio context that a device error suspends or a call interrupts: a press starts it again from either state; by itself
 * a suspended one gets one try, on a frame that would be heard, never in a pause, muted, before the first press or over
 * and over.
 * And, in the source, where the session and the page wire it: a pad's press starts the car's sound, and a pause from the
 * headphones or a media key (verify-music-playback.ts has the player's side) is never saved as the music's switch.
 * Run: npx tsx scripts/verify/verify-audio-outside-stop.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CarAudioEngine } from "../../src/lib/sim/CarAudio";
import type { TelemetryData } from "../../src/types/f1";

let failures = 0;
let passed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failures++;
  console.log(`  ${ok ? "ok" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

/** Any audio node or parameter: every property is another one, every call answers one, and as a number it is 0 */
function anything(): unknown {
  const own = new Map<PropertyKey, unknown>();
  return new Proxy(function () {}, {
    get: (_t, k) => {
      if (k === Symbol.toPrimitive) return () => 0;
      if (k === "then") return undefined;
      if (!own.has(k)) own.set(k, anything());
      return own.get(k);
    },
    set: (_t, k, v) => {
      own.set(k, v);
      return true;
    },
    apply: () => anything(),
  });
}

class FakeContext {
  static made: FakeContext[] = [];
  /** The state a new context starts in, and whether resume() is refused */
  static born = "running";
  refuse = false;
  state = FakeContext.born;
  sampleRate = 48000;
  currentTime = 0;
  resumes = 0;
  listeners: (() => void)[] = [];
  constructor() {
    FakeContext.made.push(this);
    return new Proxy(this, {
      get: (t, k) => (k in t ? Reflect.get(t, k) : typeof k === "string" && k.startsWith("create") ? () => anything() : undefined),
    });
  }
  destination = anything();
  listener = anything();
  addEventListener(type: string, fn: () => void): void {
    if (type === "statechange") this.listeners.push(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners = this.listeners.filter((l) => l !== fn);
  }
  decodeAudioData(): Promise<never> {
    return Promise.reject(new Error("no sound files here"));
  }
  move(state: string): void {
    this.state = state;
    for (const l of [...this.listeners]) l();
  }
  resume(): Promise<void> {
    this.resumes++;
    if (this.refuse) return Promise.reject(new Error("refused"));
    this.move("running");
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.move("closed");
    return Promise.resolve();
  }
}

const g = globalThis as unknown as Record<string, unknown>;
g.window = Object.assign(new EventTarget(), { AudioContext: FakeContext });
g.fetch = async () => ({ ok: false, status: 404 });
console.warn = () => {};

const tel = { speedKmh: 0, rpm: 4000, throttle: 0, brake: 0, gear: 1 } as unknown as TelemetryData;
/** `s` seconds of frames as the session runs them while the car drives */
function frames(engine: CarAudioEngine, ctx: FakeContext, s: number): void {
  for (let i = 0; i < Math.round(s * 20); i++) {
    if (ctx.state === "running") ctx.currentTime += 0.05;
    // (a running frame plays into the stand-in nodes, which is not what is checked here)
    else engine.update(tel, 0.05);
  }
}
function drive(born = "running"): { engine: CarAudioEngine; ctx: FakeContext } {
  FakeContext.born = born;
  const engine = new CarAudioEngine();
  engine.init();
  const ctx = FakeContext.made.at(-1)!;
  frames(engine, ctx, 20);
  ctx.resumes = 0;
  return { engine, ctx };
}

console.log("The player's press");
for (const state of ["suspended", "interrupted"]) {
  const { engine, ctx } = drive();
  ctx.move(state);
  engine.resume();
  check(`starts a context that is ${state}`, ctx.resumes === 1 && ctx.state === "running");
}
{
  const { engine, ctx } = drive();
  engine.resume();
  check("leaves a running one alone", ctx.resumes === 0);
  ctx.state = "closed";
  engine.resume();
  check("…and a closed one", ctx.resumes === 0);
}

console.log("By itself");
{
  const { engine, ctx } = drive();
  ctx.move("suspended");
  frames(engine, ctx, 0.8);
  check("a device error: waits a moment for the new device", ctx.resumes === 0);
  frames(engine, ctx, 0.4);
  check("…then starts again, with no press", ctx.resumes === 1 && ctx.state === "running", `${ctx.resumes} tries`);
}
{
  const { engine, ctx } = drive();
  ctx.move("interrupted");
  frames(engine, ctx, 120);
  check("a call or another app has the sound: it is left to them", ctx.resumes === 0);
  ctx.move("suspended");
  frames(engine, ctx, 2);
  check("…and left suspended after it: one try", ctx.resumes === 1 && ctx.state === "running", `${ctx.resumes} tries`);
}
{
  const { engine, ctx } = drive();
  ctx.refuse = true;
  ctx.move("suspended");
  frames(engine, ctx, 120);
  check("refused: one try, not one after another", ctx.resumes === 1, `${ctx.resumes} tries in 2 minutes`);
  ctx.move("interrupted");
  ctx.move("suspended");
  frames(engine, ctx, 10);
  check("…nor another as it goes from one stop to the other", ctx.resumes === 1);
  ctx.refuse = false;
  engine.resume();
  check("…and the next press starts it", ctx.resumes === 2 && ctx.state === "running");
}
{
  const { engine, ctx } = drive();
  ctx.move("suspended");
  frames(engine, ctx, 1.2);
  const first = ctx.resumes;
  frames(engine, ctx, 3);
  ctx.move("suspended");
  frames(engine, ctx, 60);
  check("a device that fails again at once gets no second try", first === 1 && ctx.resumes === 1, `${ctx.resumes} tries`);
  engine.resume();
  frames(engine, ctx, 30);
  ctx.move("suspended");
  frames(engine, ctx, 2);
  check("…one that failed much later does", ctx.resumes === 3 && ctx.state === "running", `${ctx.resumes} tries`);
}

console.log("Not in the game's own way");
{
  const { engine, ctx } = drive();
  engine.setPaused(true);
  ctx.move("suspended");
  frames(engine, ctx, 30);
  check("a pause, a menu, a replay standing still: no try", ctx.resumes === 0);
  engine.setPaused(false);
  frames(engine, ctx, 2);
  check("…it comes once the sound is wanted again", ctx.resumes === 1 && ctx.state === "running");
}
{
  const { engine, ctx } = drive();
  engine.setMuted(true);
  ctx.move("suspended");
  frames(engine, ctx, 30);
  check("muted: no try", ctx.resumes === 0);
}
{
  // The autoplay rules: refused at the start, it has never run
  FakeContext.born = "suspended";
  const engine = new CarAudioEngine();
  const resume = FakeContext.prototype.resume;
  let asked = 0;
  FakeContext.prototype.resume = function () {
    asked++;
    return Promise.reject(new Error("no press yet"));
  };
  engine.init();
  frames(engine, FakeContext.made.at(-1)!, 30);
  FakeContext.prototype.resume = resume;
  check("before the first press: only the start's own ask", asked === 1, `${asked}`);
}
{
  const { engine, ctx } = drive();
  engine.dispose();
  check("closed by the game: no try, and no listener left", ctx.resumes === 0 && ctx.listeners.length === 0);
}

console.log("The wiring");
{
  const src = (f: string) => readFileSync(join(__dirname, "../../src", f), "utf8");
  const session = src("lib/drive-session.ts");
  const page = src("components/LibreCorsaSimulator.tsx");
  check("a pad's button, trigger or pedal starts the car's sound", /device\.pressed\.size > 0 \|\| \(pedalDown && !pedalWasDown\)\)\) audio\.resume\(\)/.test(session));
  check("an outside pause is not saved as the music's switch", !/setRemote\([^;]*musicMuted: !on/.test(session));
  check("…the page hears of it", /musicPausedByOs: sharedMusic\(\)\.pausedByOs/.test(session));
  check("…the title says the music is off", /musicMuted: settings\.audio\.musicMuted \|\| musicPausedByOs/.test(page));
  check("…and its button plays it on, the saved switch left alone", /playMusicOn\(\) === true;[\s\S]{0,120}heldOutside && !prev\.audio\.musicMuted \? prev :/.test(page));
}

console.log(failures ? `\n${failures} of ${passed + failures} checks FAILED` : `\n${passed} checks passed`);
process.exit(failures ? 1 : 0);
