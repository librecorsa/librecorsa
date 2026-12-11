/**
 * Tyre heat and life, headless:
 *
 *   npx tsx scripts/verify/verify-tyre-heat-life.ts
 *
 * - Rolling heat falls as the carcass warms past its grip window's centre (the rubber's loss factor), never above the
 *   rate it had: a tyre at or below its window warms as it did
 * - Each tread band wears on its own, by its share of the contact pressure, 2 % faster per °C over the window's centre
 *   and exactly as the compound's wear law says at it; `wear` is the bands' mean
 * - Heat history (K·s over the window's top) builds only in a race, whichever way the car hears of it (the race's own
 *   word, or race control's as an AI car does); a fresh set or the grid clears it, a flashback or a rescue keeps it
 * - The F1 slicks (LC26, LC25): a tread life per compound on one shape, a slow loss and then the cliff; the softer
 *   compound's window lower; their rubber cooks over its top at its own strength; the rain tyres on the medium's
 *   carcass as first set
 * - Where a tread's cliff starts, read off its wear curve; an AI car stops for worn tyres when its most worn band will
 *   have reached it (a cambered tyre's inner band, not the bands' mean)
 * - Valencia (hosted): a GT3 soft settles near its window over a stint instead of climbing on
 */
import { existsSync, readFileSync } from 'node:fs';
import { createFlatTestTrack } from '../lib/flat-track';
import { noteSkip } from '../lib/hosted-files';
import { getActiveTrackData, setActiveTrack } from '../../src/lib/track-data';
import { createTyreRuntime, heatHistoryGrip, rollingHeatLoss, wearCliffShare, wearTemperatureFactor, type VehiclePhysics } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { F1_SLICK_WEAR_SHAPE } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { SUZUKI_LIANA_CONFIG } from '../../src/lib/sim/road/SuzukiLianaConfig';
import { ownStopWanted } from '../../src/lib/sim/pit/ai-pit';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};
const near = (a: number, b: number, tol = 1e-12) => Math.abs(a - b) <= tol;
const DT = 1 / 60;
const pad = createFlatTestTrack(30_000, 3000);
const vehicleOf = (sim: F12026CarSim) => (sim as unknown as { vehicle: VehiclePhysics }).vehicle;

/** A GT3 on soft tyres, warm, rolling down the flat pad */
function padGt3(): { sim: F12026CarSim; v: VehiclePhysics } {
  const sim = createAmgGt3Sim(pad);
  sim.setSimRealism(SIM_REALISM_FLAGS.full);
  sim.resetToStartGrid(true);
  return { sim, v: vehicleOf(sim) };
}

/** Every layer of every band, the rim and the gas at `c` (pressures from the gas) */
function soakTyres(v: VehiclePhysics, c: number): void {
  for (const w of v.wheels) {
    w.bandTempsC = [c, c, c];
    w.bandCarcassTempsC = [c, c, c];
    w.bandCoreTempsC = [c, c, c];
    w.surfaceTempC = c;
    w.coreTempC = c;
    w.gasTempC = c;
    w.rimTempC = c;
  }
  v.refreshTyrePressures();
}

/** Straight-line runs on the pad: full throttle, then braking, again and again (the tread slides, the tyres stay level) */
function drive(sim: F12026CarSim, seconds: number): void {
  for (let t = 0; t < seconds; t += DT) {
    const phase = t % 4.5;
    sim.step(DT, phase < 3 ? { throttle: 1, analogSteer: 0 } : { brake: 0.6, analogSteer: 0 });
  }
}

const sumWear = (v: VehiclePhysics) => v.wheels.reduce((s, w) => s + w.wear, 0);

