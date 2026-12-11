/**
 * Checks a league's championship standings from its races' results files (src/lib/league/championship.ts): a file
 * read safely, points for places, pole and the fastest lap, AI drivers left out, dropped rounds, count-back, the same
 * driver under two names, teams, repeats of a race, and the season file read back the same.
 * Run: npx tsx scripts/verify/verify-championship.ts
 */
import {
  addRounds,
  championshipFile,
  DEFAULT_SETTINGS,
  driverKey,
  parsePlaces,
  POINTS_PRESETS,
  readChampionship,
  readResultsFile,
  standings,
  standingsCsv,
  standingsDiscord,
  type ChampionshipSettings,
} from "../../src/lib/league/championship";
import type { ResultsFile, ResultsStatus } from "../../src/lib/net/results-export";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

type Row = [name: string, status?: ResultsStatus, o?: { grid?: number; best?: number; ai?: boolean; number?: string; team?: string }];
let n = 0;
/** A results file as the game exports it: the rows in finishing order */
function race(rows: Row[], o: { id?: string; final?: boolean; official?: boolean; at?: string } = {}): unknown {
  n++;
  return {
    format: "librecorsa-results/1",
    generatedAt: o.at ?? `2026-12-${String(n).padStart(2, "0")}T20:00:00.000Z`,
    game: { build: "x", physics: 9 },
    session: { type: "race", kind: "room", raceId: o.id ?? `r${n}`, track: { id: "spa", name: "Spa", lengthM: 7004 }, laps: 10, minutes: null, startType: "standing", carClass: "gt3", collisions: "on", official: o.official ?? true, final: o.final ?? true },
    classification: rows.map(([name, status = "finished", x = {}], i) => ({
      position: i + 1,
      driver: { code: name.slice(0, 3).toUpperCase(), name, ...(x.ai ? { ai: true } : {}), ...(x.number ? { number: x.number } : {}), ...(x.team ? { team: x.team } : {}) },
      grid: x.grid ?? i + 1,
      status,
      laps: 10,
      timeS: 1000 + i,
      gapS: i === 0 ? null : i,
      lapsDown: 0,
      penaltyS: 0,
      bestLapMs: x.best ?? 120_000 + i * 100,
      lapTimesMs: [],
    })),
    calls: [],
    incidents: [],
  };
}
const file = (raw: unknown): ResultsFile => {
  const r = readResultsFile(raw);
  if (!("file" in r)) throw new Error(r.error);
  return r.file;
};
const f1: ChampionshipSettings = { ...DEFAULT_SETTINGS, points: POINTS_PRESETS.f1.points };

console.log("Reading a results file");
{
  check("another file is refused", "error" in readResultsFile({ format: "something-else/1" }) && "error" in readResultsFile(null));
  check("one with nobody in it is refused", "error" in readResultsFile({ ...(race([]) as object) }));
  const odd = file(race([["=HYPERLINK(\"x\")\u0007 Bob with a very long name that goes on and on and on and on and on and on"], ["Ann"]]));
  check("a name is cleaned and cut", !odd.classification[0].driver.name.includes("\u0007") && Array.from(odd.classification[0].driver.name).length <= 60);
  check("and a formula in a name is only text in the CSV", standingsCsv(standings([odd], f1)).includes("'=HYPERLINK"));
  check("race control's log stays in the race's own file", odd.calls.length === 0 && odd.incidents.length === 0);
  check("points places from text", parsePlaces("25, 18,15 x 12.5;-3").join() === "25,18,15,12.5,3");
}

console.log("Points");
{
  const rounds = [
    file(race([["Ann"], ["Bob"], ["Cat"], ["Dan", "dnf"]])),
    file(race([["Bob"], ["Ann"], ["Dan"], ["Cat", "dq"]])),
    file(race([["Cat"], ["Ann"], ["Bob"]])),
  ];
  const s = standings(rounds, f1);
  const pts = (name: string) => s.drivers.find((d) => d.name === name)?.points;
  check("F1 points for places", pts("Ann") === 25 + 18 + 18 && pts("Bob") === 18 + 25 + 15 && pts("Cat") === 15 + 0 + 25 && pts("Dan") === 0 + 15, JSON.stringify(s.drivers.map((d) => [d.name, d.points])));
  check("in order", s.drivers.map((d) => d.name).join() === "Ann,Bob,Cat,Dan");
  check("a retired or disqualified car scores nothing", s.drivers.find((d) => d.name === "Dan")?.results[0]?.points === 0 && s.drivers.find((d) => d.name === "Cat")?.results[1]?.status === "dq");
  check("a driver who missed a round has nothing there", s.drivers.find((d) => d.name === "Dan")?.results[2] === null);
  check("each round summed up", s.rounds.length === 3 && s.rounds[2].winner === "Cat" && s.rounds[0].cars === 4);
  const retired = standings(rounds, { ...f1, points: { ...f1.points, retiredScore: true } });
  check("with retired cars scoring, a car that retired scores its place", retired.drivers.find((d) => d.name === "Dan")?.points === 12 + 15);
}

