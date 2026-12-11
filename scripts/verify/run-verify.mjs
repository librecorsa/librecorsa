// Runs the scripts/verify/verify-*.ts suites and reports every failure, not just the first.
// Usage: node scripts/verify/run-verify.mjs            (every suite except the slow verify-driver-laps and the
//                                                         collider-build fingerprint tool, several at once)
//        node scripts/verify/run-verify.mjs --record   (the same, then writes each suite's time to verify-timings.json)
//        node scripts/verify/run-verify.mjs driver-laps [args...]   (one named suite on its own, extra args passed through)
//
// A full run starts several suites at once: as many as it takes for the longest one to set the run's length, and no
// more than the machine has cores (VERIFY_JOBS sets the number; VERIFY_JOBS=1 runs them one after another). They
// start longest first, by the times in verify-timings.json, so the slowest suite never starts last; a suite with no
// recorded time starts first. The few that check real timers (ALONE) run one at a time after the rest, on an idle
// machine. Each suite's output is held back and printed whole when it ends. A failing suite doesn't
// stop the others: the run ends with a list of every suite that failed and the command that reruns each one.
// In GitHub Actions a passing suite's output folds into a group and a failure is also an error annotation.
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const SKIP_EXIT_CODE = 77;
const PARTIAL_SKIP_MARKER = "[verify:partial-skip]";
const SLOW = new Set(["verify-driver-laps.ts"]);
// Tools named as suites that need a circuit to look at (`run-verify.mjs collider-build <trackId>`): a fingerprint to
// compare between two checkouts, nothing to pass or fail on its own
const NEEDS_ARGS = new Set(["verify-collider-build.ts"]);
// Suites whose sole purpose is auditing hosted-only binary assets (sealed GLBs, external venue conversions, or
// hosted car audio banks) not stored in git. Allowed to skip under `--strict` on a clean checkout; the trusted
// hosted-mesh CI step runs the dev-content subset with `--hosted-only --strict --no-allowlist`.
const HOSTED_ONLY_ALLOWLIST = new Set([
  "verify-rwanda-official.ts",
  "verify-ac-track-fixes.ts",
  "verify-bank-shifts.ts",
  "verify-kerb-feel.ts",
  "verify-tyre-shape.ts",
  "verify-wheel-hub-seating.ts",
]);
// Subset of hosted-only suites satisfied by `npm run fetch-dev-content` with `LIBRECORSA_CONTENT_KEY`
const HOSTED_DEV_CONTENT_SUITES = new Set(["verify-rwanda-official.ts"]);
// Suites whose checks have tight windows on real timers: gpu-health gives up on a fence at a 60 ms timeout and wants
// the wait under a second, input measures the WebHID kerb buzz's frequency from 16 ms timers, worker-pacer wants a
// woken worker to handle a message within a millisecond, sim-worker-thread a stalled page's wakes 4 ms apart and
// live-braking-guide a solve under 1.5 ms (0.4 ms idle; its first batch, warming up, took 1.9 ms under a full run). A
// busy machine can fail any of them (worker-pacer's wake took 2.9 ms with other suites running on a 4-core Linux
// runner), so they run one at a time after the rest. The other timed checks keep a wide margin under load and stay in
// the pool: f12026-car's query cost (1.2 µs against 5 µs) and tv-occlusion's index against the Raycaster (about 390×
// faster against the 20× it needs), both measured with the machine fully loaded.
const ALONE = new Set([
  "verify-gpu-health.ts",
  "verify-input.ts",
  "verify-worker-pacer.ts",
  "verify-sim-worker-thread.ts",
  "verify-live-braking-guide.ts",
]);
const TIMINGS = join(scriptsDir, "verify-timings.json");

