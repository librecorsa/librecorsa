// `npm run setup-worktree` in a new git worktree: fills in what git doesn't check out, from the checkout the worktree
// belongs to. Usage: npm run setup-worktree [-- --all-hosted]
//
//   node_modules          a link to the main checkout's, when it has every package this package-lock.json names. Delete
//                         the link before `npm ci` or `npm install` here: npm follows it, and `npm ci` empties the
//                         main checkout's folder
//   public/               the hosted dev files of dev-content.json (RISE Motordrome, the LC26 and the LC25), for the
//                         verify suites; with --all-hosted every hosted car and circuit the main checkout has
//   public/wasm           the sim's WASM bundles, when built
//   .env.local            local settings
//   tsconfig.tsbuildinfo  from another worktree, so the first typecheck only checks what differs
//
// Files are copied as copy-on-write clones where the disk can (they take no room, and writing one leaves the original
// alone). Nothing already in the worktree is touched, so it is safe to run again.
// Plain Node, no packages: it runs before node_modules is there.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync } from "node:fs";
import path from "node:path";

const git = (...args) => execFileSync("git", ["rev-parse", "--path-format=absolute", ...args], { encoding: "utf8" }).trim();
const here = git("--show-toplevel");
const main = path.dirname(git("--git-common-dir"));
if (path.relative(here, main) === "") {
  console.log("This is the main checkout: run `npm install`, and `npm run fetch-dev-content` for the verify suites.");
  process.exit(0);
}
const allHosted = process.argv.includes("--all-hosted");

const taken = (file) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;

/** Copies a file or folder that `from` has and this worktree lacks; true when it did */
function bring(rel, from = main) {
  const source = path.join(from, rel);
  const target = path.join(here, rel);
  if (taken(target) || !existsSync(source)) return false;
  mkdirSync(path.dirname(target), { recursive: true });
  try {
    if (process.platform === "darwin") execFileSync("cp", ["-Rc", source, target], { stdio: "ignore" });
    else if (process.platform === "linux") execFileSync("cp", ["-R", "--reflink=auto", source, target], { stdio: "ignore" });
    else cpSync(source, target, { recursive: true });
  } catch {
    // Another disk, or one that can't clone: an ordinary copy
    cpSync(source, target, { recursive: true, force: true });
  }
  return true;
}

// node_modules
const modules = path.join(here, "node_modules");
const packagesIn = (dir) => JSON.parse(readFileSync(path.join(dir, "package-lock.json"), "utf8")).packages;
/** Whether everything this worktree's package-lock.json names is in the main checkout's at the same version */
const covered = () => {
  const theirs = packagesIn(main);
  return Object.entries(packagesIn(here)).every(([name, p]) => name === "" || theirs[name]?.version === p.version);
};
if (taken(modules)) console.log("node_modules: already there");
else if (!existsSync(path.join(main, "node_modules"))) console.log("node_modules: the main checkout has none, run `npm ci`");
else if (!covered()) console.log("node_modules: the main checkout lacks packages or versions this package-lock.json names, run `npm ci`");
else {
  symlinkSync(path.join(main, "node_modules"), modules, "junction");
  console.log("node_modules: linked to the main checkout's (for `next dev` or `next build` add --webpack)");
  console.log("node_modules: delete the link before `npm ci` or `npm install` here, or npm changes the main checkout's packages");
}

// Hosted files, kept out of git
const folders = JSON.parse(readFileSync(path.join(here, "scripts/site/dev-content.json"), "utf8")).folders;
if (allHosted) {
  for (const kind of ["tracks", "cars"]) {
    const dir = path.join(main, "public", kind);
    if (existsSync(dir)) {
      for (const e of readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) folders.push(`${kind}/${e.name}`);
    }
  }
}
const hosted = [...new Set(folders)];
const brought = hosted.filter((folder) => bring(`public/${folder}`)).length;
const lacking = hosted.filter((folder) => !existsSync(path.join(here, "public", folder)));
console.log(`public/: ${brought} hosted folder(s) copied from the main checkout`);
if (lacking.length) console.log(`public/: ${lacking.join(", ")} missing there too, run \`npm run fetch-dev-content\``);

if (bring("public/wasm")) console.log("public/wasm: copied as the main checkout built it (rebuild if you change crates/)");
if (bring(".env.local")) console.log(".env.local: copied");

// The typecheck's cache names installed packages relative to the worktree, so it only carries over from a worktree
// that reaches its node_modules by the same relative path
const CACHE = "tsconfig.tsbuildinfo";
const reach = (dir) => {
  try {
    return path.relative(dir, realpathSync(path.join(dir, "node_modules")));
  } catch {
    return null;
  }
};
if (!taken(path.join(here, CACHE))) {
  const newest = execFileSync("git", ["worktree", "list", "--porcelain"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((dir) => existsSync(path.join(dir, CACHE)) && reach(dir) !== null && reach(dir) === reach(here))
    .sort((a, b) => statSync(path.join(b, CACHE)).mtimeMs - statSync(path.join(a, CACHE)).mtimeMs)[0];
  if (newest && bring(CACHE, newest)) console.log("tsconfig.tsbuildinfo: copied from another worktree");
}
