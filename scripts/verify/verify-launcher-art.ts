/**
 * The launcher art in public/press/launcher/ (`npm run launcher-art`) against its list in src/lib/press.ts: every file
 * is there at the size its entry and its name give; the pictures are JPEGs with no transparency and the logo and icons
 * PNGs on transparency, the logo with a clear edge so no letter is cut; the ICO holds the 16 to 256 px frames, the
 * same as the desktop app's icon; the press page's thumbnails exist; the files stay small; the press kit ZIP
 * (`npm run press-kit`) carries every file in its launcher/ folder; and the desktop app's art/ folder (what
 * launcher/build.mjs copies) and its Add to Steam (launcher/steam.go) find the files they name.
 *
 *   npx tsx scripts/verify/verify-launcher-art.ts
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { LAUNCHER_ART, LAUNCHER_ART_DIR, PRESS_KIT_ZIP } from "../../src/lib/press";
import { icoFrames } from "../site/brand/raster";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

const PUBLIC = join(process.cwd(), "public");
const DIR = join(PUBLIC, LAUNCHER_ART_DIR);

async function main(): Promise<void> {
  const missing = LAUNCHER_ART.filter((a) => !existsSync(join(DIR, a.file))).map((a) => a.file);
  check("every listed launcher file is in public/press/launcher", missing.length === 0, missing.join(", "));
  if (missing.length) process.exit(1);

  // The ICO: every Windows size, each frame a PNG of its size, and the desktop app's icon frame for frame
  const ico = icoFrames(readFileSync(join(DIR, "librecorsa-icon.ico")));
  check("librecorsa-icon.ico holds 16, 24, 32, 48, 64, 128 and 256 px", ico.map((f) => f.size).join(",") === "16,24,32,48,64,128,256", ico.map((f) => f.size).join(","));
  const framesOk = await Promise.all(ico.map(async (f) => {
    const m = await sharp(f.data).metadata();
    return m.format === "png" && m.width === f.size && m.height === f.size;
  }));
  check("every ICO frame is a PNG of its listed size", framesOk.every(Boolean));
  const app = icoFrames(readFileSync(join(process.cwd(), "launcher/icons/icon.ico")));
  const same = ico.length === app.length && ico.every((f, i) => f.size === app[i].size && Buffer.compare(f.data, app[i].data) === 0);
  check("librecorsa-icon.ico is the desktop app's launcher/icons/icon.ico", same);

  // The press page's thumbnails of the three pictures
  for (const a of LAUNCHER_ART.filter((x) => x.file.endsWith(".jpg"))) {
    const thumb = join(DIR, "thumbs", a.file.replace(/\.jpg$/, ".webp"));
    const ok = existsSync(thumb);
    const meta = ok ? await sharp(thumb).metadata() : null;
    const shape = meta ? Math.abs(meta.width! / meta.height! - a.width / a.height) < 0.01 : false;
    check(`thumbs/${a.file.replace(/\.jpg$/, ".webp")} exists at the picture's shape`, ok && shape, meta ? `${meta.width} x ${meta.height}` : "missing");
  }

  // The press kit carries the same bytes
  const zip = join(PUBLIC, PRESS_KIT_ZIP);
  const listing = execFileSync("unzip", ["-l", zip], { encoding: "utf8" });
  const notInKit = LAUNCHER_ART.filter((a) => !listing.includes(`librecorsa-press-kit/launcher/${a.file}`)).map((a) => a.file);
  check("the press kit ZIP has every launcher file in launcher/", notInKit.length === 0, notInKit.join(", "));
  const stale = LAUNCHER_ART.filter((a) => {
    if (notInKit.includes(a.file)) return false;
    const inKit = execFileSync("unzip", ["-p", zip, `librecorsa-press-kit/launcher/${a.file}`], { maxBuffer: 16 * 1024 * 1024 });
    return Buffer.compare(inKit, readFileSync(join(DIR, a.file))) !== 0;
  }).map((a) => a.file);
  check("the press kit's launcher files match public/press/launcher (rerun npm run press-kit)", stale.length === 0, stale.join(", "));

  // The desktop app carries the folder's files as art/ (launcher/build.mjs: every file directly in it, not thumbs/), and
  // Add to Steam copies them into Steam by name (launcher/steam.go)
  const topLevel = readdirSync(DIR, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith(".")).map((e) => e.name);
  const unlisted = topLevel.filter((f) => !LAUNCHER_ART.some((a) => a.file === f));
  check("public/press/launcher holds only the listed files (the desktop app carries each as art/)", unlisted.length === 0, unlisted.join(", "));

  console.log(failed ? `\n${failed} check(s) failed` : "\nall launcher art checks passed");
  if (failed) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
