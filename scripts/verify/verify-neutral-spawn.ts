/**
 * Headless checks of standing spawns in Neutral (src/lib/sim/neutral-spawn.ts, playtest 2 Dec 2026 #6): a player on a
 * manual clutch or a manual launch has the car put down at rest in Neutral with the engine running, so it no longer
 * stalls before they touch a pedal (loading into practice, a restart at rest, the grid). A manual start's grid hold puts
 * first in under the held clutch, and the launch is the one it was. The hold keeps a car that is already on the
 * throttle with the clutch out as it arms on its spot until a release (race-start.ts `readyOnGrid`, #8). Assisted players, flying and rolling placements and the AI keep first gear.
 *
 *   npx tsx scripts/verify/verify-neutral-spawn.ts
 */
import { createFlatTestTrack } from '../lib/flat-track';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { restsInNeutral } from '../../src/lib/sim/neutral-spawn';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 120;
const track = createFlatTestTrack(30_000, 3000);

const drive = (sim: SimulatorCar, seconds: number, inputs: Partial<ControlInputs>) => {
  for (let t = 0; t < seconds; t += DT) sim.step(DT, { ...inputs });
};
const press = (sim: SimulatorCar, inputs: Partial<ControlInputs>) => {
  sim.step(DT, inputs);
  sim.step(DT, {});
};

/** A player's car on manual gears: `autoClutch` false is the manual clutch, `launch` the race start's launch */
function playerCar(id: VehicleModelId, autoClutch: boolean, launch: 'manual' | 'assisted' = 'assisted', autoGearbox = false): SimulatorCar {
  const sim = vehicleModelSpec(id).createSim(track, null);
  sim.assistPreset = 'semi_pro';
  sim.autoGearbox = autoGearbox;
  sim.autoClutch = autoClutch;
  sim.restInNeutral = restsInNeutral({ autoGearbox, autoClutch, race: { launch } });
  return sim;
}

