/**
 * V4 drives every page, and nothing puts a player back on the old physics (owner, 22 December 2026):
 *   npx tsx scripts/verify/verify-v4-player-switch.ts
 *
 * 1. Every address, setting and saved choice asks for V4; the page's own cars are all of the kind that can stand in for
 *    V4's in a race.
 * 2. A page without V4 says so, in every language, and offers a way on; it never drives without it.
 * 3. Cars V4 has no calibration for are hidden, off the races' list too.
 * 4. A session opened to test scripts (`?profile`) keeps no laps.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { CARS_ON_HOLD } from '../../src/lib/cars/cars-on-hold';
import { lc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { createVehicleSim } from '../../src/lib/cars/vehicle-models';
import { carListed } from '../../src/lib/hosted-content';
import { RACE_PAIRS } from '../../src/lib/net/race-rotation';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { testHooksOn } from '../../src/lib/sim/test-hooks';
import { V4FieldCar, type V4FieldPort } from '../../src/lib/sim/v4-field-car';
import { V4_SIM_MODES, v4FieldRequested, v4PhysicsRequested } from '../../src/lib/sim/v4-realism';
import { VEHICLE_MODEL_IDS } from '../../src/types/f1';
import { createFlatTestTrack } from '../lib/flat-track';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`PASS  ${name}`);
}
/** The file says so (the file itself is no help in a failure's text) */
const has = (text: string, what: RegExp) => assert.ok(what.test(text), `not found: ${what}`);
const session = readFileSync('src/lib/drive-session.ts', 'utf8');
const page = readFileSync('src/components/LibreCorsaSimulator.tsx', 'utf8');

console.log('1. Only V4');
check('every address asks for V4, its AI cars too, the old ones included', () => {
  const old = ['main', 'worker', 'ts', 'old', 'v3'].map((s) => `?sim=${s}`);
  for (const s of [undefined, null, '', '?', '?car=lc26', '?v4field=0', '?v4=0', '?lc26engine=classic', ...old, ...V4_SIM_MODES.map((m) => `?sim=${m}`)]) {
    assert.equal(v4PhysicsRequested(s), true, String(s));
    assert.equal(v4FieldRequested(s), true, String(s));
  }
});
check('a browser that once chose the old LC26 engine is on the same car as everybody', () => {
  const g = globalThis as { window?: unknown; localStorage?: unknown };
  g.window = { location: { search: '?lc26engine=classic' } };
  g.localStorage = { getItem: () => 'classic', setItem: () => undefined };
  try {
    assert.equal(lc26OnRigidBody(), true);
  } finally {
    delete g.window;
    delete g.localStorage;
  }
});
check('every car model can stand in for one of V4\'s in a race', () => {
  const track = createFlatTestTrack();
  const port = { place() {}, capMs: new Float64Array(20), biasM: new Float64Array(20), pose: () => null } as unknown as V4FieldPort;
  for (const id of VEHICLE_MODEL_IDS) {
    const car = createVehicleSim(id, track, null);
    // (as `buildV4Field` asks of the session's car)
    assert.ok(car instanceof F12026CarSim, id);
    const standIn = V4FieldCar.of(car, 3, port);
    standIn.resetToStartGrid(false, 3, undefined, true);
    const { x, y, z } = standIn.worldPosition;
    assert.ok([x, y, z].every(Number.isFinite) && standIn.vehicleId === car.vehicleId, id);
  }
});
check('a race is V4\'s field and nothing else', () => {
  has(session, /this\.takeAiField = \(\) => buildV4Field\(physics\);/);
  assert.doesNotMatch(session, /WorkerAiField|buildAiField|new AiOpponentField/);
  has(session, /const v4Requested = v4PhysicsRequested\(window\.location\.search\)/);
});

