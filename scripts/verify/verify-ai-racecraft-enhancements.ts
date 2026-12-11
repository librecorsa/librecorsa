/**
 * Headless checks for AI racecraft enhancements:
 *   npx tsx scripts/verify/verify-ai-racecraft-enhancements.ts
 *
 *  1. Dry cold-tyre warmup planning (Lap 1 & pit out-laps, zero permanent tax past warmup)
 *  2. Pressure-driven multi-flavor human mistakes (lockup, missed_apex, exit_snap, class & skill scaling)
 *  3. Tight-corridor discipline (zero on wide circuits, active on narrow slow corners) & session incident calming
 *  4. Switchback (over-under) overtaking state transitions & class-flavored racecraft profiles
 *  5. Tactical AI ERS intent (conserve/balanced/attack, SoC hysteresis, anti-flicker hold timer)
 *  6. Full headless multi-car race sanity check on rwanda_official_short
 */
import '../lib/needs-rise';
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import {
  chooseAiErsIntent,
  coldTyrePlanShare,
  mistakeModifiersAt,
  pressureFactor,
  racecraftStyleFor,
  rollPressureMistake,
  SessionCalmTracker,
  shouldStartSwitchback,
  switchbackTarget,
  tightCorridorFactor,
  type AiMistakeKind,
} from '../../src/lib/sim/ai-racecraft';
import { seededRng } from '../../src/lib/sim/ai-tuning';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---- 1. Dry cold-tyre warmup planning
console.log('\n== 1. Dry cold-tyre warmup');
{
  const coldStart = coldTyrePlanShare({ tyreGrip: 0.84, stintLaps: 0.1 });
  const coldMid = coldTyrePlanShare({ tyreGrip: 0.84, stintLaps: 1.0 });
  const afterWarmup = coldTyrePlanShare({ tyreGrip: 0.84, stintLaps: 2.0 });
  const alreadyWarm = coldTyrePlanShare({ tyreGrip: 0.995, stintLaps: 0.1 });
  check('Cold tyre on Lap 1 lowers planned grip share', coldStart < 0.92 && coldStart >= 0.86, `share=${coldStart}`);
  check('Cold penalty tapers smoothly as stint progresses', coldMid > coldStart && coldMid < 1, `start=${coldStart} mid=${coldMid}`);
  check('No permanent race-long tax past warmup window', afterWarmup === 1, `afterWarmup=${afterWarmup}`);
  check('Already warm tyres off formation lap stay near 1.0', alreadyWarm >= 0.99, `warm=${alreadyWarm}`);
}

// ---- 2. Pressure-driven multi-flavor human mistakes
console.log('\n== 2. Pressure-driven multi-flavor mistakes');
{
  check('Pressure rises when rival is close behind and closing', pressureFactor(8, 2) > pressureFactor(18, 0) && pressureFactor(30, 5) === 0);
  check('Pressure is zero when car behind is dropping back fast', pressureFactor(10, -4) === 0);

  const rng = seededRng(42);
  let alienRolls = 0;
  for (let i = 0; i < 4000; i++) {
    if (
      rollPressureMistake({
        dt: 0.1,
        nowS: i * 0.1,
        pressure: 1,
        consistency: 0.5,
        skill: 100,
        inCorner: true,
        approachingCorner: true,
        braking: true,
        acceleratingExit: false,
        speedMs: 45,
        highDownforce: true,
        insideSign: 1,
        rng,
      })
    ) {
      alienRolls++;
    }
  }
  check('Alien skill (100) stays free of pressure mistakes', alienRolls === 0, `rolls=${alienRolls}`);

  const seen = new Set<AiMistakeKind>();
  const rng2 = seededRng(7);
  const scenarios = [
    { braking: true, approachingCorner: true, inCorner: false, acceleratingExit: false, speedMs: 48 },
    { braking: false, approachingCorner: false, inCorner: true, acceleratingExit: false, speedMs: 32 },
    { braking: false, approachingCorner: false, inCorner: false, acceleratingExit: true, speedMs: 30 },
  ];
  for (const sc of scenarios) {
    for (let i = 0; i < 6000; i++) {
      const ev = rollPressureMistake({
        dt: 0.1,
        nowS: 20 + i * 0.1,
        pressure: 0.95,
        consistency: 0.55,
        skill: 45,
        highDownforce: false,
        insideSign: 1,
        rng: rng2,
        ...sc,
      });
      if (ev) {
        seen.add(ev.kind);
        const mid = mistakeModifiersAt(ev, ev.startedAtS + ev.durationS * 0.5);
        const end = mistakeModifiersAt(ev, ev.startedAtS + ev.durationS + 0.1);
        check(`Mistake '${ev.kind}' applies smooth pace drop & expires cleanly`, mid.active && mid.paceMult < 1 && !end.active, `pace=${mid.paceMult.toFixed(3)} lat=${mid.latOffsetM.toFixed(2)}`);
        break;
      }
    }
  }
  check('All three mistake flavours trigger in their matching corner phase', seen.size === 3, [...seen].join(', '));
}