console.log('== The laws');
{
  const ref = 77.5;
  check('Rolling heat: whole at and below the window centre', rollingHeatLoss(ref, ref) === 1 && rollingHeatLoss(ref - 40, ref) === 1);
  check('Rolling heat: e-fold per 70 K over the centre', near(rollingHeatLoss(ref + 35, ref), Math.exp(-0.5)), `${rollingHeatLoss(ref + 35, ref).toFixed(4)} at +35 °C`);
  check('Rolling heat: never under 0.4 of it', rollingHeatLoss(ref + 300, ref) === 0.4);
  check('Wear: × 1 at the window centre', wearTemperatureFactor(ref, ref) === 1);
  check('Wear: 2 % more per °C over it, 2 % less per °C under', near(wearTemperatureFactor(ref + 10, ref), 1.02 ** 10, 1e-9) && near(wearTemperatureFactor(ref - 10, ref), 1.02 ** -10, 1e-9), `+10 °C ×${wearTemperatureFactor(ref + 10, ref).toFixed(4)}, −10 °C ×${wearTemperatureFactor(ref - 10, ref).toFixed(4)}`);
  check('Wear: held between ×0.5 and ×3', wearTemperatureFactor(ref - 200, ref) === 0.5 && wearTemperatureFactor(ref + 200, ref) === 3);
  check('Heat history: no grip lost without it', heatHistoryGrip(0) === 1);
  check('Heat history: 0.25 % at 1000 K·s, 0.5 % at 4000 K·s', near(heatHistoryGrip(1000), 0.9975) && near(heatHistoryGrip(4000), 0.995));
  check('Heat history: at most 8 % lost', heatHistoryGrip(1e9) === 0.92);
  check('Heat history at a compound\'s own strength: 4 % at 4000 K·s for 0.02, the same 8 % cap', near(heatHistoryGrip(4000, 0.02), 0.96) && heatHistoryGrip(1e9, 0.02) === 0.92);
  const gt3Soft = AMG_GT3_CONFIG.tyreCompounds.PhysicsTyreCompound_GT3_Soft;
  check('A compound without a strength of its own keeps the gentle default', gt3Soft !== undefined && createTyreRuntime(gt3Soft).heatHistoryLoss === 0.0025);
}

console.log('\n== Band wear (AMG GT3 soft on the flat pad, 20 s of straight-line runs)');
{
  const runAt = (c: number) => {
    const { sim, v } = padGt3();
    soakTyres(v, c);
    drive(sim, 20);
    return v;
  };
  const centre = runAt(77.5);
  const hot = runAt(97.5);
  const ratio = sumWear(hot) / sumWear(centre);
  check('A set 20 °C over its window centre wears 15–80 % faster', ratio > 1.15 && ratio < 1.8, `×${ratio.toFixed(3)} (1.02^20 = 1.486 if it stayed 20 °C hotter)`);
  const meanOk = centre.wheels.every((w) => near(w.wear, (w.bandWear[0] + w.bandWear[1] + w.bandWear[2]) / 3, 1e-15));
  check('`wear` is the bands\' mean', meanOk, centre.wheels.map((w) => (w.wear * 100).toFixed(3)).join(' / ') + ' %');
  const fronts = centre.wheels.filter((w) => w.isFront);
  const innerFirst = fronts.every((w) => w.bandWear[0] > w.bandWear[1] && w.bandWear[1] > w.bandWear[2]);
  check('The cambered fronts wear their inner band most, their outer least', innerFirst, fronts.map((w) => w.bandWear.map((x) => (x * 100).toFixed(3)).join('/')).join(', ') + ' % I/M/O');
  const gripOk = centre.wheels.every((w) => w.bandWearGrip.every((g) => g > 0.9 && g <= 1.02));
  check('Each band\'s wear grip is read from the compound\'s curve', gripOk, centre.wheels.map((w) => w.bandWearGrip.map((g) => g.toFixed(4)).join('/')).join(', '));
}

