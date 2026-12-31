/**
 * V4AiField (node --import tsx src/lib/sim/v4-ai-field-test.ts): a race run on V4 holds every AI car on V4's grid
 * through the lights of a standing start and lets each go at lights out after its own reaction (in V4 steps, all in
 * the lights-out frame); a rolling start holds none; a race's pit stops are left out and said so; its fuel is from V4's
 * table, the same on every run, V4 is never asked to drive a lap for it (nor for the grid after qualifying: its worker
 * would step no race meanwhile), and a race longer than a tank burns none and says so; no car
 * V4 holds or that has no driver is put back by the marshals; a race's start waits, no time passing, until V4 has its
 * cars, and starts without one V4 refused or stopped answering about; a car out on an empty tank is out of fuel, not damaged; and a flashback goes back to V4's newest snapshot at or
 * before the moment, in a ring of one a second then one every 15 s, with the field's own state; and the player's damage is
 * V4's verdict on car 0. On a fake link and RISE Motordrome's track data
 * (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { localizeRaceControlDetail } from "@/components/hud/race-control-i18n";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { createVehicleSim, VEHICLE_MODELS } from "../cars/vehicle-models";
import { MOD_PHYSICS_FORMAT, modSimProfile } from "../mods/mod-physics";
import { AiOpponentField, aiDriversFor } from "./ai-opponents";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { TrackEnvironment } from "./track-environment";
import { leadInLaps, raceFuelLapsPossible, type RaceFuelState } from "./race-fuel";
import { aiLineOffsetM } from "./speed-profile";
import { V4AiField, snapshotSlotFor, snapshotTiers, type V4FieldLinkLike } from "./v4-ai-field";
import { V4_FUEL_TABLE_MARGIN, v4TableFuelLap } from "./v4-race-fuel";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "./v4-field-car";
import { V4SimClock } from "./v4-sim-clock";
import type { PlayerDamageStatus } from "@/types/f1";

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
function rig(nAi: number, snapshotSlots = 0, pits: "none" | "sent" | "lacking" = "lacking") {
  let frame = 0;
  /** Each grid place's race fuel as last sent (kg; NaN: out again) */
  const fuel = new Map<number, number>();
  const pitAsks: { slot: number; box: number; compound: string; serviceS: number; repair: boolean }[] = [];
  const pitCancels: number[] = [];
  const saves: number[] = [];
  const restores: number[] = [];
  const prepared: number[] = [];
  const holds: { frame: number; slot: number; mode: number; steps: number }[] = [];
  const raceClockStarts: number[] = [];
  const places: number[] = [];
  const infos: string[] = [];
  const retired: number[] = [];
  const drivers = new Map<number, [number, number]>();
  const link: V4FieldPort & V4FieldLinkLike = {
    pose: () => null,
    leadS: 0,
    place: (slot) => void places.push(slot),
    capMs: new Float64Array(20).fill(NaN),
    biasM: new Float64Array(20).fill(NaN),
    frame: () => void frame++,
    dispose: () => undefined,
    setHold: (slot, mode, steps = 0) => void holds.push({ frame, slot, mode, steps }),
    startRaceClock: () => void raceClockStarts.push(frame),
    recoverable: () => false,
    carFlags: new Uint32Array(20),
    carFuelKg: new Float32Array(20).fill(20),
    onIncident: null,
    retire: (slot) => void retired.push(slot),
    setDriver: (slot, skill, aggression) => void drivers.set(slot, [skill, aggression]),
    snapshotSlots,
    pits,
    carPitState: new Uint8Array(20),
    pitRequest: (slot, box, o) => (pitAsks.push({ slot, box, ...o }), true),
    pitCancel: (slot) => void pitCancels.push(slot),
    setCarFuel: (slot, kg, burns) => void fuel.set(slot, burns ? kg : NaN),
    snapshotSave: (slot) => void saves.push(slot),
    snapshotHeld: (slot) => saves.includes(slot),
    snapshotRestore: (slot) => (restores.push(slot), true),
    prepareSnapshots: (n) => void prepared.push(n),
  };
  const base = createAmgGt3Sim(track, null);
  const player = V4FieldPlayerCar.ofPlayer(base, link, base, () => undefined);
  const defs = aiDriversFor(nAi);
  const cars = defs.map((_, i) => V4FieldCar.of(base, i + 1, link));
  const env = new TrackEnvironment(track);
  const newField = () => new V4AiField(link, track, player, defs, env, cars, 80, { info: (m: string) => void infos.push(m) });
  return { field: newField(), newField, env, holds, raceClockStarts, places, infos, retired, link, drivers, saves, restores, prepared, pitAsks, pitCancels, fuel, player, base, frameNow: () => frame };
}
const phaseOf = (f: V4AiField) => (f as unknown as { phase: string }).phase;
const reactOf = (f: V4AiField) => (f as unknown as { cars: { ai: { slot?: number } | null; launchReactS: number }[] }).cars.filter((c) => c.ai).map((c) => ({ slot: c.ai!.slot!, react: c.launchReactS }));

// 1. A standing start: every AI car on the grid hold, then let go at lights out after its own reaction
{
  const { field, holds, raceClockStarts, places, frameNow } = rig(7);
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
  check("1. startRaceClock called once on the lights-out frame", raceClockStarts.length === 1 && raceClockStarts[0] === lightsOutFrame, `${JSON.stringify(raceClockStarts)} vs ${lightsOutFrame}`);
}

// 2. A rolling start: no car held (the formation's pace caps hold the field)
{
  const { field, holds } = rig(5);
  field.startRace(false);
  check("2. every AI car free on a rolling start", holds.length === 5 && holds.every((h) => h.mode === 0 && h.steps === 0), JSON.stringify(holds));
  for (let i = 0; i < 600; i++) field.update(1 / 60);
  check("2. nothing more sent at the green", holds.length === 5, String(holds.length));
}

// 3. A V4 with no pit lane: the race runs without its stops (none missed at the flag), said once
{
  const { field, infos } = rig(3);
  const f = field as unknown as { pitStopsRequired: number };
  f.pitStopsRequired = 1;
  field.startRace(true);
  check("3. nothing left out at the start", infos.length === 0 && field.guarded.length === 0, infos.join());
  field.update(1 / 60);
  field.update(1 / 60);
  check("3. no pit lane in V4: run without the stop, said once", f.pitStopsRequired === 0 && field.guarded.join() === "1 pit stop(s)" && infos.length === 1 && infos[0].includes("1 pit stop(s)"), field.guarded.join() + " | " + infos.join());
}

// 3b. In a race each V4 driver runs at the field's pace for it that moment: this lap's, and what a flag or a push makes of it
{
  const { field, drivers, link } = rig(5);
  let told = 0;
  const set = link.setDriver;
  link.setDriver = (slot, skill, aggression) => (told++, set(slot, skill, aggression));
  field.startRace(true);
  const f = field as unknown as { cars: { ai: { slot?: number } | null; pace: number; basePace: number }[]; driverPaceNow(car: object, share: number): void };
  for (let i = 0; i < 60 * 20 && phaseOf(field) !== "racing"; i++) field.update(1 / 60);
  for (let i = 0; i < 10; i++) field.update(1 / 60);
  const car = f.cars.find((c) => c.ai?.slot === 2)!;
  check("3b. racing: this lap's pace", Math.abs(drivers.get(2)![0] - car.pace) < 0.02 && car.pace !== car.basePace, `${drivers.get(2)![0]} / ${car.pace}`);
  told = 0;
  f.driverPaceNow(car, 1);
  const at = drivers.get(2)![0];
  f.driverPaceNow(car, 0.9);
  check("3b. a yellow's lift reaches it", Math.abs(drivers.get(2)![0] / at - 0.9) < 0.002, `${at} → ${drivers.get(2)![0]}`);
  told = 0;
  f.driverPaceNow(car, 0.901);
  check("3b. told only of a real change", told === 0, String(told));
}

