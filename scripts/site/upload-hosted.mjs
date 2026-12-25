/**
 * Uploads hosted-only files (cars and circuits that live on librecorsa.org, not in the repository; see
 * src/lib/hosted-content.ts) to the librecorsa-assets R2 bucket, at the path the site serves them from.
 * cloudflare/worker.js answers any path with no static file from that bucket.
 *
 *   node scripts/site/upload-hosted.mjs public/cars/bmw-m4-gt3 public/tracks/monaco/track_data.json [more files or folders ...]
 *   node scripts/site/upload-hosted.mjs --dry-run public/cars/bmw-m4-gt3
 *   node scripts/site/upload-hosted.mjs --plain public/cars/bmw-m4-gt3     every GLB unsealed, as before sealing
 *
 * Car and cockpit GLBs (any .glb outside public/tracks) go up meshopt-compressed, the copy the site has always served
 * (scripts/cars/compress-car-glb.mjs, run on a temporary copy so the raw file the car tools edit stays as it is). Circuit
 * GLBs go up as they are: they are committed compressed (`npm run compress-tracks`).
 *
 * Every GLB (cars, cockpits, circuits, venue files, phone models) then goes up sealed: gzip-compressed and encrypted with
 * the content key (scripts/lib/content-seal.mjs, docs/HOSTED-CONTENT.md), so a copied file doesn't open in a 3D tool.
 * The key comes from LIBRECORSA_CONTENT_KEY, the file LIBRECORSA_CONTENT_KEY_FILE names, or `.content-key` at the
 * repository's root; without one the script stops before uploading anything. The files in public/ stay plain. A GLB
 * that is sealed already goes up as it is. Track data, sounds and images go up as they are. --dry-run needs no key: it
 * lists what would be sealed and the sealed size. Models made from Creative Commons models go up plain, never sealed
 * (PLAIN_MODELS in scripts/lib/content-seal.mjs): their licences don't allow it.
 *
 * A venue's split model (src/lib/venue-models.ts) is one shared file and one file per layout. Uploading a layout file
 * brings its shared file along when it is here; each file goes up once however many targets name it, and shared files
 * go first, so R2 never holds a layout file without its shared file. When a shared file fails to go up, its layout
 * files stay off R2 in that run and the script exits 1.
 *
 * Needs `wrangler login` (or CLOUDFLARE_API_TOKEN). Cloudflare keeps these files at the edge until the next deploy,
 * so push to main (or re-run the deploy) after replacing a file the site already served.
 */
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isSealed, loadContentKeys, seal, sealedSize, staysPlain } from "../lib/content-seal.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PUBLIC = path.join(ROOT, "public");
const BUCKET = "librecorsa-assets";
const TYPES = { ".glb": "model/gltf-binary", ".json": "application/json", ".ogg": "audio/ogg", ".wav": "audio/wav", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".ktx2": "image/ktx2", ".mp4": "video/mp4", ".webm": "video/webm", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".md": "text/markdown; charset=utf-8", ".bin": "application/octet-stream", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8" };

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const plain = args.includes("--plain");
const targets = args.filter((a) => a !== "--dry-run" && a !== "--plain");
if (!targets.length) {
  console.error("Usage: node scripts/site/upload-hosted.mjs [--dry-run] [--plain] <file or folder under public/> ...");
  process.exit(1);
}

const found = new Set();
const walk = (p) => {
  if (statSync(p).isDirectory()) for (const e of readdirSync(p)) walk(path.join(p, e));
  else if (!path.basename(p).startsWith(".")) found.add(p);
};
for (const t of targets) {
  const abs = path.resolve(t);
  if (!abs.startsWith(PUBLIC + path.sep)) {
    console.error(`${t}: not under public/`);
    process.exit(1);
  }
  walk(abs);
}

/** A GLB's JSON chunk (the first chunk, read without loading the whole file) */
function glbJson(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(20);
    readSync(fd, head, 0, 20, 0);
    const json = Buffer.alloc(head.readUInt32LE(12));
    readSync(fd, json, 0, json.length, 20);
    return JSON.parse(json.toString("utf8"));
  } finally {
    closeSync(fd);
  }
}

// A venue layout file names its shared file (scripts/tracks/split-venue-model.mjs): bring it along, once
const VENUE_LAYOUT = /\.layout\.[0-9a-f]{8}\.glb$/;
/** Each venue layout file's shared file */
const sharedOf = new Map();
for (const file of [...found]) {
  if (!VENUE_LAYOUT.test(file)) continue;
  const venue = glbJson(file).extras?.lcVenueLayout;
  if (!venue) continue;
  const shared = path.join(PUBLIC, "tracks", venue.venue, `${venue.venue}.shared.${venue.shared}.glb`);
  sharedOf.set(file, shared);
  if (existsSync(shared)) found.add(shared);
  else console.warn(`note: ${path.relative(PUBLIC, file)} needs ${path.relative(PUBLIC, shared)}, which is not in this copy: make sure R2 has it`);
}
const isShared = (f) => /\.shared\.[0-9a-f]{8}\.glb$/.test(f);
const files = [...[...found].filter(isShared), ...[...found].filter((f) => !isShared(f))];