console.log('\n== Heat history (tyres soaked at 100 °C, over the soft\'s 85 °C window top; 10 s on the pad)');
{
  const run = (setup: (sim: F12026CarSim) => void) => {
    const { sim, v } = padGt3();
    setup(sim);
    soakTyres(v, 100);
    drive(sim, 10);
    return { sim, v, h: v.wheels.flatMap((w) => w.bandHeatHistoryKs) };
  };
  const practice = run(() => {});
  check('Practice (no race): no heat history', practice.h.every((x) => x === 0) && practice.v.wheels.every((w) => w.bandHeatGrip.every((g) => g === 1)), practice.h.map((x) => x.toFixed(0)).join(' '));
  const trial = run((sim) => sim.setEnergySession(true));
  check('Time trial: no heat history', trial.h.every((x) => x === 0));
  const race = run((sim) => {
    sim.inRace = true;
  });
  check('A race (the race\'s word): every band builds it', race.h.every((x) => x > 50), race.h.map((x) => x.toFixed(0)).join(' ') + ' K·s');
  const gripRead = race.v.wheels.every((w) => w.bandHeatGrip.every((g, b) => near(g, heatHistoryGrip(w.bandHeatHistoryKs[b]))) && w.bandHeatGrip.every((g) => g < 1));
  check('Its grip is the heat-history law\'s', gripRead, race.v.wheels.map((w) => w.bandHeatGrip.map((g) => g.toFixed(4)).join('/')).join(', '));
  const ai = run((sim) => {
    sim.raceControl = { racing: true, earnedAtDetection: () => false };
  });
  check('A race (race control\'s word, as an AI car hears it): the same', ai.h.every((x) => x > 50) && ai.h.every((x, i) => x === race.h[i]), ai.h.map((x) => x.toFixed(0)).join(' ') + ' K·s');
  const after = run((sim) => {
    sim.raceControl = { racing: false, earnedAtDetection: () => false };
  });
  check('After the flag: none', after.h.every((x) => x === 0));

  // A flashback puts the car back keeping its tyres; a fresh set clears them
  const { sim, v } = race;
  const before = v.wheels.map((w) => [...w.bandHeatHistoryKs]);
  v.reset(0, 200, 0, 30, true);
  check('A flashback (the car put back, tyres kept) keeps it', v.wheels.every((w, i) => w.bandHeatHistoryKs.every((x, b) => x === before[i][b])));
  // A rescue (a stuck or lost car put back on the road, race control's order back onto it) moves the car, not its set
  const worn = v.wheels.map((w) => ({ wear: [...w.bandWear], h: [...w.bandHeatHistoryKs], t: [...w.bandTempsC] }));
  sim.teleportToDistance(sim.sMeters + 50, 0, 0, true);
  const kept = v.wheels.every((w, i) => w.bandWear.every((x, b) => x === worn[i].wear[b]) && w.bandHeatHistoryKs.every((x, b) => x === worn[i].h[b]) && w.bandTempsC.every((x, b) => x === worn[i].t[b]));
  check('A rescue (the car moved mid-race) keeps its tyres: wear, heat history, heat', kept && worn.every((x) => x.wear.every((b) => b > 0)), v.wheels.map((w) => (w.wear * 100).toFixed(3)).join(' / ') + ' % worn');
  // A set left absurd by a blown-up integration (finite, 10^37 °C) is not kept: it would blow the car up again
  v.wheels[0].surfaceTempC = 1e37;
  sim.teleportToDistance(sim.sMeters + 50, 0, 0, true);
  check('…but a set no tyre could have is replaced', v.wheels.every((w) => w.wear === 0 && w.surfaceTempC < 150), `${v.wheels[0].surfaceTempC.toFixed(1)} °C`);
  ai.sim.resetToStartGrid(true);
  check('The grid fits a fresh set', ai.v.wheels.every((w) => w.wear === 0 && w.bandHeatHistoryKs.every((x) => x === 0)));
  sim.fitNewTyres();
  check('A fresh set clears it, and the wear', v.wheels.every((w) => w.bandHeatHistoryKs.every((x) => x === 0) && w.bandHeatGrip.every((g) => g === 1) && w.bandWear.every((x) => x === 0) && w.wear === 0));
}

