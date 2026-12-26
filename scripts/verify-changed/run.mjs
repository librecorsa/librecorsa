// `npm run verify` for local use: runs only the suites whose inputs changed since they last passed.
// Usage: npm run verify:changed              runs them
//        npm run verify:changed -- --list    says which would run and why, runs nothing
//        npm run verify:changed -- --all     runs every suite again and records it
//
// A pass is kept with everything the suite depended on: the files in its import graph, every file, folder and missing
// path it asked about while running (trace.cjs), the environment variables those sources name, package-lock.json and
// Node's version. While all of those are the same, the suite would pass again, so it is skipped. A suite that starts a
// process or a worker, loads a native addon or uses the network is run every time. Passes are kept in the repository's
// shared git folder, so every worktree reuses them, and for a day, for suites that look at the date.
// CI still runs every suite (`npm run verify`).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
process.chdir(root);
const SUITES = "scripts/verify";
const RUNNER = `${SUITES}/run-verify.mjs`;
const KEPT = 12;
const DAY_MS = 24 * 3600 * 1000;

const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (flag !== "--list" && flag !== "--all") {
    console.error(`Unknown option ${flag}: use --list or --all (one suite alone: node ${RUNNER} <name>)`);
    process.exit(2);
  }
}

// Which suites are left out of a full run, and which must run alone, stays run-verify's decision
const runner = readFileSync(RUNNER, "utf8");
const setIn = (name) => {
  const list = runner.match(new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`));
  if (!list) throw new Error(`${RUNNER} no longer declares ${name}: update ${path.relative(root, here)}/run.mjs`);
  return new Set([...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
};
const [SLOW, NEEDS_ARGS, ALONE] = ["SLOW", "NEEDS_ARGS", "ALONE"].map(setIn);
const suites = readdirSync(SUITES).filter((f) => /^verify-.*\.ts$/.test(f) && !SLOW.has(f) && !NEEDS_ARGS.has(f));

const sha = (data) => createHash("sha1").update(data).digest("hex");
const relative = (file) => {
  const rel = path.relative(root, file);
  return rel.startsWith("..") ? file : rel.split(path.sep).join("/") || ".";
};
const temporary = [tmpdir(), "/tmp", "/private/tmp", "/var/folders", "/private/var/folders", "/dev", "/proc"];
/** Files that are no input: installed packages (package-lock.json stands for them), git's own and temporary ones */
const ignored = (file) => {
  if (/(^|\/)(node_modules|\.git)(\/|$)/.test(file)) return true;
  if (!path.isAbsolute(file)) return false;
  if (temporary.some((dir) => file === dir || file.startsWith(`${dir}/`))) return true;
  // The folders above this checkout, and its own path spelled in another case (tsx looks whether the disk minds):
  // another worktree has other ones
  const lower = `${file.toLowerCase()}/`;
  const home = `${root.toLowerCase()}/`;
  return home.startsWith(lower) || lower.startsWith(home);
};

const stat = (file) => statSync(file, { throwIfNoEntry: false });
const namesIn = (dir) => readdirSync(dir).filter((n) => n !== ".DS_Store").sort();
const treeOf = (dir, contents) =>
  namesIn(dir).flatMap((name) => {
    const file = `${dir}/${name}`;
    if (name === "node_modules" || name === ".git") return [];
    if (stat(file)?.isDirectory()) return [`${name}/`, ...treeOf(file, contents).map((n) => `${name}/${n}`)];
    return [contents ? `${name}:${sha(readFileSync(file))}` : name];
  });
const memo = new Map();
/** What a suite saw when it asked about `what` in this way */
function stateOf(kind, what) {
  const key = `${kind} ${what}`;
  if (memo.has(key)) return memo.get(key);
  let state = "-";
  // The value's hash, so that a key in the environment is never written down
  if (kind === "env") state = process.env[what] === undefined ? "-" : sha(process.env[what]);
  else {
    try {
      const info = stat(what);
      if (!info) state = "-";
      else if (kind === "exists") state = info.isDirectory() ? "dir" : `file ${info.size}`;
      else if (!info.isDirectory()) state = sha(readFileSync(what));
      else if (kind === "read") state = "dir";
      else if (kind === "list") state = sha(namesIn(what).join("\n"));
      else state = sha(treeOf(what, kind === "tree-contents").join("\n"));
    } catch (error) {
      state = `unreadable ${error.code}`;
    }
  }
  memo.set(key, state);
  return state;
}

/** The files each suite imports, however deep, and the suites that import a package this can't follow */
async function importGraph() {
  const { build } = await import("esbuild");
  const { metafile } = await build({
    entryPoints: suites.map((s) => `${SUITES}/${s}`),
    bundle: true,
    splitting: true,
    metafile: true,
    write: false,
    outdir: path.join(tmpdir(), "verify-changed-unused"),
    platform: "node",
    format: "esm",
    packages: "external",
    logLevel: "silent",
    loader: Object.fromEntries([".glb", ".wasm", ".png", ".jpg", ".webp", ".css"].map((ext) => [ext, "empty"])),
  });
  return (suite) => {
    const files = new Set([`${SUITES}/${suite}`]);
    let native = false;
    for (const file of files) {
      for (const dep of metafile.inputs[file]?.imports ?? []) {
        if (!dep.external) files.add(dep.path);
        else if (dep.path === "esbuild" || dep.path === "sharp") native = true;
      }
    }
    return { files: [...files].filter((f) => !ignored(f)), native };
  };
}

function cacheDir() {
  try {
    const common = execFileSync("git", ["rev-parse", "--git-common-dir"], { encoding: "utf8" }).trim();
    return path.resolve(common, "verify-cache");
  } catch {
    return path.resolve("artifacts/verify-cache");
  }
}
const CACHE = cacheDir();
const passesOf = (suite) => {
  try {
    return JSON.parse(readFileSync(`${CACHE}/${suite}.json`, "utf8"));
  } catch {
    return [];
  }
};

// Everything that changes how every suite runs
const everywhere = sha(
  [process.version, process.platform, process.arch]
    .concat([RUNNER, "package-lock.json", relative(`${here}/run.mjs`), relative(`${here}/trace.cjs`)].map((f) => stateOf("read", f)))
    .join("\n")
);

/** Null when a recorded pass still holds, else the input that differs from the latest one */
function whyRun(suite) {
  if (flags.has("--all")) return "--all";
  const passes = passesOf(suite).filter((p) => Date.now() - p.at < DAY_MS && p.everywhere === everywhere);
  if (!passes.length) return "no pass recorded in the last day with this Node and these packages";
  let first = null;
  for (const pass of passes) {
    const differs = pass.inputs.find(([kind, what, state]) => stateOf(kind, what) !== state);
    if (!differs) return null;
    first ??= `${differs[0] === "env" ? "$" : ""}${differs[1]} changed`;
  }
  return first;
}

const due = suites.map((suite) => ({ suite, why: whyRun(suite) })).filter((s) => s.why !== null);
const unchanged = suites.length - due.length;

if (flags.has("--list")) {
  for (const { suite, why } of due) console.log(`${suite}  (${why})`);
  console.log(`\n${due.length} of ${suites.length} suites would run; ${unchanged} are unchanged since they last passed.`);
  process.exit(0);
}
console.log(`${due.length} of ${suites.length} suites to run; ${unchanged} are unchanged since they last passed.`);
// A broken import anywhere: the suites still run, and the one that has it says so
const graph =
  due.length &&
  (await importGraph().catch((error) => {
    console.log(`The import graph can't be built, so no pass is kept this time:\n${error.message}`);
    return null;
  }));