// ---- 3. Tight-corridor discipline & session calming
console.log('\n== 3. Tight-corridor discipline & session calming');
{
  const wideGp = tightCorridorFactor({ halfWidthM: 7.5, curvatureAbs: 0.02, refSpeedMs: 22 });
  const fastNarrow = tightCorridorFactor({ halfWidthM: 4.0, curvatureAbs: 0.001, refSpeedMs: 65 });
  const tightStreet = tightCorridorFactor({ halfWidthM: 3.8, curvatureAbs: 0.028, refSpeedMs: 18 });
  check('Wide GP tracks read zero tight-corridor factor', wideGp === 0, `wide=${wideGp}`);
  check('Fast straight on narrow road stays zero', fastNarrow === 0, `fastNarrow=${fastNarrow}`);
  check('Narrow slow street bottleneck reads high tight-corridor factor', tightStreet > 0.85, `tightStreet=${tightStreet.toFixed(2)}`);

  const calm = new SessionCalmTracker();
  check('Fresh session calm starts at 0', calm.level() === 0 && calm.cautionBoost(false) === 0);
  calm.noteIncident(1);
  calm.noteIncident(1);
  calm.noteIncident(1);
  const packBoost = calm.cautionBoost(false);
  const loneBoost = calm.cautionBoost(true);
  check('Incident cluster raises caution boost, lower for isolated car', packBoost > 0.08 && loneBoost < packBoost * 0.5, `pack=${packBoost.toFixed(3)} lone=${loneBoost.toFixed(3)}`);
  calm.update(180);
  check('Session calm decays back down once racing settles', calm.cautionBoost(false) < packBoost * 0.25, `after180s=${calm.cautionBoost(false).toFixed(4)}`);
}

// ---- 4. Switchback overtaking & class-flavored racecraft
console.log('\n== 4. Switchback overtaking & class style');
{
  const f1 = racecraftStyleFor('f1-2026', 'lc26');

  const startOk = shouldStartSwitchback({
    insideSign: 1,
    distToCornerM: 120,
    brakingZoneM: 90,
    cornerSpeedMs: 28,
    insideRoomM: 1.9,
    outsideRoomM: 6.0,
    passSpacingM: 2.5,
    aheadGapM: 12,
    carLenM: 5.2,
    skill: 70,
    switchbackBias: f1.switchbackBias,
  });
  check('Starts switchback when defender closes the inside door into slow corner', startOk);

  const noSwitchbackOpenInside = shouldStartSwitchback({
    insideSign: 1,
    distToCornerM: 120,
    brakingZoneM: 90,
    cornerSpeedMs: 28,
    insideRoomM: 4.5,
    outsideRoomM: 5.0,
    passSpacingM: 2.5,
    aheadGapM: 12,
    carLenM: 5.2,
    skill: 70,
    switchbackBias: f1.switchbackBias,
  });
  check('Does not switchback when the inside door is open', !noSwitchbackOpenInside);

  const wide = switchbackTarget({
    phase: 'wide',
    insideSign: 1,
    halfRoadM: 6,
    aheadLatM: 3.5,
    aheadGapM: 10,
    carLenM: 5.2,
    passSpacingM: 2.5,
    inCorner: false,
    distToCornerM: 60,
  });
  const cutback = switchbackTarget({
    phase: wide.phase,
    insideSign: 1,
    halfRoadM: 6,
    aheadLatM: -2.0,
    aheadGapM: 8,
    carLenM: 5.2,
    passSpacingM: 2.5,
    inCorner: true,
    distToCornerM: 10,
  });
  check('Switchback sets up wide on outside then cuts back inside with exit push', wide.phase === 'wide' && wide.targetLatM < -2 && cutback.phase === 'cutback' && cutback.targetLatM > 2 && cutback.paceMult > 1.01);
}

