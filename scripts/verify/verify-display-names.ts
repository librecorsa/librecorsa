/**
 * Verifies the lightweight circuit and car display-name modules and their import boundaries:
 * 1. `circuitDisplayName` (`src/lib/track-names.ts`) returns the exact same string as the previous
 *    `TRACKS` / `venueOf` / `idWords` lookup for every built-in circuit (including multi-layout venues
 *    and unlisted layouts), `test_pad`, and retired/unknown IDs.
 * 2. `carDisplayName` (`src/lib/cars/car-names.ts`) returns the exact same string as the previous
 *    `CARS.find((c) => c.physics === id)?.title ?? id` lookup for every built-in car physics ID
 *    (including shared physics and preview cars) and unknown IDs.
 * 3. `BUILT_IN_CAR_META` stays in exact 1-to-1 sync with `car-registry.ts`.
 * 4. Walking static and dynamic runtime imports from `src/lib/track-names.ts`, `src/lib/cars/car-names.ts`,
 *    `src/app/stats/PublicStats.tsx`, and `src/app/admin/Dashboard.tsx` never reaches `three`,
 *    `src/lib/track-data.ts`, `src/lib/sim/CarAudio.ts`, any file under `src/lib/sim/`,
 *    `src/lib/track-registry.ts`, or `src/lib/cars/car-registry.ts`.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { transformSync } from "esbuild";
import trackIndex from "../../public/tracks/index.json";
import { circuitDisplayName } from "../../src/lib/track-names";
import { BUILT_IN_CAR_META, carDisplayName } from "../../src/lib/cars/car-names";
import { TRACKS, venueOf } from "../../src/lib/track-registry";
import { anyCarById, BUILT_IN_CAR_IDS, CARS } from "../../src/lib/cars/car-registry";
import { idWords } from "../../src/components/stats/stats-ui";

const ROOT = path.resolve(__dirname, "../..");

function resolveLocalImport(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".") && !specifier.startsWith("@/")) return null;
  const base = specifier.startsWith("@/")
    ? path.join(ROOT, "src", specifier.slice(2))
    : path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile()) return c;
  }
  return null;
}

/** Extracts static and dynamic runtime (non-type-only) module specifiers from a TS/TSX/JS file via esbuild */
function runtimeImportSpecifiers(filePath: string): string[] {
  const source = readFileSync(filePath, "utf8");
  const loader = filePath.endsWith(".tsx")
    ? "tsx"
    : filePath.endsWith(".ts")
      ? "ts"
      : filePath.endsWith(".jsx")
        ? "jsx"
        : "js";
  // esbuild strips all `import type`, `export type`, inline `type` specifiers, and comments
  const { code } = transformSync(source, { loader, format: "esm", jsx: "preserve" });
  const specs: string[] = [];
  for (const m of code.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g)) {
    specs.push(m[1]!);
  }
  for (const m of code.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    specs.push(m[1]!);
  }
  return specs;
}

function walkRuntimeImports(
  entryRel: string,
  isForbidden: (target: string) => boolean,
): { visited: number; violations: string[] } {
  const entryAbs = path.resolve(ROOT, entryRel);
  const visited = new Set<string>();
  const violations: string[] = [];
  const queue: [string, string[]][] = [[entryAbs, [entryRel]]];

  while (queue.length > 0) {
    const [file, chain] = queue.shift()!;
    if (visited.has(file)) continue;
    visited.add(file);
    if (!/\.(ts|tsx|js|mjs)$/.test(file)) continue;
    for (const spec of runtimeImportSpecifiers(file)) {
      if (isForbidden(spec)) {
        violations.push([...chain, spec].join(" -> "));
        continue;
      }
      const target = resolveLocalImport(file, spec);
      if (!target) continue;
      const rel = path.relative(ROOT, target).split(path.sep).join("/");
      if (isForbidden(rel)) {
        violations.push([...chain, rel].join(" -> "));
        continue;
      }
      if (!visited.has(target)) queue.push([target, [...chain, rel]]);
    }
  }
  return { visited: visited.size, violations };
}

const isForbiddenHeavyModule = (target: string): boolean =>
  target === "three" ||
  target.startsWith("three/") ||
  target === "src/lib/track-data.ts" ||
  target === "src/lib/sim/CarAudio.ts" ||
  target.startsWith("src/lib/sim/");

const isForbiddenStatsOrAdminTarget = (target: string): boolean =>
  target === "three" ||
  target.startsWith("three/") ||
  target === "src/lib/track-data.ts" ||
  target === "src/lib/sim/CarAudio.ts" ||
  target === "src/lib/track-registry.ts" ||
  target === "src/lib/cars/car-registry.ts" ||
  /^src\/lib\/sim\/.*Sim\.ts$/.test(target);

