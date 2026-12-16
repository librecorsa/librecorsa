/**
 * V4AiField (node --import tsx src/lib/sim/v4-ai-field-test.ts): a race run on V4 holds every AI car on V4's grid
 * through the lights of a standing start and lets each go at lights out after its own reaction (in V4 steps, all in
 * the lights-out frame); a rolling start holds none; a race's pit stops and fuel are left out and said so; and no car
 * V4 holds or that has no driver is put back by the marshals. On a fake link and RISE Motordrome's track data
 * (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync } from "node:fs";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { aiDriversFor } from "./ai-opponents";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { TrackEnvironment } from "./track-environment";
import { V4AiField, type V4FieldLinkLike } from "./v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "./v4-field-car";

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

/** A fake link: no poses (the cars stand where placed), every hold and place logged with the frame it came in */
function rig(nAi: number) {
  let frame = 0;
  const holds: { frame: number; slot: number; mode: number; steps: number }[] = [];
  const places: number[] = [];
  const infos: string[] = [];
  const link: V4FieldPort & V4FieldLinkLike = {
    pose: () => null,
    leadS: 0,
    place: (slot) => void places.push(slot),
    capMs: new Float64Array(20).fill(NaN),
    biasM: new Float64Array(20).fill(NaN),
    frame: () => void frame++,
    dispose: () => undefined,
    setHold: (slot, mode, steps = 0) => void holds.push({ frame, slot, mode, steps }),
    recoverable: () => false,
  };
  const base = createAmgGt3Sim(track, null);
  const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined);
  const drivers = aiDriversFor(nAi);
  const cars = drivers.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const field = new V4AiField(link, track, player, drivers, new TrackEnvironment(track), cars, 80, { info: (m: string) => void infos.push(m) });
  return { field, holds, places, infos, frameNow: () => frame };
}
const phaseOf = (f: V4AiField) => (f as unknown as { phase: string }).phase;
const reactOf = (f: V4AiField) => (f as unknown as { cars: { ai: { slot?: number } | null; launchReactS: number }[] }).cars.filter((c) => c.ai).map((c) => ({ slot: c.ai!.slot!, react: c.launchReactS }));

// 1. A standing start: every AI car on the grid hold, then let go at lights out after its own reaction
{
  const { field, holds, places, frameNow } = rig(7);
  field.startRace(true);
  const grid = holds.filter((h) => h.mode === 1).map((h) => h.slot).sort((a, b) => a - b);
  check("1. every AI car's V4 car placed on the grid", [1, 2, 3, 4, 5, 6, 7].every((s) => places.includes(s)), places.join());
  check("1. every AI car held on V4's grid (GRID), the player's not", grid.join() === "1,2,3,4,5,6,7", grid.join());
  let lightsOutFrame = -1;
  for (let i = 0; i < 60 * 20 && lightsOutFrame < 0; i++) {
    field.update(1 / 60);
    if (phaseOf(field) === "racing") lightsOutFrame = frameNow();
  }
  check("1. the lights went out", lightsOutFrame > 0);
  const frees = holds.filter((h) => h.mode === 0);
  check("1. every AI car freed once, all in the lights-out frame", frees.length === 7 && frees.every((h) => h.frame === lightsOutFrame), JSON.stringify(frees.map((h) => [h.slot, h.frame])) + ` at ${lightsOutFrame}`);
  const reacts = reactOf(field);
  const exact = frees.every((h) => {
    const r = reacts.find((c) => c.slot === h.slot);
    return r !== undefined && h.steps === Math.round(r.react / 0.002) && h.steps > 0;
  });
  check("1. each after its own reaction, in V4 steps (0.002 s)", exact, JSON.stringify(frees.map((h) => [h.slot, h.steps])) + " " + JSON.stringify(reacts));
  const before = holds.length;
  for (let i = 0; i < 120; i++) field.update(1 / 60);
  check("1. no hold sent while racing", holds.length === before);
}

// 2. A rolling start: no car held (the formation's pace caps hold the field)
{
  const { field, holds } = rig(5);
  field.startRace(false);
  check("2. every AI car free on a rolling start", holds.length === 5 && holds.every((h) => h.mode === 0 && h.steps === 0), JSON.stringify(holds));
  for (let i = 0; i < 600; i++) field.update(1 / 60);
  check("2. nothing more sent at the green", holds.length === 5, String(holds.length));
}

// 3. A race's pit stops and fuel: left out on V4, said once
{
  const { field, infos } = rig(3);
  const f = field as unknown as { pitStopsRequired: number; fuelUse: boolean };
  f.pitStopsRequired = 1;
  f.fuelUse = true;
  field.startRace(true);
  check("3. run without the pit stop and the fuel", f.pitStopsRequired === 0 && !f.fuelUse && field.guarded.join() === "1 pit stop(s),race fuel", field.guarded.join());
  check("3. said in the log", infos.length === 1 && infos[0].includes("run without 1 pit stop(s) and race fuel"), infos.join());
  check("3. no flashback on V4", (field as unknown as { restoreField?: unknown }).restoreField === undefined);
}

// 4. Stuck recovery: an undriven V4 car standing past the lights is never put back (no respawn storm)
{
  const { field, places } = rig(5);
  field.startRace(true);
  const placed = places.length;
  for (let i = 0; i < 60 * 30; i++) field.update(1 / 60);
  check("4. 25 s of racing with the AI cars standing still: none placed again", places.length === placed, `${placed} → ${places.length}`);
}

console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 AI field checks passed.`);
process.exit(failures ? 1 : 0);
