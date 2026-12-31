/**
 * Race A's starts (src/lib/net/race-a-deal.ts): a new circuit and car every time, each pair about once a day, none too
 * soon again, one start in two hours at another time of day, and no qualifying board; and what the server's answer and
 * the game's parser say of them.
 *
 *   npx tsx scripts/verify/verify-race-a-deal.ts
 */
import trackIndex from "../../public/tracks/index.json";
import { anyCarForVehicle } from "../../src/lib/cars/car-registry";
import { CARS_ON_HOLD } from "../../src/lib/cars/cars-on-hold";
import { CIRCUITS_ON_HOLD } from "../../src/lib/circuits-on-hold";
import {
  CARS_WITHOUT_HEADLIGHTS,
  LIT_CIRCUITS,
  RACE_A_DEALT_FROM_MS,
  RACE_A_GAP,
  RACE_A_PAIR_GAP,
  RACE_A_SPECIAL_EVERY,
  RACE_A_SPECIAL_TIMES,
  RACE_A_STARTS,
} from "../../src/lib/net/race-a-deal";
import { pairsClash, RACE_PAIRS, SLOW_PACE, type RacePair, type ScheduledRace } from "../../src/lib/net/race-rotation";
import { parseScheduledRace } from "../../src/lib/net/race-results";
import { qualifyingId, RACE_SERIES, SERIES_TICK_S } from "../../src/lib/net/race-series";
import { hasQualifying, qualifyingChallengeById, qualifyingProblem, seriesPair, seriesRace } from "../../src/lib/net/series-rotation";
import { carHasHeadlights } from "../../src/lib/render/car-headlights";
import { circuitNightSpec } from "../../src/lib/render/circuit-night-lights";
import { nextStartMsOf, nextStartOf, onNewPairEachStart } from "../../src/lib/sim/race-bookings";
import { scheduledRaceRules } from "../../src/lib/sim/race-entry";
import { CHALLENGE_MISS_TEXT } from "../../src/lib/net/weekly-challenge";

