/**
 * Regression test for homepage initial payload size and lazy-loading invariants:
 * 1. `buildHomeData()` serializes `outline` ONLY for `DEFAULT_TRACK_ID` (`rwanda_official_short`); all other layouts
 *    have `outline: null` so non-initial outlines load on demand via `useCircuitOutlines`.
 * 2. `buildHomeData()` never embeds `liveries` arrays on `HomeCar`; it passes only `liveryCount` and `liveryStore`.
 * 3. `src/lib/home/car-liveries.json` is up to date with `homeLiveriesOf(c)` for every car (`npm run home-liveries`).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { HomeLivery } from "../../src/components/home/home-data";

// Ensure all built-in hosted cars and circuits are listed even in a clone without NEXT_PUBLIC_HOSTED_CONTENT
process.env.NEXT_PUBLIC_HOSTED_CONTENT = "1";

const ROOT = path.resolve(__dirname, "../..");

async function main() {
  const { CARS } = await import("../../src/lib/cars/car-registry");
  const { buildHomeData } = await import("../../src/lib/home/build-home-data");
  const { homeLiveriesOf } = await import("../../src/lib/home/car-liveries-builder");

  const data = buildHomeData();

  // 1. Only DEFAULT_TRACK_ID carries an inline outline
  const allLayouts = data.venues.flatMap((v) => v.layouts);
  assert.ok(allLayouts.length > 10, `Expected >10 circuit layouts, got ${allLayouts.length}`);
  const withOutline = allLayouts.filter((l) => l.outline !== null);
  assert.deepEqual(
    withOutline.map((l) => l.id),
    [data.defaultTrackId],
    `Expected only defaultTrackId (${data.defaultTrackId}) to carry an inline outline, got: ${withOutline.map((l) => l.id).join(", ")}`,
  );
  console.log(`PASS: HomeData embeds 1 inline outline (${data.defaultTrackId}) and sets outline: null for ${allLayouts.length - 1} other layouts`);

  // 2. No car embeds a liveries array; liveryCount and liveryStore match car-liveries.json
  const jsonLiveries = JSON.parse(
    readFileSync(path.join(ROOT, "src/lib/home/car-liveries.json"), "utf8"),
  ) as Record<string, HomeLivery[]>;

  let totalLiveries = 0;
  for (const car of data.cars) {
    assert.equal("liveries" in car, false, `HomeCar "${car.id}" must not embed a liveries array in HomeData`);
    assert.equal(typeof car.liveryCount, "number", `HomeCar "${car.id}" must provide numeric liveryCount`);
    const def = CARS.find((c) => c.id === car.id);
    assert.ok(def, `Car "${car.id}" not found in CARS`);
    const expected = homeLiveriesOf(def);
    assert.equal(car.liveryStore, expected.liveryStore, `liveryStore mismatch for "${car.id}"`);
    assert.equal(car.liveryCount, expected.liveries.length, `liveryCount mismatch for "${car.id}"`);
    if (expected.liveries.length > 0) {
      assert.deepEqual(
        jsonLiveries[car.id],
        expected.liveries,
        `src/lib/home/car-liveries.json is out of sync for "${car.id}" — run \`npm run home-liveries\``,
      );
      totalLiveries += expected.liveries.length;
    } else {
      assert.equal(jsonLiveries[car.id], undefined, `Unexpected empty liveries entry for "${car.id}" in car-liveries.json`);
    }
  }
  assert.ok(totalLiveries >= 300, `Expected >=300 lazy liveries in car-liveries.json, got ${totalLiveries}`);
  console.log(`PASS: HomeData embeds 0 livery arrays; car-liveries.json matches all ${data.cars.length} cars (${totalLiveries} liveries)`);

}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
