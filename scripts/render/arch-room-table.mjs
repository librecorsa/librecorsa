#!/usr/bin/env node
/**
 * Measures each car's arch limits from its drawn model (src/lib/render/arch-room.ts, `measureArchRoom`) in a running
 * copy of the game and writes them into src/lib/render/arch-room-table.ts (numbers only).
 *
 *   node scripts/render/arch-room-table.mjs http://localhost:3000 [car ...]
 *
 * With no cars named, every car in src/lib/sim/transport/vehicle-codes.ts. Cars not measured keep their entries.
 * The page is opened with `?profile` (its `__lcSim.archRoom()`); a car whose model the copy can't load is skipped.
 * Env:
 *   CHROME   a Chromium executable (default: playwright's under ~/Library/Caches/ms-playwright)
 *   TRACK    the track to stand the car on (default: the page's)
 *   ARCH_ROUTE  a local module exporting `route(page)`, set up on each page before it loads (none is shipped)
 */
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const root = new URL("../../", import.meta.url).pathname;
const tablePath = join(root, "src/lib/render/arch-room-table.ts");
const [base, ...named] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/render/arch-room-table.mjs <base url> [car ...]");
  process.exit(2);
}
const codes = readFileSync(join(root, "src/lib/sim/transport/vehicle-codes.ts"), "utf8");
const block = codes.slice(codes.indexOf("VEHICLE_CODES:"), codes.indexOf("});", codes.indexOf("VEHICLE_CODES:")));
const allCars = [...block.matchAll(/^\s*"?([a-z0-9-]+)"?:\s*(?:\d+|VEHICLE_CODE_\w+),/gm)].map((m) => m[1]);
const cars = named.length ? named : allCars;

function defaultChrome() {
  const dir = join(homedir(), "Library/Caches/ms-playwright");
  if (!existsSync(dir)) return undefined;
  const builds = readdirSync(dir).filter((d) => d.startsWith("chromium-")).sort();
  for (const b of builds.reverse()) {
    const exe = join(dir, b, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
    if (existsSync(exe)) return exe;
  }
  return undefined;
}
const route = process.env.ARCH_ROUTE ? (await import(pathToFileURL(process.env.ARCH_ROUTE).href)).route : null;
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? defaultChrome(),
  headless: true,
  args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist", "--ignore-certificate-errors"],
});

const mm = (m) => Math.round(m * 1e4) / 1e4;
const measured = {};
for (const car of cars) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 }, ignoreHTTPSErrors: true });
  if (route) await route(page);
  await page.addInitScript(() => localStorage.setItem("bugesera.onboarded", "1"));
  const track = process.env.TRACK ? `&track=${encodeURIComponent(process.env.TRACK)}` : "";
  await page.goto(`${base}/play?car=${encodeURIComponent(car)}${track}&profile`, { waitUntil: "domcontentloaded" });
  let res = null;
  for (let i = 0; i < 90 && !res; i++) {
    await page.waitForTimeout(1000);
    res = await page
      .evaluate((want) => {
        const sim = window.__lcSim;
        if (!sim || sim.state().car !== want) return null;
        return sim.archRoom();
      }, car)
      .catch(() => null);
  }
  await page.close();
  if (!res) {
    console.log(`${car}: not measured (its model didn't load, or the copy has no such car)`);
    continue;
  }
  const axle = (a) => ({ left: mm(a.left), right: mm(a.right), radiusM: mm(a.radiusM), restY: mm(a.restY) });
  measured[car] = { front: axle(res.room.front), rear: axle(res.room.rear) };
  // Room over each hub as the car stands, and bodywork already in the tyre at rest (a model fault, not held for)
  console.log(
    `${car}: ` +
      res.corners
        .map((c) => `${c.front ? "F" : "R"}${c.left ? "L" : "R"} room ${Math.round((c.hubMaxY - c.hubY) * 1000)} mm (held from ${Math.round(Math.max(c.hubMaxY - c.hubY, 0.01) * 1000)})${c.cutAtRest > 0 ? ` (cut at rest ${Math.round(c.cutAtRest * 1000)} mm)` : ""} [${c.counted}, ${c.mesh}]`)
        .join(", ")
  );
}
await browser.close();

// Merge into the table: entries not measured this time stay
const src = readFileSync(tablePath, "utf8");
const start = src.indexOf("// BEGIN GENERATED");
const end = src.indexOf("// END GENERATED");
const prev = {};
const num = "(-?[\\d.]+)";
const axleRe = `\\{ left: ${num}, right: ${num}, radiusM: ${num}, restY: ${num} \\}`;
for (const m of src.slice(start, end).matchAll(new RegExp(`"([a-z0-9-]+)": \\{ front: ${axleRe}, rear: ${axleRe} \\}`, "g"))) {
  prev[m[1]] = { front: { left: +m[2], right: +m[3], radiusM: +m[4], restY: +m[5] }, rear: { left: +m[6], right: +m[7], radiusM: +m[8], restY: +m[9] } };
}
const all = { ...prev, ...measured };
const lines = Object.keys(all)
  .sort()
  .map((k) => {
    const a = (x) => `{ left: ${x.left}, right: ${x.right}, radiusM: ${x.radiusM}, restY: ${x.restY} }`;
    return `  "${k}": { front: ${a(all[k].front)}, rear: ${a(all[k].rear)} },`;
  });
const body = `// BEGIN GENERATED\nexport const ARCH_ROOM: Readonly<Partial<Record<VehicleModelId, ArchRoom>>> = {${lines.length ? `\n${lines.join("\n")}\n` : ""}};\n`;
writeFileSync(tablePath, src.slice(0, start) + body + src.slice(end));
console.log(`${Object.keys(measured).length} of ${cars.length} measured; ${lines.length} cars in ${tablePath.slice(root.length)}`);