const rawArgs = process.argv.slice(2);
let record = false;
let strict = process.env.VERIFY_STRICT === "1" || process.env.VERIFY_STRICT === "true";
let hostedOnly = false;
let noAllowlist = false;
const extraAllowSkip = new Set(
  (process.env.VERIFY_ALLOW_SKIP ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith("verify-") ? (s.endsWith(".ts") ? s : `${s}.ts`) : `verify-${s}.ts`))
);
const positional = [];
for (let i = 0; i < rawArgs.length; i++) {
  const a = rawArgs[i];
  if (a === "--record") record = true;
  else if (a === "--strict") strict = true;
  else if (a === "--hosted-only") hostedOnly = true;
  else if (a === "--no-allowlist") noAllowlist = true;
  else if (a.startsWith("--allow-skip=")) {
    for (const s of a.slice("--allow-skip=".length).split(",")) {
      const trimmed = s.trim();
      if (!trimmed) continue;
      extraAllowSkip.add(trimmed.startsWith("verify-") ? (trimmed.endsWith(".ts") ? trimmed : `${trimmed}.ts`) : `verify-${trimmed}.ts`);
    }
  } else {
    positional.push(a);
  }
}
const [only, ...passArgs] = positional;
const allowSkip = noAllowlist ? new Set() : new Set([...HOSTED_ONLY_ALLOWLIST, ...extraAllowSkip]);

// tsx runs these as CommonJS, so three.js prints its require("three") deprecation notice
// on every run; it says nothing about the sim, so hide just that warning.
const nodeOptions = [process.env.NODE_OPTIONS, "--disable-warning=THREE_CJS_DEPRECATED"]
  .filter(Boolean)
  .join(" ");
// The suites check the whole car and circuit registry; ones that load a hosted-only file skip it when a clone
// doesn't have it (scripts/lib/hosted-files.ts, src/lib/hosted-content.ts)
const env = { NEXT_PUBLIC_HOSTED_CONTENT: "1", ...process.env, NODE_OPTIONS: nodeOptions };
const inActions = process.env.GITHUB_ACTIONS === "true";
const suiteArgs = (suite) => ["--import", "tsx", join(scriptsDir, suite)];
const secondsSince = (started) => ((Date.now() - started) / 1000).toFixed(1);
const shortName = (suite) => suite.replace(/^verify-|\.ts$/g, "");

function classify(code, signal, text) {
  if (code === SKIP_EXIT_CODE) return { status: "skipped", why: null };
  if (code !== 0) return { status: "failed", why: `exit ${code ?? signal}` };
  if (text.includes(PARTIAL_SKIP_MARKER)) return { status: "partially_skipped", why: null };
  return { status: "passed", why: null };
}

if (only) {
  const suite = only.startsWith("verify-") ? (only.endsWith(".ts") ? only : `${only}.ts`) : `verify-${only}.ts`;
  console.log(`\n=== ${suite} ===`);
  const started = Date.now();
  const result = spawnSync(process.execPath, [...suiteArgs(suite), ...passArgs], { encoding: "utf8", env });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  const seconds = secondsSince(started);
  const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const { status, why } = classify(result.status, result.signal, combined);
  if (status === "failed") {
    console.error(`\n${suite} failed (${why}) after ${seconds}s`);
    process.exit(result.status || 1);
  }
  if (status === "skipped") {
    console.log(`--- ${suite} SKIPPED (exit ${SKIP_EXIT_CODE}) in ${seconds}s`);
    if (strict && !allowSkip.has(suite)) {
      console.error(`\n${suite} skipped unexpectedly under --strict.`);
      process.exit(1);
    }
    console.log(`\nVerify summary: 0 passed, 0 partially skipped, 1 skipped, 0 failed.`);
  } else if (status === "partially_skipped") {
    console.log(`--- ${suite} passed with partial skips in ${seconds}s`);
    console.log(`\nVerify summary: 0 passed, 1 partially skipped, 0 skipped, 0 failed.`);
  } else {
    console.log(`--- ${suite} passed in ${seconds}s`);
    console.log(`\nAll 1 verify suite(s) passed.`);
  }
} else {
  await runAll();
}