let timings = {};
try {
  timings = JSON.parse(readFileSync(`${SUITES}/verify-timings.json`, "utf8"));
} catch {
  // No times recorded: the suites start in name order
}
const recorded = (suite) => (typeof timings[suite] === "number" ? timings[suite] : Infinity);
due.sort((a, b) => recorded(b.suite) - recorded(a.suite) || a.suite.localeCompare(b.suite));

const traces = mkdtempSync(path.join(tmpdir(), "verify-trace-"));
const tracer = path.join(here, "trace.cjs");
const env = {
  NEXT_PUBLIC_HOSTED_CONTENT: "1",
  ...process.env,
  NODE_OPTIONS: [process.env.NODE_OPTIONS, "--disable-warning=THREE_CJS_DEPRECATED"].filter(Boolean).join(" "),
};
mkdirSync(CACHE, { recursive: true });

/** Keeps a pass, unless the suite did something that can't be followed or an input changed while it ran */
function keep(suite, trace, started) {
  if (!graph) return "there is no import graph";
  const { files, native } = graph(suite);
  if (native) return "it imports esbuild or sharp";
  const asked = new Map(files.map((f) => [`read ${f}`, ["read", f]]));
  const written = new Set();
  const readFirst = new Set(files);
  for (const line of readFileSync(trace, "utf8").split("\n").filter(Boolean)) {
    const [kind, what] = JSON.parse(line);
    if (kind === "opaque") return `it uses ${what}`;
    const file = relative(what);
    if (ignored(file)) continue;
    // What a suite writes before it reads it is its output, not its input
    if (kind === "write") {
      if (!readFirst.has(file)) written.add(file);
    } else if (!written.has(file)) {
      readFirst.add(file);
      asked.set(`${kind} ${file}`, [kind, file]);
    }
  }
  const variables = new Set();
  for (const [kind, file] of asked.values()) {
    if (kind !== "read" || !/\.(m?[jt]sx?|cjs)$/.test(file)) continue;
    let source = "";
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const m of source.matchAll(/process\.env(?:\.(\w+)|\[\s*["'`](\w+)["'`]\s*\])/g)) variables.add(m[1] ?? m[2]);
  }
  variables.delete("NODE_OPTIONS");
  const inputs = [];
  for (const [kind, file] of asked.values()) {
    memo.delete(`${kind} ${file}`);
    const info = stat(file);
    const state = stateOf(kind, file);
    // Another session's edit during the run: the suite may have seen the old file
    if (info && (info.isDirectory() ? info.mtimeMs : info.ctimeMs) > started && !written.has(file)) return `${file} changed while it ran`;
    inputs.push([kind, file, state]);
  }
  for (const name of variables) inputs.push(["env", name, stateOf("env", name)]);
  const passes = [{ at: Date.now(), everywhere, inputs }, ...passesOf(suite)].slice(0, KEPT);
  const part = `${CACHE}/${suite}.${process.pid}.part`;
  writeFileSync(part, JSON.stringify(passes));
  renameSync(part, `${CACHE}/${suite}.json`);
  return null;
}

const failed = [];
let everyTime = 0;
const run = (suite) =>
  new Promise((resolve) => {
    const trace = `${traces}/${suite}.jsonl`;
    const started = Date.now();
    const output = [];
    console.log(`started ${suite}`);
    const child = spawn(process.execPath, ["--require", tracer, "--import", "tsx", `${SUITES}/${suite}`], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...env, VERIFY_TRACE: trace },
    });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => output.push(Buffer.from(`${error.stack ?? error}\n`)));
    child.on("close", (code, signal) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      // Only a failure prints what the suite said
      if (code === 0) {
        const why = keep(suite, trace, started);
        if (why) everyTime++;
        console.log(`passed ${suite} in ${seconds}s${why ? ` (run again next time: ${why})` : ""}`);
      } else {
        failed.push({ suite, why: `exit ${code ?? signal}` });
        // An earlier pass with the same inputs must not hide this failure next time
        rmSync(`${CACHE}/${suite}.json`, { force: true });
        process.stdout.write(`\n=== ${suite} ===\n${Buffer.concat(output)}\n--- ${suite} FAILED (exit ${code ?? signal}) after ${seconds}s\n`);
      }
      resolve();
    });
  });