console.log('2. Without it');
check('the notice has its words in every language, and names no engine', () => {
  const keys = ['failedTitle', 'failedBody', 'circuitTitle', 'circuitBody', 'circuitAction', 'downloadTitle', 'downloadBody'];
  const langs = readdirSync('src/i18n/messages', { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(`src/i18n/messages/${d.name}/menu.json`));
  assert.ok(langs.length >= 14, `${langs.length} languages`);
  const en = (JSON.parse(readFileSync('src/i18n/messages/en/menu.json', 'utf8')) as { physicsLost: Record<string, string> }).physicsLost;
  for (const { name } of langs) {
    const t = (JSON.parse(readFileSync(`src/i18n/messages/${name}/menu.json`, 'utf8')) as { physicsLost?: Record<string, string> }).physicsLost;
    for (const k of keys) {
      const s = t?.[k];
      assert.ok(typeof s === 'string' && s.trim().length > 0, `${name} ${k}`);
      assert.ok(!/V4|WASM|WebAssembly/i.test(s), `${name} ${k}: ${s}`);
      if (name !== 'en') assert.notEqual(s, en[k], `${name} ${k} is the English one`);
    }
  }
});
check('the page shows it over the drive, and the session tells the page', () => {
  has(page, /onV4Unavailable: setPhysicsLost/);
  has(page, /<PhysicsLostNotice/);
});

console.log('3. Cars on hold');
check('each is a car of the game, hidden from every list, in no race pair', () => {
  for (const id of CARS_ON_HOLD) {
    assert.equal(carListed(id), false, id);
    assert.ok(!RACE_PAIRS.some((p) => p.vehicle === id || p.car === id), `${id} is in a race pair`);
  }
  assert.ok(!CARS_ON_HOLD.has('lc26'), 'the default car');
  assert.ok(RACE_PAIRS.length > 50, `${RACE_PAIRS.length} pairs left`);
});

console.log('4. Test scripts');
check('`?profile` in the address: the session takes no listener for its laps', () => {
  assert.deepEqual(['', '?car=lc26', '?profile', '?drive&profile=1'].map(testHooksOn), [false, false, true, true]);
  has(session, /const testHooks = testHooksOn\(window\.location\.search\);\s*this\.onLapCompleted = \(listener\) => \{\s*if \(testHooks\) return \(\) => undefined;/);
});
check('the calls that move the car are handed out on such a session only', () => {
  assert.equal(session.match(/__lcV4 = /g)?.length, 1);
  has(session, /const profiling = testHooks;\s*if \(profiling\) \{(?:\s*(?:console|\/\/)[^\n]*)*\s*\(window as unknown as \{ __lcV4\?: unknown \}\)\.__lcV4 = /);
  has(page, /if \(!testHooksOn\(window\.location\.search\)\) return;\s*\(window as unknown as \{ __lcSim\?: unknown \}\)\.__lcSim = /);
});

console.log('5. The laps are V4\'s');
check('a flashback cuts the lap under way in the recorder and takes V4\'s clock back to the moment', () => {
  has(session, /lapRecorder\.invalidateCurrentLap\(\);\s*(?:\/\/[^\n]*\s*)*v4Lap\?\.rewind\(rewindS, snapField\?\.restoresV4World === true\);/);
});
check('a car put back mid-lap has its lap cut', () => {
  has(session, /v4PitLane\.respawned\(\);\s*(?:\/\/[^\n]*\s*)*v4Lap\?\.invalidate\(\);\s*\},\s*\(\) => v4WorldRestoring/);
});
check('while V4 draws no car, no lap is recorded, and none is read for a room\'s qualifying or practice', () => {
  has(session, /const lapsRun = driving && !freeRoam && !aiField && !mpRace && !quali && \(v4DrewCar \|\| !v4Requested\);/);
  has(session, /\} else if \(lapsRun\) \{/);
  has(session, /const read = v4Reads\(\) \|\| !v4Requested;/);
  has(session, /if \(driving && !mpRace && !aiField && !quali && \(v4Reads\(\) \|\| !v4Requested\)\) \{/);
});
check('the HUD and race control read the sector, corner and pit lane at V4\'s place', () => {
  has(session, /v4CarTel\.currentSector = here\.sector;/);
  has(session, /v4CarTel\.pitLane = v4PitLane\.pitLane;/);
  has(session, /hudDriven: \(\) => drivenTel\(\),/);
});

console.log(`\nAll ${passed} checks passed.`);
