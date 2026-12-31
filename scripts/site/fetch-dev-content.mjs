/**
 * Fetches RISE Motordrome and the LC26 and LC25 Prototypes from librecorsa.org into public/ (gitignored there), for the
 * scripts that read them from disk: the verify suites and headless races start on RISE's short lap
 * (src/lib/track-data.ts), and some suites check the two cars' models and sounds. `npm run dev` doesn't need it: the dev
 * server fetches the files it is missing itself (next.config.ts). Only these, the ones `npm run dev` lists: the other
 * hosted cars and circuits stay on librecorsa.org.
 *
 *   npm run fetch-dev-content                fetches the files public/ doesn't have yet
 *   npm run fetch-dev-content -- --force     fetches them all again (after they changed on the site)
 *   npm run fetch-dev-content -- --write-list   rewrites dev-content.json from the folders in public/ (after a file
 *                                               was added to or removed from them on R2)
 *
 * The files are the ones in dev-content.json, beside this script, from the site named there. A rebuilt circuit's files
 * are hosted under a new name (`<name>.<build>.glb`, src/lib/model-builds.ts), which is the one the list has; the
 * scripts read the plain name, so the model and the track data are written under that, and its scenery, which the track
 * data names, under both.
 *
 * The site's models are sealed (docs/HOSTED-CONTENT.md): each is opened with the content key on the way in, so the
 * scripts read plain GLBs. Without the key a sealed model is left out, and the suites that need it skip.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isSealed, loadContentKeys, open } from "../lib/content-seal.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const LIST = path.join(HERE, "dev-content.json");
/** Downloads at once */
const PARALLEL = 6;
const TRIES = 3;

/** The plain name of a rebuilt circuit's model, track data or scenery, null for any other file */
const plainName = (rel) => {
  const m = /^(tracks\/([^/]+)\/(?:\2|track_data|scenery\/[^/.]+))\.[0-9a-f]{8}\.(glb|json)$/.exec(rel);
  return m ? `${m[1]}.${m[3]}` : null;
};
/** The names in public/ a file of the list is kept under */
const localNames = (rel) => {
  const plain = plainName(rel);
  if (!plain) return [rel];
  return rel.includes("/scenery/") ? [rel, plain] : [plain];
};
/** Whether public/ has a file of the list: under a rebuilt file's plain name there may still be the one before it */
const have = (rel) => {
  const build = plainName(rel) && /\.([0-9a-f]{8})\.[a-z]+$/.exec(rel)[1];
  return localNames(rel).every((name) => {
    const file = path.join(PUBLIC, name);
    return existsSync(file) && (!build || createHash("sha256").update(readFileSync(file)).digest("hex").startsWith(build));
  });
};

const args = new Set(process.argv.slice(2));
const list = JSON.parse(readFileSync(LIST, "utf8"));

if (args.has("--write-list")) {
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name.startsWith(".") ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]
    );
  const files = list.folders.flatMap((folder) => {
    const dir = path.join(PUBLIC, folder);
    if (!existsSync(dir)) throw new Error(`public/${folder} isn't here: the list is written from the files in public/`);
    // The phone model of a circuit is hosted on its own (src/lib/ktx2-models.ts) and no script reads it
    return walk(dir).filter((f) => !/\.ktx2\.[^/]*\.glb$/.test(f));
  });
  const all = files.map((f) => path.relative(PUBLIC, f).split(path.sep).join("/")).sort();
  // The site keeps a rebuilt file's plain name for older copies of the game: the list has the new one
  const rebuilt = new Set(all.map(plainName));
  list.files = all.filter((f) => !rebuilt.has(f));
  writeFileSync(LIST, `${JSON.stringify(list, null, 2)}\n`);
  console.log(`dev-content.json: ${list.files.length} files in ${list.folders.join(", ")}`);
  process.exit(0);
}

const origin = String(list.origin).replace(/\/+$/, "");
const wanted = list.files.filter((rel) => args.has("--force") || !have(rel));
if (!wanted.length) {
  console.log(`All ${list.files.length} files of ${list.folders.join(", ")} are in public/ already (--force fetches them again)`);
  process.exit(0);
}
const keys = loadContentKeys().keys;
console.log(`Fetching ${wanted.length} of ${list.files.length} files from ${origin} into public/`);

/** A sealed model that was left out for want of the key */
class NoKey extends Error {}

/** One file, written beside its place first so a cut-off download never stands in for it */
async function fetchOne(rel) {
  const [name, copy] = localNames(rel);
  const dest = path.join(PUBLIC, name);
  const part = `${dest}.part`;
  let body;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${origin}/${rel.split("/").map(encodeURIComponent).join("/")}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = Buffer.from(await res.arrayBuffer());
      // A static host answers a missing file with a page: a circuit's file is never HTML
      if ((res.headers.get("content-type") ?? "").startsWith("text/html")) throw new Error("got a page, not the file");
      break;
    } catch (err) {
      if (attempt >= TRIES) throw new Error(`${rel}: ${err instanceof Error ? err.message : err}`);
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
  if (isSealed(body)) {
    if (!keys.length) throw new NoKey(rel);
    try {
      body = open(body, keys);
    } catch (err) {
      throw new Error(`${rel}: sealed, and the content key here doesn't open it (${err instanceof Error ? err.message : err})`);
    }
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  try {
    writeFileSync(part, body);
    renameSync(part, dest);
    if (copy) copyFileSync(dest, path.join(PUBLIC, copy));
  } finally {
    rmSync(part, { force: true });
  }
  return body.length;
}

let next = 0;
let bytes = 0;
const failed = [];
const noKey = [];
await Promise.all(
  Array.from({ length: Math.min(PARALLEL, wanted.length) }, async () => {
    while (next < wanted.length) {
      const rel = wanted[next++];
      try {
        const size = await fetchOne(rel);
        bytes += size;
      } catch (err) {
        if (err instanceof NoKey) noKey.push(err.message);
        else failed.push(err instanceof Error ? err.message : String(err));
      }
    }
  })
);
const got = wanted.length - failed.length - noKey.length;
console.log(`${got} file(s), ${(bytes / 1048576).toFixed(1)} MB`);
if (noKey.length) {
  console.warn(
    `${noKey.length} sealed model(s) left out: there is no content key here (docs/HOSTED-CONTENT.md), so the suites ` +
      `that need them skip:\n  ${noKey.join("\n  ")}`
  );
}
if (failed.length) {
  console.error(`${failed.length} file(s) failed:\n  ${failed.join("\n  ")}`);
  process.exit(1);
}