const pool = async (list, limit) => {
  let next = 0;
  const lane = async () => {
    while (next < list.length) await run(list[next++].suite);
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, lane));
};

// As many at once as run-verify runs: by the recorded times of all the suites, since only a few have one and the ones
// due here may have none
const together = due.filter((s) => !ALONE.has(s.suite));
const known = suites.filter((s) => !ALONE.has(s)).map(recorded).filter(Number.isFinite);
const runLength = (count) => {
  const lanes = new Array(count).fill(0);
  for (const t of known) lanes[lanes.indexOf(Math.min(...lanes))] += t;
  return Math.max(...lanes);
};
let jobs = known.length ? 1 : availableParallelism();
while (jobs < availableParallelism() && runLength(jobs) > Math.max(...known)) jobs++;
const wanted = Number.parseInt(process.env.VERIFY_JOBS ?? "", 10);

const begun = Date.now();
try {
  await pool(together, wanted > 0 ? wanted : jobs);
  await pool(due.filter((s) => ALONE.has(s.suite)), 1);
} finally {
  rmSync(traces, { recursive: true, force: true });
}
const seconds = ((Date.now() - begun) / 1000).toFixed(1);
if (failed.length) {
  console.error(`\n${failed.length} of ${due.length} suite(s) run failed after ${seconds}s:`);
  for (const f of failed) console.error(`  ${f.suite} (${f.why}): node ${RUNNER} ${f.suite.replace(/^verify-|\.ts$/g, "")}`);
  process.exitCode = 1;
} else {
  const note = everyTime ? ` ${everyTime} of those can't be reused and will run again.` : "";
  console.log(`\nAll ${due.length} suite(s) run passed in ${seconds}s; ${unchanged} more are unchanged since they last passed.${note}`);
}
