/**
 * AI races with several cars of the same class on the grid (discussion #727):
 *   - the groups (src/lib/cars/race-groups.ts): known cars, each in one group, their V4 laps close; the MX-5 GT4 and the
 *     MX-5 Cup in none; a car that isn't in this copy of the game, or a preview, races nobody;
 *   - the deal: as many of each car as fit, the player's among them, two models at most on a phone;
 *   - the race setup's "AI cars": the player's own unless picked, a weekly race and a career round always as they were;
 *   - a new career season in a series with several cars: every rival has one and keeps it all season; a season under way
 *     from before, and a series with one car, stay as they are;
 *   - the grid: the laps the drivers qualify on are their cars' as well as their own, and each row of the standings says
 *     which car it is (the BMW M4 GT3 drives the AMG's model);
 *   - what is drawn: the car a driver was given, never a rig of another car.
 * How such a race goes on V4 is driven with `scripts/physics/v4-race-record.ts check ... --cars=class`.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/verify/verify-mixed-class-grid.ts
 */
import "../lib/needs-rise";
import "three/webgpu";
import * as THREE from "three";
import { CAR_META_BY_ID } from "../../src/lib/cars/car-names";
import { carById, opponentCar, type CarId } from "../../src/lib/cars/car-registry";
import { carPhysics } from "../../src/lib/cars/f1-mod-physics";
import { dealRaceCars, hasClassmates, limitRaceCars, PHONE_RACE_MODELS, RACE_GROUPS, raceClassOf } from "../../src/lib/cars/race-groups";
import { createVehicleSim } from "../../src/lib/cars/vehicle-models";
import {
  careerRoundSetup,
  chooseSeries,
  newCareer,
  parseCareerSave,
  racePlan,
  recordRound,
  startSeason,
  testTarget,
  withRun,
  EMPTY_SAVE,
  type CareerRun,
} from "../../src/lib/career/career-state";
import { CAREER_SERIES, seriesById, type CareerContent } from "../../src/lib/career/ladder";
import { aiDriversFor } from "../../src/lib/sim/ai-opponents";
import { aiQualifyingMs } from "../../src/lib/sim/qualifying";
import { quickRaceCars, seasonRaceCars } from "../../src/lib/sim/race-field-cars";
import { DEFAULT_RACE_SETUP, parseRaceSetup } from "../../src/lib/sim/race-setup";
import { weeklyRaceTerms } from "../../src/lib/sim/session-race-setup";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { V4AiField } from "../../src/lib/sim/v4-ai-field";
import { V4FieldCar, V4FieldPlayerCar } from "../../src/lib/sim/v4-field-car";
import { v4LapRatio, v4LapS } from "../../src/lib/sim/v4-lap-times";
import { SimVisualFxManager } from "../../src/lib/sim/visual-fx";
import { DEFAULT_SESSION_CONDITIONS } from "../../src/lib/sim/weather";
import { getActiveTrackData } from "../../src/lib/track-data";
import { V4FieldLink } from "../../src/lib/v4-field-link";
import type { VehicleModelId } from "../../src/types/f1";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `: ${detail}` : ""}`);
};
const count = (cars: readonly string[]) => {
  const n: Record<string, number> = {};
  for (const c of cars) n[c] = (n[c] ?? 0) + 1;
  return n;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const all = () => true;
const GT3: CarId[] = ["amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3", "lc-gt3"];

// 1. The groups
{
  const cars = RACE_GROUPS.flat();
  check("every car of a group is one of the game's", cars.every((id) => CAR_META_BY_ID[id] !== undefined), cars.filter((id) => !CAR_META_BY_ID[id]).join());
  check("each car is in one group, each group has several", new Set(cars).size === cars.length && RACE_GROUPS.every((g) => g.length > 1));
  // Their laps on the circuits both have: the middle one within 6 %
  const far: string[] = [];
  for (const g of RACE_GROUPS) {
    for (const a of g) for (const b of g) {
      const r = v4LapRatio(undefined, carPhysics(a), carPhysics(b));
      if (Math.abs(r - 1) > 0.06) far.push(`${a}/${b} ${r.toFixed(3)}`);
    }
  }
  check("the cars of a group are within 6 % of each other's laps", far.length === 0, far.join(", "));
  check("the MX-5 GT4 and the MX-5 Cup race only their own kind", raceClassOf("mx5-gt4", all).length === 1 && raceClassOf("mx5-cup", all).length === 1);
  check("an M4 races the other GT3s, itself first", same(raceClassOf("bmw-m4-gt3", all), ["bmw-m4-gt3", "amg-gt3", "bmw-m6-gt3", "lc-gt3"]), raceClassOf("bmw-m4-gt3", all).join());
  check("a classmate this copy doesn't have is left out", same(raceClassOf("amg-gt3", (id) => id !== "lc-gt3"), ["amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3"]));
  check("a car of no group has none", !hasClassmates("lc26") && same(raceClassOf("lc26"), ["lc26"]));
  const previews = RACE_GROUPS.flat().filter((id) => CAR_META_BY_ID[id].preview);
  check("a preview races in nobody's field", RACE_GROUPS.flat().every((id) => raceClassOf(id).slice(1).every((x) => !previews.includes(x as (typeof previews)[number]))));
}

// 2. The deal
{
  const cars = dealRaceCars(GT3, 11);
  const n = Object.values(count(cars));
  check("11 AI cars of four models: all four, the numbers within one", cars.length === 11 && n.length === 4 && Math.max(...n) - Math.min(...n) <= 1, JSON.stringify(count(cars)));
  check("the quickest driver isn't in the player's car, but some are", cars[0] !== "amg-gt3" && cars.includes("amg-gt3"));
  check("one opponent: a classmate", dealRaceCars(GT3, 1)[0] !== "amg-gt3");
  const turns = [0, 1, 2, 3, -1].map((t) => dealRaceCars(GT3, 1, t)[0]);
  check("another classmate each turn, and round again", new Set(turns.slice(0, 3)).size === 3 && turns[3] === turns[0] && turns[4] === turns[2], turns.join());
  const phone = [0, 1, 2].map((t) => dealRaceCars(GT3, 7, t, PHONE_RACE_MODELS));
  check("a phone: two models, the player's one of them", phone.every((f) => new Set(f).size === 2 && f.includes("amg-gt3")) && new Set(phone.map((f) => f[0])).size === 3);
  check("a car alone in its class races its own", dealRaceCars(["lc26"], 5).every((c) => c === "lc26"));
  const season: CarId[] = ["bmw-m4-gt3", "lc-gt3", "amg-gt3", "bmw-m6-gt3", "lc-gt3", "bmw-m4-gt3", "bmw-m6-gt3"];
  const kept = limitRaceCars(season, "amg-gt3", 2);
  check("a season's field on a phone: two models, those cars stay as they were", new Set(kept).size === 2 && season.every((c, i) => (c !== "amg-gt3" && c !== "bmw-m4-gt3") || kept[i] === c), kept.join());
  check("... and as it is where it fits", same(limitRaceCars(season, "amg-gt3", 4), season) && same(limitRaceCars(season, "amg-gt3", Infinity), season));
  check("a quick race on Same car: the player's", quickRaceCars("amg-gt3", "same", 9, 3).every((c) => c === "amg-gt3"));
  const quick = quickRaceCars("amg-gt3", "class", 9, 3);
  check("... on Same class: its class, the same for the same seed", new Set(quick).size === raceClassOf("amg-gt3").length && same(quick, quickRaceCars("amg-gt3", "class", 9, 3)) && same(quickRaceCars("amg-gt3", "class", 9), quickRaceCars("amg-gt3", "class", 9)), quick.join());
  check("... and as many cars as asked for with a car alone in its class", same(quickRaceCars("lc26", "class", 3, 0), ["lc26", "lc26", "lc26"]));
  check("a season without cars of its own: the player's car", same(seasonRaceCars(["lc26", "lc26"], "lc26"), ["lc26", "lc26"]));
}

// 3. The race setup
{
  check("the AI has the player's car unless they pick otherwise", DEFAULT_RACE_SETUP.aiCars === "same" && parseRaceSetup({}).aiCars === "same");
  check("a pick is kept, anything else is the player's car", parseRaceSetup({ aiCars: "class" }).aiCars === "class" && parseRaceSetup({ aiCars: "mixed" }).aiCars === "same" && parseRaceSetup({ aiCars: 1 }).aiCars === "same");
  check("a weekly race is always in its own car", weeklyRaceTerms({ laps: 5, vehicle: "amg-gt3" }).aiCars === "same");
  const round = careerRoundSetup({ ...DEFAULT_RACE_SETUP, aiCars: "class" }, { laps: 5, drivers: [], damage: "off", qualifying: 0, pitStops: 0 });
  check("a career round's cars are its season's, not the setup's", round.aiCars === "same");
}

// 4. The laps the cars compare on
{
  const [here] = ["watkins_glen", "istanbul_park", "vir"].filter((t) => v4LapS(t, "porsche-911-rsr") && v4LapS(t, "ferrari-488-gte"));
  check("a circuit with both cars' laps: from those", v4LapRatio(here, "ferrari-488-gte", "porsche-911-rsr") === v4LapS(here, "ferrari-488-gte")! / v4LapS(here, "porsche-911-rsr")!);
  const middle = v4LapRatio("nowhere", "ferrari-488-gte", "porsche-911-rsr");
  check("one without: the middle of the others", middle > 0.94 && middle < 1, String(middle));
  check("the same model, or one without a lap: no difference", v4LapRatio(here, "amg-gt3", "amg-gt3") === 1 && v4LapRatio(here, "amg-gt3", "no-such-car") === 1);
}

// 5. The career
{
  const content: CareerContent = {
    tracks: new Set(CAREER_SERIES.flatMap((s) => s.calendar)),
    cars: new Set(CAREER_SERIES.flatMap((s) => s.cars as string[])) as CareerContent["cars"],
  };
  const into = (seriesId: string, seed: number): CareerRun | null => {
    const discipline = seriesById(seriesId)!.discipline;
    const start = CAREER_SERIES.map((s) => newCareer(discipline, s.id, content, seed)).find(Boolean);
    if (!start) return null;
    // (straight into the series, as a promotion offers it)
    return start.season?.seriesId === seriesId ? start : chooseSeries({ ...start, choices: [seriesId] }, seriesId, content);
  };
  const mixed = CAREER_SERIES.filter((s) => raceClassOf(s.cars[0] as CarId, all).filter((id) => (s.cars as string[]).includes(id)).length > 1);
  check("the series with several cars of a class are there", mixed.length >= 5, mixed.map((s) => s.id).join());
  for (const series of mixed) {
    const run = into(series.id, 5);
    if (run?.season?.seriesId !== series.id) {
      check(`${series.id}: a season to try`, false, run?.season?.seriesId);
      continue;
    }
    const before = testTarget(run, 100_000, 1);
    const begun = startSeason(run);
    const { cars, grid, settings } = begun.season!;
    const dealt = Object.values(cars ?? {});
    const n = Object.values(count(dealt));
    check(
      `${series.id}: every rival has a car of the series, as many of each as fit`,
      cars !== undefined && grid.every((id) => cars[id]) && dealt.length === grid.length && dealt.every((c) => (series.cars as string[]).includes(c)) && n.length === Math.min(grid.length, raceClassOf(settings.car, all).filter((id) => (series.cars as string[]).includes(id)).length) && Math.max(...n) - Math.min(...n) <= 1,
      JSON.stringify(count(dealt)),
    );
    check(`${series.id}: the test day's target is the season's own`, same(before, testTarget(begun, 100_000, 1)));
    check(`${series.id}: the same career deals the same cars`, same(startSeason(run).season!.cars, cars));
    const plan = racePlan(begun, () => 4000, "YOU")!;
    check(`${series.id}: a round is raced in them`, plan.drivers.every((d) => d.car === cars![d.id]) && plan.car === settings.car);
    const results = [...plan.drivers.map((d, i) => ({ code: d.code, isPlayer: false, position: i + 1 })), { code: "YOU", isPlayer: true, position: plan.drivers.length + 1 }];
    const next = recordRound(begun, plan, { results, laps: plan.laps, lapsLed: 0 });
    const nextPlan = racePlan(next, () => 4000, "YOU");
    check(`${series.id}: ... and so is the next`, nextPlan !== null && nextPlan.drivers.every((d) => d.car === cars![d.id]));
    const saved = parseCareerSave(JSON.parse(JSON.stringify(withRun(EMPTY_SAVE, begun))));
    check(`${series.id}: the save keeps them`, JSON.stringify(saved).includes(JSON.stringify(cars)));
    // A season an older build started
    const old = structuredClone(begun);
    delete old.season!.cars;
    check(`${series.id}: a season under way from before stays in one car`, racePlan(old, () => 4000, "YOU")!.drivers.every((d) => d.car === undefined));
    const gone = structuredClone(begun);
    gone.season!.cars![grid[0]] = "no-such-car" as CarId;
    check(`${series.id}: a rival in a car this copy lacks drives the player's`, racePlan(gone, () => 4000, "YOU")!.drivers[0].car === settings.car, racePlan(gone, () => 4000, "YOU")!.drivers[0].car);
  }
  const single = startSeason(into("clubCup_europe", 5)!);
  check("a series with one car: as before", single.season!.started && !("cars" in single.season!));
}