console.log("Pole and fastest lap");
{
  const indy = { ...DEFAULT_SETTINGS, points: POINTS_PRESETS.indycar.points };
  const r = file(race([["Ann", "finished", { grid: 2 }], ["Bob", "finished", { grid: 1 }]]));
  const s = standings([r], indy);
  check("a point for pole", s.drivers.find((d) => d.name === "Bob")?.points === 41 && s.drivers.find((d) => d.name === "Bob")?.results[0]?.pole === true);
  const fl = { ...DEFAULT_SETTINGS, points: POINTS_PRESETS.f1_fastest_lap.points };
  const field: Row[] = Array.from({ length: 11 }, (_, i) => [`D${i + 1}`, "finished", { best: 120_000 + i * 10 }] as Row);
  field[3][2] = { best: 100_000 };
  const s2 = standings([file(race(field))], fl);
  check("the fastest lap in the top 10 scores a point", s2.drivers.find((d) => d.name === "D4")?.points === 13);
  field[3][2] = { best: 120_030 };
  field[10][2] = { best: 99_000 };
  const s3 = standings([file(race(field))], fl);
  check("outside the top 10 nobody gets it", s3.drivers.every((d) => d.points === [25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0][Number(d.name.slice(1)) - 1]) && s3.drivers.find((d) => d.name === "D11")?.results[0]?.fastestLap === true);
  const dq = standings([file(race([["Ann"], ["Bob", "dq", { best: 90_000 }]]))], fl);
  check("a disqualified car's lap isn't the fastest", dq.drivers.find((d) => d.name === "Ann")?.points === 26);
}

console.log("A room's AI drivers");
{
  const r = file(race([["Bot", "finished", { ai: true, grid: 1 }], ["Ann", "finished", { grid: 2 }], ["Bob"]]));
  const s = standings([r], { ...DEFAULT_SETTINGS, points: POINTS_PRESETS.indycar.points });
  check("left out: the drivers keep their places among themselves", s.drivers.length === 2 && s.drivers[0].name === "Ann" && s.drivers[0].points === 51, JSON.stringify(s.drivers.map((d) => [d.name, d.points])));
  const withAi = standings([r], { ...f1, aiScore: true });
  check("or scoring, when the league says so", withAi.drivers[0].name === "Bot" && withAi.drivers[0].points === 25);
}

console.log("Dropped rounds");
{
  const rounds = [file(race([["Ann"], ["Bob"]])), file(race([["Bob"], ["Ann"]])), file(race([["Bob"]])), file(race([["Ann"], ["Bob"]]))];
  const s = standings(rounds, { ...f1, dropWorst: 1 });
  const ann = s.drivers.find((d) => d.name === "Ann")!;
  const bob = s.drivers.find((d) => d.name === "Bob")!;
  check("a missed round is the one dropped", ann.points === 25 + 18 + 25 && ann.gross === ann.points && ann.results[2] === null, String(ann.points));
  check("else the worst score", bob.points === 25 + 25 + 18 && bob.gross === 18 + 25 + 25 + 18 && bob.results.filter((r) => r?.dropped).length === 1);
  const all = standings([file(race([["Ann"]]))], { ...f1, dropWorst: 5 });
  check("never every round", all.drivers[0].points === 25);
}

console.log("Ties");
{
  // Equal points: the one with more wins is ahead
  const rounds = [file(race([["Ann"], ["Cat"], ["Bob"]])), file(race([["Bob"], ["Dan"], ["Cat"], ["Ann", "dnf"]]))];
  const s = standings(rounds, { ...f1, points: { ...f1.points, places: [10, 6, 4, 3] } });
  const order = s.drivers.map((d) => `${d.name}:${d.points}${d.tied ? "=" : ""}`).join();
  check("more wins ahead on equal points", order === "Bob:14,Ann:10,Cat:10,Dan:6", order);
  const same = standings([file(race([["Ann"], ["Bob"]])), file(race([["Bob"], ["Ann"]]))], f1);
  check("all the same: both tied, the same place", same.drivers[0].points === same.drivers[1].points && same.drivers.every((d) => d.tied && d.position === 1));
  check("a tie is marked in the CSV", standingsCsv(same).split("\r\n")[1].startsWith("1=,"));
}