// 4. Stuck recovery: an undriven V4 car standing past the lights is never put back (no respawn storm)
{
  const { field, places } = rig(5);
  field.startRace(true);
  const placed = places.length;
  for (let i = 0; i < 60 * 30; i++) field.update(1 / 60);
  check("4. 25 s of racing with the AI cars standing still: none placed again", places.length === placed, `${placed} → ${places.length}`);
}

// 6. Each V4 driver: the field's pace for the car and its temperament, again when the difficulty changes
{
  const { field, drivers } = rig(5);
  const paces = () => (field as unknown as { cars: { ai: { slot?: number } | null; basePace: number }[] }).cars.filter((c) => c.ai).map((c) => [c.ai!.slot!, c.basePace] as const);
  check("6. every AI car's driver given at once", drivers.size === 5 && paces().every(([slot, pace]) => drivers.get(slot)?.[0] === pace), JSON.stringify([...drivers]));
  check("6. paces and aggressions in V4's ranges, and not all the same", [...drivers.values()].every(([sk, ag]) => sk > 0.8 && sk <= 1.05 && ag >= 0 && ag <= 1) && new Set([...drivers.values()].map((d) => d[1])).size > 1);
  const before = drivers.get(1)![0];
  field.setSkill(20);
  check("6. a lower difficulty: slower drivers", drivers.get(1)![0] < before, `${before} → ${drivers.get(1)![0]}`);
  // An easy level takes its corners slower too, as its TS cars do
  check("6. ... by more than its pace alone", paces().every(([slot, pace]) => drivers.get(slot)![0] < 0.99 * pace), JSON.stringify([...drivers]));
}

// 7. V4's contacts counted beside the field's own (walls apart), and told to race control as the field's own
{
  const { field, link } = rig(3);
  field.startRace(true);
  let n = 0;
  while (phaseOf(field) !== "racing" && n++ < 60 * 30) field.update(1 / 60);
  link.onIncident?.(2, 3, 0, 1, 4.5, 100);
  link.onIncident?.(2, 255, 1, 2, 9, 120);
  check("7. one car contact and one wall hit from V4", field.contactCheck.v4 === 1 && field.contactCheck.v4Walls === 1, JSON.stringify(field.contactCheck));
  field.update(1 / 60);
  const cars = (field as unknown as { cars: { code: string; ai: { slot?: number } | null }[] }).cars;
  const codes = [2, 3].map((s) => cars.find((c) => c.ai?.slot === s)!.code).sort().join();
  const contact = field.incidents.find((e) => e.kind === "contact") as { a: string; b: string; impactMs: number } | undefined;
  check("7. the car contact goes to race control as one of the field's own", contact !== undefined && [contact.a, contact.b].sort().join() === codes && contact.impactMs === 4.5 && field.contactCheck.told === 1, JSON.stringify(contact));
  field.update(1 / 60);
  check("7. once", !field.incidents.some((e) => e.kind === "contact") && field.contactCheck.told === 1);
  const seq0 = field.playerCarContact?.seq ?? 0;
  link.onIncident?.(0, 2, 0, 3, 6, 140);
  field.update(1 / 60);
  const felt = field.playerCarContact;
  check("7. V4's contact of the player's car moves the player's contact counter, at its closing speed", felt !== undefined && felt.seq === seq0 + 1 && felt.speedMs === 6, JSON.stringify(felt));
  link.onIncident?.(2, 3, 0, 4, 6, 160);
  field.update(1 / 60);
  check("7. a contact between two AI cars leaves it", field.playerCarContact?.seq === seq0 + 1, JSON.stringify(field.playerCarContact));
}

// 5. Retirements agree: a car V4 wrecked is a DNF in the field; one the field retires leaves V4's world, once
{
  const { field, retired, link } = rig(4);
  field.startRace(true);
  for (let i = 0; i < 60 * 8; i++) field.update(1 / 60);
  const cars = (field as unknown as { cars: { code: string; ai: { slot?: number } | null; retired: boolean; retiredReason: string | null }[] }).cars;
  const two = cars.find((c) => c.ai?.slot === 2)!;
  check("5. before: nobody out", !cars.some((c) => c.retired) && retired.length === 0);
  link.carFlags[2] = 1 << 5; // TERMINAL_DAMAGE
  field.update(1 / 60);
  check("5. V4's terminal damage: the field's car retired (damage), its incident out", two.retired && two.retiredReason === "damage" && field.incidents.some((e) => e.kind === "retired" && e.code === two.code), JSON.stringify(field.incidents.map((e) => e.kind)));
  check("5. and V4 told to take it out", retired.join() === "2", retired.join());
  const three = cars.find((c) => c.ai?.slot === 3)!;
  three.retired = true;
  field.update(1 / 60);
  check("5. a car the field retires goes out of V4's world too", retired.includes(3));
  const report = field.report();
  check("5. the results show both out", report.cars.filter((c) => c.retired).length === 2, JSON.stringify(report.cars.map((c) => [c.code, c.retired])));
}

// 5b. A car V4 stops on its laps after the flag (its race fuel is one lap over the distance) keeps the result it has
{
  const { field, retired, link } = rig(4);
  field.startRace(true);
  for (let i = 0; i < 60 * 8; i++) field.update(1 / 60);
  type Car = { code: string; ai: { slot?: number } | null; retired: boolean; removed: boolean; clock: { finishTimeS: number | null } };
  const cars = (field as unknown as { cars: Car[] }).cars;
  const winner = cars.find((c) => c.ai?.slot === 2)!;
  const canRecover = (c: Car) => (field as unknown as { canRecover(sim: unknown): boolean }).canRecover(c.ai);
  link.recoverable = () => true;
  winner.clock.finishTimeS = 5;
  field.update(1 / 60);
  const placeOf = () => field.report().cars.find((c) => c.code === winner.code)!.position;
  check("5b. before: it leads on the flag, and may be put back", placeOf() === 1 && canRecover(winner), String(placeOf()));
  link.carFlags[2] = 1 << 4; // RETIRED
  field.update(1 / 60);
  check("5b. out of V4's world after the flag: it keeps its place, no DNF", !winner.retired && placeOf() === 1 && !field.incidents.some((e) => e.kind === "retired"), `place ${placeOf()}`);
  check("5b. it is taken off the road, out of V4's world, and never put back", winner.removed && retired.join() === "2" && !canRecover(winner), retired.join());
}

// 5c. Why a car V4 has out is out: an empty tank is out of fuel, on the results and on the feed; a wreck is damage, dry or not
{
  const { field, link } = rig(4);
  field.startRace(true);
  for (let i = 0; i < 60 * 8; i++) field.update(1 / 60);
  const cars = (field as unknown as { cars: { label: string; ai: { slot?: number } | null }[] }).cars;
  const labelOf = (slot: number) => cars.find((c) => c.ai?.slot === slot)!.label;
  link.carFlags[1] = 1 << 4; // RETIRED, on an empty tank
  link.carFuelKg[1] = 0;
  link.carFlags[2] = 1 << 4; // RETIRED, with fuel on board
  link.carFlags[3] = (1 << 4) | (1 << 5); // wrecked, and its tank empty too
  link.carFuelKg[3] = 0;
  field.update(1 / 60);
  const entry = (slot: number) => field.status().standings?.find((e) => e.driverCode === labelOf(slot));
  const reasons = [1, 2, 3].map((slot) => entry(slot)?.dnfReason);
  check("5c. the results: out of fuel, damage, damage", reasons.join() === "fuel,damage,damage", reasons.join());
  const said = field.raceControl.live(field.timeS).filter((m) => m.kind === "retired").reverse().map((m) => m.detail);
  check("5c. the feed: out of fuel, and no cause for another driver's damage, as before", JSON.stringify(said) === JSON.stringify(["Out of fuel", undefined, undefined]), JSON.stringify(said));
  const languages = readdirSync("src/i18n/messages");
  const words = languages.map((l) => {
    const hud = JSON.parse(readFileSync(`src/i18n/messages/${l}/hud.json`, "utf8"));
    const feed = localizeRaceControlDetail("Out of fuel", (key) => hud.raceIncidentFeed.messages[key]);
    return { l, ok: Boolean(feed) && feed === hud.recoveryPrompt.title.fuel && hud.raceResults.dnfReasons.fuel === feed && (l === "en" || feed !== "Out of fuel") };
  });
  check("5c. both say it in all 14 languages, in the words of the driver's own prompt", languages.length === 14 && words.every((w) => w.ok), words.filter((w) => !w.ok).map((w) => w.l).join());
}