// 6. The grid: a field on V4's cars, with nobody driving them
{
  const track = getActiveTrackData(1200);
  const quiet = { info() {}, warn() {} };
  const build = (car: CarId, others: CarId[]) => {
    type Physics = Parameters<typeof V4FieldPlayerCar.ofPlayer>[0];
    const root = new THREE.Group();
    const sim = createVehicleSim(carPhysics(car), track, root, carById(car).bodyPlan);
    const base = ((sim as { twin?: unknown }).twin ?? sim) as unknown as Physics;
    const link = new V4FieldLink(() => null, track, quiet, null, base as unknown as ConstructorParameters<typeof V4FieldLink>[4]);
    const drivers = aiDriversFor(others.length).map((d, i) => ({ ...d, car: others[i] }));
    const cars = others.map((id, i) => V4FieldCar.of(id === car ? base : (createVehicleSim(carPhysics(id), track, root, carById(id).bodyPlan) as unknown as Physics), i + 1, link));
    const player = V4FieldPlayerCar.ofPlayer(base, link, sim, () => {});
    return new V4AiField(link, track, player, drivers, new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS }), cars, 85, quiet, 11);
  };
  const race = (car: CarId, others: CarId[], refLapMs: number | null) => {
    const field = build(car, others);
    field.gridOrder = "pace";
    field.playerGrid = "back";
    if (refLapMs !== null) field.qualifying = { refLapMs, refBase: 1, playerMs: null };
    field.startRace(true);
    const status = field.status();
    field.dispose();
    return status;
  };
  const GTE: CarId[] = ["ferrari-488-gte", "porsche-911-rsr", "ferrari-488-gte", "porsche-911-rsr", "ferrari-488-gte", "porsche-911-rsr"];
  const status = race("porsche-911-rsr", GTE, 100_000);
  const ai = status.standings.filter((r) => !r.isPlayer);
  check("each row of the standings says its car", ai.length === 6 && same(ai.map((r) => r.carId).sort(), [...GTE].sort()), ai.map((r) => r.carId).join());
  check("... and the model that car drives", ai.every((r) => r.vehicle === CAR_META_BY_ID[r.carId as keyof typeof CAR_META_BY_ID].physics));
  const quali = status.qualifying ?? [];
  const laps = quali.filter((q) => q.lapMs !== null).map((q) => q.lapMs!);
  check("the qualifying laps are in order", laps.length === 6 && laps.every((l, i) => i === 0 || l >= laps[i - 1]), laps.map(Math.round).join());
  // The same drivers in the Porsche alone: a Ferrari driver's lap is the ratio quicker, a Porsche driver's the same (laps
  // are whole milliseconds)
  const alone = race("porsche-911-rsr", GTE.map(() => "porsche-911-rsr"), 100_000);
  const ratio = v4LapRatio(track.id, "ferrari-488-gte", "porsche-911-rsr");
  const lapOf = (s: typeof status, code: string) => (s.qualifying ?? []).find((q) => q.code === code)?.lapMs ?? NaN;
  const off = ai.map((r) => Math.abs(lapOf(status, r.driverCode) / lapOf(alone, r.driverCode) - (r.carId === "ferrari-488-gte" ? ratio : 1)));
  check("a driver's qualifying lap is their own in the car they have", ratio < 1 && off.every((d) => d < 2e-5), `${ratio} ${off.join()}`);
  check("a lap in a quicker car is a quicker lap", aiQualifyingMs(100_000 * ratio, 1, 0.98) < aiQualifyingMs(100_000, 1, 0.98));
  const m4 = race("bmw-m4-gt3", ["bmw-m4-gt3", "amg-gt3", "bmw-m6-gt3"], null).standings.filter((r) => !r.isPlayer);
  check("the M4 and the AMG on one model are told apart", same(m4.map((r) => r.carId).sort(), ["amg-gt3", "bmw-m4-gt3", "bmw-m6-gt3"]) && m4.filter((r) => r.vehicle === "amg-gt3").length === 2, m4.map((r) => `${r.carId}:${r.vehicle}`).join());
}