// ---- 5. Tactical AI ERS intent
console.log('\n== 5. Tactical AI ERS intent');
{
  check('Yellow flag forces conserve immediately even during hold', chooseAiErsIntent({ soc: 0.8, attacking: true, defending: false, isolated: false, yellow: true, prevIntent: 'attack', holdElapsedS: 0.2 }) === 'conserve');
  check('Low SoC forces conserve immediately', chooseAiErsIntent({ soc: 0.15, attacking: true, defending: false, isolated: false, yellow: false, prevIntent: 'attack', holdElapsedS: 0.1 }) === 'conserve');
  check('Hysteresis holds conserve until recoverSoc is reached', chooseAiErsIntent({ soc: 0.24, attacking: true, defending: false, isolated: false, yellow: false, prevIntent: 'conserve', holdElapsedS: 5.0 }) === 'conserve');
  check('Battle switches to attack once hold elapses and SoC is healthy', chooseAiErsIntent({ soc: 0.65, attacking: true, defending: false, isolated: false, yellow: false, prevIntent: 'balanced', holdElapsedS: 3.0 }) === 'attack');
  check('Hold timer prevents rapid mode flicker', chooseAiErsIntent({ soc: 0.65, attacking: true, defending: false, isolated: false, yellow: false, prevIntent: 'balanced', holdElapsedS: 0.5 }) === 'balanced');
  check('Isolated car with depleted SoC conserves', chooseAiErsIntent({ soc: 0.35, attacking: false, defending: false, isolated: true, yellow: false, prevIntent: 'balanced', holdElapsedS: 4.0 }) === 'conserve');
}

// ---- 6. Headless multi-car race sanity check
console.log('\n== 6. Multi-car race sanity check (rwanda_official_short, 3 laps, 6 cars)');
{
  setActiveTrack('rwanda_official_short', JSON.parse(readFileSync('public/tracks/rwanda_official_short/track_data.json', 'utf8')) as RawTrackJson);
  const track = getActiveTrackData(1200);
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  const player = vehicleModelSpec('lc26').createSim(track, root);
  const field = new AiOpponentField(track, player, aiDriversFor(6), undefined, {
    skill: 70,
    seed: 11,
    spectate: true,
    trackId: 'rwanda_official_short',
    learning: false,
  });
  field.raceLaps = 3;
  field.startRace(false);
  const DT = 1 / 120;
  let sawErsIntent = false;
  for (let t = 0; field.phase !== 'finished' && t < 360; t += DT) {
    field.update(DT);
    if (!sawErsIntent) {
      for (const c of (field as unknown as { cars: { ai: { aiErsIntent?: string | null } | null }[] }).cars) {
        if (c.ai?.aiErsIntent) {
          sawErsIntent = true;
          break;
        }
      }
    }
  }
  const rep = field.report();
  const retired = rep.cars.filter((c) => c.retired).length;
  const totalWalls = rep.cars.reduce((s, c) => s + c.stats.wallHits, 0);
  check('Race completes with all 6 cars finishing and zero retirements', field.phase === 'finished' && retired === 0, `phase=${field.phase} retired=${retired} walls=${totalWalls}`);
  check('AI cars receive live tactical ERS intent from the race field', sawErsIntent);
}

console.log(`\nSummary: ${failures.length === 0 ? 'ALL PASSED' : `${failures.length} FAILED`}`);
if (failures.length > 0) process.exit(1);
