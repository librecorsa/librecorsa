#!/usr/bin/env node
// The App Store build of the game, for the iPhone, iPad and Mac app (apple/): the static export built with
// NEXT_PUBLIC_STORE_BUILD=apple (src/lib/store-mode.ts), copied to apple/build/web with what the app must not carry
// left out, and web/app-store.json written beside it for the app (apple/LibreCorsa/GameServer.swift).
//
// What it lists is the repository's own cars and circuits, plus the hosted ones named in apple/store-content.json
// ("hosted"), which the app fetches from the site and keeps. Nothing hosted is bundled: a hosted file in this clone's
// public/ (they are gitignored) stays out, so a local build carries what CI's does.
//
// Usage: npm run apple:web                 build the export, then lay out apple/build/web
//        npm run apple:web -- --no-build   lay out apple/build/web from the out/ already built (with this script)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { requireSimWasm } from "../scripts/site/require-sim-wasm.mjs";

const appleDir = dirname(fileURLToPath(import.meta.url));
const root = dirname(appleDir);
const outDir = join(root, "out");
const webDir = join(appleDir, "build", "web");
const args = new Set(process.argv.slice(2));

const content = JSON.parse(readFileSync(join(appleDir, "store-content.json"), "utf8"));
const site = String(content.site).replace(/\/+$/, "");
const hosted = (content.hosted ?? []).map(String);
const deny = (content.deny ?? []).map(String);

/** The ids in a `new Set([...])` of src/lib/hosted-content.ts: the repository's cars or circuits */
function repoIds(name) {
  const source = readFileSync(join(root, "src", "lib", "hosted-content.ts"), "utf8");
  const match = new RegExp(`${name}[^=]*=\\s*new Set\\(\\[([^\\]]*)\\]`).exec(source);
  if (!match) throw new Error(`no ${name} in src/lib/hosted-content.ts`);
  return [...match[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

/** The hosted ids that are circuits (public/tracks/index.json), the rest being cars */
function trackIds() {
  const index = JSON.parse(readFileSync(join(root, "public", "tracks", "index.json"), "utf8"));
  const list = Array.isArray(index) ? index : (index.tracks ?? []);
  return new Set(list.map((t) => t.id));
}

function git(...gitArgs) {
  const run = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (run.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${run.stderr}`);
  return run.stdout;
}

const circuits = trackIds();
const hostedTracks = hosted.filter((id) => circuits.has(id));
const hostedCars = hosted.filter((id) => !circuits.has(id));

// The app's mirror lets through cars/<folder>/ for each car listed (GameServer.swift `mirrorAllows`): a car whose
// files sit in a folder of another name brings that folder too
const CAR_FOLDERS = { lc26: ["f12026"] };
const withFolders = (ids) => [...new Set(ids.flatMap((id) => [id, ...(CAR_FOLDERS[id] ?? [])]))];

if (!args.has("--no-build")) {
  const env = {
    ...process.env,
    NEXT_PUBLIC_STORE_BUILD: "apple",
    NEXT_PUBLIC_BASE_PATH: "",
    // The app passes /api on to the site (GameServer.swift); sockets go to the site itself
    NEXT_PUBLIC_ONLINE_API: "/api",
    NEXT_PUBLIC_ONLINE_SOCKET_BASE: String(content.socketBase),
    NEXT_PUBLIC_HOSTED_CONTENT: hosted.length ? "1" : "",
    NEXT_PUBLIC_HOSTED_ALLOW: hosted.join(","),
    NEXT_PUBLIC_BUILD: process.env.NEXT_PUBLIC_BUILD || git("rev-parse", "HEAD").trim(),
  };
  console.log(`Building the App Store export (hosted: ${hosted.length ? hosted.join(", ") : "none"})`);
  const build = spawnSync("npm", ["run", "build"], { cwd: root, env, stdio: "inherit" });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

if (!existsSync(join(outDir, "index.html"))) {
  console.error("No export in out/: run npm run apple:web without --no-build");
  process.exit(1);
}

// public/ files the repository tracks; any other public/ file in out/ is hosted content this clone happens to have
const tracked = new Set(git("ls-files", "-z", "public").split("\0").filter(Boolean).map((p) => p.slice("public/".length)));
const publicDir = join(root, "public");

/** Whether out/<rel> goes into the app */
function bundled(rel) {
  const url = "/" + rel.split(sep).join("/");
  if (deny.some((prefix) => url.startsWith(prefix))) return false;
  // Source maps, Cloudflare's headers, the Android app's asset links, the service worker the app doesn't register
  if (url.endsWith(".map") || url === "/_headers" || url.startsWith("/.well-known/") || url === "/sw.js") return false;
  // A worker's TypeScript source Next copies beside its bundle (the offline manifest leaves it out too)
  if (url.startsWith("/_next/") && url.endsWith(".ts")) return false;
  // The sim's WASM builds (scripts/build-wasm.sh): in public/ and not tracked, yet the game's own and no hosted content
  if (url.startsWith("/wasm/")) return true;
  if (existsSync(join(publicDir, rel))) return tracked.has(rel.split(sep).join("/"));
  return true;
}

rmSync(webDir, { recursive: true, force: true });
mkdirSync(webDir, { recursive: true });
let files = 0;
let bytes = 0;
let left = 0;
function copyTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    const rel = relative(outDir, path);
    if (entry.isDirectory()) {
      copyTree(path);
    } else if (entry.isFile()) {
      if (!bundled(rel)) {
        left++;
        continue;
      }
      const dest = join(webDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(path, dest);
      files++;
      bytes += statSync(path).size;
    }
  }
}
copyTree(outDir);
// What the app carries, after everything left out above
requireSimWasm(webDir, "apple/build/web");

const manifest = {
  site,
  cars: withFolders([...repoIds("REPO_CAR_IDS"), ...hostedCars]),
  tracks: [...repoIds("REPO_TRACK_IDS"), ...hostedTracks],
  deny,
  build: git("rev-parse", "--short", "HEAD").trim(),
};
writeFileSync(join(webDir, "app-store.json"), JSON.stringify(manifest, null, 2) + "\n");
console.log(
  `apple/build/web: ${files} files, ${(bytes / 1e6).toFixed(1)} MB (${left} left out); cars ${manifest.cars.join(", ")}; ` +
    `circuits ${manifest.tracks.join(", ")}`,
);
