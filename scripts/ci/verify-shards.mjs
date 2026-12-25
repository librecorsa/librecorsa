// Splits `npm run verify` over several CI runners, and proves that the shards together ran what one run would have.
// Usage: node scripts/ci/verify-shards.mjs plan <of>                      (which suites each shard would run)
//        node scripts/ci/verify-shards.mjs run <shard> <of> [passed.txt]  (runs shard 1..of, lists what passed)
//        node scripts/ci/verify-shards.mjs check <folder of passed.txt>   (every suite passed in exactly one shard)
//        node scripts/ci/verify-shards.mjs times <folder of passed.txt>   (refreshes verify-times.json from a run)
//
// Which suites there are comes from run-verify.mjs (`--list`), so a new suite joins a shard by itself. The shards are
// balanced with verify-times.json, seconds per suite as measured on a GitHub runner with four suites at once; a suite
// that isn't in it counts as UNTIMED_S. The times only decide the balance, never what runs.
//
// The longest suite sets the run's length, so the HEAVY longest get a shard each that runs two suites at a time: a
// GitHub runner's four threads are two cores, and with a core to itself a suite takes about FAST of the time it takes
// with four at once (0.46 to 0.69 for the four longest, each measured alone).
import { spawn, execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RUNNER = join(here, "../verify/run-verify.mjs");
const TIMES = join(here, "verify-times.json");
const UNTIMED_S = 30;
const HEAVY = 3;
const FAST = 0.62;

const all = () => execFileSync(process.execPath, [RUNNER, "--list"], { encoding: "utf8" }).split("\n").filter(Boolean);
const times = JSON.parse(readFileSync(TIMES, "utf8"));
const seconds = (suite) => times[suite] ?? UNTIMED_S;

/** Longest first, each to the shard that would finish its work soonest: the same input gives the same plan everywhere */
function plan(of) {
  const heavy = Math.min(HEAVY, of - 1);
  const shards = Array.from({ length: of }, (_, i) => ({ lanes: i < heavy ? 2 : 4, total: 0, suites: [] }));
  const finish = (shard) => (shard.total * (shard.lanes === 2 ? FAST : 1)) / shard.lanes;
  all()
    .sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))
    .forEach((suite, i) => {
      const shard = i < heavy ? shards[i] : shards.reduce((best, s) => (finish(s) < finish(best) ? s : best));
      shard.suites.push(suite);
      shard.total += seconds(suite);
    });
  return shards;
}

/** `[suite, seconds, suites at once]` of every line of every file in the folder */
const passedIn = (folder) =>
  readdirSync(folder)
    .filter((f) => f.endsWith(".txt"))
    .flatMap((f) => readFileSync(join(folder, f), "utf8").split("\n"))
    .filter(Boolean)
    .map((line) => line.split(" "));

function count(value, name) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${name} is a whole number from 1, not ${value}`);
  return n;
}

async function run(shard, of, passedFile) {
  const { suites, lanes } = plan(of)[shard - 1];
  if (!suites.length) throw new Error(`Shard ${shard} of ${of} has no suites: use fewer shards`);
  const child = spawn(process.execPath, [RUNNER], {
    stdio: ["ignore", "pipe", "inherit"],
    env: { VERIFY_JOBS: String(Math.min(lanes, availableParallelism())), ...process.env, VERIFY_SUITES: suites.join(",") },
  });
  // The runner's line for a suite that passed, in GitHub Actions and outside it
  const passed = [];
  let rest = "";
  child.stdout.on("data", (chunk) => {
    process.stdout.write(chunk);
    const lines = (rest + chunk).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const hit = /^(?:::group::|--- )(verify-\S+\.ts) passed in ([\d.]+)s$/.exec(line);
      if (hit) passed.push(`${hit[1]} ${hit[2]} ${lanes}`);
    }
  });
  const code = await new Promise((resolve) => child.on("close", (status) => resolve(status ?? 1)));
  if (passedFile) writeFileSync(passedFile, passed.map((line) => `${line}\n`).join(""));
  process.exitCode = code;
}

function check(folder) {
  const expected = all();
  const ran = passedIn(folder).map(([suite]) => suite);
  const missing = expected.filter((s) => !ran.includes(s));
  const extra = [...new Set(ran.filter((s, i) => !expected.includes(s) || ran.indexOf(s) !== i))];
  for (const s of missing) console.error(`Did not pass in any shard: ${s}`);
  for (const s of extra) console.error(`Ran twice, or isn't a suite of this checkout: ${s}`);
  if (missing.length || extra.length || !expected.length) process.exitCode = 1;
  else console.log(`All ${expected.length} verify suites passed, each in exactly one shard.`);
}

const [command, a, b, c] = process.argv.slice(2);
if (command === "plan") {
  plan(count(a, "<of>")).forEach(({ total, suites, lanes }, i) => {
    const work = `${suites.length} suites, ${lanes} at a time, ${Math.round(total)} s of work`;
    console.log(`Shard ${i + 1}: ${work}, longest ${suites[0]} ${seconds(suites[0])} s`);
  });
} else if (command === "run") {
  const of = count(b, "<of>");
  const shard = count(a, "<shard>");
  if (shard > of) throw new Error(`There is no shard ${shard} of ${of}`);
  await run(shard, of, c);
} else if (command === "check") {
  check(a);
} else if (command === "times") {
  // Back to four-at-once seconds, the file's unit
  const sorted = passedIn(a)
    .map(([s, t, lanes]) => [s, Math.round((10 * Number(t)) / (lanes === "2" ? FAST : 1)) / 10])
    .sort(([x, m], [y, n]) => n - m || (x < y ? -1 : 1));
  writeFileSync(TIMES, `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`);
  console.log(`Wrote ${sorted.length} times to ${TIMES}`);
} else {
  console.error("Usage: verify-shards.mjs plan <of> | run <shard> <of> [passed.txt] | check <folder> | times <folder>");
  process.exitCode = 2;
}
