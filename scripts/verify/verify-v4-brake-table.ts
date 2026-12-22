/**
 * The controller's brake curves on V4 are made from pedals measured on V4 (src/lib/input/v4-brake-map-table.ts). Fails
 * when they are out of date: V4's physics revision has moved on, or a car is no longer the one measured (its key, which
 * the V4 g-g-v tables keep as well: its config, V4 calibration, tyres and V4's revision), or the table was edited by hand.
 *   npx tsx scripts/verify/verify-v4-brake-table.ts
 * To measure again: npx tsx scripts/physics/v4-brake-map.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { V4_BRAKE_TABLE_REVISION, V4_BRAKE_WINDOWS } from '../../src/lib/input/v4-brake-map-table';
import { VEHICLE_CODES } from '../../src/lib/sim/transport/vehicle-codes';
import { tableSource, TABLE_FILE, WINDOWS_FILE, windowsSource, type MeasuredFleet } from '../lib/v4-brake-windows';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, '../..', file), 'utf8');
const AGAIN = 'measure again: npx tsx scripts/physics/v4-brake-map.ts';
const fleet = JSON.parse(read(WINDOWS_FILE)) as MeasuredFleet;

let failed = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}\n        ${(err as Error).message}`);
  }
}

check('measured on the V4 physics revision the crates are at', () => {
  const now = /pub const V4_PHYSICS_REVISION: u32 = (\d+);/.exec(read('crates/lc-sim/src/lib.rs'))?.[1];
  assert.ok(now, 'no V4_PHYSICS_REVISION in crates/lc-sim/src/lib.rs');
  assert.equal(V4_BRAKE_TABLE_REVISION, Number(now), `the brake table is of revision ${V4_BRAKE_TABLE_REVISION}, V4 is at ${now}; ${AGAIN}`);
});
check('every car is the one it was measured as', () => {
  const list = /const MEASURED_ON: &\[\(&str, &str\)\] = &\[([^;]*)\];/.exec(read('crates/lc-ai/src/ggv_tables_v4.rs'))?.[1];
  const now = new Map([...(list ?? '').matchAll(/\("([^"]+)", "([0-9a-f]{16})"\)/g)].map((m) => [m[1]!, m[2]!]));
  assert.ok(now.size > 0, 'no MEASURED_ON in crates/lc-ai/src/ggv_tables_v4.rs');
  const stale = fleet.cars.filter((c) => now.get(c.id) !== c.key).map((c) => c.id);
  assert.ok(!stale.length, `measured on another version of ${stale.join(', ')}; ${AGAIN}`);
});
check('every car V4 can drive is in it', () => {
  assert.deepEqual(Object.keys(V4_BRAKE_WINDOWS).sort(), Object.keys(VEHICLE_CODES).sort(), AGAIN);
});
check('the table is what the generator makes of the measurement', () => {
  assert.ok(read(TABLE_FILE) === tableSource(fleet) && read(WINDOWS_FILE) === windowsSource(fleet), `${TABLE_FILE} or ${WINDOWS_FILE} was edited; run scripts/physics/v4-brake-map.ts`);
});

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log('\nThe brake table is up to date');
