/**
 * Headless checks of entering a race on its own rules (src/lib/sim/race-entry.ts, playtest 2 Dec 2026 #4 and #7): a
 * practice in heavy rain leaves nothing on the race's dry grid. The road's water, rain, cloud and rubber start over from
 * the race's conditions, the car takes the tyre that road calls for, and the windscreen and the wipers start over with
 * the weather (drive-session.ts clears them when `TrackEnvironment.weatherRestarts` moves). The week's rules are the ones
 * the Races card and the banner say.
 *
 * What this cannot see: the React side's order in a real start (LibreCorsaSimulator's `startMpRace`), which the headless
 * browser run checks.
 *
 *   npx tsx scripts/verify/verify-race-entry.ts
 */
import { challengeAt, challengeById } from '../../src/lib/net/weekly-challenge';
import { dryWindscreen, stepWindscreenWipers, type WindscreenWetState } from '../../src/lib/render/rain-fx';
import { enterRaceConditions, scheduledRaceRules, withTrialRules, type RaceEntryTarget } from '../../src/lib/sim/race-entry';
import { presetAidLevels, withRaceAids } from '../../src/lib/sim/race-aids';
import { carTyreCompounds, switchedCarCompound, VEHICLE_MODELS } from '../../src/lib/cars/vehicle-models';
import { LONG_RACE_PAIRS } from '../../src/lib/net/race-rotation';
import { createFlatTestTrack } from '../lib/flat-track';
import { DEFAULT_PLAYER_SETTINGS, type PlayerSettings } from '../../src/lib/settings/player-settings';
import { SIM_REALISM_FLAGS } from '../../src/lib/sim/sim-realism';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS, type SessionConditions } from '../../src/lib/sim/weather';
import { isRainCompound, recommendedCompound } from '../../src/lib/sim/wet-tyres';
import type { BuiltTrackData } from '../../src/lib/track-data';
import type { TireCompound, VehicleModelId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/** drive-session's autoCompoundFor (that module needs a page): slicks or rain tyres for the line's water */
const compoundFor = (lineWaterMm: number, current: TireCompound | undefined): TireCompound =>
  recommendedCompound(lineWaterMm, current && !isRainCompound(current) ? current : 'soft');

/** Only the length is read by the weather (no samples are taken without cars) */
const track = { totalLengthM: 4600 } as BuiltTrackData;

const heavyRain: SessionConditions = { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'afternoon' };
const dryRace: SessionConditions = { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear', timeOfDay: 'afternoon' };

/** A car standing on whatever tyre, and the session's change that fits another */
function carOn(compound: TireCompound) {
  const car = { tireCompound: compound };
  const changes: TireCompound[] = [];
  const target = (env: TrackEnvironment): RaceEntryTarget => ({
    env,
    car,
    setCompound: (c) => {
      changes.push(c);
      car.tireCompound = c;
    },
    compoundFor,
  });
  return { car, changes, target };
}

function main(): void {
  // ---- The road: practice's flood gone before the grid
  {
    const env = new TrackEnvironment(track, heavyRain);
    // Practice runs a while: the rain stands on the road
    for (let i = 0; i < 600; i++) env.update(0.1, []);
    const wetWater = env.weather.waterMm;
    const wetRain = env.weather.rainIntensity;
    const wetCloud = env.weather.cloudCover;
    check('practice in heavy rain: water on the road and rain falling', wetWater > 0.5 && wetRain > 0.3, `water ${wetWater.toFixed(2)} mm, rain ${wetRain.toFixed(2)}`);
    const restartsBefore = env.weatherRestarts;
    const { car, changes, target } = carOn('wet');
    const put = enterRaceConditions(target(env), dryRace, SIM_REALISM_FLAGS.full);
    const fresh = new TrackEnvironment(track, dryRace);
    check('race entry: no water left on the road or the racing line', env.weather.waterMm === 0 && env.weather.lineWaterMm === 0, `water ${env.weather.waterMm} mm, line ${env.weather.lineWaterMm} mm`);
    check('race entry: no rain falling', env.weather.rainIntensity === 0, `rain ${env.weather.rainIntensity}`);
    check(
      'race entry: the sky is a fresh dry session\'s (cloud, sun, temperatures)',
      env.weather.cloudCover === fresh.weather.cloudCover &&
        env.weather.sun.elevationDeg === fresh.weather.sun.elevationDeg &&
        env.weather.trackTempC === fresh.weather.trackTempC &&
        env.weather.ambientC === fresh.weather.ambientC,
      `cloud ${wetCloud.toFixed(2)} -> ${env.weather.cloudCover.toFixed(2)}, track ${env.weather.trackTempC.toFixed(1)} C`,
    );
    check('race entry: the road\'s conditions are the race\'s', env.weather.conditions.weather === 'clear' && env.weather.conditions.timeOfDay === 'afternoon');
    check('race entry: the weather restarted once (the glass and wipers start over)', env.weatherRestarts === restartsBefore + 1, `${restartsBefore} -> ${env.weatherRestarts}`);
    check('race entry: the car on wets goes onto slicks before the grid', put === 'soft' && car.tireCompound === 'soft' && changes.length === 1, `${put}`);
    check('race entry: the race\'s realism reaches the cars', env.simRealism === SIM_REALISM_FLAGS.full);
    check('race entry: the track temperature is the race\'s at once', env.trackEvolution.baseTrackTempC === env.weather.trackTempC);
  }

  // ---- A car already on the right tyre keeps it (no fresh set for nothing)
  {
    const env = new TrackEnvironment(track, dryRace);
    const { car, changes, target } = carOn('medium');
    const put = enterRaceConditions(target(env), dryRace, SIM_REALISM_FLAGS.standard);
    check('dry practice into a dry race: the car keeps its own slick', put === null && car.tireCompound === 'medium' && changes.length === 0);
  }

  // ---- The hourly long race (#413): its stops are free, and a harder tyre may save one, so the Races card tells the
  // driver so. The tyre picked in the garage reaches the grid: the race's dry entry leaves a slick on, and the switch
  // into the race's car (LibreCorsaSimulator's startMpRace, after the entry) carries it over. Only a car left on its own
  // softest starts the next on that one's softest
  {
    const env = new TrackEnvironment(track, dryRace);
    const { car, changes, target } = carOn('hard');
    const put = enterRaceConditions(target(env), dryRace, SIM_REALISM_FLAGS.full);
    check('the long race: a hard tyre picked in the garage stays on through the race\'s entry', put === null && car.tireCompound === 'hard' && changes.length === 0);
    const froms: VehicleModelId[] = ['lc25', 'lc26', 'f1-2007', 'amg-gt3', 'nissan-r33-jgtc'];
    const lost: string[] = [];
    for (const pair of LONG_RACE_PAIRS) {
      const to = carTyreCompounds(pair.vehicle);
      if (!to.includes('hard')) lost.push(`${pair.vehicle} has no hard`);
      for (const from of froms) {
        const kept = switchedCarCompound('hard', carTyreCompounds(from), to);
        if (kept !== 'hard') lost.push(`${from} -> ${pair.vehicle}: ${kept}`);
      }
    }
    check('the long race: the hard carries over the switch into every pool car, which all have one', lost.length === 0, lost.join(', '));
    const soft = switchedCarCompound('supersoft', carTyreCompounds('f1-2007'), carTyreCompounds('lc26'));
    check('…a car left on its own softest starts the race\'s car on that one\'s softest (the card\'s warning)', soft === 'soft', soft);
  }

  // ---- Same conditions still start over: a drying track's line, swept by practice, is the race's start again
  {
    const env = new TrackEnvironment(track, { ...dryRace, weather: 'drying' });
    for (let i = 0; i < 300; i++) env.update(0.1, []);
    const restarts = env.weatherRestarts;
    enterRaceConditions(carOn('intermediate').target(env), { ...dryRace, weather: 'drying' }, SIM_REALISM_FLAGS.full);
    const fresh = new TrackEnvironment(track, { ...dryRace, weather: 'drying' });
    check('same conditions: the weather still starts over from the race\'s start', env.weatherRestarts === restarts + 1 && env.weather.waterMm === fresh.weather.waterMm, `water ${env.weather.waterMm.toFixed(2)} mm`);
  }

  // ---- No car yet (the scene still loading): the road alone
  {
    const env = new TrackEnvironment(track, heavyRain);
    const put = enterRaceConditions({ env, car: null, setCompound: () => {}, compoundFor }, dryRace, SIM_REALISM_FLAGS.full);
    check('no car yet: the road still dries, no tyre change', put === null && env.weather.waterMm === 0);
  }

  // ---- The windscreen: practice's drops and running wipers, then the grid
  {
    const glass = (): WindscreenWetState => ({ dropletDensity: 0, wiperPhase: 0, wiperMode: 'off' });
    const wet = glass();
    for (let i = 0; i < 600; i++) stepWindscreenWipers(wet, 0.1, 1, 0.3, 40);
    check('practice in heavy rain: drops on the glass, wipers on', wet.dropletDensity > 0.05 && wet.wiperMode !== 'off', `${wet.dropletDensity.toFixed(2)}, ${wet.wiperMode}`);
    // Without the restart: the dry grid (no rain, the car still) keeps the water a long while
    const kept = { ...wet };
    for (let i = 0; i < 300; i++) stepWindscreenWipers(kept, 0.1, 0, 0, 0);
    check('(without the restart: drops still on the glass after 30 s on the dry grid)', kept.dropletDensity > 0.01, `${kept.dropletDensity.toFixed(3)}`);
    const dried = { ...wet };
    dryWindscreen(dried);
    check('the weather\'s restart dries the glass and parks the wipers', dried.dropletDensity === 0 && dried.wiperPhase === 0 && dried.wiperMode === 'off' && dried.wiperRestS === 0);
    for (let i = 0; i < 300; i++) stepWindscreenWipers(dried, 0.1, 0, 0, 0);
    check('on the dry grid after it: no drops, no wiper stroke for 30 s', dried.dropletDensity === 0 && dried.wiperPhase === 0 && dried.wiperMode === 'off');
  }

  // ---- The week's rules: on the settings, and what the card and banner say
  {
    const own: PlayerSettings = {
      ...DEFAULT_PLAYER_SETTINGS,
      assistPreset: 'assisted',
      realism: 'casual',
      conditions: { ...heavyRain, weatherNodes: undefined },
    };
    const week = challengeById('2026-W51')!;
    const next = withTrialRules(own, week);
    check('race settings: the week\'s assists and realism', next.assistPreset === week.assists && next.realism === week.realism, `${next.assistPreset}, ${next.realism}`);
    check('race settings: a dry track, the player\'s own time of day kept', next.conditions.weather === 'clear' && next.conditions.weatherNodes === undefined && next.conditions.timeOfDay === 'afternoon');
    check('race settings: the player\'s own settings untouched (kept to put back)', own.assistPreset === 'assisted' && own.conditions.weather === 'heavy_rain');
    const rules = scheduledRaceRules({ week: '2026-W51' }, Date.UTC(2026, 0, 1));
    check('race rules: the week the server named, not the clock\'s', rules.assists === week.assists && rules.realism === week.realism);
    const now = Date.UTC(2026, 11, 3);
    const unnamed = scheduledRaceRules(undefined, now);
    check('race rules: no week named, this week\'s', unnamed.assists === challengeAt(now).assists && unnamed.realism === challengeAt(now).realism);
    const bad = scheduledRaceRules({ week: 'not-a-week' }, now);
    check('race rules: a malformed week is this week\'s', bad.assists === challengeAt(now).assists);
    check('race rules: own setup, dry track', unnamed.ownSetup && unnamed.dry);
    check('race rules: a race the server says runs the car\'s own setup shows it', !scheduledRaceRules({ week: '2026-W51', fixedSetup: true }).ownSetup);
    const weeks = ['2026-W48', '2026-W49', '2026-W50', '2026-W51'].map((w) => scheduledRaceRules({ week: w }).assists);
    check('race rules: every fourth week has no assists', weeks.includes('pro') && weeks.includes('semi_pro'), weeks.join(', '));
  }

  // Playtest 4 Dec 2026 #4: Pro keeps the car's own TC and ABS, and the badge says the levels the race car starts on
  {
    const flat = createFlatTestTrack();
    const said = (v: VehicleModelId) => presetAidLevels(v, 'pro');
    const amg = said('amg-gt3');
    const proto = said('mtr-496r');
    check('Pro aids: the AMG GT3 keeps TC 3 and its ABS', amg?.tc === 3 && amg.abs > 0, JSON.stringify(amg));
    check('Pro aids: the 496R keeps TC 3, no ABS', proto?.tc === 3 && proto.abs === 0, JSON.stringify(proto));
    check('Pro aids: the M1 Procar and the LC26 have neither', said('bmw-m1-procar')?.tc === 0 && said('bmw-m1-procar')?.abs === 0 && said('lc26')?.tc === 0 && said('lc26')?.abs === 0);
    // Every car: what the badge says is what the car itself starts on under Pro
    const off: string[] = [];
    for (const id of Object.keys(VEHICLE_MODELS) as VehicleModelId[]) {
      const sim = VEHICLE_MODELS[id].createSim(flat, null) as unknown as { assistPreset: string; tcLevel?: number; absLevel?: number };
      sim.assistPreset = 'pro';
      const aids = said(id);
      if (!aids || aids.tc !== (sim.tcLevel ?? 0) || aids.abs !== (sim.absLevel ?? 0)) off.push(`${id}: said ${JSON.stringify(aids)}, car TC ${sim.tcLevel} ABS ${sim.absLevel}`);
    }
    check('Pro aids: on every car, the levels said are the ones the car starts on', off.length === 0, off.slice(0, 3).join('; '));
    const pro = scheduledRaceRules({ week: '2026-W51' });
    const asPro = { ...pro, assists: 'pro' as const };
    check('Pro aids: a Pro race\'s rules carry its car\'s levels', withRaceAids(asPro, 'amg-gt3').aids?.tc === amg?.tc && withRaceAids(asPro, 'amg-gt3').aids?.abs === amg?.abs);
    const semi = { ...pro, assists: 'semi_pro' as const };
    check('Pro aids: another preset, or no car known, says no levels', withRaceAids(semi, 'amg-gt3').aids === undefined && withRaceAids(asPro, null).aids === undefined);
  }

  console.log(failures.length === 0 ? '\nAll race entry checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main();