// 8. Flashback: V4's snapshots in a tiered ring, a flashback back to the newest at or before the moment
{
  const t140 = snapshotTiers(140);
  const t100 = snapshotTiers(100);
  check("8. 140 slots: 60 of a second, 80 of 15 s (20 minutes)", t140.fine === 60 && t140.coarse === 80 && t140.everyS === 15, JSON.stringify(t140));
  check("8. 100 slots: the old ones still every 15 s, reaching 10 minutes (the budget cuts the tier, not its spacing)", t100.fine === 60 && t100.coarse === 40 && t100.everyS === 15, JSON.stringify(t100));
  const t88 = snapshotTiers(88);
  check("8. 88 slots (20 cars in 64 MiB): 60 of a second, 28 of 15 s (8 minutes back)", t88.fine === 60 && t88.coarse === 28 && t88.everyS === 15, JSON.stringify(t88));
  check("8. no slots: none", snapshotSlotFor(5, snapshotTiers(0)) === null);
  const at = (sec: number) => snapshotSlotFor(sec, t140);
  check("8. slots: second 1 → 1, 61 → 1, a multiple of 15 to the coarse ring only (0 → 60, 15 → 61, 1200 → 60)", at(1) === 1 && at(61) === 1 && at(0) === 60 && at(15) === 61 && at(1200) === 60 && at(30) === 62);

  const { field, saves, restores, prepared } = rig(3, 140);
  const clock = () => (field as unknown as { raceTimeS: number }).raceTimeS;
  field.startRace(true);
  check("8. the race's ring is set at its start, before any save: 4 cars on a desktop, the full 140", prepared.length === 1 && prepared[0] === 140 && saves.length === 0, `${prepared} saves ${saves.length}`);
  check("8. nothing saved before the lights", saves.length === 0);
  let n = 0;
  while (phaseOf(field) !== "racing" && n++ < 60 * 30) field.update(1 / 60);
  while (clock() < 90.5) field.update(1 / 60);
  check("8. one save a race second", saves.length === 91, String(saves.length));
  check("8. a flashback carries the reach of the whole race (null)", field.flashbackReachS === null);
  const r1 = field.flashbackRewindS(10.5);
  check("8. 10.5 s back: to the second at or before it", r1 !== null && r1 >= 10.5 - 1e-6 && r1 < 11.5 + 1e-9, String(r1));
  const r2 = field.flashbackRewindS(70);
  const t2 = clock() - (r2 ?? 0);
  check("8. 70 s back (past the last minute): to a 15 s snapshot", r2 !== null && r2 >= 70 && Math.abs(t2 - Math.round(t2 / 15) * 15) < 0.02 && r2 < 85.1, `${r2} → t ${t2}`);
  check("8. before the start: none", field.flashbackRewindS(200) === null);

  const cars = (field as unknown as { cars: { ai: { slot?: number } | null; pitStops: number }[] }).cars;
  const one = cars.find((c) => c.ai?.slot === 1)!;
  one.pitStops = 1;
  const before = clock();
  field.restoreField([], r1!);
  check("8. V4 told to restore the slot of that second", restores.length === 1 && restores[0] === snapshotSlotFor(Math.floor(before - r1!), t140), `${restores} vs ${snapshotSlotFor(Math.floor(before - r1!), t140)}`);
  check("8. the race clock back to it", Math.abs(clock() - (before - r1!)) < 1e-6, `${clock()}`);
  check("8. the field's pit bookkeeping back to it", one.pitStops === 0);
  check("8. snapshots after it are gone: a flashback now lands on it", field.flashbackRewindS(0.2) !== null && field.flashbackRewindS(0.2)! < 1.21 && field.restoresV4World);
  const saved = saves.length;
  for (let i = 0; i < 90; i++) field.update(1 / 60);
  check("8. saves go on from there", saves.length === saved + 1 || saves.length === saved + 2, `${saved} → ${saves.length}`);
}

// 9. A V4 that keeps no snapshots: no flashback in the race, and the player told it reaches back 0
{
  const { field } = rig(2, 0);
  field.startRace(true);
  let n = 0;
  while (phaseOf(field) !== "racing" && n++ < 60 * 30) field.update(1 / 60);
  for (let i = 0; i < 300; i++) field.update(1 / 60);
  check("9. no rewind, reach 0", field.flashbackRewindS(1) === null && field.flashbackReachS === 0, String(field.flashbackReachS));
}

// 10. A pit stop on V4: asked near the turn-off, followed through V4's pit states, serviced as it leaves, racing again
{
  const { field, link, pitAsks, pitCancels } = rig(3, 0, "sent");
  const lane = track.pitLane;
  check("10. RISE has a pit lane", lane !== null && lane !== undefined);
  field.startRace(true);
  let n = 0;
  while (phaseOf(field) !== "racing" && n++ < 60 * 30) field.update(1 / 60);
  for (let i = 0; i < 60; i++) field.update(1 / 60);
  type Car = { ai: { slot?: number; teleportToDistance(s: number, v?: number): void; sMeters: number; tireCompound: string } | null; pitWant: unknown; pitRun: { phase: string; serviceLeftS: number; serviceTotalS: number } | null; pitStops: number; pitBox: number; code: string };
  const cars = (field as unknown as { cars: Car[] }).cars;
  const one = cars.find((c) => c.ai?.slot === 1)!;
  const L = track.totalLengthM;
  one.ai!.teleportToDistance((lane!.leaveTrackS - 1500 + L) % L, 0);
  field.update(1 / 60);
  one.pitWant = { compound: "hard", repairS: 0 };
  field.update(1 / 60);
  check("10. far from the turn-off: not asked yet", pitAsks.length === 0);
  one.ai!.teleportToDistance((lane!.leaveTrackS - 200 + L) % L, 0);
  field.update(1 / 60);
  const ask = pitAsks[0];
  check("10. near it: V4 asked, its box, the compound, the crew's time", pitAsks.length === 1 && ask.slot === 1 && ask.box === one.pitBox && ask.compound === "hard" && ask.serviceS >= 2.2 && ask.serviceS <= 5.2 && !ask.repair, JSON.stringify(pitAsks));
  field.update(1 / 60);
  check("10. asked once", pitAsks.length === 1);
  link.carPitState[1] = 2;
  field.update(1 / 60);
  check("10. V4 has it in the lane: the field's stop", one.pitRun !== null && one.pitRun.phase === "in" && one.pitWant === null);
  const row = () => field.status().standings.find((r: { driverCode?: string; code?: string }) => (r.driverCode ?? r.code) === one.code) as { inPit?: boolean; pitBox?: { elapsedS: number; totalS: number } } | undefined;
  check("10. in the pits on the towers", row()?.inPit === true, JSON.stringify(row()));
  link.carPitState[1] = 3;
  for (let i = 0; i < 60; i++) field.update(1 / 60);
  check("10. in the box: the crew's clock runs", one.pitRun?.phase === "service" && Math.abs(one.pitRun.serviceTotalS - one.pitRun.serviceLeftS - 1) < 0.05 && row()?.pitBox !== undefined, JSON.stringify(one.pitRun));
  link.carPitState[1] = 4;
  field.update(1 / 60);
  check("10. leaving: serviced (the count, the compound)", one.pitRun?.phase === "out" && one.pitStops === 1 && one.ai!.tireCompound === "hard", `${one.pitRun?.phase} ${one.pitStops} ${one.ai!.tireCompound}`);
  link.carPitState[1] = 0;
  field.update(1 / 60);
  check("10. back on the lap: racing again, counted once", one.pitRun === null && one.pitStops === 1);

  const two = cars.find((c) => c.ai?.slot === 2)!;
  two.ai!.teleportToDistance((lane!.leaveTrackS - 150 + L) % L, 0);
  two.pitWant = { compound: "medium", repairS: 0 };
  field.update(1 / 60);
  check("10. a second car asked", pitAsks.length === 2 && pitAsks[1].slot === 2, JSON.stringify(pitAsks.map((a) => a.slot)));
  two.pitWant = null;
  field.update(1 / 60);
  check("10. its call off before the lane: V4 told", pitCancels.join() === "2", pitCancels.join());
}