console.log('\n== Where the cliff starts, and the AI\'s stop for worn tyres');
{
  const f1 = wearCliffShare(F1_SLICK_WEAR_SHAPE);
  check('The F1 slicks: the cliff starts at 90 % of the tread', near(f1, 0.9), f1.toFixed(3));
  const gt3 = wearCliffShare(AMG_GT3_CONFIG.tyreCompounds.PhysicsTyreCompound_GT3_Soft?.wear?.curve);
  check('The AMG GT3 slick: at 82 % (its curve steepens past 0.43 % of grip per % of tread there)', Math.abs(gt3 - 0.818) < 0.005, gt3.toFixed(3));
  const generic = wearCliffShare();
  check('A compound with no wear curve: on the generic law, near 70 %', generic > 0.68 && generic < 0.74, generic.toFixed(3));
  const liana = wearCliffShare(SUZUKI_LIANA_CONFIG.tyreCompounds.PhysicsTyreCompound_Road_Street?.wear?.curve);
  check('A road tyre with no cliff (the Liana\'s, 4 % over its life): the old call at 70 %', liana === 0.7, liana.toFixed(3));

  // On the pad: the GT3's cambered fronts wear their inner band most; the AI reads that band against the cliff
  const { sim, v } = padGt3();
  for (let i = 0; i < 6; i++) {
    sim.step(DT, { throttle: 1, analogSteer: 0.35 });
    drive(sim, 20);
  }
  let most = 0;
  for (const w of v.wheels) most = Math.max(most, ...w.bandWear);
  const read = sim.tyreWearToCliff();
  const meanMost = Math.max(...v.wheels.map((w) => w.wear));
  check('The AI reads the most worn band against its cliff', near(read, most / gt3, 1e-9) && most > meanMost, `${read.toFixed(4)} (band ${most.toFixed(4)}, most worn tyre's mean ${meanMost.toFixed(4)})`);
  check('A stop: the band at its cliff by the next turn-off, laps to go', ownStopWanted(1, 0, 10, true) === 'tyres' && ownStopWanted(0.99, 0, 10, true) === null);
  check('…none with under 3 laps to go', ownStopWanted(1.2, 0, 2, true) === null);
}

console.log('\n== Valencia stint (AMG GT3 soft, autopilot from the hot-lap start, 8 laps, the default 27 °C air / 41 °C track)');
{
  const file = 'public/tracks/valencia/track_data.json';
  if (!existsSync(file)) noteSkip('the Valencia stint', file);
  else {
    setActiveTrack('valencia', JSON.parse(readFileSync(file, 'utf8')));
    const sim = createAmgGt3Sim(getActiveTrackData(1200));
    sim.setSimRealism(SIM_REALISM_FLAGS.full);
    sim.resetToStartGrid(true);
    sim.aiAutopilot = true;
    sim.aiPaceScale = 1;
    const v = vehicleOf(sim);
    // The GT3 soft's grip window is 70–85 °C (`verify-tyre-thermal`)
    const top = 85;
    const startLap = sim.telemetry.lapCount;
    let lap = startLap;
    const hottest: number[] = [];
    let acc = [0, 0, 0, 0];
    let n = 0;
    for (let t = 0; sim.telemetry.lapCount < startLap + 9 && t < 1200; t += DT) {
      sim.step(DT, {});
      v.wheels.forEach((w, i) => (acc[i] += (w.bandCarcassTempsC[0] + w.bandCarcassTempsC[1] + w.bandCarcassTempsC[2]) / 3));
      n++;
      if (sim.telemetry.lapCount !== lap) {
        lap = sim.telemetry.lapCount;
        hottest.push(Math.max(...acc) / n);
        acc = [0, 0, 0, 0];
        n = 0;
      }
    }
    const last = hottest[hottest.length - 1];
    const rise = last - hottest[hottest.length - 3];
    check(`The hottest carcass settles within 5.5 °C of the ${top} °C window top`, hottest.length >= 9 && last < top + 5.5, `lap means ${hottest.map((x) => x.toFixed(1)).join(' ')} °C`);
    check('…and has stopped climbing (under 0.5 °C over the last two laps)', rise < 0.5, `+${rise.toFixed(2)} °C`);
  }
}

if (failures.length) {
  console.error(`\n${failures.length} tyre heat / life check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll tyre heat and life checks passed.');
