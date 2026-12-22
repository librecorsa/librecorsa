/**
 * V4AiField (node --import tsx src/lib/sim/v4-ai-field-test.ts): a race run on V4 holds every AI car on V4's grid
 * through the lights of a standing start and lets each go at lights out after its own reaction (in V4 steps, all in
 * the lights-out frame); a rolling start holds none; a race's pit stops are left out and said so; its fuel is V4's own
 * lap's, or its table's until V4 has driven one, and a race longer than a tank burns none and says so; no car
 * V4 holds or that has no driver is put back by the marshals; a car out on an empty tank is out of fuel, not damaged; and a flashback goes back to V4's newest snapshot at or
 * before the moment, in a ring of one a second then one every 15 s, with the field's own state. On a fake link and RISE Motordrome's track data
 * (public/, hosted: `npm run fetch-dev-content`).
 */
import { readFileSync, readdirSync } from "node:fs";
import { localizeRaceControlDetail } from "@/components/hud/race-control-i18n";
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from "../track-data";
import { AiOpponentField, aiDriversFor } from "./ai-opponents";
import { createAmgGt3Sim } from "./gt3/AmgGt3Sim";
import { TrackEnvironment } from "./track-environment";
import { leadInLaps, raceFuelLapsPossible, type RaceFuelState } from "./race-fuel";
import { V4AiField, forgetV4Laps, snapshotSlotFor, snapshotTiers, type V4FieldLinkLike } from "./v4-ai-field";
import { V4_FUEL_TABLE_MARGIN, v4TableFuelLap } from "./v4-race-fuel";
import { V4FieldCar, V4FieldPlayerCar, type V4FieldPort } from "./v4-field-car";
import { V4SimClock } from "./v4-sim-clock";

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
function rig(nAi: number, snapshotSlots = 0, pits: "none" | "sent" | "lacking" = "lacking", lap: { lapS: number; fuelKgPerLap: number } | null = null) {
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
    measureLap: async () => lap,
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

// 11-12. Race fuel: V4's own lap of the race's circuit once it is there, its table until then, never the TS car's lap
interface FuelField {
  fuelUse: boolean;
  raceLaps: number;
  status(): { raceFuel?: RaceFuelState };
}
type Lap = { lapS: number; fuelKgPerLap: number } | null;
const settle = () => new Promise<void>((r) => setTimeout(r, 0));
const AMG_LAP = v4TableFuelLap("amg-gt3", track.totalLengthM)!;
/** A field of 4 with Fuel use on over `laps` laps, whose V4 answers each lap asked of it when the test does */
function fuelRig(laps: number) {
  forgetV4Laps();
  const r = rig(3, 0, "sent");
  const asks: { waterMm: number; answer: (lap: Lap) => Promise<void> }[] = [];
  const ask = (waterMm: number) => new Promise<Lap>((done) => asks.push({ waterMm, answer: (lap) => (done(lap), settle()) }));
  r.link.measureLap = (_vehicle, o) => ask(o.waterMm ?? 0);
  const field = r.newField();
  const f = field as unknown as FuelField;
  f.fuelUse = true;
  f.raceLaps = laps;
  /** What each AI car starts with, as laps of `kgPerLap` */
  const lapsOf = (kgPerLap: number) => [1, 2, 3].map((slot) => (r.fuel.get(slot) ?? NaN) / kgPerLap);
  const playerNeedKg = () => (r.base as unknown as { raceFuelLoad: { needKg: number } | null }).raceFuelLoad?.needKg ?? null;
  const toLights = (seconds: number) => {
    for (let i = 0; i < seconds * 60 && phaseOf(field) === "lights"; i++) field.update(1 / 60);
  };
  return { ...r, field, f, asks, lapsOf, playerNeedKg, toLights };
}
/** Laps covered: `laps` and one in hand (to the 0.01 kg a load is read to), and under a lap's run from the grid */
const covers = (got: number[], laps: number) => got.every((n) => n > laps + 0.99 && n < laps + 1.2);

async function raceFuel(): Promise<void> {
  {
    const r = fuelRig(10);
    await r.asks[0].answer({ lapS: 100, fuelKgPerLap: 2.5 });
    r.field.startRace(true);
    check("11. every AI car's load to V4, none for the player's grid place", [...r.fuel.keys()].sort().join() === "1,2,3", [...r.fuel.keys()].join());
    check("11. V4's lap was there first: its burn and 4 %, for 10 laps and one in hand", covers(r.lapsOf(2.5 * 1.04), 10), r.lapsOf(2.5 * 1.04).join());
    check("11. the player's car given the same (V4's car 0 then as its session's)", covers([r.playerNeedKg()! / 2.6], 10), String(r.playerNeedKg()));
    check("11. the grid says Fuel use is on, and V4 is asked for no second lap", r.f.status().raceFuel?.on === true && r.asks.length === 1, `${JSON.stringify(r.f.status().raceFuel)} ${r.asks.length}`);
    // The same car on the same circuit again: no lap to drive, the load right at once
    const again = r.newField() as unknown as FuelField & V4AiField;
    again.fuelUse = true;
    again.raceLaps = 5;
    again.startRace(true);
    check("11. the next race there drives no lap again", r.asks.length === 1 && covers(r.lapsOf(2.6), 5), `${r.asks.length} ${r.lapsOf(2.6).join()}`);
  }
  {
    const r = fuelRig(10);
    r.field.startRace(true);
    const table = AMG_LAP.kgPerLap * V4_FUEL_TABLE_MARGIN;
    check("12. V4 never answers: the table's burn and 10 %", covers(r.lapsOf(table), 10) && covers([r.playerNeedKg()! / table], 10), `${r.lapsOf(table).join()} ${r.playerNeedKg()}`);
    r.toLights(60);
    check("12. ...and the race starts on it, V4 asked once", phaseOf(r.field) === "racing" && covers(r.lapsOf(table), 10) && r.asks.length === 1 && r.infos.length === 0, `${r.asks.length} ${r.infos.join()}`);
    // Its answer comes after the lights: the loads stay as they are, and the next race has it
    const before = [...r.fuel.values()].join();
    await r.asks[0].answer({ lapS: 100, fuelKgPerLap: 2 });
    check("12. an answer after the lights changes no car's fuel", [...r.fuel.values()].join() === before, `${before} ${[...r.fuel.values()].join()}`);
    r.field.startRace(true);
    check("12. ...the next start has it", covers(r.lapsOf(2 * 1.04), 10), r.lapsOf(2.08).join());
  }
  {
    const r = fuelRig(10);
    r.field.startRace(true);
    r.toLights(1);
    await r.asks[0].answer({ lapS: 100, fuelKgPerLap: 3 });
    check("12. an answer before the lights: every car filled again from it", phaseOf(r.field) === "lights" && covers(r.lapsOf(3 * 1.04), 10) && covers([r.playerNeedKg()! / 3.12], 10), `${r.lapsOf(3.12).join()} ${r.playerNeedKg()}`);
  }
  {
    // A lap V4 can't drive: asked once more, then said, and the table stands
    const r = fuelRig(10);
    r.field.startRace(true);
    await r.asks[0].answer(null);
    r.toLights(0.5);
    const early = r.asks.length;
    r.toLights(1);
    const second = r.asks.length;
    await r.asks[1]?.answer(null);
    r.toLights(3);
    check("12. a lap that fails is asked for once more a second later, then said once", early === 1 && second === 2 && r.asks.length === 2 && r.infos.filter((m) => m.includes("has not driven a lap")).length === 1, `${early} ${second} ${r.asks.length} ${r.infos.join()}`);
    r.field.startRace(true);
    check("12. ...and asked for again at the next start", r.asks.length === 3, String(r.asks.length));
  }
  {
    // Rain on the grid: V4 is asked for a lap in it too, and the thirstier of the two counts (the road may dry)
    const r = fuelRig(10);
    r.env.weather.reset({ ...r.env.weather.conditions, weather: "heavy_rain" });
    r.field.startRace(true);
    const wet = r.asks.find((a) => a.waterMm > 0);
    check("12. rain on the grid: a lap in its water as well as the dry one", r.asks.length === 2 && wet !== undefined && wet.waterMm === 2.5, JSON.stringify(r.asks.map((a) => a.waterMm)));
    await r.asks[0].answer({ lapS: 100, fuelKgPerLap: 2.5 });
    await wet?.answer({ lapS: 120, fuelKgPerLap: 2 });
    check("12. ...the dry lap's burn where it is the higher", covers(r.lapsOf(2.6), 10), r.lapsOf(2.6).join());
  }
  {
    // One lap over the tank: no fuel use, and the grid says so, with the car and how far its tank goes
    const lead = leadInLaps(1e-9 + track.totalLengthM - 150, track.totalLengthM);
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
    // V4's lap here asks for more than the table: the loads come out again, and the grid says so
    await r.asks[0].answer({ lapS: 100, fuelKgPerLap: AMG_LAP.kgPerLap * 1.2 });
    const now = r.f.status().raceFuel;
    check("12. V4's own lap says the tank is too small after all: the loads out again, and said", now?.on === false && now.lapsPossible! < most && [1, 2, 3].every((s) => Number.isNaN(r.fuel.get(s)!)) && r.playerNeedKg() === null, `${JSON.stringify(now)} ${[...r.fuel.values()].join()}`);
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
    // A car the table doesn't have, and no lap yet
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

void (async () => {
  await raceFuel();
  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} V4 AI field checks passed.`);
  process.exit(failures ? 1 : 0);
})();
