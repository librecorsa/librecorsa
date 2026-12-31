/**
 * The line the player is shown and its braking guide (node --import tsx src/lib/sim/shown-line-test.ts): the circuit's
 * own to the bit where V4's driver isn't moved off it; with a move, the line `fieldLine` gives V4's driver, painted and
 * solved there, while the car's own guide stays as it was. On RISE Motordrome's track data (public/, hosted:
 * `npm run fetch-dev-content`), given the other circuits' names.
 */
import { readFileSync } from "node:fs";
import { createRacingLineVisual } from "../render/racing-line-visual";
import { getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from "../track-data";
import { fieldLine } from "../v4-field-link";
import { AMG_GT3_PROFILE_CAR } from "./gt3/AmgGt3Sim";
import { shownGuideOf, shownLineOffsetM } from "./shown-line";
import { aiLineOffsetM, brakingGuideFor, solveBrakingGuide } from "./speed-profile";
import { LINE_MOVE_STEP_M, V4_LINE_MOVES, v4LineMoveAt } from "./v4-line-moves";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (ok) console.log(`PASS  ${name}`);
  else {
    failures++;
    console.log(`FAIL  ${name}${detail ? `: ${detail}` : ""}`);
  }
}

const id = "rwanda_official";
setActiveTrack(id, JSON.parse(readFileSync(new URL(`../../../public/tracks/${id}/track_data.json`, import.meta.url), "utf8")) as RawTrackJson);
const track = getActiveTrackData(1200);
const { samples } = track;
const named = (name: string): BuiltTrackData => Object.assign(Object.create(track) as BuiltTrackData, { id: name });
const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));

/** The middle of each dash's back edge as painted (m, + right of the road's centre), and every vertex */
function painted(on: BuiltTrackData, line: "f1" | "gt3" | "road") {
  const visual = createRacingLineVisual(on);
  const guide = shownGuideOf(on, solveBrakingGuide(samples, AMG_GT3_PROFILE_CAR, line));
  visual.update({ carS: 100, carSpeedMs: 50, guide });
  const vertices = Float32Array.from(visual.mesh.geometry.getAttribute("position").array);
  const colours = Float32Array.from(visual.mesh.geometry.getAttribute("color").array);
  visual.dispose();
  const across = samples.map((s, i) => {
    const x = (vertices[i * 12] + vertices[i * 12 + 3]) / 2 - s.position.x;
    const z = (vertices[i * 12 + 2] + vertices[i * 12 + 5]) / 2 - s.position.z;
    return (x * s.binormal.x + z * s.binormal.z) / (s.binormal.x ** 2 + s.binormal.z ** 2);
  });
  return { vertices, colours, across };
}

// 1. A circuit with no move: its own line and the car's own guide
{
  const plain = named("elsewhere");
  for (const line of ["f1", "gt3", "road"] as const) {
    check(`1. no move: the ${line} line is the circuit's, to the bit`, samples.every((s) => Object.is(shownLineOffsetM("elsewhere", s, line), aiLineOffsetM(s, line)) && Object.is(shownLineOffsetM(undefined, s, line), aiLineOffsetM(s, line))));
    const guide = brakingGuideFor(samples, "amg-gt3", AMG_GT3_PROFILE_CAR, line);
    check(`1. no move: the ${line} line's guide is the car's own`, shownGuideOf(plain, guide) === guide);
  }
}

// 2. Each circuit with a move
const plainPaint = { f1: painted(named("elsewhere"), "f1"), gt3: painted(named("elsewhere"), "gt3") };
for (const [name, stretches] of Object.entries(V4_LINE_MOVES)) {
  const on = named(name);
  for (const line of ["f1", "gt3"] as const) {
    const mine = stretches.filter((m) => m.line === line && !m.driverOnly);
    // (a guide of its own: the page solves one a circuit, and the shown one is kept by it)
    const own = solveBrakingGuide(samples, AMG_GT3_PROFILE_CAR, line);
    const speeds = Float64Array.from(own.speedMs);
    const envelope = Float64Array.from(own.brakeEnvelopeMs);
    const shown = shownGuideOf(on, own);
    const paint = painted(on, line);
    if (mine.length === 0) {
      check(`2. ${name}: the ${line} line shown as it is, to the bit`, shown === own && same(paint.vertices, plainPaint[line].vertices) && same(paint.colours, plainPaint[line].colours));
      continue;
    }
    const inside = (s: number) => mine.some((m) => s > m.from && s < m.from + (m.moves.length - 1) * LINE_MOVE_STEP_M);
    let off = 0;
    for (let i = 0; i < samples.length; i++) off = Math.max(off, Math.abs(paint.across[i] - plainPaint[line].across[i] - v4LineMoveAt(name, line, samples[i].s, true)));
    check(`2. ${name}'s ${line} line: painted where the move puts it`, off < 2e-3, `${off.toFixed(4)} m`);
    // (a dash runs to the next sample's place: the last one before a stretch bends towards it)
    const far = samples.every((s, i) => inside(s.s) || inside(samples[(i + 1) % samples.length].s) || same(paint.vertices.subarray(i * 12, i * 12 + 12), plainPaint[line].vertices.subarray(i * 12, i * 12 + 12)));
    check(`2. ${name}'s ${line} line: and nowhere else, to the bit`, far);
    const driven = fieldLine(on, line);
    let apart = 0;
    for (let i = 0; i < driven.length / 2; i++) apart = Math.max(apart, Math.abs(shownLineOffsetM(name, track.getSampleAtDistance(driven[i * 2]), line) - driven[i * 2 + 1]));
    check(`2. ${name}'s ${line} line: the line V4's driver is given`, apart < 1e-9, `${apart} m`);
    const solved = solveBrakingGuide(samples, AMG_GT3_PROFILE_CAR, line, (s) => shownLineOffsetM(name, s, line));
    check(`2. ${name}'s ${line} line: its guide solved along it, once`, shown !== own && same(shown.speedMs, solved.speedMs) && same(shown.brakingZone, solved.brakingZone) && shownGuideOf(on, own) === shown && !same(shown.speedMs, own.speedMs));
    check(`2. ${name}'s ${line} line: the car's own guide as it was`, same(own.speedMs, speeds) && same(own.brakeEnvelopeMs, envelope));
  }
  check(`2. ${name}: the road cars', the GT3s' there, moved with it`, samples.every((s) => s.racingLineOffsetRoad !== undefined || Object.is(shownLineOffsetM(name, s, "road"), shownLineOffsetM(name, s, "gt3"))));
}

// 3. A move for V4's driver alone is not shown
{
  const alone = Object.entries(V4_LINE_MOVES).flatMap(([name, stretches]) => stretches.filter((m) => m.driverOnly).map((m) => ({ name, m })));
  for (const { name, m } of alone) {
    const mid = m.from + ((m.moves.length - 1) * LINE_MOVE_STEP_M) / 2;
    check(`3. ${name}'s ${m.line} line at ${m.from} m: V4's driver moves, the line shown doesn't`, v4LineMoveAt(name, m.line, mid) !== 0 && v4LineMoveAt(name, m.line, mid, true) === 0);
  }
}

console.log(failures === 0 ? `\nAll ${checks} shown line checks passed.` : `\n${failures} of ${checks} shown line checks FAILED.`);
process.exit(failures === 0 ? 0 : 1);