function main(): void {
  for (const id of ['f12026-car', 'amg-gt3', 'liana'] as VehicleModelId[]) {
    console.log(`\n== ${id}`);
    const idle = () => {
      const s = vehicleModelSpec(id).createSim(track, null);
      s.teleportToDistance(1000, 0);
      s.step(DT, {});
      return s.telemetry.rpm;
    };
    const idleRpm = idle();

    // Before: put down at rest in first, the manual clutch's car with a pedal clutch stalls with no pedal touched. A
    // paddle-shift car's anti-stall (`ClutchData.antiStall`) keeps its engine running
    {
      const sim = playerCar(id, false);
      sim.restInNeutral = false;
      sim.resetToStartGrid(false);
      drive(sim, 3, {});
      const pedalClutch = id === 'liana';
      check(
        pedalClutch ? '(before: first gear, manual clutch, no pedal: stalled)' : 'first gear, manual clutch, no pedal: anti-stall keeps it running',
        sim.telemetry.engineStalled === pedalClutch,
        `gear ${sim.telemetry.gear}, ${Math.round(sim.telemetry.rpm)} rpm`,
      );
    }

    // Session load and a restart at rest: Neutral, the engine running, the car still
    {
      const sim = playerCar(id, false);
      sim.resetToStartGrid(false);
      check('session load: in Neutral', sim.telemetry.gear === 0, `gear ${sim.telemetry.gear}`);
      drive(sim, 5, {});
      check('session load: 5 s with no pedal, not stalled, engine at idle', sim.telemetry.engineStalled !== true && sim.telemetry.rpm > 0.8 * idleRpm, `${Math.round(sim.telemetry.rpm)} rpm (idle ${Math.round(idleRpm)})`);
      check('session load: the car stays put', sim.telemetry.speedKmh < 0.5, `${sim.telemetry.speedKmh.toFixed(2)} km/h`);
      // Away from Neutral as the driver would: clutch in, first, the clutch out over a second on the throttle
      drive(sim, 0.3, { clutch: 1 });
      press(sim, { clutch: 1, shiftUp: true });
      drive(sim, 0.3, { clutch: 1 });
      check('practice: clutch in and Gear up puts first in', sim.telemetry.gear === 1, `gear ${sim.telemetry.gear}`);
      for (let t = 0; t < 1.2; t += DT) sim.step(DT, { throttle: 0.5, clutch: Math.max(0, 1 - t / 1.2) });
      drive(sim, 2, { throttle: 0.7, clutch: 0 });
      check('practice: away from Neutral without a stall', sim.telemetry.engineStalled !== true && sim.telemetry.speedKmh > 15, `${sim.telemetry.speedKmh.toFixed(0)} km/h`);
      sim.teleportToDistance(1500, 0);
      check('restart at rest: in Neutral again', sim.telemetry.gear === 0, `gear ${sim.telemetry.gear}`);
      drive(sim, 3, {});
      check('restart at rest: no stall', sim.telemetry.engineStalled !== true, `${Math.round(sim.telemetry.rpm)} rpm`);
      sim.teleportToDistance(1500, 40);
      check('a moving placement (a flying restart) keeps a gear', sim.telemetry.gear !== 0, `gear ${sim.telemetry.gear}`);
      sim.resetToStartGrid(true);
      check('a flying start keeps a gear', sim.telemetry.gear !== 0, `gear ${sim.telemetry.gear}`);
    }

    // The standing grid of a manual start: Neutral, then the hold puts first in under the held clutch
    for (const bound of [true, false]) {
      const label = bound ? 'clutch pedal' : 'no clutch bound (Gear up as the clutch)';
      const sim = playerCar(id, false, 'manual');
      sim.resetToStartGrid(false, 0, undefined, true);
      check(`grid (${label}): in Neutral before the lights`, sim.telemetry.gear === 0, `gear ${sim.telemetry.gear}`);
      const p0 = sim.worldPosition.clone();
      // Revving in Neutral with the clutch out while the hold arms: first goes in, the car stays (no jump)
      sim.gridHold = true;
      drive(sim, 0.8, { throttle: 0.6, clutch: 0, clutchBound: bound });
      check(`grid (${label}): revving with the clutch out as the hold arms, first in, no move`, sim.telemetry.gear === 1 && sim.worldPosition.distanceTo(p0) < 0.02, `gear ${sim.telemetry.gear}, ${(sim.worldPosition.distanceTo(p0) * 100).toFixed(1)} cm`);
      drive(sim, 1, { throttle: 0.6, clutch: 1, clutchBound: bound });
      const moved = sim.worldPosition.distanceTo(p0);
      check(`grid (${label}): clutch in on the hold, the car stays`, sim.telemetry.gear === 1 && moved < 0.02, `gear ${sim.telemetry.gear}, ${(moved * 100).toFixed(1)} cm`);
      check(`grid (${label}): no stall on the hold`, sim.telemetry.engineStalled !== true, `${Math.round(sim.telemetry.rpm)} rpm`);
      // Lights out: the clutch let out on the throttle, the car goes
      sim.gridHold = false;
      for (let t = 0; t < 0.6; t += DT) sim.step(DT, { throttle: 0.8, clutch: 1 - t / 0.6, clutchBound: bound });
      drive(sim, 1.5, { throttle: 0.9, clutch: 0, clutchBound: bound });
      check(`grid (${label}): lights out, away without a stall`, sim.telemetry.engineStalled !== true && sim.worldPosition.distanceTo(p0) > 3, `${sim.worldPosition.distanceTo(p0).toFixed(1)} m`);
    }

    // A car in first as the hold arms (a room's manual start, the automatic clutch): already on the throttle with the
    // clutch out, it waits for a release instead of leaving with the first light; let out after one, it goes
    {
      const sim = playerCar(id, true, 'assisted');
      sim.resetToStartGrid(false, 0, undefined, true);
      const p0 = sim.worldPosition.clone();
      sim.gridHold = true;
      drive(sim, 1.5, { throttle: 0.7, clutch: 0 });
      check('first gear, throttle and clutch out as the hold arms: the car stays (no jump)', sim.worldPosition.distanceTo(p0) < 0.02 && sim.telemetry.gear === 1, `${(sim.worldPosition.distanceTo(p0) * 100).toFixed(1)} cm`);
      drive(sim, 0.3, { throttle: 0.7, clutch: 1 });
      drive(sim, 1.2, { throttle: 0.7, clutch: 0 });
      check('a release on the hold after the clutch went in: the car goes (a real jump start)', sim.worldPosition.distanceTo(p0) > 1, `${sim.worldPosition.distanceTo(p0).toFixed(1)} m`);
    }

    // Assisted: the automatic gearbox, and the automatic clutch on an assisted launch, keep first
    {
      const auto = playerCar(id, true, 'assisted', true);
      auto.resetToStartGrid(false, 0, undefined, true);
      const autoClutch = playerCar(id, true, 'assisted');
      autoClutch.resetToStartGrid(false);
      check('assisted (auto gearbox / auto clutch): put down in first as before', auto.telemetry.gear === 1 && autoClutch.telemetry.gear === 1, `gears ${auto.telemetry.gear}, ${autoClutch.telemetry.gear}`);
      const ai = playerCar(id, false, 'manual');
      ai.aiAutopilot = true;
      ai.resetToStartGrid(false, 1, undefined, true);
      check('the autopilot keeps first on the grid', ai.telemetry.gear === 1, `gear ${ai.telemetry.gear}`);
    }
  }

  console.log(failures.length === 0 ? '\nAll neutral spawn checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main();