// 13. The room the field keeps for a V4 driver's line error (v4-cap-limits.ts): for every V4 car, none in the game's own field
{
  const { field, base } = rig(2);
  type Slack = { lateralSlackM(sim: unknown): number };
  const v4Slack = (field as unknown as Slack).lateralSlackM(base);
  const tsSlack = (AiOpponentField.prototype as unknown as Slack).lateralSlackM.call(field, base);
  check("13. a V4 field keeps 0.5 m more room beside and ahead of its cars; the game's own field none", v4Slack === 0.5 && tsSlack === 0, `${v4Slack} ${tsSlack}`);
}

// 14. The follow rule's braking for a V4 car: its V4 driver's plan limits (`ai_plan_limits`) once V4 has given them, the
// class's figure a ceiling; the TS figures until then
{
  const { field, link } = rig(2);
  type Decel = { classDecelOf(sim: unknown): number; followCapDecelOf(sim: unknown): number; cars: { ai: SimulatorCarLike | null }[] };
  type SimulatorCarLike = { vxMs: number; planBrakingMs2(v: number): number | null };
  const f = field as unknown as Decel;
  const car = f.cars.find((c) => c.ai)!.ai!;
  const tsClass = (AiOpponentField.prototype as unknown as Decel).classDecelOf.call(field, car);
  const tsFollow = (AiOpponentField.prototype as unknown as Decel).followCapDecelOf.call(field, car);
  check("14. no limits from V4 yet: the TS figures", f.classDecelOf(car) === tsClass && f.followCapDecelOf(car) === tsFollow && tsClass === 16, `${f.classDecelOf(car)} ${tsClass} ${f.followCapDecelOf(car)} ${tsFollow}`);
  const planLimits: (Float32Array | null)[] = new Array(20).fill(null);
  (link as unknown as { planLimits: (Float32Array | null)[] }).planLimits = planLimits;
  const slot = (car as unknown as { slot: number }).slot;
  // Braking 1.2 g at every speed (12.4 m/s² at a 1.05 grip share): under the class's 16
  planLimits[slot] = new Float32Array([1.05, 2, 20, 1.5, 1.2, 0.5, 80, 2, 1.2, 0.2]);
  const v4 = 1.2 * 9.80665 * Math.fround(1.05);
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  check("14. with V4's limits: the follow stop on V4's braking, the class's figure down to it", near(f.followCapDecelOf(car), v4) && near(f.classDecelOf(car), v4), `${f.followCapDecelOf(car)} ${f.classDecelOf(car)}`);
  // Braking 2.5 g: the follow stop on it, the class's 16 held as a ceiling
  planLimits[slot] = new Float32Array([1, 2, 20, 1.5, 2.5, 0.5, 80, 2, 2.5, 0.2]);
  check("14. a V4 car braking harder than the class's figure: the follow stop on V4's, the class's figure kept", near(f.followCapDecelOf(car), 2.5 * 9.80665) && f.classDecelOf(car) === 16, `${f.followCapDecelOf(car)} ${f.classDecelOf(car)}`);
}

// 11-12. Race fuel: V4's table of what the car burns a kilometre and 10 %, dry or wet, never the TS car's lap
interface FuelField {
  fuelUse: boolean;
  raceLaps: number;
  status(): { raceFuel?: RaceFuelState };
}
const AMG_LAP = v4TableFuelLap("amg-gt3", track.totalLengthM)!;
/** What the race takes for a lap of the AMG (kg) */
const TABLE_KG = AMG_LAP.kgPerLap * V4_FUEL_TABLE_MARGIN;
/** A field of 4 with Fuel use on over `laps` laps */
function fuelRig(laps: number) {
  const r = rig(3, 0, "sent");
  const f = r.field as unknown as FuelField;
  f.fuelUse = true;
  f.raceLaps = laps;
  /** What each AI car starts with, as laps of `kgPerLap` */
  const lapsOf = (kgPerLap: number) => [1, 2, 3].map((slot) => (r.fuel.get(slot) ?? NaN) / kgPerLap);
  const playerNeedKg = () => (r.base as unknown as { raceFuelLoad: { needKg: number } | null }).raceFuelLoad?.needKg ?? null;
  const toLights = (seconds: number) => {
    for (let i = 0; i < seconds * 60 && phaseOf(r.field) === "lights"; i++) r.field.update(1 / 60);
  };
  return { ...r, f, lapsOf, playerNeedKg, toLights };
}
/** Laps covered: `laps` and one in hand (to the 0.01 kg a load is read to), and under a lap's run from the grid */
const covers = (got: number[], laps: number) => got.every((n) => n > laps + 0.99 && n < laps + 1.2);

function raceFuel(): void {
  {
    const r = fuelRig(10);
    r.field.startRace(true);
    check("11. every AI car's load to V4, none for the player's grid place", [...r.fuel.keys()].sort().join() === "1,2,3", [...r.fuel.keys()].join());
    check("11. the table's burn and 10 %, for 10 laps and one in hand", covers(r.lapsOf(TABLE_KG), 10), r.lapsOf(TABLE_KG).join());
    check("11. the player's car given the same (V4's car 0 then as its session's)", covers([r.playerNeedKg()! / TABLE_KG], 10), String(r.playerNeedKg()));
    check("11. the grid says Fuel use is on", r.f.status().raceFuel?.on === true, JSON.stringify(r.f.status().raceFuel));
    const before = [...r.fuel.values()].join();
    r.toLights(60);
    check("12. the race starts on it, the loads as they were on the grid", phaseOf(r.field) === "racing" && [...r.fuel.values()].join() === before && r.infos.length === 0, `${before} ${[...r.fuel.values()].join()} ${r.infos.join()}`);
    r.f.raceLaps = 5;
    r.field.startRace(true);
    check("12. the next start: its own distance's", covers(r.lapsOf(TABLE_KG), 5), r.lapsOf(TABLE_KG).join());
  }
  {
    // Rain on the grid: the table's burn too (the road may dry)
    const r = fuelRig(10);
    r.env.weather.reset({ ...r.env.weather.conditions, weather: "heavy_rain" });
    r.field.startRace(true);
    check("12. rain on the grid: the same loads", covers(r.lapsOf(TABLE_KG), 10), r.lapsOf(TABLE_KG).join());
  }
  {
    // One lap over the tank: no fuel use, and the grid says so, with the car and how far its tank goes
    // (the run to the line from where the cars stand, as the field counts it)
    const spots = (fuelRig(1).field as unknown as { cars: { sim: { sMeters: number } }[] }).cars;
    const lead = leadInLaps(spots[0].sim.sMeters, track.totalLengthM);
    const most = raceFuelLapsPossible(AMG_LAP, lead);
    const r = fuelRig(most + 1);
    r.field.startRace(true);
    const said = r.f.status().raceFuel;
    check(
      "12. a race one lap longer than a tank: off, for its tank, naming the car and the laps",
      said?.on === false && said.reason === "tank" && said.vehicle === "amg-gt3" && said.lapsPossible === most && said.tankKg === AMG_LAP.tankKg && said.needKg! > AMG_LAP.tankKg,
      `${JSON.stringify(said)} most ${most}`
    );
    check("12. ...and no car burns: none was given a race's load", [...r.fuel.values()].every(Number.isNaN) && r.playerNeedKg() === null, `${[...r.fuel.values()].join()} ${r.playerNeedKg()}`);
    r.f.raceLaps = most;
    r.field.startRace(true);
    check("12. shortened to those laps: on, every load within the tank", r.f.status().raceFuel?.on === true && [1, 2, 3].every((s) => r.fuel.get(s)! <= AMG_LAP.tankKg), `${JSON.stringify(r.f.status().raceFuel)} ${[...r.fuel.values()].join()}`);
  }
  {
    // A restart with the rule off after a race on fuel: V4's cars burn none
    const r = fuelRig(5);
    r.field.startRace(true);
    r.f.fuelUse = false;
    r.field.startRace(true);
    check("12. the next start without Fuel use: the last race's loads are out, nothing said", [1, 2, 3].every((s) => Number.isNaN(r.fuel.get(s)!)) && r.playerNeedKg() === null && r.f.status().raceFuel === undefined, `${[...r.fuel.values()].join()} ${JSON.stringify(r.f.status().raceFuel)}`);
  }
  {
    // Cars on physics of their own (mods') beside their model's: each on its own file's burn, the model on its row
    const r = fuelRig(10);
    const own = (fuelFlowKgS: number) => {
      const m = modSimProfile(VEHICLE_MODELS["amg-gt3"].simProfile!, { format: MOD_PHYSICS_FORMAT, profile: { fuelFlowKgS } }, `mod:tester.made-up/burns-${fuelFlowKgS}@1`);
      if (!m.ok) throw new Error(m.errors.join());
      return createVehicleSim("amg-gt3", track, null, undefined, m.profile) as typeof r.base;
    };
    const sims = [own(0.03), own(0.015), r.base];
    const field = new V4AiField(r.link, track, r.player, aiDriversFor(3), r.env, sims.map((s, i) => V4FieldCar.of(s, i + 1, r.link)), 80, { info: () => undefined });
    Object.assign(field, { fuelUse: true, raceLaps: 10 });
    field.startRace(true);
    const [one, half, model] = [1, 2, 3].map((s) => r.fuel.get(s)!);
    check("12. a mod's car takes the fuel its own file burns, its model beside it the table's", Math.abs(half / one - 0.5) < 0.02 && one > model && covers([model / TABLE_KG], 10), `${one} ${half} ${model}`);
  }
  {
    // A car the table doesn't have
    const r = fuelRig(5);
    Object.defineProperty(r.player, "vehicleId", { value: "ka100" });
    r.field.startRace(true);
    const said = r.f.status().raceFuel;
    check("12. a car V4 has no figure for: off, and said (never the TS car's lap)", said?.on === false && said.reason === "unmeasured" && [...r.fuel.values()].every(Number.isNaN), JSON.stringify(said));
  }
}