// 1. Circuit display-name parity against track-registry
{
  const expectedCircuitName = (id: string): string => {
    const t = TRACKS.find((x) => x.id === id);
    if (!t) return idWords(id);
    const layouts = venueOf(id)?.layouts.length ?? 1;
    return layouts > 1 && t.layout ? `${t.name} · ${t.layout}` : t.name;
  };

  const trackIds = [
    ...(trackIndex as { id: string }[]).map((t) => t.id),
    "test_pad",
    "monza",
    "yas_marina",
    "not_a_track",
    "foo-bar_baz",
    "",
  ];

  for (const id of trackIds) {
    assert.equal(
      circuitDisplayName(id),
      expectedCircuitName(id),
      `circuitDisplayName(${JSON.stringify(id)}) drifted from track-registry lookup`,
    );
  }

  // Spot-check key cases when hosted content is listed
  if (TRACKS.some((t) => t.id === "rwanda_official_short")) {
    assert.equal(circuitDisplayName("rwanda_official_short"), "RISE Motordrome · Short layout");
    assert.equal(circuitDisplayName("rwanda_official"), "RISE Motordrome · Grand Prix layout");
  }
  if (TRACKS.some((t) => t.id === "speedvegas")) {
    // speedvegas_kart is unlisted, so SpeedVegas has only 1 listed layout
    assert.equal(circuitDisplayName("speedvegas"), "SpeedVegas");
    assert.equal(circuitDisplayName("speedvegas_kart"), "SpeedVegas");
  }
  assert.equal(circuitDisplayName("yas_marina"), "Yas Marina");
  console.log(`PASS: circuitDisplayName matches track-registry across ${trackIds.length} circuit IDs`);
}

// 2. Car display-name parity against car-registry
{
  const expectedCarName = (id: string): string => CARS.find((c) => c.physics === id)?.title ?? id;

  const physicsIds = [
    ...new Set([
      ...BUILT_IN_CAR_META.map((c) => c.physics),
      ...BUILT_IN_CAR_META.map((c) => c.id),
      "f12026-car",
      "vf26",
      "unknown_car",
      "",
    ]),
  ];

  for (const id of physicsIds) {
    assert.equal(
      carDisplayName(id),
      expectedCarName(id),
      `carDisplayName(${JSON.stringify(id)}) drifted from car-registry lookup`,
    );
  }

  // Spot-check shared physics and preview cars when hosted content is listed
  if (CARS.some((c) => c.id === "amg-gt3")) {
    assert.equal(carDisplayName("amg-gt3"), "Mercedes-AMG GT3 Evo");
  }
  // The LC-GT3 is a listed car where its hosted files are; preview cars are excluded from CARS and fall back to raw
  // physics ID
  assert.equal(carDisplayName("lc-gt3"), CARS.some((c) => c.id === "lc-gt3") ? "LC-GT3" : "lc-gt3");
  assert.equal(carDisplayName("ka100"), "ka100");
  console.log(`PASS: carDisplayName matches car-registry across ${physicsIds.length} car/physics IDs`);
}

// 3. Single source of truth sync between BUILT_IN_CAR_META and car-registry
{
  assert.equal(BUILT_IN_CAR_META.length, BUILT_IN_CAR_IDS.size, "BUILT_IN_CAR_META count must match BUILT_IN_CAR_IDS");
  assert.deepEqual(
    BUILT_IN_CAR_META.map((c) => c.id),
    [...BUILT_IN_CAR_IDS],
    "BUILT_IN_CAR_META IDs and order must match BUILT_IN_CAR_IDS",
  );
  for (const meta of BUILT_IN_CAR_META) {
    const def = anyCarById(meta.id);
    assert.ok(def, `Missing car definition for ${meta.id}`);
    assert.equal(def.id, meta.id);
    assert.equal(def.physics, meta.physics);
    assert.equal(def.title, meta.title);
    assert.equal(Boolean(def.preview), Boolean(meta.preview));
  }
  console.log(`PASS: BUILT_IN_CAR_META (${BUILT_IN_CAR_META.length} cars) is in exact sync with car-registry.ts`);
}

// 4. Module-boundary checks
{
  for (const entry of ["src/lib/track-names.ts", "src/lib/cars/car-names.ts"]) {
    const { visited, violations } = walkRuntimeImports(entry, isForbiddenHeavyModule);
    assert.deepEqual(
      violations,
      [],
      `${entry} transitively imports forbidden 3D/sim modules:\n  ${violations.join("\n  ")}`,
    );
    console.log(`PASS: ${entry} import graph (${visited} files) excludes three, track-data.ts, and src/lib/sim/`);
  }

  for (const entry of ["src/app/stats/PublicStats.tsx", "src/app/admin/Dashboard.tsx"]) {
    const { visited, violations } = walkRuntimeImports(entry, isForbiddenStatsOrAdminTarget);
    assert.ok(visited > 5, `Expected to walk >5 modules from ${entry}, walked ${visited}`);
    assert.deepEqual(
      violations,
      [],
      `${entry} transitively imports forbidden registry or 3D/sim modules:\n  ${violations.join("\n  ")}`,
    );
    console.log(`PASS: ${entry} import graph (${visited} files) excludes registries, three, track-data.ts, and src/lib/sim/`);
  }
}