const isGlb = (f) => path.extname(f).toLowerCase() === ".glb";
const keyOf = (file) => path.relative(PUBLIC, file).split(path.sep).join("/");
/** Whether a file on disk is sealed already (by its first bytes) */
function sealedOnDisk(file) {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(34);
    return isSealed(head.subarray(0, readSync(fd, head, 0, head.length, 0)));
  } finally {
    closeSync(fd);
  }
}
/** The key GLBs are sealed with (the first, when the environment names several) */
let sealKey = null;
if (!plain && files.some((f) => isGlb(f) && !staysPlain(keyOf(f)))) {
  let loaded;
  try {
    loaded = loadContentKeys();
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
  if (loaded.keys.length) {
    sealKey = loaded.keys[0];
    console.log(`Sealing GLBs with the content key from ${loaded.from}`);
  } else if (!dryRun) {
    console.error(
      "No content key: GLBs go up sealed (docs/HOSTED-CONTENT.md). Set LIBRECORSA_CONTENT_KEY (base64), point\n" +
        "LIBRECORSA_CONTENT_KEY_FILE at a file holding it, or put it in .content-key at the repository's root.\n" +
        "--plain uploads them unsealed, as before."
    );
    process.exit(1);
  }
}

const work = mkdtempSync(path.join(tmpdir(), "lc-upload-"));
/** Files that failed to go up in this run */
const failedFiles = new Set();
/** Layout files kept off R2 because their shared file failed */
const heldBack = [];
let failed = 0;
try {
  for (const file of files) {
    const key = keyOf(file);
    // Shared files went first: a layout file whose shared file failed would be a layout R2 can't load
    const shared = sharedOf.get(file);
    if (shared && failedFiles.has(shared)) {
      console.error(`SKIP ${key}: its shared file ${keyOf(shared)} failed to upload, so it stays off R2`);
      heldBack.push(key);
      continue;
    }
    const ext = path.extname(file).toLowerCase();
    const type = TYPES[ext] ?? "application/octet-stream";
    let source = file;
    // A sealed file can't be compressed (it is, inside): it goes up as it is
    if (ext === ".glb" && !key.startsWith("tracks/") && !sealedOnDisk(file)) {
      source = path.join(work, path.basename(file));
      copyFileSync(file, source);
      const c = spawnSync(process.execPath, [path.join(ROOT, "scripts/cars/compress-car-glb.mjs"), source], { encoding: "utf8" });
      if (c.status !== 0) {
        console.error(`FAIL ${key}: compression failed\n${c.stderr || c.stdout}`);
        failedFiles.add(file);
        failed++;
        continue;
      }
    }
    let size = `${(statSync(source).size / 1048576).toFixed(1)} MB`;
    if (ext === ".glb" && !plain && staysPlain(key)) {
      // Made from a Creative Commons model: it goes up plain, and a sealed copy must not replace it
      if (sealedOnDisk(source)) {
        console.error(`FAIL ${key}: made from a Creative Commons model, so it goes up plain, but this copy is sealed (open it with npm run content-seal)`);
        failedFiles.add(file);
        failed++;
        continue;
      }
      size += ", plain (made from a Creative Commons model)";
    } else if (ext === ".glb" && !plain) {
      const bytes = readFileSync(source);
      if (isSealed(bytes)) {
        size += ", sealed already";
      } else if (dryRun) {
        size += `, would be sealed: ${(sealedSize(bytes) / 1048576).toFixed(1)} MB`;
      } else {
        const sealedFile = path.join(work, `sealed-${path.basename(file)}`);
        writeFileSync(sealedFile, seal(bytes, sealKey));
        source = sealedFile;
        size = `${(bytes.length / 1048576).toFixed(1)} MB, sealed ${(statSync(source).size / 1048576).toFixed(1)} MB`;
      }
    }
    if (dryRun) {
      console.log(`would upload ${key} (${type}, ${size})`);
      continue;
    }
    let ok = false;
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      const r = spawnSync("npx", ["wrangler", "r2", "object", "put", `${BUCKET}/${key}`, "--file", source, "--content-type", type, "--remote"], {
        cwd: ROOT,
        stdio: ["ignore", "ignore", "pipe"],
        encoding: "utf8",
      });
      ok = r.status === 0;
      if (!ok && attempt === 3) console.error(`FAIL ${key}: ${(r.stderr ?? "").trim().split("\n").slice(-2).join(" ")}`);
    }
    if (source !== file && source.startsWith(work)) rmSync(source, { force: true });
    if (ok) console.log(`ok ${key} (${size})`);
    else {
      failedFiles.add(file);
      failed++;
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`\n${files.length - failed - heldBack.length} of ${files.length} file(s) ${dryRun ? "checked" : "uploaded"}`);
if (heldBack.length) {
  console.error(`${heldBack.length} layout file(s) held back because their shared file failed; upload them again together with it:\n  ${heldBack.join("\n  ")}`);
}
process.exit(failed || heldBack.length ? 1 : 0);