// 15. Laps on V4's clock: the same race with V4 at 1× and starved to 0.76× of the page's time (lurching), the field fed
// each frame's time from V4SimClock as the page does, gives the same laps; on the page's own time the starved run's
// laps would read 1/0.76 longer
{
  const V = 80;
  const lapRun = (rate: number, fieldDt: "sim" | "page") => {
    const r = rig(1);
    const clock = new V4SimClock(0.25);
    let sim = 0;
    let go = NaN;
    const L = track.totalLengthM;
    const s0 = new Map<number, number>();
    const at = (slot: number) => {
      const s = (((s0.get(slot) ?? 0) + (Number.isFinite(go) ? V * Math.max(0, sim - go) : 0)) % L + L) % L;
      const smp = track.getSampleAtDistance(s);
      const yaw = Math.atan2(smp.tangent.x, smp.tangent.z);
      const moving = Number.isFinite(go) && sim > go;
      return {
        valid: true,
        flags: 0,
        pos: [smp.position.x, smp.position.y, smp.position.z],
        quat: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)],
        vel: moving ? [smp.tangent.x * V, 0, smp.tangent.z * V] : [0, 0, 0],
        yawRate: 0,
        steerAngle: 0,
        speedKmh: moving ? V * 3.6 : 0,
        rpm: 6000,
        throttle: moving ? 1 : 0,
        brake: 0,
        gear: 4,
        wheelSpinRad: [0, 0, 0, 0],
        wheelHubY: [0, 0, 0, 0],
      };
    };
    (r.link as { pose: (slot: number) => ReturnType<typeof at> | null }).pose = (slot) => (s0.has(slot) ? at(slot) : null);
    r.field.startRace(true);
    const cars = (r.field as unknown as { cars: { ai: { slot?: number } | null; isPlayer: boolean; sim: { sMeters: number }; clock: { completed(): { lap: number; ms: number | null }[] } }[] }).cars;
    for (const c of cars) s0.set(c.isPlayer ? 0 : c.ai!.slot!, c.sim.sMeters);
    clock.frameDt(sim, 1 / 60);
    const ai = cars.find((c) => !c.isPlayer)!;
    for (let f = 0; f < 60 * 900 && ai.clock.completed().length < 3; f++) {
      // (V4 at `rate` of the page's time on average, lurching: every 7th frame three frames' worth, the others less)
      sim += f % 7 === 6 ? (3 * rate) / 60 : ((4 / 6) * rate) / 60;
      const dt = fieldDt === "sim" ? clock.frameDt(sim, 1 / 60) : 1 / 60;
      r.field.update(dt);
      if (!Number.isFinite(go) && phaseOf(r.field) === "racing") go = sim;
    }
    return ai.clock.completed().map((l) => l.ms);
  };
  const full = lapRun(1, "sim");
  const starved = lapRun(0.76, "sim");
  const onPage = lapRun(0.76, "page");
  console.log(`INFO  15. laps (ms) 1×: ${full.join()} · V4 at 0.76×: ${starved.join()} · 0.76× on the page's time: ${onPage.join()}`);
  // (laps 2 and 3 are flying: the first holds the standing start)
  const same = full.length === 3 && starved.length === 3 && [1, 2].every((i) => full[i] !== null && starved[i] !== null && Math.abs(full[i]! - starved[i]!) <= 1);
  check("15. the same race at 1× and with V4 starved to 0.76×: the same flying laps (to 1 ms)", same, `1×: ${full.join()} · 0.76×: ${starved.join()}`);
  const lapMs = (track.totalLengthM / V) * 1000;
  check("15. ...V4's own lap time (length / speed)", full[1] !== null && Math.abs(full[1]! - lapMs) < 30, `${full[1]} vs ${lapMs.toFixed(0)}`);
  check("15. on the page's own time the starved run's laps read 1/0.76 longer (what the clock fixes)", onPage[1] !== null && Math.abs(onPage[1]! / full[1]! - 1 / 0.76) < 0.02, `${onPage.join()}`);
}

// 16. VSC pace & no-overtaking in V4AiField: V4 ignores aiPaceScale so FieldCommand cap_ms carries both slow-corner VSC
// pace (< 18 m/s) and behind-car-ahead station hold (strictly > 0), releasing to Infinity on green
{
  const { field, link } = rig(1);
  field.startRace(false);
  type VscInside = {
    phase: string;
    raceTimeS: number;
    rollingFormation: boolean;
    vsc: { _phase: "none" | "deployed" | "ending" };
    cars: { isPlayer: boolean; launched: boolean; startLaneM: number | null; sim: { sMeters: number; vxMs: number; racingLineId: string; teleportToDistance(s: number, v?: number, lat?: number): void }; ai: { slot?: number; step(dt: number, inp: object): void } | null }[];
    planTraffic(dt: number): void;
  };
  const f = field as unknown as VscInside;
  f.phase = "racing";
  f.raceTimeS = 60;
  f.rollingFormation = false;
  for (const c of f.cars) {
    c.startLaneM = null;
    c.launched = true;
  }
  const me = f.cars.find((c) => c.isPlayer)!;
  const ai = f.cars.find((c) => !c.isPlayer)!;
  const slot = ai.ai!.slot!;
  const L = track.totalLengthM;
  // Find a straight
  let S = 0;
  for (let s = 0; s < L; s += 10) {
    if (Math.abs(track.getSampleAtDistance(s).curvature) < 0.001 && Math.abs(track.getSampleAtDistance((s + 40) % L).curvature) < 0.001 && track.getSampleAtDistance(s).width > 11) {
      S = s;
      break;
    }
  }
  me.sim.teleportToDistance((S + 20) % L, 20, 4.2);
  ai.sim.teleportToDistance(S, 35, 0);
  f.vsc._phase = "deployed";
  f.planTraffic(1 / 60);
  ai.ai!.step(1 / 60, {});
  const capHeld = link.capMs[slot];
  f.vsc._phase = "none";
  f.planTraffic(1 / 60);
  ai.ai!.step(1 / 60, {});
  const capGreen = link.capMs[slot];
  check("16. VSC deployed: V4 AI holds station behind slower off-line player with cap_ms > 0, and uncaps on green", capHeld > 0 && capHeld < 20 && capGreen === Infinity, `held=${capHeld} green=${capGreen}`);
}

