/**
 * Puts RISE Motordrome and the LC26 and LC25 Prototypes, as librecorsa.org serves them, into the export the desktop app
 * carries (release-launcher.yml, before the export is packed), so a fresh install drives offline on its first start.
 * The launcher serves that export when it has no copy of its own (launcher/mirror.go), byte for byte.
 *
 * The files are the ones scripts/site/dev-content.json lists (the hosted-only RISE, LC26 and LC25, which `npm run
 * fetch-dev-content` fetches for the scripts); each is fetched again into out/, over any copy the build put there. Every
 * GLB must arrive sealed (docs/HOSTED-CONTENT.md), or this fails: a plain model in the app would be as easy to copy as
 * one from the site. The exception is a model made from a Creative Commons model (the LC26's and LC25's bodies, RISE
 * Motordrome's trees), which must arrive plain: its licence doesn't allow sealing it (PLAIN_MODELS in
 * scripts/lib/content-seal.mjs).
 * With the content key at hand (LIBRECORSA_CONTENT_KEY, as the export's build has it) each sealed GLB must also open
 * with it, so the app never ships models its own build can't open.
 *
 * With no dev-content.json the repository still carries RISE and the LC26 itself, and the export already has them.
 *
 *   node scripts/site/fetch-launcher-seed.mjs [export folder, default out] [--list <file list, default dev-content.json>]
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isSealed, loadContentKeys, open, staysPlain } from "../lib/content-seal.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const argv = process.argv.slice(2);
const listAt = argv.indexOf("--list");
const LIST = listAt >= 0 ? path.resolve(argv[listAt + 1] ?? "") : path.join(ROOT, "scripts/site/dev-content.json");
const positional = argv.filter((_, i) => listAt < 0 || (i !== listAt && i !== listAt + 1));
const OUT = path.resolve(positional[0] ?? path.join(ROOT, "out"));
/**
 * The models a first offline start needs: without them the export is no use offline. RISE's has its build in its name
 * once it was rebuilt (src/lib/model-builds.ts): the list has the name the game asks for
 */
const essential = (listed) => [listed.find((f) => /^tracks\/rwanda_official\/rwanda_official(\.[0-9a-f]{8})?\.glb$/.test(f)) ?? "tracks/rwanda_official/rwanda_official.glb", "cars/f12026/model/f12026.glb"];
const PARALLEL = 6;
const TRIES = 3;

if (!existsSync(path.join(OUT, "index.html"))) {
  console.error(`${OUT} holds no export (no index.html): build it first`);
  process.exit(1);
}

if (!existsSync(LIST)) {
  const missing = essential([]).filter((rel) => !existsSync(path.join(OUT, rel)));
  if (missing.length) {
    console.error(`No ${path.relative(ROOT, LIST)}, and the export lacks ${missing.join(", ")}: nothing to drive offline`);
    process.exit(1);
  }
  console.log(`No ${path.relative(ROOT, LIST)}: the repository carries RISE Motordrome and the LC26, and the export has them`);
  process.exit(0);
}

const list = JSON.parse(readFileSync(LIST, "utf8"));
const origin = String(list.origin).replace(/\/+$/, "");
const files = list.files.map(String);
let keys = [];
try {
  keys = loadContentKeys().keys;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
console.log(`Fetching ${files.length} files of ${list.folders.join(", ")} from ${origin} into ${path.relative(ROOT, OUT) || OUT}` + (keys.length ? "" : " (no content key here: GLBs are checked for the seal only)"));

/** One file, checked, then written beside its place and moved into it */
async function fetchOne(rel) {
  const dest = path.join(OUT, rel);
  const part = `${dest}.part`;
  let body;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${origin}/${rel.split("/").map(encodeURIComponent).join("/")}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if ((res.headers.get("content-type") ?? "").startsWith("text/html")) throw new Error("got a page, not the file");
      body = Buffer.from(await res.arrayBuffer());
      break;
    } catch (err) {
      if (attempt >= TRIES) throw new Error(`${rel}: ${err instanceof Error ? err.message : err}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  if (rel.toLowerCase().endsWith(".glb") && staysPlain(rel)) {
    if (isSealed(body)) throw new Error(`${rel}: made from a Creative Commons model, so it must be plain, but ${origin} serves it sealed. Upload it again (npm run upload-hosted)`);
    if (body.subarray(0, 4).toString("latin1") !== "glTF") throw new Error(`${rel}: not a GLB`);
  } else if (rel.toLowerCase().endsWith(".glb")) {
    if (!isSealed(body)) throw new Error(`${rel}: not sealed on ${origin}. Upload it sealed first (npm run upload-hosted, docs/HOSTED-CONTENT.md)`);
    if (keys.length) {
      let opened;
      try {
        opened = open(body, keys);
      } catch (err) {
        throw new Error(`${rel}: sealed, but this build's content key doesn't open it (${err instanceof Error ? err.message : err})`);
      }
      if (opened.subarray(0, 4).toString("latin1") !== "glTF") throw new Error(`${rel}: opens to something that is not a GLB`);
    }
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(part, body);
  renameSync(part, dest);
  return body.length;
}

let next = 0;
let bytes = 0;
let models = 0;
const failed = [];
await Promise.all(
  Array.from({ length: Math.min(PARALLEL, files.length) }, async () => {
    while (next < files.length) {
      const rel = files[next++];
      try {
        // Awaited first: `bytes += await` would add to the total read before the wait, losing the other workers' bytes
        const n = await fetchOne(rel);
        bytes += n;
        if (rel.toLowerCase().endsWith(".glb") && !staysPlain(rel)) models++;
      } catch (err) {
        rmSync(path.join(OUT, `${rel}.part`), { force: true });
        failed.push(err instanceof Error ? err.message : String(err));
      }
    }
  })
);
const missing = essential(files).filter((rel) => !existsSync(path.join(OUT, rel)));
console.log(`${files.length - failed.length} file(s), ${(bytes / 1048576).toFixed(1)} MB, ${models} sealed model(s)${keys.length ? " that open with this build's key" : ""}`);
if (failed.length || missing.length) {
  if (failed.length) console.error(`${failed.length} file(s) failed:\n  ${failed.join("\n  ")}`);
  if (missing.length) console.error(`The export still lacks ${missing.join(", ")}`);
  process.exit(1);
}