let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (!ok) failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${ok || detail === undefined ? "" : `: ${JSON.stringify(detail)?.slice(0, 600)}`}`);
};

const DAY = 86_400_000;
const EVERY = 15 * 60_000;
const DAYS = 400;
const start = (ms: number): ScheduledRace => seriesRace(ms / (SERIES_TICK_S * 1000))!;
const key = (p: Pick<RacePair, "trackId" | "vehicle">) => `${p.trackId} ${p.vehicle}`;
const at = (ms: number) => new Date(ms).toISOString().slice(0, 16);

console.log("The deal");
const races = Array.from({ length: DAYS * RACE_A_STARTS }, (_, i) => start(RACE_A_DEALT_FROM_MS + i * EVERY));
{
  check("Race A starts 96 times a day", RACE_A_STARTS === 96 && races.every((r) => r.series === "a"));
  const twice = races.filter((r, i) => i > 0 && pairsClash(r, races[i - 1]));
  check(`No circuit or car twice in a row in ${DAYS} days, midnight included`, twice.length === 0, twice.map((r) => at(r.startsMs)));
  const soon: string[] = [];
  const again: string[] = [];
  races.forEach((r, i) => {
    for (let k = 1; k < RACE_A_PAIR_GAP && (i % RACE_A_STARTS) + k < RACE_A_STARTS; k++) {
      if (k < RACE_A_GAP && pairsClash(r, races[i + k])) soon.push(at(r.startsMs));
      if (key(r) === key(races[i + k])) again.push(at(r.startsMs));
    }
  });
  check("Inside a day no circuit or car comes again within the hour", soon.length === 0, soon.slice(0, 8));
  check("... and the same pair not within six", again.length === 0, again.slice(0, 8));
  const counts: number[] = [];
  const withOthers: string[] = [];
  for (let d = 0; d < DAYS; d++) {
    const day = races.slice(d * RACE_A_STARTS, (d + 1) * RACE_A_STARTS);
    counts.push(new Set(day.map(key)).size);
    const others = (["b", "c"] as const).map((id) => key(seriesPair(id, day[0].startsMs)));
    withOthers.push(...day.filter((r) => others.includes(key(r))).map((r) => at(r.startsMs)));
  }
  check("Every pair of the list comes up each day, but the ones Race B and C are on", Math.min(...counts) >= Math.min(RACE_A_STARTS, RACE_PAIRS.length - 2), Math.min(...counts));
  check("Never on the pair Race B or C has that day", withOthers.length === 0, withOthers.slice(0, 8));
  check("No car or circuit on hold", races.every((r) => !CARS_ON_HOLD.has(r.vehicle) && !CIRCUITS_ON_HOLD.has(r.trackId)));
  const orders = new Set(Array.from({ length: DAYS }, (_, d) => races.slice(d * RACE_A_STARTS, d * RACE_A_STARTS + 8).map(key).join()));
  check("Every day in an order of its own", orders.size === DAYS, orders.size);
  // Asked for out of order, as the race's servers do
  const sample = races.filter((_, i) => i % 977 === 0).reverse();
  check("The same start is the same race whenever it is asked for", sample.every((r) => JSON.stringify(start(r.startsMs)) === JSON.stringify(r)));
}

console.log("The time of day");
{
  const own = new Set(trackIndex.filter((t) => "defaultTimeOfDay" in t && t.defaultTimeOfDay).map((t) => t.id));
  const special = races.filter((r) => r.timeOfDay !== undefined);
  let blocks = 0;
  for (let i = 0; i < races.length; i += RACE_A_SPECIAL_EVERY) if (races.slice(i, i + RACE_A_SPECIAL_EVERY).filter((r) => r.timeOfDay !== undefined).length === 1) blocks++;
  check("One start in every two hours is at another time of day", blocks === races.length / RACE_A_SPECIAL_EVERY, { blocks, of: races.length / RACE_A_SPECIAL_EVERY });
  check("Each of the four times comes up", RACE_A_SPECIAL_TIMES.every((t) => special.filter((r) => r.timeOfDay === t).length > special.length / 10), RACE_A_SPECIAL_TIMES.map((t) => special.filter((r) => r.timeOfDay === t).length));
  check("A circuit with a time of day of its own keeps it", special.every((r) => !own.has(r.trackId)));
  const dark = special.filter((r) => r.timeOfDay === "night" && !carHasHeadlights(anyCarForVehicle(r.vehicle)!.id) && circuitNightSpec(r.trackId)?.mode !== "floodlit");
  check("Night only with headlights or on a lit circuit", dark.length === 0, dark.slice(0, 5).map(key));
  const cars = [...new Set(RACE_PAIRS.map((p) => p.vehicle))];
  check("The cars without headlights are listed right", cars.every((v) => CARS_WITHOUT_HEADLIGHTS.has(v) === !carHasHeadlights(anyCarForVehicle(v)!.id)), cars.filter((v) => CARS_WITHOUT_HEADLIGHTS.has(v) === carHasHeadlights(anyCarForVehicle(v)!.id)));
  check("So are the lit circuits", trackIndex.every((t) => own.has(t.id) || LIT_CIRCUITS.has(t.id) === (circuitNightSpec(t.id)?.mode === "floodlit")));
  const night = special.find((r) => r.timeOfDay === "night")!;
  const info = parseScheduledRace(night)!;
  check("The game reads it and races at it", info.timeOfDay === "night" && scheduledRaceRules(info, night.startsMs).timeOfDay === "night");
  check("Any other start is at midday, or the circuit's own time", scheduledRaceRules(parseScheduledRace(races.find((r) => !r.timeOfDay)!)!, night.startsMs).timeOfDay === "midday" && scheduledRaceRules(info && { ...info, timeOfDay: undefined }, night.startsMs, "night").timeOfDay === "night");
  check("A time of day that is none is left out", parseScheduledRace({ ...night, timeOfDay: "teatime" })?.timeOfDay === undefined);
}

console.log("The race");
{
  check("On the fixed setup, without a stop, over laps", races.every((r) => r.fixedSetup === true && r.pitStops === undefined && r.raceMinutes === undefined && r.timeScale === undefined));
  const minutes = races.map((r) => (r.laps * r.lapS * 1.06) / 60);
  check("About 8 minutes long", minutes.every((m) => m > 5.5 && m < 10.5), [Math.min(...minutes), Math.max(...minutes)]);
  const slow = races.filter((r) => r.laps * r.lapS * SLOW_PACE > RACE_SERIES.a.busyMin * 60 + 60);
  check("Over before its entry's time is up, for a slow driver too", slow.length === 0, slow.slice(0, 5).map(key));
}

console.log("No qualifying");
{
  const last = start(RACE_A_DEALT_FROM_MS - EVERY);
  check("Up to 31 December it has its day's board, and none after", last.combo === "race-a-2026-12-30" && races.every((r) => r.combo === undefined) && hasQualifying("a", last.startsMs) && !hasQualifying("a", RACE_A_DEALT_FROM_MS));
  check("Race B and C keep theirs", (["b", "c"] as const).every((id) => hasQualifying(id, RACE_A_DEALT_FROM_MS + DAY)));
  const id = qualifyingId("a", RACE_A_DEALT_FROM_MS);
  check("A lap sent for a board it no longer has is turned down for it (the open board still takes it)", qualifyingChallengeById(id) === null && qualifyingProblem({ trackId: races[0].trackId, vehicle: races[0].vehicle }, id, RACE_A_DEALT_FROM_MS + 1000) === CHALLENGE_MISS_TEXT.ended);
  const raced = { ...parseScheduledRace(races[10])!, startsMs: races[10].startsMs + 5000 };
  check("After it, the next start is another race, 15 minutes on by the server's clock", onNewPairEachStart(raced) && nextStartOf(raced, raced.startsMs + 9 * 60_000) === null && nextStartMsOf(raced, raced.startsMs + 9 * 60_000) === raced.startsMs + EVERY);
}

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