console.log("The same driver, two names; teams");
{
  check("a name's case and spaces don't matter", driverKey("  Alp  Y ") === driverKey("alp y"));
  const rounds = [file(race([["Alp"], ["Bob"]])), file(race([["alpy_99"], ["Bob"]])), file(race([["Bob"], ["ALP "]]))];
  const s = standings(rounds, f1, [{ name: "Alp", team: "Red Kite", aliases: ["alpy_99"] }, { name: "Bob", team: "Red Kite" }]);
  check("names merged into one driver", s.drivers.length === 2 && s.drivers.find((d) => d.name === "Alp")?.points === 25 + 25 + 18);
  check("teams add their drivers' points", s.teams.length === 1 && s.teams[0].points === 68 + 18 + 18 + 25 && s.teams[0].drivers.length === 2);
  // A room's entry list in the results files: the latest number and team, unless the championship names the team
  const entered = [
    file(race([["Ann", "finished", { number: "7", team: "Blue" }], ["Bob", "finished", { number: "bad", team: "Green" }]])),
    file(race([["Ann", "finished", { number: "07", team: "Teal" }], ["Bob"]])),
  ];
  const e = standings(entered, f1, [{ name: "Bob", team: "Orange" }]);
  const ann = e.drivers.find((d) => d.name === "Ann");
  const bob = e.drivers.find((d) => d.name === "Bob");
  check("a room's number and team come from its results files, the latest kept", ann?.number === "07" && ann.team === "Teal");
  check("a bad number is left out; the championship's own team stands", bob?.number === undefined && bob?.team === "Orange");
  check("the CSV has the car number", standingsCsv(e).split("\r\n")[1].startsWith("1,07,Ann,"));
}

console.log("A race added twice; the season file");
{
  const prov = file(race([["Ann"], ["Bob"]], { id: "same", final: false, at: "2026-12-20T20:00:00.000Z" }));
  const fin = file(race([["Bob"], ["Ann"]], { id: "same", final: true, at: "2026-12-20T20:05:00.000Z" }));
  const other = file(race([["Ann"]], { id: "next", at: "2026-12-27T20:00:00.000Z" }));
  const rounds = addRounds(addRounds([], [prov, other]), [fin, prov]);
  check("the final result replaces the provisional one, never the other way", rounds.length === 2 && rounds[0].session.final && rounds[0].classification[0].driver.name === "Bob");
  const s = standings(rounds, f1);
  check("a provisional round is flagged", standings([prov], f1).rounds[0].warnings.includes("provisional") && s.rounds[0].warnings.length === 0);
  const season = championshipFile("GT3 Cup", { ...f1, dropWorst: 1 }, [{ name: "Ann", team: "Blue" }], rounds);
  const back = readChampionship(JSON.parse(JSON.stringify(season)));
  check("the season file reads back the same", "championship" in back && JSON.stringify(standings(back.championship.rounds, back.championship.settings, back.championship.entries)) === JSON.stringify(standings(rounds, season.settings, season.entries)));
  check("a bad round in it is skipped, not the season", "championship" in (readChampionship({ ...season, rounds: [...season.rounds, { format: "nope" }] }) as object) && (readChampionship({ ...season, rounds: [...season.rounds, { format: "nope" }] }) as { skipped: number }).skipped === 1);
  check("settings out of range are held in it", "championship" in back && (readChampionship({ ...season, settings: { points: { places: [1e9, -4, "x"] }, dropWorst: 999 } }) as { championship: { settings: ChampionshipSettings } }).championship.settings.points.places.join() === "1000,0,0");
}

console.log("Exports");
{
  const big = file(race(Array.from({ length: 60 }, (_, i) => [`Driver number ${i + 1}`] as Row)));
  const post = standingsDiscord(standings([big], f1), "GT3 *Cup*");
  check("one Discord message, whatever the field", post.length <= 2000 && post.startsWith("**GT3 Cup standings**"), String(post.length));
  const csv = standingsCsv(standings([big], f1));
  check("a CSV row a driver", csv.trim().split("\r\n").length === 61 && csv.startsWith("Position,Number,Driver,Code,Team,Points,Wins,R1 Spa,R1 points"));
}

console.log(`\n${passed} checks passed`);