// 7. What is drawn
{
  check("a driver's own car is drawn", opponentCar("amg-gt3", "bmw-m4-gt3").id === "bmw-m4-gt3" && opponentCar("amg-gt3").id === "amg-gt3");
  check("a car that isn't on the model it names: the model's", opponentCar("lc26" as VehicleModelId, "bmw-m4-gt3").physics === "lc26" && opponentCar("amg-gt3", "no-such-car" as CarId).id === "amg-gt3");
  const fx = new SimVisualFxManager();
  const inside = fx as unknown as { pool: Map<string, unknown[]>; fieldQueue: { carId?: CarId }[]; stepFieldPrewarm(): void; frameNo: number };
  fx.prewarmField([{ vehicle: "amg-gt3", carId: "bmw-m4-gt3", code: "KIG" }, { vehicle: "amg-gt3", carId: "amg-gt3", code: "MUS" }, { vehicle: "amg-gt3", code: "NYA" }], false);
  check("three rigs for an M4 and two AMGs", inside.fieldQueue.length === 3, String(inside.fieldQueue.length));
  for (let i = 0; i < 200 && fx.fieldBuildsPending() > 0; i++) {
    inside.frameNo++;
    inside.stepFieldPrewarm();
  }
  const pools = [...inside.pool.values()].map((p) => p.length).sort();
  check("... kept apart: a car takes a rig of its own kind", same(pools, [1, 2]), JSON.stringify([...inside.pool].map(([k, p]) => [k, p.length])));
  fx.dispose();
}

if (failed) {
  console.error(`\n${failed} of ${passed + failed} checks failed`);
  process.exit(1);
}
console.log(`\nAll ${passed} mixed class grid checks passed`);
process.exit(0);