// 17. VSC give-back in V4AiField: when the player owes the AI a place back and stays on the racing line lifting
// slightly, FieldCommand lifts the player-follow cap and commands a clear off-line lateral passing bias away from the
// player; once returned, normal VSC hold resumes immediately.
{
  const { field, link } = rig(1);
  field.startRace(false);
  type GiveBackCar = {
    id: string;
    code: string;
    isPlayer: boolean;
    launched: boolean;
    startLaneM: number | null;
    biasM: number;
    biasTargetM: number;
    clock: { distM: number; startDistM: number };
    craft: { passTargetId: string | null };
    sim: { sMeters: number; vxMs: number; racingLineId: string; teleportToDistance(s: number, v?: number, lat?: number): void };
    ai: { slot?: number; step(dt: number, inp: object): void } | null;
  };
  type GiveBackInside = {
    phase: string;
    raceTimeS: number;
    rollingFormation: boolean;
    vsc: { _phase: "none" | "deployed" | "ending" };
    yellowPasses: {
      owes(code: string): boolean;
      update(dtS: number, meDistM: number, cars: readonly { code: string; distM: number; exempt: boolean; gone: boolean }[], level: 0 | 1 | 2, active: boolean): unknown[];
    };
    cars: GiveBackCar[];
    planTraffic(dt: number): void;
  };
  const f = field as unknown as GiveBackInside;
  f.phase = "racing";
  f.raceTimeS = 60;
  f.rollingFormation = false;
  for (const c of f.cars) {
    c.startLaneM = null;
    c.launched = true;
    c.clock.startDistM = 0;
  }
  const me = f.cars.find((c) => c.isPlayer)!;
  const ai = f.cars.find((c) => !c.isPlayer)!;
  const slot = ai.ai!.slot!;
  const L = track.totalLengthM;
  let S = 0;
  for (let s = 0; s < L; s += 10) {
    if (Math.abs(track.getSampleAtDistance(s).curvature) < 0.001 && Math.abs(track.getSampleAtDistance((s + 40) % L).curvature) < 0.001 && track.getSampleAtDistance(s).width > 11) {
      S = s;
      break;
    }
  }
  const dt = 1 / 60;
  f.vsc._phase = "deployed";
  // No place owed: stays behind player on racing line
  me.sim.teleportToDistance((S + 18) % L, 24, 0);
  ai.sim.teleportToDistance(S, 28, 0);
  f.planTraffic(dt);
  ai.ai!.step(dt, {});
  const biasControl = link.biasM[slot];
  const passControl = ai.craft.passTargetId;

  // Player owes ai a position back (overtook under VSC)
  f.yellowPasses.update(dt, 3990, [{ code: ai.code, distM: 4010, exempt: false, gone: false }], 2, true);
  f.yellowPasses.update(dt, 4015, [{ code: ai.code, distM: 4000, exempt: false, gone: false }], 2, true);
  let lastBias = 0;
  let lastCap = 0;
  for (let i = 0; i < 90; i++) {
    me.sim.teleportToDistance((S + 18) % L, 24, 0);
    ai.sim.teleportToDistance(S, 28, lastBias);
    f.planTraffic(dt);
    ai.ai!.step(dt, {});
    lastBias = link.biasM[slot];
    lastCap = link.capMs[slot];
  }
  const passedOk = f.yellowPasses.owes(ai.code) && ai.craft.passTargetId === me.id && Math.abs(lastBias) > 2.8 && lastCap > 26;

  // Once returned, normal VSC hold resumes
  for (let i = 0; i < 60; i++) {
    f.yellowPasses.update(dt, 4000, [{ code: ai.code, distM: 4005, exempt: false, gone: false }], 2, true);
  }
  me.sim.teleportToDistance((S + 18) % L, 24, 0);
  ai.sim.teleportToDistance(S, 28, 0);
  f.planTraffic(dt);
  ai.ai!.step(dt, {});
  const resumedOk = !f.yellowPasses.owes(ai.code) && ai.craft.passTargetId === null && link.capMs[slot] < 26;

  check(
    "17. VSC give-back: V4 AI pulls off-line & lifts cap when owed, holds when not owed, and resumes hold once returned",
    passControl === null && Math.abs(biasControl) < 0.01 && passedOk && resumedOk,
    `ctrlPass=${passControl} ctrlBias=${biasControl.toFixed(2)} bias=${lastBias.toFixed(2)} cap=${lastCap.toFixed(2)} passedOk=${passedOk} resumedOk=${resumedOk}`
  );
}

// 18. V4 is never asked to drive a lap (`measure_lap`): it would drive it in the worker that steps the cars, which would
// stand still on the grid, or on a flying lap in qualifying. And a race's fuel is the same on every run
{
  let asked = 0;
  const loads = new Map<string, string[]>();
  for (const fuelUse of [false, true])
    for (const weather of ["clear", "heavy_rain"] as const)
      for (let run = 0; run < 2; run++) {
        const r = rig(3, 0, "sent");
        // (a link that could be asked, each look at it counted)
        Object.defineProperty(r.link, "measureLap", { get: () => (asked++, async () => ({ lapS: 100, fuelKgPerLap: 9 })) });
        r.env.weather.reset({ ...r.env.weather.conditions, weather });
        const field = new V4AiField(r.link, track, r.player, aiDriversFor(3), r.env, aiDriversFor(3).map((_, i) => V4FieldCar.of(r.base, i + 1, r.link)), 80, { info: () => undefined }, 7);
        const f = field as unknown as FuelField;
        f.fuelUse = fuelUse;
        f.raceLaps = 5;
        // Qualifying's grid, its stand before the lights, the lights and the first seconds of the race
        field.qualifying = { playerMs: 131_000, refLapMs: 134_500, refBase: 1 };
        field.startRace(true);
        for (let i = 0; i < 60 * 30 && phaseOf(field) === "lights"; i++) field.update(1 / 60);
        const started = phaseOf(field) === "racing";
        for (let i = 0; i < 120; i++) field.update(1 / 60);
        const name = `Fuel use ${fuelUse ? "on" : "off"}, ${weather}`;
        const load = started ? [...r.fuel].sort(([a], [b]) => a - b).map(([slot, kg]) => `${slot}:${kg}`).join(" ") : "not started";
        loads.set(name, [...(loads.get(name) ?? []), load]);
      }
  check("18. from the field's making through qualifying, the lights and the start: V4 asked for no lap", asked === 0, String(asked));
  const same = [...loads].every(([, [a, b]]) => a === b && a !== "not started");
  const onDry = loads.get("Fuel use on, clear")![0];
  check("18. ...and the same race has the same fuel on every run, dry or wet", same && onDry.split(" ").length === 3 && loads.get("Fuel use on, heavy_rain")![0] === onDry, JSON.stringify([...loads]));
}

