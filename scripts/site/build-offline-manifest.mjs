// Lists what the game needs to start without a network: its pages and Next's scripts, styles, fonts and wasm.
// public/sw.js downloads the list once per build into the shell cache (src/lib/service-worker.ts asks it to once the
// first circuit has loaded) and serves a page from there only when the server doesn't answer.
//
// Runs after `next build` (npm's postbuild) and writes out/offline-manifest.json. The build id is a hash of the files'
// names and the pages' contents, so a deploy that changes nothing keeps the shell the players have. A salt
// (SHELL_SALT) is mixed in when the shell's rules change: the next deploy then fills a new shell, and a player's shell
// kept before every page was cross-origin isolated goes once the new one is whole.
//
// Usage: node scripts/site/build-offline-manifest.mjs [outDir]
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const outDir = process.argv[2] ?? "out";
if (!existsSync(join(outDir, "index.html"))) {
  console.error(`${outDir}/index.html not found: run next build first`);
  process.exit(1);
}

/** Pages a player can open the game from; the others (press kit, admin) need the network anyway */
const PAGES = ["index.html", "play.html", "download.html", "privacy.html"];
/**
 * Build output no page loads to run: source maps, the TypeScript of a worker Turbopack emits beside its script, the
 * images crawlers fetch for a link preview, and dotfiles a file manager leaves (.DS_Store)
 */
const NOT_SHELL = /\.map$|\.ts$|\/(opengraph|twitter)-image[^/]*$|\/\.[^/]*$/;

/**
 * Discord's Embedded App SDK and the Activity's test panel (src/lib/discord/activity-runtime.ts), which only the game
 * inside a Discord Activity loads: no use offline, where there is no Discord, so the shell leaves their chunk out. Found
 * by a line of the SDK's own
 */
const ACTIVITY_ONLY = "frame_id query param is not defined";
const activityOnly = (file) => file.endsWith(".js") && readFileSync(file, "utf8").includes(ACTIVITY_ONLY);

/** Bumped when the shell must be refilled whatever the files: `coi-v4`, every page cross-origin isolated */
const SHELL_SALT = "coi-v4";

const walk = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));

const toUrl = (file) => `/${relative(outDir, file).split(sep).join("/")}`;
/** `index.html` is `/`, `play.html` is `/play`: the URLs the server answers and a player's browser asks for */
const pageUrl = (name) => (name === "index.html" ? "/" : `/${name.replace(/\.html$/, "")}`);

// In name order, so the build id is the same whatever order the file system lists them in
const staticFiles = walk(join(outDir, "_next", "static"))
  .filter((f) => !NOT_SHELL.test(toUrl(f)) && !activityOnly(f))
  .sort((a, b) => (toUrl(a) < toUrl(b) ? -1 : toUrl(a) > toUrl(b) ? 1 : 0));
// The sim's WASM builds and their glue (public/wasm/, src/lib/sim/transport/wasm-loader.ts), when the build has them
const wasmFiles = existsSync(join(outDir, "wasm"))
  ? walk(join(outDir, "wasm"))
      .filter((f) => !NOT_SHELL.test(toUrl(f)))
      .sort((a, b) => (toUrl(a) < toUrl(b) ? -1 : toUrl(a) > toUrl(b) ? 1 : 0))
  : [];
const pages = PAGES.filter((p) => existsSync(join(outDir, p)));

const hash = createHash("sha256");
hash.update(`${SHELL_SALT}\n`);
for (const f of staticFiles) hash.update(`${toUrl(f)}\n`);
// Unhashed names: their contents go into the build id, so a rebuilt WASM refills the shell
for (const f of wasmFiles) hash.update(`${toUrl(f)}\n`).update(readFileSync(f));
for (const p of pages) hash.update(readFileSync(join(outDir, p)));

const code = [...staticFiles, ...wasmFiles];
const files = [...pages.map(pageUrl), ...code.map(toUrl)];
const bytes = pages.reduce((n, p) => n + statSync(join(outDir, p)).size, 0) + code.reduce((n, f) => n + statSync(f).size, 0);
const manifest = { build: hash.digest("hex").slice(0, 12), bytes, files };
writeFileSync(join(outDir, "offline-manifest.json"), `${JSON.stringify(manifest, null, 1)}\n`);
console.log(`offline-manifest.json: ${files.length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB, build ${manifest.build}`);
