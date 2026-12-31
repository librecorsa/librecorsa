/**
 * The racing lines out of players' laps (node --import tsx src/lib/sim/player-lines-test.ts): every circuit's file reads
 * and is the one the game asks for; a car's line is its kind's and its own difference; the line shown, its guide and the
 * way into the pits follow it, and the car's own guide doesn't; which line the AI drives, and how hard. On RISE
 * Motordrome's track data (public/, hosted: `npm run fetch-dev-content`).
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRacingLineVisual } from "../render/racing-line-visual";
import { getActiveTrackData, setActiveTrack, type BuiltTrackData, type RawTrackJson } from "../track-data";
import { VEHICLE_MODEL_IDS } from "../../types/f1";
import { AMG_GT3_PROFILE_CAR } from "./gt3/AmgGt3Sim";
import { LiveBrakingGuide } from "./live-braking-guide";
import { PLAYER_LINE_CIRCUITS } from "./player-lines-circuits";
import { type PlayerLinesFile, readPlayerLines } from "./player-lines";
import { betterOnPlayersLine, type LineRun, PLAYERS_LINE_GRIPS, RACE_GRIPS } from "../../../scripts/ai/lib/line-grips";
import { shownGuideOf, shownLineOffsetM } from "./shown-line";
import { aiLineOffsetM, brakingGuideFor } from "./speed-profile";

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

const pub = new URL("../../../public/", import.meta.url);
const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, pub), "utf8"));

// 1. The files
{
  const files = readdirSync(new URL("racing-lines/", pub)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  check("1. the game asks for the circuits there are files for", files.length === PLAYER_LINE_CIRCUITS.size && files.every((id) => PLAYER_LINE_CIRCUITS.has(id)));
  const cars = new Set<string>(VEHICLE_MODEL_IDS);
  for (const id of files) {
    const { cars: own, kinds, road } = read(`racing-lines/${id}.json`) as PlayerLinesFile;
    const bad = [
      road.length >= 12 ? "" : "road",
      Object.values(kinds).every((k) => k.every((mm) => Math.abs(mm) < 25_000)) ? "" : "a line off the road",
      Object.entries(own).every(([car, { kind, off }]) => cars.has(car) && !!kinds[kind] && off.every((cm) => Math.abs(cm) < 1500)) ? "" : "a car",
      Object.entries(own).every(([car, { ai }]) => ai === undefined || PLAYERS_LINE_GRIPS.includes(ai) || ai === RACE_GRIPS[id]?.[car]) ? "" : "a share of grip",
    ].filter(Boolean);
    if (bad.length) check(`1. ${id}'s file`, false, bad.join(", "));
  }
  check(`1. ${files.length} files hold lines and nothing else out of range`, failures === 0);
}

const id = "rwanda_official";
setActiveTrack(id, read(`tracks/${id}/track_data.json`) as RawTrackJson);
const track = getActiveTrackData(1200);
const { samples } = track;
const file = read(`racing-lines/${id}.json`) as PlayerLinesFile;
const lines = readPlayerLines(file, track);

// 2. Read for the circuit it was made on, and no other
{
  check("2. the file reads on its circuit", lines !== null);
  const moved: PlayerLinesFile = { ...file, road: file.road.map(([x, z], k) => (k === 5 ? [x + 1, z] : [x, z])) };
  check("2. left out where the road has moved", readPlayerLines(moved, track) === null);
  for (const [what, raw] of [["nothing", null], ["a page", "<html>"], ["another version", { ...file, version: 2 }], ["no lines", { ...file, kinds: {} }], ["a line with a gap", { ...file, kinds: { ...file.kinds, f1: [1, null, 2, 3] } }], ["a share of grip no car has", { ...file, cars: { ...file.cars, "amg-gt3": { ...file.cars["amg-gt3"], ai: 9 } } }]] as const)
    check(`2. ${what} is no file`, readPlayerLines(raw, track) === null);
}

// 3. One car's line
const amg = lines!.lineFor("amg-gt3", "gt3")!;
const kind = lines!.lineFor(null, "gt3")!;
{
  check("3. the same line each time it's asked for", lines!.lineFor("amg-gt3", "gt3") === amg && lines!.lineFor(null, "gt3") === kind && amg !== kind);
  const given = readPlayerLines({ ...file, cars: { ...file.cars, "amg-gt3": { ...file.cars["amg-gt3"], ai: 0.94 }, lc26: { ...file.cars.lc26, ai: undefined } } }, track)!;
  check("3. the AI's share of its grip on it, none where the AI is better on the circuit's own or the file doesn't know the car", given.lineFor("amg-gt3", "gt3")!.aiGrip === 0.94 && given.lineFor("lc26", "f1")!.aiGrip === null && kind.aiGrip === null);
  check("3. a car the file doesn't know drives its kind's", lines!.lineFor("a-mod-car", "gt3") === kind && lines!.lineFor("toString", "gt3") === kind);
  check("3. a kind's line is the file's values at the track's samples", samples.every((s, i) => Object.is(kind.offsetM(s), file.kinds.gt3![i] / 1000)));
  const { off } = file.cars["amg-gt3"];
  const apart = samples.map((s) => amg.offsetM(s) - kind.offsetM(s));
  check("3. a car's is its difference away from that", Math.abs(Math.max(...apart) * 100 - Math.max(...off)) < 8 && Math.abs(Math.min(...apart) * 100 - Math.min(...off)) < 8);
  const L = track.totalLengthM;
  const jump = Math.abs(amg.offsetM({ s: L - 0.01 }) - amg.offsetM({ s: 0.01 }));
  check("3. it closes over the start line", jump < 0.02 && Math.abs(amg.offsetM({ s: -5 }) - amg.offsetM({ s: L - 5 })) < 1e-9, `${jump}`);
  const out = Math.max(...samples.map((s) => Math.abs(amg.offsetM(s)) - s.width / 2));
  check("3. it stays on the road", out < 0.15, `${out.toFixed(2)} m past the edge`);
}

// 4. Shown with it
{
  const own = brakingGuideFor(samples, "amg-gt3", AMG_GT3_PROFILE_CAR, "gt3");
  const before = Float64Array.from(own.speedMs);
  const plain = shownGuideOf(track, own);
  const shown = shownGuideOf(track, own, amg);
  check("4. without one the guide is as it was", plain === own && plain.path === undefined);
  check("4. its guide runs along it", shown !== own && shown.path === amg && shown.speedMs.some((v, i) => Math.abs(v - own.speedMs[i]) > 0.5));
  check("4. kept, not solved again each frame", shownGuideOf(track, own, amg) === shown);
  check("4. the car's own guide stays as it was", own.path === undefined && own.speedMs.every((v, i) => Object.is(v, before[i])));
  check("4. another line, another guide", shownGuideOf(track, own, kind).path === kind && shownGuideOf(track, own).path === undefined);
  const live = new LiveBrakingGuide();
  const followed = live.update(shownGuideOf(track, own, amg), { grip: 0.9, massKg: AMG_GT3_PROFILE_CAR.massKg }, 0.016, true);
  check("4. the guide that follows the grip keeps to it", followed?.path === amg);
  check("4. ... and to the next one", live.update(shownGuideOf(track, own), { grip: 0.9 }, 0.016, true)?.path === undefined);

  const visual = createRacingLineVisual(track as BuiltTrackData);
  const across = () => {
    const at = visual.mesh.geometry.getAttribute("position").array;
    return samples.map((s, i) => {
      const x = (at[i * 12] + at[i * 12 + 3]) / 2 - s.position.x;
      const z = (at[i * 12 + 2] + at[i * 12 + 5]) / 2 - s.position.z;
      return (x * s.binormal.x + z * s.binormal.z) / (s.binormal.x ** 2 + s.binormal.z ** 2);
    });
  };
  const off = (want: (i: number) => number) => Math.max(...across().map((x, i) => Math.abs(x - want(i))));
  visual.update({ carS: 100, carSpeedMs: 50, guide: own });
  const first = off((i) => aiLineOffsetM(samples[i], "gt3"));
  visual.update({ carS: 100, carSpeedMs: 50, guide: shownGuideOf(track, own, amg) });
  const then = off((i) => amg.offsetM(samples[i]));
  visual.update({ carS: 100, carSpeedMs: 50, guide: own });
  const back = off((i) => aiLineOffsetM(samples[i], "gt3"));
  check("4. painted on the circuit's line, then on the car's, then back", Math.max(first, then, back) < 0.02, [first, then, back].map((x) => x.toFixed(3)).join(" "));
  visual.dispose();
  check("4. the way into the pits leaves from it", Object.is(shownLineOffsetM(id, samples[40], "gt3", amg), amg.offsetM(samples[40])));
}

// 5. Which line the AI drives (scripts/ai/player-line-grips.ts), out of what a car made of each alone
{
  const run = (lap: number, offS = 0, laps = 3): LineRun => ({ laps: Array.from({ length: laps }, () => lap), offS, wallS: 0 });
  const pick = (own: LineRun, ...tried: [number, LineRun][]) => betterOnPlayersLine(own, tried.map(([grip, r]) => ({ grip, run: r })), 3);
  const wall = (lap: number): LineRun => ({ ...run(lap), wallS: 0.016 });
  check("5. the quicker line, on the share below one it was clean on too", pick(run(92), [1.03, run(90)], [1, run(91)]) === 1 && pick(run(92), [1.03, run(90, 2)], [1, run(91)], [0.97, run(91.5)]) === 0.97);
  check("5. a touch of a wall isn't clean", pick(run(92), [1.03, wall(90)], [1, run(91)], [0.97, run(91.5)]) === 0.97 && pick(run(92), [1.03, run(90)], [1, wall(91)]) === null);
  check("5. its own where that is quicker, the players' where they are as quick", pick(run(90), [1.03, run(90.5)], [1, run(91)]) === null && pick(run(90), [1.03, run(90)], [1, run(90.2)]) === 1);
  check("5. staying on the road comes before the lap", pick(run(90, 5), [1.03, run(92)], [1, run(93)]) === 1 && pick(run(92, 5), [0.94, run(91, 4)], [0.91, run(93, 2)]) === 0.91 && pick(run(92, 2), [0.94, run(90, 4)], [0.91, run(91, 1.9)]) === null);
  check("5. a run cut short counts for nothing", pick(run(92), [1.03, run(80, 0, 1)], [1, run(91)]) === null && pick(run(92, 0, 0), [1.03, run(94)], [1, run(95)]) === 1 && pick(run(92, 0, 1), [1, run(95, 0, 2)]) === null);
}

// 6. What the races chose is what the circuits' files say
{
  const wrong = Object.entries(RACE_GRIPS).flatMap(([circuit, cars]) => {
    const said: Partial<PlayerLinesFile["cars"]> = (read(`racing-lines/${circuit}.json`) as PlayerLinesFile).cars;
    return Object.entries(cars).filter(([car, grip]) => said[car]?.ai !== grip).map(([car]) => `${circuit} ${car}`);
  });
  check("6. the files carry the grips the races chose", wrong.length === 0, wrong.join(", "));
}

console.log(`${checks - failures}/${checks} passed`);
if (failures) process.exit(1);
