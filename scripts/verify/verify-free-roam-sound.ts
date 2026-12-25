/**
 * What the free-roam city sounds like (src/lib/audio/city): its day turns to night with the lamps, people are heard on
 * their street only, passing cars grow louder with speed and nearness, the nearest few have a voice and no two share
 * one, a horn rings for as long as it is pressed, a crash is as loud as it was hard and near, nothing plays or is fetched when it could not be heard, and nothing
 * stays behind. Then the files themselves: there, small, with no click where they repeat, and credited.
 *
 *   npx tsx scripts/verify/verify-free-roam-sound.ts
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import * as THREE from "three";
import { bedShares, type CityPlace } from "../../src/lib/audio/city/beds";
import { CRASH_REACH_M, crashLevel } from "../../src/lib/audio/city/crashes";
import { CitySound, type CitySoundFrame } from "../../src/lib/audio/city/city-sound";
import { PASSING_REACH_M, PASSING_VOICES, passingLevel } from "../../src/lib/audio/city/passing-cars";
import { CITY_SOUND_CREDITS } from "../../src/lib/audio/city/credits";
import { EDGE_S, FOLD_S, HORN_LOOP, seamless } from "../../src/lib/audio/city/samples";
import { TrafficCar } from "../../src/lib/traffic/car";
import type { TrafficCrash } from "../../src/lib/traffic/crash";
import type { TrafficSim } from "../../src/lib/traffic/sim";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}

// --- A Web Audio of our own: what is connected, what plays, and where each level is headed ----------------------------
class Param {
  constructor(public value = 0) {}
  setTargetAtTime(v: number): void {
    if (!Number.isFinite(v)) throw new Error(`a parameter set to ${v}`);
    this.value = v;
  }
  cancelScheduledValues(): void {}
}
const all: Node[] = [];
class Node {
  readonly to: Node[] = [];
  readonly gain: Param;
  readonly pan = new Param();
  readonly frequency = new Param();
  readonly playbackRate: Param;
  buffer: Buffer | null;
  loop: boolean;
  started = false;
  stopped = false;
  constructor(_ctx?: unknown, o: { gain?: number; buffer?: Buffer; playbackRate?: number; loop?: boolean } = {}) {
    this.gain = new Param(o.gain ?? 1);
    this.playbackRate = new Param(o.playbackRate ?? 1);
    this.buffer = o.buffer ?? null;
    this.loop = o.loop ?? false;
    all.push(this);
  }
  connect(n: Node): Node {
    this.to.push(n);
    return n;
  }
  disconnect(): void {
    this.to.length = 0;
  }
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}
class Buffer {
  readonly data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number
  ) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  get duration(): number {
    return this.length / this.sampleRate;
  }
  getChannelData(c: number): Float32Array {
    return this.data[c];
  }
}
const ctx = {
  currentTime: 0,
  state: "running",
  createBuffer: (c: number, n: number, r: number) => new Buffer(c, n, r),
  // (each file has a value of its own in it, to know its loop by)
  decodeAudioData: async (bytes: { url: string }) => {
    const buffer = new Buffer(2, 8 * 8000, 8000);
    for (const d of buffer.data) d.fill(1 + SAMPLES.findIndex((name) => bytes.url.includes(`/${name}.`)));
    return buffer;
  },
};
const SAMPLES = ["day", "night", "people", "roll", "horn", "thud", "crunch", "glass"] as const;
const fetched: string[] = [];
let network = true;
Object.assign(globalThis, {
  AudioBufferSourceNode: Node,
  GainNode: Node,
  BiquadFilterNode: Node,
  StereoPannerNode: Node,
  fetch: async (url: string) => {
    fetched.push(url);
    return { ok: network, status: network ? 200 : 503, arrayBuffer: async () => ({ url }) };
  },
});
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

// --- The beds -----------------------------------------------------------------------------------------------------------
const share = (at: Partial<CityPlace>) => {
  const out = { day: 0, night: 0, people: 0 };
  bedShares({ night: 0, rain: 0, speedMs: 0, streetM: 4, heightM: 1, ...at }, out);
  return out;
};
const noon = share({});
const midnight = share({ night: 1 });
check("noon is the day's sound, midnight the night's", noon.day === 1 && noon.night === 0 && midnight.day < 1e-9 && midnight.night === 1);
const dusk = [0, 0.25, 0.5, 0.75, 1].map((night) => share({ night }));
check("the evening goes from one to the other without a dip", dusk.every((s) => Math.abs(s.day ** 2 + s.night ** 2 - 1) < 1e-9));
check("people are heard on the street by day, hardly at night, and stay in when it rains", noon.people === 1 && midnight.people <= 0.3 && share({ rain: 1 }).people <= 0.25);
check("... and not from a park, from high above, or by a car that hurries past", share({ streetM: 60 }).people === 0 && share({ heightM: 60 }).people === 0 && share({ speedMs: 25 }).people < 0.25);

// --- The passing cars ---------------------------------------------------------------------------------------------------
const at = (kmh: number, d = 4) => passingLevel(kmh / 3.6, 0, d, false, 0);
const doubled = 20 * Math.log10(at(60) / at(30));
check("twice the speed is about 10 dB louder, as tyres are", Math.abs(doubled - 9.9) < 0.5, `${doubled.toFixed(1)} dB`);
check("nearer is louder, and past the reach there is nothing", at(50, 5) > at(50, 10) && at(50, 10) > at(50, 40) && at(50, PASSING_REACH_M) === 0);
check("a lorry is louder than a car, a wet road than a dry one, pulling away than rolling", passingLevel(10, 0, 5, true, 0) > passingLevel(10, 0, 5, false, 0) && passingLevel(10, 0, 5, false, 1) > passingLevel(10, 0, 5, false, 0) && passingLevel(3, 2, 5, false, 0) > passingLevel(3, 0, 5, false, 0));

// --- A drive through it -------------------------------------------------------------------------------------------------
const cars: TrafficCar[] = [];
const car = (id: number, x: number, z: number, v: number): TrafficCar => {
  const c = new TrafficCar(cars.length);
  Object.assign(c, { id, on: true, x, z, y: 0, v, dirX: 1, dirZ: 0, paint: 0.5 });
  cars.push(c);
  return c;
};
const sim = {
  timeS: 0,
  near(x: number, z: number, reach: number, out: TrafficCar[]) {
    let n = 0;
    for (const c of cars) if (c.on && Math.hypot(c.x - x, c.z - z) < reach) out[n++] = c;
    return n;
  },
};
const camera = new THREE.PerspectiveCamera();
const output = new Node();
const sound = new CitySound(null);
const DT = 1 / 60;
const step = (o: Partial<CitySoundFrame> = {}) => {
  camera.updateMatrixWorld();
  sound.update({ context: ctx as unknown as AudioContext, output: output as unknown as AudioNode, active: true, camera, inside: false, night: 0, rain: 0, wet: 0, traffic: sim as unknown as TrafficSim, dt: DT, ...o });
  ctx.currentTime += DT;
  sim.timeS += DT;
};
const run = async (seconds: number, o: Partial<CitySoundFrame> = {}, each?: () => void) => {
  for (let t = 0; t < seconds; t += DT) {
    each?.();
    step(o);
    await settle();
  }
};
/** What plays on until something ends it: the file, and the level it is headed for */
const heard = (file: (typeof SAMPLES)[number]) => all.filter((n) => n.started && !n.stopped && n.loop && n.buffer?.data[0][n.buffer.length >> 1] === 1 + SAMPLES.indexOf(file)).map((source) => ({ source, level: levelOf(source) }));
function levelOf(n: Node): number {
  let level = 1;
  for (let at: Node | undefined = n.to[0]; at && at !== output; at = at.to[0]) level *= at.gain.value;
  return level;
}

