/**
 * Holds the CamTool port (src/lib/replay/camtool, from CamTool 3) to what CamTool 3's own code answers
 * (fixtures/camtool/golden.json, written by scripts/camtool/gen_golden.lua): the curves, the cubic solver, whole laps of
 * a made-up camera file frame by frame, the pit lane and the sound of a cut. Then what the port does its own way: a shot
 * that looks the same at any frame rate and any replay speed, and holds still while the replay is paused. And the files:
 * CamTool 2's read as it saves them, saved ones read back the same, and anything else turned away.
 *
 * Run: npx tsx scripts/verify/verify-camtool.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromLook, lookVector, rollFromUp } from "../../src/lib/replay/camtool/angles";
import { CutFade } from "../../src/lib/replay/camtool/cut-fade";
import { loadDocument, newDocument, toJson } from "../../src/lib/replay/camtool/data";
import { decodeFov, encodeFov } from "../../src/lib/replay/camtool/fov";
import { interpolateBezier, interpolateLinear, interpolateSin, solveCubic } from "../../src/lib/replay/camtool/interpolation";
import { isCarInPitLane } from "../../src/lib/replay/camtool/pit-lane";
import { CamToolPlayback, type PlaybackOutput } from "../../src/lib/replay/camtool/playback";
import type { CamToolDocument, CamToolMode, CamToolVec3 } from "../../src/lib/replay/camtool/types";

type Cell = number | false;
interface Golden {
  curves: { name: string; x: number[]; y: number[]; rows: Cell[][] }[];
  cubics: Cell[][];
  file: unknown;
  frames: number;
  scenarios: {
    name: string;
    mode?: CamToolMode;
    list?: "pos" | "time";
    rate?: number;
    jumpAt?: number;
    zeroFill?: boolean;
    extra?: boolean;
    pit?: boolean;
    rows: Cell[][];
  }[];
  pits: [number, number, number, boolean][];
  fades: [number, number, number][];
}
const golden = JSON.parse(readFileSync(join(__dirname, "fixtures/camtool/golden.json"), "utf8")) as Golden;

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

/** The worst gap between our numbers and CamTool's, with where it is */
class Gap {
  worst = 0;
  at = "";
  cells = 0;
  add(ours: number | null | undefined, theirs: Cell, at: string): void {
    this.cells++;
    const a = ours ?? null;
    const gap = theirs === false || a === null ? (theirs === false && a === null ? 0 : Infinity) : Math.abs(a - theirs);
    if (gap > this.worst || Number.isNaN(gap)) {
      this.worst = Number.isNaN(gap) ? Infinity : gap;
      this.at = `${at}: ${a} for ${theirs}`;
    }
  }
}
const same = (name: string, gap: Gap, tolerance: number) =>
  check(name, gap.cells > 0 && gap.worst <= tolerance, `${gap.cells} numbers, worst ${gap.worst.toExponential(1)}${gap.worst > tolerance ? ` at ${gap.at}` : ""}`);

const orNull = (v: number | null) => (v === null || Number.isNaN(v) ? null : v);

console.log("Curves, against CamTool 3");
{
  const [bezier, sin, linear, cyclic, cubic] = [new Gap(), new Gap(), new Gap(), new Gap(), new Gap()];
  for (const { name, x, y, rows } of golden.curves) {
    for (const [t, ...want] of rows) {
      const at = `${name}, ${t}`;
      bezier.add(orNull(interpolateBezier(t as number, x, y)), want[0], at);
      sin.add(orNull(interpolateSin(t as number, x, y)), want[1], at);
      linear.add(orNull(interpolateLinear(t as number, x, y)), want[2], at);
      cyclic.add(orNull(interpolateLinear(t as number, x, y, true)), want[3], at);
    }
  }
  for (const [a, b, c, d, want] of golden.cubics) cubic.add(orNull(solveCubic(a as number, b as number, c as number, d as number)), want, `${a} ${b} ${c} ${d}`);
  same("the Bézier through the keyframes", bezier, 1e-9);
  same("the sine ease", sin, 1e-9);
  same("straight lines", linear, 1e-9);
  same("straight lines round the lap", cyclic, 1e-9);
  same("the cubic solver", cubic, 1e-9);
}

/** The car's lap in gen_golden.lua: a tilted circle, in CamTool space */
function carAt(p: number): CamToolVec3 {
  const a = p * 2 * Math.PI;
  return { x: Math.cos(a) * 400, y: Math.sin(a) * 400, z: 10 + Math.sin(a * 3) * 15 };
}