async function runAll() {
  let timings = {};
  try {
    timings = JSON.parse(readFileSync(TIMINGS, "utf8"));
  } catch {
    // No times recorded: the suites start in name order
  }
  const recorded = (suite) => (typeof timings[suite] === "number" ? timings[suite] : Infinity);
  let suites = readdirSync(scriptsDir)
    .filter((f) => /^verify-.*\.ts$/.test(f) && !SLOW.has(f) && !NEEDS_ARGS.has(f))
    .sort((a, b) => recorded(b) - recorded(a) || a.localeCompare(b));
  if (hostedOnly) {
    suites = suites.filter((s) => HOSTED_DEV_CONTENT_SUITES.has(s));
  }
  const together = suites.filter((s) => !ALONE.has(s));
  const alone = suites.filter((s) => ALONE.has(s));

  // Once the longest suite is what sets the run's length, more at once only slows every suite down (on a 14-core
  // Mac, 14 at once took 411 s and 4 at once 323 s), so by default stop at the first count where that happens
  const known = together.map(recorded).filter(Number.isFinite);
  const runLength = (count) => {
    const lanes = new Array(count).fill(0);
    for (const t of known) lanes[lanes.indexOf(Math.min(...lanes))] += t;
    return Math.max(...lanes);
  };
  const cores = availableParallelism();
  let enough = known.length ? 1 : cores;
  while (enough < cores && runLength(enough) > Math.max(...known)) enough++;
  const wanted = Number.parseInt(process.env.VERIFY_JOBS ?? "", 10);
  const jobs = Math.max(1, Math.min(Math.max(1, together.length), wanted > 0 ? wanted : enough));
  const then = alone.length ? `, then ${alone.map(shortName).join(" and ")} on their own` : "";
  const modeNote = [hostedOnly ? "hosted-only" : null, strict ? "strict" : null].filter(Boolean).join(", ");
  console.log(`Running ${suites.length} verify suites${modeNote ? ` (${modeNote})` : ""}, ${jobs} at a time, longest first${then}.`);

  const startedAll = Date.now();
  let started = 0;
  let finished = false;
  // A run that ends before every suite has reported back (a child that never closed) is a failure
  process.on("exit", () => {
    if (!finished) {
      console.error(`\nThe verify run stopped with ${started} of ${suites.length} suites started.`);
      process.exitCode = 1;
    }
  });

  /** Runs one suite with its output held back, prints that output in one block when it ends */
  const runSuite = (suite) =>
    new Promise((resolve) => {
      started++;
      const startedAt = Date.now();
      const output = [];
      // A suite's output only shows when it ends, so this line is what shows one that never does
      console.log(`started ${suite}`);
      const child = spawn(process.execPath, suiteArgs(suite), { stdio: ["ignore", "pipe", "pipe"], env });
      child.stdout.on("data", (chunk) => output.push(chunk));
      child.stderr.on("data", (chunk) => output.push(chunk));
      child.on("error", (error) => output.push(Buffer.from(`${error.stack ?? error}\n`)));
      child.on("close", (code, signal) => {
        const seconds = secondsSince(startedAt);
        let text = Buffer.concat(output).toString();
        if (text && !text.endsWith("\n")) text += "\n";
        const { status, why } = classify(code, signal, text);
        if (status !== "failed" && inActions) {
          const label =
            status === "skipped"
              ? `SKIPPED in ${seconds}s`
              : status === "partially_skipped"
                ? `passed (partial skips) in ${seconds}s`
                : `passed in ${seconds}s`;
          console.log(`::group::${suite} ${label}`);
          process.stdout.write(text);
          console.log("::endgroup::");
        } else {
          process.stdout.write(`\n=== ${suite} ===\n${text}`);
          if (status === "passed") console.log(`--- ${suite} passed in ${seconds}s`);
          else if (status === "partially_skipped") console.log(`--- ${suite} passed (partially skipped) in ${seconds}s`);
          else if (status === "skipped") console.log(`--- ${suite} SKIPPED (exit ${SKIP_EXIT_CODE}) in ${seconds}s`);
          else {
            if (inActions) console.log(`::error title=${suite} failed::${why} after ${seconds}s`);
            console.error(`--- ${suite} FAILED (${why}) after ${seconds}s`);
          }
        }
        resolve({ suite, status, why, seconds: Number(seconds) });
      });
    });

  /** Runs the suites at most `limit` at a time, in the order given */
  const runPool = async (list, limit) => {
    const results = [];
    let next = 0;
    const lane = async () => {
      while (next < list.length) results.push(await runSuite(list[next++]));
    };
    await Promise.all(Array.from({ length: Math.min(limit, list.length) }, lane));
    return results;
  };

  const results = [...(await runPool(together, jobs)), ...(await runPool(alone, 1))];
  finished = true;

  const passed = results.filter((r) => r.status === "passed");
  const partiallySkipped = results.filter((r) => r.status === "partially_skipped");
  const skipped = results.filter((r) => r.status === "skipped");
  const failed = results.filter((r) => r.status === "failed");
  const unexpectedSkips = strict ? skipped.filter((r) => !allowSkip.has(r.suite)) : [];
  const totalSec = secondsSince(startedAll);

  console.log("\n=== Verify Summary ===");
  console.log(`  Passed:            ${passed.length}`);
  console.log(`  Partially skipped: ${partiallySkipped.length}`);
  console.log(`  Skipped:           ${skipped.length}${strict ? ` (${unexpectedSkips.length} unexpected)` : ""}`);
  console.log(`  Failed:            ${failed.length}`);
  console.log(`  Total:             ${results.length} in ${totalSec}s (${jobs} at a time)`);

  if (skipped.length) {
    console.log("\nSkipped suites:");
    for (const r of skipped) {
      const tag = strict ? (allowSkip.has(r.suite) ? "allowlisted" : "UNEXPECTED") : "skipped";
      console.log(`  [${tag}] ${r.suite}`);
    }
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [
      `### Verify Summary (${hostedOnly ? "hosted-only" : "core"}${strict ? ", strict" : ""})`,
      "",
      "| Status | Count |",
      "| :-- | --: |",
      `| Passed | ${passed.length} |`,
      `| Partially skipped | ${partiallySkipped.length} |`,
      `| Skipped | ${skipped.length} |`,
      `| Failed | ${failed.length} |`,
      `| **Total** | **${results.length}** |`,
      "",
    ];
    if (skipped.length) {
      lines.push("Skipped suites: " + skipped.map((r) => `\`${r.suite}\``).join(", "), "");
    }
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n"));
    } catch {
      // Ignore summary write errors outside Actions
    }
  }

  if (failed.length || unexpectedSkips.length) {
    if (failed.length) {
      console.error(`\n${failed.length} of ${results.length} verify suite(s) failed after ${totalSec}s:`);
      for (const r of failed) console.error(`  ${r.suite} (${r.why}): node scripts/verify/run-verify.mjs ${shortName(r.suite)}`);
    }
    if (unexpectedSkips.length) {
      console.error(`\n${unexpectedSkips.length} verify suite(s) skipped unexpectedly under --strict:`);
      for (const r of unexpectedSkips) console.error(`  ${r.suite}: node scripts/verify/run-verify.mjs ${shortName(r.suite)}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`\nVerify succeeded: ${passed.length} passed, ${partiallySkipped.length} partially skipped, ${skipped.length} skipped in ${totalSec}s.`);
  if (record) {
    const times = Object.fromEntries(results.map((r) => [r.suite, r.seconds]));
    const sorted = Object.fromEntries(Object.entries(times).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)));
    writeFileSync(TIMINGS, `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`Wrote the times to ${TIMINGS}`);
  }
}