async function drive(): Promise<void> {
  sound.update({ context: null, output: null, active: true, camera, inside: false, night: 0, rain: 0, wet: 0, traffic: null, dt: DT });
  await run(0.5, { active: false });
  check("before the drive nothing is built or fetched", all.length === 1 && fetched.length === 0);
  await run(1);
  check("by day the city fetches its day, and neither its night nor what no car needs yet", fetched.some((u) => u.includes("/day.")) && !fetched.some((u) => /night|roll|horn/.test(u)), fetched.join(" "));
  check("... and plays it once", heard("day").length === 1 && heard("day")[0].level > 0.01);
  await run(1, { night: 1 });
  check("at night the day is silent and the night is there", heard("day")[0].level < 1e-6 && heard("night")[0]?.level > 0.01);
  const open = levelOf(heard("night")[0].source);
  await run(0.2, { night: 1, inside: true });
  check("from inside the car it is quieter", levelOf(heard("night")[0].source) < 0.7 * open);

  // Twelve cars, the nearest first: the nearest few are heard
  for (let i = 0; i < 12; i++) car(100 + i, 5 + i * 6, 3, 12);
  await run(1);
  const rolling = heard("roll");
  check("the nearest cars have a voice each, the rest none", rolling.length === PASSING_VOICES && rolling.every((v) => v.level > 0), `${rolling.length} voices`);
  const [mover] = cars;
  let [front, back] = [0, 0];
  mover.x = -40;
  await run(80 / 20, {}, () => {
    mover.x += 20 * DT;
    mover.v = 20;
    const loudest = heard("roll").sort((a, b) => b.level - a.level)[0]?.source.playbackRate.value ?? 1;
    if (mover.x > -12 && mover.x < -8) front = loudest;
    if (mover.x > 8 && mover.x < 12) back = loudest;
  });
  check("a car that comes is heard higher than the same car going away", front > back * 1.05, `${front.toFixed(3)} against ${back.toFixed(3)}`);
  for (const c of cars) c.on = false;
  await run(0.5);
  check("an empty street is quiet again", heard("roll").every((v) => v.level === 0));

  // A horn, pressed for 0.4 s
  const angry = car(200, 10, 0, 0);
  angry.hornUntil = sim.timeS + 0.1;
  await run(0.2);
  angry.hornUntil = sim.timeS + 0.4;
  let rang = 0;
  await run(1, {}, () => void (rang += heard("horn").some((h) => h.level > 0) ? DT : 0));
  check("a horn rings for as long as it is pressed", Math.abs(rang - 0.4) < 0.05, `${rang.toFixed(2)} s`);
  for (let i = 0; i < 8; i++) car(300 + i, 10 + i, 5, 0).hornUntil = sim.timeS + 1;
  await run(0.2);
  check("eight at once: the pool holds", heard("horn").length === 3);
  for (const c of cars) c.on = false;
  await run(2);

  // Crashes: [the layers heard, how loud, how much of them reaches the output unmuffled, how far to the right]
  const crash = async (ms: number, x: number, own = false, o: Partial<CitySoundFrame> = {}) => {
    const from = all.length;
    sound.crash({ car: cars[0], other: null, own, x, y: 0, z: 0, nx: 1, nz: 0, ms } satisfies TrafficCrash);
    step(o);
    await settle();
    const sources = all.slice(from).filter((n) => n.started);
    const names = sources.map((n) => SAMPLES[(n.buffer?.data[0][0] ?? 0) - 1]);
    const loud = sources.reduce((sum, n) => sum + levelOf(n), 0);
    const pan = sources[0]?.to[0].to[0].to[0]?.pan.value ?? 0;
    ctx.currentTime += 12;
    return { names, loud, pan, once: sources.every((n) => !n.loop) };
  };
  const [bump, bang, wreck] = [await crash(1.5, 5), await crash(6, 5), await crash(15, 5)];
  check("a bump is a thud, a harder hit crunches too, and a wreck throws glass", bump.names.join() === "thud" && bang.names.join() === "thud,crunch" && wreck.names.join() === "thud,crunch,glass", [bump, bang, wreck].map((c) => c.names.join("+")).join(", "));
  check("... each louder than the last, and heard once", bump.loud < bang.loud && bang.loud < wreck.loud && wreck.once);
  const [near, far, beyond] = [await crash(15, 12), await crash(15, 90), await crash(15, CRASH_REACH_M + 5)];
  check("further away is quieter, and past the reach there is nothing", near.loud > far.loud * 3 && far.loud > 0 && beyond.names.length === 0, `${near.loud.toFixed(2)}, ${far.loud.toFixed(2)}`);
  check("it is heard from its side", near.pan > 0.5 && (await crash(15, -12)).pan < -0.5);
  const [mine, others] = [await crash(8, 12, true, { inside: true }), await crash(8, 12, false, { inside: true })];
  check("the player's own comes through the car, whatever the windows keep out", mine.loud > others.loud * 1.4 && mine.pan === 0, `${mine.loud.toFixed(2)} against ${others.loud.toFixed(2)}`);
  check("no crash is louder than the drive can take", [0, 1, 2].reduce((sum, i) => sum + crashLevel(i, 60), 0) < 2.6 && [0, 1, 2].every((i) => crashLevel(i, 0) === 0));
  const pile = all.length;
  for (let i = 0; i < 20; i++) {
    sound.crash({ car: cars[0], other: null, own: false, x: 5 + i, y: 0, z: 0, nx: 1, nz: 0, ms: 5 + i });
    step();
  }
  const ringing = all.slice(pile).filter((n) => n.started && !n.stopped).length;
  check("a pile-up holds the pool", ringing > 0 && ringing <= 5 * 3, `${ringing} sources`);
  ctx.currentTime += 12;

  await run(0.3, { active: false });
  check("paused or left: horns, cars and the city fall silent", SAMPLES.every((f) => heard(f).every((v) => v.level === 0)));

  sound.dispose();
  check("the end of the drive leaves nothing playing", all.every((n) => !n.started || n.stopped || !n.loop) && all.slice(pile).every((n) => !n.started || n.stopped || n.to.length === 0), `${all.filter((n) => n.started).length} sources stopped`);

  // The network away, then back
  network = false;
  fetched.length = 0;
  for (const c of cars) c.on = false;
  const later = new CitySound(null);
  const again = (o: Partial<CitySoundFrame> = {}) => later.update({ context: ctx as unknown as AudioContext, output: output as unknown as AudioNode, active: true, camera, inside: false, night: 0, rain: 1, wet: 1, traffic: null, dt: DT, ...o });
  for (let i = 0; i < 60; i++) {
    again();
    await settle();
  }
  const tries = fetched.length;
  network = true;
  ctx.currentTime += 30;
  for (let i = 0; i < 3; i++) {
    again();
    await settle();
  }
  check("a file that does not come is asked for again later, not every frame", tries <= 4 && heard("day").length === 1, `${tries} requests in 60 frames`);
  later.dispose();
}