console.log("Whole laps, frame by frame, against CamTool 3");
const doc = loadDocument(golden.file);
for (const s of golden.scenarios) {
  const playback = new CamToolPlayback({ byTime: false, legacyZeroFill: s.zeroFill ?? false, list: s.list ?? "pos" });
  playback.setMode(s.mode ?? doc.interpolation_mode);
  const rate = s.rate ?? 1;
  const [place, aim, lens, cameras] = [new Gap(), new Gap(), new Gap(), new Set<number>()];
  let wrongCamera = 0;
  let row = 0;
  for (let i = 1; i <= golden.frames; i++) {
    let p = (i - 1) / (golden.frames - 1);
    if (s.jumpAt && i >= s.jumpAt) p = (p + 0.31) % 1;
    if (s.jumpAt === i) playback.jumped();
    const out = playback.frame(doc, {
      trackPos: p,
      replayPos: i * rate,
      frameMs: 1000 / 60,
      inPitLane: Boolean(s.pit) && p > 0.55 && p < 0.95,
      replayRate: rate,
      dt: rate / 60,
      clock: (i * rate) / 60,
      seedHeading: 1.2,
      seedPitch: -0.05,
      seedFocusM: 80,
      car: carAt(p),
      extraCar: s.extra ? carAt((p + (i < 500 ? 0.02 : 0.05)) % 1) : null,
      extraCarId: s.extra ? (i < 500 ? 7 : 8) : null,
    });
    if (s.rows[row]?.[0] !== i) continue;
    const [, camera, x, y, z, heading, pitch, lx, ly, lz, ux, uy, uz, fov, focus, factor] = s.rows[row++];
    if (camera !== out.camera) wrongCamera++;
    cameras.add(out.camera);
    const at = `frame ${i}, camera ${out.camera}`;
    const stood = out.active;
    place.add(stood ? out.position.x : null, x, at);
    place.add(stood ? out.position.y : null, y, at);
    place.add(stood ? out.position.z : null, z, at);
    for (const [a, b] of [[out.heading, heading], [out.pitch, pitch], [out.look.x, lx], [out.look.y, ly], [out.look.z, lz], [out.up.x, ux], [out.up.y, uy], [out.up.z, uz]] as const) aim.add(a, b, at);
    lens.add(out.fovDeg, fov, at);
    lens.add(out.focusM, focus, at);
    if (factor !== false) lens.add(out.focusFactor, factor, at);
  }
  check(`${s.name}: the same camera on air`, wrongCamera === 0 && row === s.rows.length, `${cameras.size} cameras, ${row} frames`);
  same(`${s.name}: where it stands`, place, 1e-7);
  same(`${s.name}: where it looks`, aim, 1e-7);
  same(`${s.name}: its lens and focus`, lens, 1e-7);
}

console.log("The pit lane, and the sound of a cut, against CamTool 3");
{
  const wrong = golden.pits.filter(([p, x, y, want]) => isCarInPitLane(doc, p, x, y, false) !== want);
  check("which side of the pit wall the car is on", wrong.length === 0 && golden.pits.some((r) => r[3]), `${golden.pits.length} places`);
  check("without recorded paths the game says", isCarInPitLane(newDocument(), 0.5, 0, 0, true) && !isCarInPitLane(newDocument(), 0.5, 0, 0, false));
  const fade = new CutFade();
  const gap = new Gap();
  golden.fades.forEach(([camera, car, want], i) => gap.add(fade.update(1 / 60, camera, car), want, `frame ${i}`));
  same("the sound dips at each cut and comes back over half a second", gap, 1e-12);
}

console.log("The same shot at any frame rate");
{
  // One trackside camera, filming the car go by at 80 m/s with CamTool's usual lead
  const shot: CamToolDocument = {
    ...newDocument(),
    pos: [
      {
        camera_in: 0,
        camera_use_tracking_point: 1,
        tracking_offset: -0.1,
        tracking_strength_heading: 1,
        tracking_strength_pitch: 1,
        camera_shake_strength: 0.3,
        camera_offset_shake_strength: 0.3,
        keyframes: [{ keyframe: 0, interpolation: { loc_x: 0, loc_y: 40, loc_z: 6, camera_fov: 12 } }],
      },
    ],
  };
  const SPEED = 80;
  /** The aim at `sampleAt` replay seconds, from frames of `dts` real seconds in turn */
  const film = (byTime: boolean, dts: readonly number[], rate: number, sampleAt: readonly number[]): number[] => {
    const playback = new CamToolPlayback({ byTime });
    const got: number[] = [];
    let t = 0;
    let before = { t: 0, heading: 0 };
    for (let i = 0; got.length < sampleAt.length; i++) {
      const dt = (i === 0 ? 0 : dts[i % dts.length]) * rate;
      t += dt;
      const car = { x: -200 + SPEED * t, y: 0, z: 0.5 };
      const out = playback.frame(shot, { trackPos: t / 100, replayRate: rate, dt, clock: t, car });
      while (got.length < sampleAt.length && t >= sampleAt[got.length] - 1e-9) {
        const at = sampleAt[got.length];
        const w = t > before.t ? Math.min(1, (at - before.t) / (t - before.t)) : 1;
        got.push(before.heading + (out.heading - before.heading) * w);
      }
      before = { t, heading: out.heading };
    }
    return got;
  };
  const at = Array.from({ length: 30 }, (_, i) => 1 + i * 0.1);
  const reference = film(false, [1 / 60], 1, at);
  /** Worst difference of aim (degrees) from CamTool at 60 fps */
  const off = (got: readonly number[]) => (Math.max(...got.map((h, i) => Math.abs(h - reference[i]))) * 180) / Math.PI;
  const at60 = off(film(true, [1 / 60], 1, at));
  check("at 60 fps it is CamTool's", at60 < 1e-6, `${at60.toExponential(1)}°`);
  const uneven = [1 / 144, 1 / 40, 1 / 90, 1 / 61];
  for (const [name, dts] of [["30 fps", [1 / 30]], ["144 fps", [1 / 144]], ["240 fps", [1 / 240]], ["uneven frames", uneven]] as const) {
    const ours = off(film(true, dts, 1, at));
    const theirs = off(film(false, dts, 1, at));
    check(`at ${name} it still is`, ours < 0.12 && theirs > ours * 4, `${ours.toFixed(3)}° off; counted by frame, ${theirs.toFixed(2)}°`);
  }
  // Slow motion shakes less, by the replay's speed, as CamTool's does; its shake is well under this
  const slow = off(film(true, [1 / 60], 0.25, at));
  check("in slow motion the lead is as long", slow < 0.2, `${slow.toFixed(3)}° off`);

  const playback = new CamToolPlayback();
  let last: PlaybackOutput | null = null;
  const frame = (t: number, dt: number) =>
    (last = structuredClone(playback.frame(shot, { trackPos: t / 100, replayRate: dt > 0 ? 1 : 0, dt, clock: t, car: { x: -200 + SPEED * t, y: 0, z: 0.5 } })));
  for (let i = 0; i <= 150; i++) frame(i / 60, i ? 1 / 60 : 0);
  // The first paused frame has no shake of its own to add (the replay's speed scales it): hold it to the second
  frame(150 / 60, 0);
  const held = last!.heading;
  for (let i = 0; i < 300; i++) frame(150 / 60, 0);
  check("paused, it holds its aim", Math.abs(last!.heading - held) < 1e-12, `${Math.abs(last!.heading - held).toExponential(1)} rad after 5 s`);
}