// 19. A race's start waits until its cars are in V4, as the session asks it each driven frame: no time passes meanwhile,
// so no car is missing when the lights go out (or stands on a rolling start's road among cars already moving)
{
  const DT = 1 / 60;
  /** A field whose link takes its cars one by one: `take(slot)` puts one in, `answers` counts V4's answers */
  const waiting = (nAi: number) => {
    const r = rig(nAi);
    const v4 = { in: new Set<number>(), out: new Set<number>(), answers: 0 };
    const slots = Array.from({ length: nAi }, (_, i) => i + 1);
    Object.defineProperties(r.link, {
      placing: { get: () => slots.some((s) => !v4.in.has(s) && !v4.out.has(s)) },
      answers: { get: () => v4.answers },
      placed: { value: (s: number) => v4.in.has(s) },
    });
    /** One driven frame of the session: whether the start waited in it */
    const frame = () => {
      const waits = r.field.startWaits(DT);
      r.field.update(waits ? 0 : DT);
      return waits;
    };
    const seconds = (s: number) => {
      let waited = 0;
      for (let i = 0; i < Math.round(s * 60); i++) if (frame()) waited++;
      return waited / 60;
    };
    const take = (slot: number) => (v4.in.add(slot), v4.answers++);
    const cars = () => (r.field as unknown as { cars: { ai: { slot?: number } | null; retired: boolean; removed: boolean }[] }).cars.filter((c) => c.ai);
    const gone = () => cars().filter((c) => c.retired || c.removed).map((c) => c.ai!.slot!).sort((a, b) => a - b).join();
    const clock = () => (r.field as unknown as { raceTimeS: number }).raceTimeS;
    return { ...r, v4, slots, frame, seconds, take, gone, clock };
  };

  {
    const w = waiting(7);
    w.field.startRace(true);
    let waited = 0;
    for (const s of w.slots) {
      waited += w.seconds(1.5);
      w.take(s);
    }
    check("19. standing: waits for as long as cars go in, past the 10 s, and says how long", Math.abs(waited - 10.5) < 0.02 && Math.abs(w.field.startWaitS - 10.5) < 0.02, `${waited} ${w.field.startWaitS}`);
    check("19. ...with the lights dark and no car let go", phaseOf(w.field) === "lights" && w.field.lightsOn === 0 && !w.holds.some((h) => h.mode === 0));
    let lightsS = 0;
    let waits = 0;
    while (phaseOf(w.field) === "lights" && lightsS < 30) {
      if (w.frame()) waits++;
      lightsS += DT;
    }
    check("19. every car in: the lights run their whole time from there", waits === 0 && lightsS > 5 && lightsS < 9 && w.field.startWaitS === 0, `${waits} ${lightsS}`);
    check("19. ...and every car is let go in the frame they go out", w.holds.filter((h) => h.mode === 0 && h.frame === w.frameNow()).length === 7 && w.gone() === "", w.gone());
    // A car placed again in the race (the marshals, a stop) holds nothing up
    w.v4.in.delete(3);
    const t0 = w.clock();
    check("19. a car placed again mid-race: no wait", w.seconds(1) === 0 && w.clock() - t0 > 0.98 && w.gone() === "", w.gone());
  }
  {
    const w = waiting(5);
    w.field.startRace(false);
    w.seconds(2);
    const stood = w.clock();
    for (const s of w.slots) w.take(s);
    check("19. rolling: the race's clock stands too, then runs", stood === 0 && w.seconds(1) === 0 && w.clock() > 0.98, `${stood} ${w.clock()}`);
  }
  {
    const w = waiting(5);
    w.field.startRace(true);
    for (const s of [1, 2, 4, 5]) w.take(s);
    w.v4.out.add(3);
    w.seconds(0.1);
    check("19. a car V4 refused: the race starts without it, and its car there leaves V4", w.gone() === "3" && w.retired.includes(3) && !w.retired.includes(2) && w.infos.some((m) => m.includes("car 3")), `${w.gone()} ${w.infos.join()}`);
    w.v4.out.clear();
    w.v4.in.clear();
    w.field.startRace(true);
    check("19. it is in the next race again", w.gone() === "" && w.frame());
  }
  {
    const w = waiting(5);
    w.field.startRace(true);
    for (const s of [1, 2, 3]) w.take(s);
    const waited = w.seconds(9);
    // (paused, in a menu, or the page hidden: the session does not ask, or the frame stands for no time)
    for (let i = 0; i < 6000; i++) w.field.startWaits(0);
    check("19. V4 silent for 9 s, then a pause: still waiting", Math.abs(waited - 9) < 0.02 && w.frame());
    const more = w.seconds(5);
    check("19. silent for 10 s of driven frames: on without the cars not in", more > 0.9 && more < 1.1 && w.gone() === "4,5", `${more} ${w.gone()}`);
  }
  {
    const w = waiting(5);
    w.field.startRace(true);
    for (const s of [1, 2, 3]) w.take(s);
    w.seconds(8);
    // The race restarted while it waits: every car goes in anew
    w.v4.in.clear();
    w.field.startRace(true);
    const waited = w.seconds(9);
    for (const s of w.slots) w.take(s);
    check("19. restarted while it waits: waits anew, its 10 s from the start again, no car lost", Math.abs(waited - 9) < 0.02 && !w.frame() && w.gone() === "", `${waited} ${w.gone()}`);
  }
}

// 20. The player's damage in a V4 race is V4's verdict on car 0: the readout, the feed, the crew's repair, a flashback,
// the retirement and its reason, and the results; nothing the field's own passes would add
{
  const r = rig(3, 140);
  const mine: PlayerDamageStatus = { front: 0, rear: 0, left: 0, right: 0, suspension: [0, 0, 0, 0], punctured: [false, false, false, false], overall: 0, terminal: false, steerPull: null };
  const asNew = () => Object.assign(mine, { front: 0, rear: 0, left: 0, right: 0, suspension: [0, 0, 0, 0], punctured: [false, false, false, false], overall: 0, terminal: false, steerPull: null });
  r.link.playerDamage = () => mine;
  const { field } = r;
  field.damageLevel = "full";
  type Me = { isPlayer: boolean; code: string; retired: boolean; retiredReason: string | null; damage: { pristine: boolean; front: number } };
  const me = () => (field as unknown as { cars: Me[] }).cars.find((c) => c.isPlayer)!;
  const run = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds * 60); i++) field.update(1 / 60);
  };
  const hits = () => field.incidents.filter((e) => e.kind === "damage" && e.isPlayer) as { report: { zone: string; puncture: boolean; terminal: boolean }; source: string }[];
  const race = () => {
    field.startRace(true);
    run(8);
  };

  mine.front = 0.4;
  field.startRace(true);
  run(8);
  check("20. a damaged readout from before the start is not this race's", field.status().damage === undefined && me().damage.pristine && !me().retired);
  asNew();
  run(2);
  Object.assign(mine, { front: 0.5, suspension: [0, 0.3, 0, 0], overall: 0.4, steerPull: "left" });
  field.update(1 / 60);
  const shown = field.status().damage;
  check("20. V4's damage is the readout's, pull and all", shown?.front === 0.5 && shown.suspension[1] === 0.3 && shown.steerPull === "left" && Math.abs(shown.overall - 0.4) < 1e-9, JSON.stringify(shown));
  check("20. and one damage incident: the part it took, off a wall", hits().length === 1 && hits()[0].report.zone === "front" && hits()[0].source === "wall", JSON.stringify(hits()));
  field.update(1 / 60);
  check("20. the same verdict again says nothing", hits().length === 0);
  mine.front = 0.53;
  field.update(1 / 60);
  check("20. nor a scrape's next rise: one hit", hits().length === 0 && field.status().damage?.front === 0.53, JSON.stringify(hits()));
  run(1.2);
  mine.front = 0.6;
  field.update(1 / 60);
  check("20. the next hit is told", hits().length === 1, JSON.stringify(hits()));

  field.repairPlayerDamage();
  field.update(1 / 60);
  check("20. the crew's repair holds while V4's frames still show the damage", field.status().damage === undefined, JSON.stringify(field.status().damage));
  asNew();
  field.update(1 / 60);
  check("20. and after V4 shows the car repaired", field.status().damage === undefined && hits().length === 0);
  mine.rear = 0.3;
  field.update(1 / 60);
  field.repairPlayerDamage();
  run(1.2);
  check("20. a repair V4 did not make shows again", field.status().damage?.rear === 0.3, JSON.stringify(field.status().damage));
  asNew();
  field.update(1 / 60);

  run(3);
  mine.left = 0.6;
  run(2);
  field.restoreField([], field.flashbackRewindS(3)!);
  field.update(1 / 60);
  check("20. a flashback to before the hit: as it was, while V4's frames catch up", field.status().damage === undefined, JSON.stringify(field.status().damage));
  asNew();
  run(1.2);
  check("20. and after", field.status().damage === undefined && hits().length === 0);

  const box = { x: 0, z: 0, fwdX: 0, fwdZ: 1 };
  (field as unknown as { afterContact(car: Me, b: object, before: null, impactMs: number, cx: number, cz: number): void }).afterContact(me(), box, null, 20, 0, 2);
  check("20. the field's own contact pass leaves the player's car to V4", me().damage.pristine);

  r.link.onIncident?.(0, 1, 0, 3, 30, 100);
  Object.assign(mine, { front: 1, overall: 1, terminal: true });
  field.update(1 / 60);
  const out = field.incidents.some((e) => e.kind === "retired" && e.isPlayer);
  check("20. V4 has the car out after a knock: the player retired (collision), the race over", me().retired && me().retiredReason === "collision" && out && phaseOf(field) === "finished", `${me().retired} ${me().retiredReason} ${phaseOf(field)}`);
  const row = field.report().cars.find((c) => c.isPlayer)!;
  check("20. and so are the results", row.retired === true && field.status().damage?.terminal === true, JSON.stringify([row.retired, field.status().damage?.terminal]));

  field.startRace(true);
  run(8);
  check("20. a new race: as new, the last race's readout not taken", field.status().damage === undefined && me().damage.pristine && !me().retired);
  asNew();
  run(2);
  Object.assign(mine, { right: 1, overall: 1, terminal: true });
  field.update(1 / 60);
  check("20. out into a wall: wall_impact", me().retiredReason === "wall_impact", String(me().retiredReason));
  asNew();
  race();
  run(2);
  Object.assign(mine, { suspension: [1, 0, 0, 0], overall: 1, terminal: true });
  field.update(1 / 60);
  check("20. a wheel torn off: suspension", me().retiredReason === "suspension", String(me().retiredReason));

  asNew();
  race();
  run(2);
  (me() as unknown as { clock: { finishTimeS: number } }).clock.finishTimeS = 100;
  Object.assign(mine, { front: 1, overall: 1, terminal: true });
  field.update(1 / 60);
  check("20. past the flag the result stands", !me().retired && me().damage.pristine, `${me().retired}`);
}