// --- The files ----------------------------------------------------------------------------------------------------------
{
  const rate = 8000;
  const from = new Buffer(1, 10 * rate, rate);
  for (let i = 0; i < from.length; i++) from.data[0][i] = Math.sin(i * 0.05) + i / from.length;
  const loop = seamless(ctx as unknown as BaseAudioContext, from as unknown as AudioBuffer) as unknown as Buffer;
  const d = loop.data[0];
  let step = 0;
  for (let i = 1; i < d.length; i++) step = Math.max(step, Math.abs(d[i] - d[i - 1]));
  check("a loop ends where it starts", Math.abs(d[0] - d[d.length - 1]) <= step * 1.5 && Math.abs(loop.duration - (10 - 2 * EDGE_S - FOLD_S)) < 0.01);
}
const DIR = "public/audio/city";
const LOOPS = ["day", "night", "people", "roll"];
const ONCE = ["thud", "crunch", "glass"];
const files = [...[...LOOPS, ...ONCE].flatMap((n) => [`${n}.ogg`, `${n}.mp3`]), "horn.wav"];
const gone = files.filter((f) => !existsSync(`${DIR}/${f}`));
check("every recording is there, in both formats", gone.length === 0, gone.join(" "));
if (!gone.length) {
  const bytes = ["ogg", "mp3"].map((ext) => [...LOOPS, ...ONCE].reduce((sum, n) => sum + statSync(`${DIR}/${n}.${ext}`).size, 0) / 1e6);
  check("... and all of them are less than 2 MB to download", bytes.every((b) => b < 2), bytes.map((b) => `${b.toFixed(2)} MB`).join(", "));
  const wav = readFileSync(`${DIR}/horn.wav`);
  const [rate, data] = [wav.readUInt32LE(24), wav.subarray(44)];
  const s = (i: number) => data.readInt16LE(i * 2) / 32768;
  const [a, b, length] = [Math.round(HORN_LOOP.start * rate), Math.round(HORN_LOOP.end * rate), data.length / 2];
  let step = 0;
  for (let i = a + 1; i < Math.min(b, length); i++) step = Math.max(step, Math.abs(s(i) - s(i - 1)));
  check("the horn's held part is inside its file and repeats without a click", a > 0 && b < length && Math.abs(s(a) - s(b - 1)) <= step, `${HORN_LOOP.start}..${HORN_LOOP.end} of ${(length / rate).toFixed(3)} s`);
}
const credits = readFileSync("CREDITS.md", "utf8");
check(
  "each recording's title, author, page and licence are in the credits",
  SAMPLES.every((id) => CITY_SOUND_CREDITS.some((c) => c.id === id && c.title.length > 3 && credits.split("\n").some((l) => [`(\`${id}\`)`, c.title, c.author, c.url, `[${c.license}](${c.licenseUrl})`].every((part) => l.includes(part)))))
);
check("no circuit downloads the city's sound with its own code", !/^import (?!type).*audio\/city/m.test(readFileSync("src/lib/drive-session.ts", "utf8")));

void drive().then(() => {
  console.log(failed ? `\n${failed} free roam sound check(s) failed` : "\nall free roam sound checks passed");
  if (failed) process.exit(1);
});