console.log("Angles and the lens");
{
  let worst = 0;
  for (let h = -3; h <= 3; h += 0.37) {
    for (let p = -1.4; p <= 1.4; p += 0.31) {
      const v = lookVector(h, p);
      const back = fromLook(v.x, v.y, v.z);
      const turn = Math.abs(((back.heading - h + 5 * Math.PI) % (2 * Math.PI)) - Math.PI);
      worst = Math.max(worst, turn, Math.abs(back.pitch - p), Math.abs(Math.hypot(v.x, v.y, v.z) - 1));
    }
  }
  check("a look vector gives its angles back", worst < 1e-9, worst.toExponential(1));
  check("the lens comes back as stored", [1, 5, 24.5, 90].every((d) => Math.abs(decodeFov(encodeFov(d)) - d) < 1e-9));
  const rolled = new CamToolPlayback();
  const tilted: CamToolDocument = { ...newDocument(), pos: [{ camera_in: 0, keyframes: [{ keyframe: 0, interpolation: { loc_x: 0, loc_y: 0, loc_z: 0, rot_x: -0.2, rot_y: 0.3, rot_z: 1 } }] }] };
  const out = rolled.frame(tilted, { trackPos: 0.1, replayRate: 1, dt: 0, clock: 0, car: { x: 9, y: 0, z: 0 } });
  check("a rolled camera's up vector gives the roll back", Math.abs(rollFromUp(out.look.x, out.look.y, out.look.z, out.up.x, out.up.y, out.up.z) - 0.3) < 1e-9);
}

console.log("Camera files");
{
  check("a CamTool 2 file is read as one", doc.interpolation_mode === "legacy" && doc.version === 2 && doc.pos.length === 8 && doc.time.length === 2);
  check("its lenses in degrees", Math.abs((doc.pos[0].keyframes[0].interpolation.camera_fov ?? 0) - 9) < 1e-9);
  const ids = [...doc.time, ...doc.pos].map((c) => c.id);
  check("every camera has an id of its own", new Set(ids).size === ids.length && !ids.includes(undefined) && doc.next_camera_id > Math.max(...(ids as number[])));
  const text = toJson(doc);
  const again = loadDocument(JSON.parse(text));
  check("saved and read back it is the same", toJson(again) === text && again.interpolation_mode === "legacy");
  const mine = loadDocument(JSON.parse(toJson(newDocument())));
  check("an empty file stays one, played by CamTool 3's maths", mine.pos.length === 0 && mine.interpolation_mode === "fixed");
  const refused = (raw: unknown) => {
    try {
      loadDocument(raw);
      return false;
    } catch {
      return true;
    }
  };
  check("anything else is turned away", [null, 3, [], {}, { version: 3, pos: [] }, { pos: "x" }].every(refused));
  const sloppy = loadDocument({ pos: [null, { keyframes: [{ keyframe: 0.1 }, 4] }, { camera_in: 0.5 }] });
  const quiet = new CamToolPlayback();
  const out = quiet.frame(sloppy, { trackPos: 0.2, replayRate: 1, dt: 0, clock: 0, car: { x: 0, y: 0, z: 0 } });
  check("a camera with nothing in it stands nowhere, and breaks nothing", sloppy.pos.length === 2 && out.active === false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