// 21. The player's tyre after a stop: the crew fits it on the session's car, and the field's row for the player (what
// the tower and the broadcast graphics read) says it too
{
  const r = rig(3, 140);
  const { field, base } = r;
  field.startRace(true);
  for (let i = 0; i < 8 * 60; i++) field.update(1 / 60);
  const row = () => field.status().standings?.find((e) => e.isPlayer);
  for (const fitted of ["hard", "medium"] as const) {
    const before = row()?.compound;
    base.tireCompound = fitted;
    field.update(1 / 60);
    check(`21. the player's row has the tyre the crew fitted (${fitted})`, row()?.compound === fitted, `${before} → row ${row()?.compound}`);
  }
}

// 22. A dry car retires (the only way out it has): not finished, out of fuel, and the race is over
{
  const r = rig(3, 140);
  const { field } = r;
  field.startRace(true);
  for (let i = 0; i < 8 * 60; i++) field.update(1 / 60);
  const me = () => field.status().results?.find((e) => e.isPlayer);
  field.retirePlayer?.("fuel");
  field.update(1 / 60);
  check("22. the player retired: the race is over", field.status().phase === "finished", field.status().phase);
  check("22. ... with them not finished, out of fuel", me()?.dnf === true && me()?.dnfReason === "fuel", `dnf ${me()?.dnf}, ${me()?.dnfReason}`);
}

// 23. A stopped car with no room beside it for a barrier: a car behind it waits, one level with it goes on at a walk
// (both stood there for good, and the field behind them), and a car ahead of it is free
{
  type StoppedInside = {
    phase: string;
    raceTimeS: number;
    rollingFormation: boolean;
    environment: { weatherPaceScale(car: unknown): number };
    cars: { isPlayer: boolean; launched: boolean; clock: { distM: number; startDistM: number }; startLaneM: number | null; sim: { teleportToDistance(s: number, v?: number, lat?: number): void; aiSpeedCapMs?: number }; ai: { aiSpeedCapMs: number } | null }[];
    planTraffic(dt: number): void;
  };
  const S = 400;
  const half = track.getSampleAtDistance(S).width / 2;
  /** The speed an AI car `ds` m from a stopped one and `dLat` m to its right is held to, the road left of the two taken by a barrier */
  const heldTo = (ds: number, dLat: number, barrier: boolean) => {
    const { field, link, player } = rig(2);
    field.startRace(false);
    const f = field as unknown as StoppedInside;
    f.phase = "racing";
    f.raceTimeS = 60;
    f.rollingFormation = false;
    f.environment.weatherPaceScale = () => 1;
    for (const c of f.cars) {
      c.startLaneM = null;
      c.launched = true;
      // (well under way: off the grid every car is slow, and none is a hazard)
      c.clock.startDistM = c.clock.distM - 1000;
    }
    // (this car's side 0.1 m from the right edge: no room to pass there, and the rest of the road is the barrier's)
    const at = half - 1.1 - dLat;
    if (barrier) link.roadCutAt = () => ({ left: half + at - 1.4, right: 0 });
    const [me, stopped] = f.cars.filter((c) => !c.isPlayer);
    player.teleportToDistance((S + track.totalLengthM / 2) % track.totalLengthM, 30, 0);
    stopped.sim.teleportToDistance(S, 0, at);
    me.sim.teleportToDistance(S + ds, 0, at + dLat);
    f.planTraffic(1 / 60);
    return me.ai!.aiSpeedCapMs;
  };
  const [behind, beside, ahead] = [heldTo(-6, 0, true), heldTo(-3, 2.2, true), heldTo(2, 2.2, true)];
  check("23. behind it with no room to pass: it stops", behind === 0, `${behind}`);
  check("23. beside it, or level and ahead: on at a walk", beside > 0 && beside <= 3 && ahead > 0 && ahead <= 3, `${beside} ${ahead}`);
  const [openBehind, openBeside] = [heldTo(-7, 0, false), heldTo(-3, 2.2, false)];
  check("23. no barrier: round it from behind, and on from beside it", openBehind > 0 && openBeside > 0, `${openBehind} ${openBeside}`);
}

// 22. V4's drivers on a line of the quickest players': the racecraft reads each car's place against that one from the
// frame the link has it, and its plans are made on it
{
  const { field, link } = rig(2);
  const f = field as unknown as { lineM(sample: ReturnType<typeof track.getSampleAtDistance>, line: "gt3"): number; driveLineFor(line: "gt3"): { n: Float64Array }; cars: { ai: { aiPlan: unknown } | null; heldPlan: unknown }[] };
  const plans = () => f.cars.filter((c) => c.ai).map((c) => c.ai!.aiPlan ?? c.heldPlan);
  const at = track.getSampleAtDistance(700);
  const own = f.lineM(at, "gt3");
  field.startRace(false);
  field.update(1 / 60);
  check("22. the circuit's own without one", own === aiLineOffsetM(at, "gt3") && f.lineM(at, "gt3") === own);
  const before = plans();
  (link as { playersPath?: { offsetM(at: { s: number }): number } }).playersPath = { offsetM: ({ s }) => s / 1000 };
  field.update(1 / 60);
  const n = f.driveLineFor("gt3").n;
  check("22. then the players'", f.lineM(at, "gt3") === at.s / 1000 && Math.abs(n[Math.round(n.length / 2)] - track.totalLengthM / 2000) < 0.01, `${f.lineM(at, "gt3")} ${n[Math.round(n.length / 2)]}`);
  for (let i = 0; i < 120; i++) field.update(1 / 60);
  check("22. each car's plan made again on it", before.length === 2 && plans().every((plan) => plan !== null && !before.includes(plan)), JSON.stringify([before, plans()].map((l) => l.map((plan) => plan !== null))));
}

raceFuel();
console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 AI field checks passed.`);
process.exit(failures ? 1 : 0);
