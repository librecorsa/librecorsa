/**
 * Headless checks of the online lap boards: laps carry their conditions, the sample-consistency checks pass real laps
 * while refusing cheap fakes, and the board API (cloudflare/api/board.ts, run here on an in-memory SQLite and bucket)
 * ranks every driver once on one board per circuit and car, keeps their best lap of each class, and guards names.
 *
 *   npx tsx scripts/verify/verify-leaderboard.ts
 */
import '../lib/needs-rise';
import { getActiveTrackData } from '../../src/lib/track-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { LapRecorder, validateLapRecording, type CompletedLap } from '../../src/lib/sim/lap-recorder';
import { lapPlausibilityProblem, MAX_SUSTAINED_ACCEL_G, sustainedAccelG } from '../../src/lib/sim/lap-plausibility';
import { checkLap } from '../../cloudflare/api/lap-check';
import {
  LAP_SAMPLE_STRIDE,
  PHYSICS_VERSION,
  PHYSICS_VERSIONS,
  CAR_REVISION_STEP,
  CIRCUIT_REVISION_STEP,
  boardChoiceOf,
  boardChoiceOfLap,
  boardChoices,
  boardPhysicsVersion,
  carPhysicsVersion,
  carRevision,
  circuitRevision,
  currentBoardBase,
  drivingInputOf,
  isCurrentLapPhysics,
  lapBoardClass,
  lapConditionsNow,
  lapGoesOnBoards,
  lapPhysicsVersion,
  parseLapConditions,
  physicsVersionLabel,
  revisionOnBoard,
  revisionOnChoice,
  shippingLapPhysicsVersion,
  type LapRecording,
} from '../../src/lib/sim/lap-types';
import { setLc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { CAR_BOARD_RESETS } from '../../src/lib/car-board-resets';
import { CIRCUIT_BOARD_RESETS, type CircuitBoardReset } from '../../src/lib/circuit-board-resets';
import { physicsIdOf } from '../../cloudflare/api/awards';
import { VEHICLE_MODEL_IDS, type VehicleModelId } from '../../src/types/f1';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleApi } from '../../cloudflare/api/index';
import { BOARD_UNREACHABLE, BOARD_UNREACHABLE_GAVE_UP, LAP_REFUSED, lapRefusal, boardKeyOf, loadBoardBest, loadChallengeBest, MOD_LAP, OLDER_PHYSICS_LAP, parseRemoteBoard, saveBoardBest, saveChallengeBest } from '../../src/lib/net/leaderboard';
import { BOARD_SENTENCES, boardWords } from '../../src/lib/net/board-words';
import { DEFAULT_BOARD_FILTER_PREFS, parseBoardEntry, parseBoardFilterPrefs, pinOwnRow } from '../../src/lib/net/board-client';
import { bindText } from '../../src/lib/text';
import { BANNED, boardDeps, driverNameKey, isBanned, listLaps, lookupDriver, OLDER_PHYSICS, renameDriver, sha256Hex, submitLap, type BoardDeps } from '../../cloudflare/api/board';
import { adminBanDriver, adminLiftBan, adminListBans } from '../../cloudflare/api/admin';
import { applyImportedDriverIdentity, importDriverKeyFile, loadDriverKey, resolveImportedDriverName } from '../../src/lib/net/driver-key';
import { nameProblem } from '../../src/lib/net/name-filter';
import { DEFAULT_DRIVER_PROFILE } from '../../src/lib/settings/player-settings';
import type { D1Database, D1PreparedStatement, Env } from '../../cloudflare/api/types';
import { fakeD1, fakeR2 } from '../lib/fake-cloudflare';
import { planImport, type SupabaseDriver, type SupabaseLap } from '../online/migrate-supabase-board';
import { activeChallenges, CHALLENGE_MISS_TEXT, challengeMiss, challengeMissOf, CHALLENGE_ROTATION, challengeAt, challengeById, WEEKLY_FIXED_SETUP_FROM_MS, WEEKLY_MIDDAY_FROM_MS, weekTimeOfDayAt, challengeCompound, challengeProblem, challengesSoFar, fitsChallenge, isPermanentChallenge, isoWeekId, MIDDLE_GEAR_CHALLENGE, MIDDLE_GEAR_CHALLENGE_ID, permanentChallengeById, timeLeftLabel, V4_LAUNCH_MS } from '../../src/lib/net/weekly-challenge';
import { challengeOf } from '../../src/lib/net/board-queue';
import { runsFixedSetup, timeTrialRulesFor, weeklyTimeOfDay, weekTimeHeld } from '../../src/lib/sim/time-trial';
import { holdTimeTrialSettings, timeTrialConditions, timeTrialLockOf } from '../../src/lib/sim/time-trial-lock';
import { DEFAULT_SESSION_CONDITIONS, TIME_OF_DAY_HOURS, WeatherState } from '../../src/lib/sim/weather';
import { targetAfterUpload, trialLapMiss, trialUploadOf, TRIAL_BOARD_OFF, TRIAL_LAP_AUTOPILOT, TRIAL_LAP_LIMITS, TRIAL_LAP_WALL, trialLapSkipped, trialOfLap } from '../../src/lib/net/challenge-upload';
import { DEFAULT_PLAYER_SETTINGS } from '../../src/lib/settings/player-settings';

/** The circuit of the real lap */
const TRACK = 'rwanda_official_short';
/** Circuits' own board restarts, open for the checks that put one in (and take it out again) */
const RESETS = CIRCUIT_BOARD_RESETS as Record<string, CircuitBoardReset[]>;
// The restarts the game ships, for the check on them; TRACK's own are out for the rest, which puts one in where it needs it
const SHIPPED = { ...RESETS };
delete RESETS[TRACK];
/** The revision the laps here are driven under: the board of the car they are driven in (the LC26's own) */
const CURRENT = lapPhysicsVersion('lc26', TRACK);

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(62)} ${detail}`);
  if (!ok) failures.push(name);
};

// A real lap: the LC26 on autopilot round RISE Motordrome, recorded as the game records it (the second lap, a flying one)
const track = getActiveTrackData();
const car = new F1Physics2026(track);
car.aiAutopilot = true;
const recorder = new LapRecorder({
  trackLengthM: track.totalLengthM,
  turns: [],
  trackId: 'rwanda_official_short',
  vehicle: 'lc26',
  driverName: 'Test Driver',
  driverCode: 'TST',
});
let lap: LapRecording | null = null;
let autopilotLap: CompletedLap | null = null;
let laps = 0;
for (let f = 0; f < 60 * 600 && !autopilotLap; f++) {
  const t = car.step(1 / 60, {});
  // Lap 2 is assisted and on Casual for a moment mid-lap: the lap keeps the most-aided preset and the least
  // realistic level. Lap 3 has the autopilot report driving for a moment.
  const moment = t.currentLapTimeMs > 30_000 && t.currentLapTimeMs < 30_100;
  const done = recorder.update({
    telemetry: t,
    position: car.worldPosition,
    quaternion: car.worldQuaternion,
    conditions: {
      assists: laps === 1 && moment ? 'assisted' : 'pro',
      compound: 'medium',
      surface: 'dry',
      realism: laps === 1 && moment ? 'casual' : 'full',
      physicsVersion: CURRENT,
      // Driven as V4 drives it: the boards take no other lap of today's physics
      sim: 'v4',
      simRev: 1,
      autopilot: laps === 2 && moment,
    },
    // Lap 2 is driven on a wheel with a moment of touch and stretches of nothing pressed: it keeps the wheel
    input: laps === 1 ? (moment ? 'touch' : t.currentLapTimeMs % 2000 < 500 ? null : 'wheel') : 'keyboard',
  });
  if (!done) continue;
  laps++;
  if (laps === 2) lap = done.recording;
  if (laps === 3) autopilotLap = done;
}
if (!lap) {
  console.error('No lap completed');
  process.exit(1);
}
const real = lap;

// 1. Conditions --------------------------------------------------------------------------------------------------------
check('the lap carries its conditions', real.conditions?.compound === 'medium' && real.conditions.physicsVersion === CURRENT);
check('a moment on assists makes it an assisted lap', real.conditions?.assists === 'assisted', real.conditions?.assists);
check('a moment on Casual makes it a Casual lap', real.conditions?.realism === 'casual', real.conditions?.realism);
check('board class', real.conditions !== undefined && lapBoardClass(real.conditions) === `p${CURRENT}-assisted-casual-dry`);
{
  // The LC26 runs on the rigid-body engine, with a board of its own. Its older engine is for scripts only: no address,
  // and no choice an older version saved in the browser, puts a player on it
  const g = globalThis as { window?: unknown; localStorage?: unknown };
  const kept = new Map<string, string>();
  const inBrowser = (search: string, stored?: string) => {
    kept.clear();
    if (stored) kept.set('librecorsa.lc26Engine', stored);
    g.window = { location: { search } };
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    const out = { lc26: lapPhysicsVersion('lc26', TRACK), others: lapPhysicsVersion('f12026-car', TRACK), kept: kept.get('librecorsa.lc26Engine'), restarted: inRestart() };
    delete g.window;
    delete g.localStorage;
    return out;
  };
  /** The LC26's revision on a circuit whose boards started again once (this browser's engine) */
  const inRestart = () => {
    RESETS.restarted_circuit = [{ physics: PHYSICS_VERSION, oldBoard: 'Old kerbs', why: 'a check' }];
    try {
      return lapPhysicsVersion('lc26', 'restarted_circuit');
    } finally {
      delete RESETS.restarted_circuit;
    }
  };
  /** On the LC26's older engine, as a script that compares the two asks for it */
  const onOlderEngine = <T,>(read: () => T): T => {
    setLc26OnRigidBody(false);
    try {
      return read();
    } finally {
      setLc26OnRigidBody(true);
    }
  };
  const shipped = lapPhysicsVersion('lc26', TRACK);
  const fresh = inBrowser('');
  const older = inBrowser('', 'classic');
  const asked = inBrowser('?lc26engine=classic');
  const back = inBrowser('?lc26engine=rigid', 'classic');
  check(
    'the LC26 ships on the rigid-body engine with a board of its own, in a script and in a browser that never chose',
    shipped !== PHYSICS_VERSION && fresh.lc26 === shipped && inBrowser('', 'rigid').lc26 === shipped && parseLapConditions({ ...real.conditions, physicsVersion: shipped }) !== null,
    `p${shipped}`
  );
  check(
    'no address and no saved choice puts a player on its older engine: the same board every way',
    older.lc26 === shipped && asked.lc26 === shipped && asked.kept === undefined && back.lc26 === shipped,
    `p${older.lc26} / p${asked.lc26} / p${back.lc26}`
  );
  check('the other cars keep one board whichever engine the LC26 is on', fresh.others === PHYSICS_VERSION && older.others === PHYSICS_VERSION && carPhysicsVersion() === PHYSICS_VERSION);

  // The physics versions the boards are named by: the newest is the one driven now, each older one keeps its numbers
  const newest = PHYSICS_VERSIONS[PHYSICS_VERSIONS.length - 1];
  check(
    'versions: the newest named version is the one driven now, the LC26\'s offset with it',
    newest.physics === PHYSICS_VERSION && PHYSICS_VERSION + newest.lc26Offset === shipped,
    `${newest.name} p${newest.physics}+${newest.lc26Offset}`
  );
  check(
    'versions: named in order, each a number of its own',
    PHYSICS_VERSIONS.every((v, i) => v.name === `V${i + 1}` && (i === 0 || v.physics > PHYSICS_VERSIONS[i - 1].physics))
  );
  check(
    'versions: the board of the version driven now is the one laps go on, for every car',
    VEHICLE_MODEL_IDS.every((v) => boardPhysicsVersion(PHYSICS_VERSION, v) === lapPhysicsVersion(v, TRACK) && revisionOnBoard(currentBoardBase(TRACK), v) === lapPhysicsVersion(v, TRACK))
  );
  const v1 = PHYSICS_VERSIONS[0];
  check(
    'versions: Physics V1 is revision 7, the LC26\'s 527; V2 is 8, the LC26\'s 538; V3 is 9, the LC26\'s 539; V4 LC26 is 540',
    v1.physics === 7 && boardPhysicsVersion(v1.physics, 'lc26') === 527 && boardPhysicsVersion(v1.physics, 'mx5-cup') === 7 &&
      boardPhysicsVersion(8, 'lc26') === 538 && boardPhysicsVersion(8, 'mx5-cup') === 8 &&
      boardPhysicsVersion(9, 'lc26') === 539 && boardPhysicsVersion(9, 'mx5-cup') === 9 && PHYSICS_VERSION === 10 && shipped === 540,
    `p${boardPhysicsVersion(v1.physics, 'lc26')} / p${boardPhysicsVersion(8, 'lc26')} / p${boardPhysicsVersion(9, 'lc26')} / p${shipped}`
  );
  const classicV1 = onOlderEngine(() => boardPhysicsVersion(v1.physics, 'lc26'));
  check('versions: the LC26 on its older engine reads its V1 laps on revision 7', classicV1 === 7, `p${classicV1}`);
  check(
    'versions: a lap\'s revision finds its board, on either LC26 engine',
    boardChoiceOfLap(TRACK, 'lc26', 527) === '7' && boardChoiceOfLap(TRACK, 'lc26', 7) === '7' && boardChoiceOfLap(TRACK, 'lc26', 538) === '8' && boardChoiceOfLap(TRACK, 'mx5-cup', 8) === '8' &&
      boardChoiceOfLap(TRACK, 'lc26', 539) === '9' && boardChoiceOfLap(TRACK, 'lc26', 9) === '9' && boardChoiceOfLap(TRACK, 'mx5-cup', 9) === '9' &&
      boardChoiceOfLap(TRACK, 'lc26', 540) === '10' && boardChoiceOfLap(TRACK, 'lc26', 10) === '10' && boardChoiceOfLap(TRACK, 'mx5-cup', 10) === '10' &&
      boardChoiceOfLap(TRACK, 'mx5-cup', 527) === null && boardChoiceOfLap(TRACK, 'mx5-cup', 539) === null && boardChoiceOfLap(TRACK, 'mx5-cup', 540) === null &&
      boardChoiceOfLap(TRACK, 'mx5-cup', 6) === null
  );
  check(
    'versions: only the version driven now takes laps, the LC26\'s on either engine (V3\'s 539 and 9, V2\'s 538 and 8, its prior LC26 offset 528 rejected)',
    isCurrentLapPhysics('lc26', 540, TRACK) && isCurrentLapPhysics('lc26', 10, TRACK) && isCurrentLapPhysics('liana', 10, TRACK) &&
      !isCurrentLapPhysics('lc26', 539, TRACK) && !isCurrentLapPhysics('lc26', 9, TRACK) && !isCurrentLapPhysics('liana', 9, TRACK) &&
      !isCurrentLapPhysics('lc26', 538, TRACK) && !isCurrentLapPhysics('lc26', 8, TRACK) && !isCurrentLapPhysics('liana', 8, TRACK) &&
      !isCurrentLapPhysics('lc26', 528, TRACK) && !isCurrentLapPhysics('lc26', 527, TRACK) && !isCurrentLapPhysics('liana', 7, TRACK) && !isCurrentLapPhysics('liana', 539, TRACK) && !isCurrentLapPhysics('liana', 540, TRACK)
  );
  check(
    'versions: a version and the LC26\'s offset stay under a circuit\'s step',
    PHYSICS_VERSIONS.every((v) => v.physics + v.lc26Offset < CIRCUIT_REVISION_STEP)
  );
  // The LC-LMDH's boards started again for its rework on the 963 reference: its laps go up on its own offset (V2's 18,
  // V3's 19, V4's 20), and the ones from before (revision 8) are off every board the picker names, as the LC26's 528 went
  check(
    'versions: the LC-LMDH ranks on its own offset, its laps from before its rework off the boards',
    newest.lmdhOffset === 10 && carPhysicsVersion('lc-lmdh') === PHYSICS_VERSION + 10 && lapPhysicsVersion('lc-lmdh', TRACK) === 20 &&
      isCurrentLapPhysics('lc-lmdh', 20, TRACK) && !isCurrentLapPhysics('lc-lmdh', 19, TRACK) && !isCurrentLapPhysics('lc-lmdh', 18, TRACK) &&
      !isCurrentLapPhysics('lc-lmdh', 10, TRACK) && !isCurrentLapPhysics('lc-lmdh', 9, TRACK) &&
      !isCurrentLapPhysics('lc-lmdh', 8, TRACK) && !isCurrentLapPhysics('mx5-cup', 20, TRACK) && !isCurrentLapPhysics('mx5-cup', 19, TRACK) &&
      boardChoiceOfLap(TRACK, 'lc-lmdh', 20) === '10' && boardChoiceOfLap(TRACK, 'lc-lmdh', 19) === '9' && boardChoiceOfLap(TRACK, 'lc-lmdh', 18) === '8' &&
      boardChoiceOfLap(TRACK, 'lc-lmdh', 10) === null && boardChoiceOfLap(TRACK, 'lc-lmdh', 9) === null &&
      boardChoiceOfLap(TRACK, 'lc-lmdh', 8) === null && boardChoiceOfLap(TRACK, 'lc-lmdh', 7) === '7' &&
      boardPhysicsVersion(v1.physics, 'lc-lmdh') === 7 && boardChoiceOfLap(TRACK, 'mx5-cup', 20) === null && boardChoiceOfLap(TRACK, 'mx5-cup', 19) === null,
    `p${lapPhysicsVersion('lc-lmdh', TRACK)}`
  );
  check(
    'versions: the LC-LMDH\'s offset stays under a circuit\'s step, clear of the LC26\'s',
    PHYSICS_VERSIONS.every((v) => {
      const r: number = v.physics + v.lmdhOffset;
      return r < CIRCUIT_REVISION_STEP && PHYSICS_VERSIONS.every((w) => r !== w.physics + w.lc26Offset);
    })
  );
  const plain = boardChoices(TRACK);
  check(
    'versions: a circuit that never started again has one board per version, the four the picker shows',
    plain.map((c) => `${c.id}:${c.base}:${c.label}`).join() === '10:10:Physics V4 (New),9:9:Physics V3,8:8:Physics V2,7:7:Physics V1' &&
      plain[0].current && !plain[1].current && !plain[2].current && !plain[3].current
  );

  // A circuit's own restart (src/lib/circuit-board-resets.ts): one is put in for these checks and taken out again
  check(
    'circuits: none started again before Physics V2, each restart well formed',
    Object.values(SHIPPED).every((list) => list.every((r) => r.physics >= 8 && PHYSICS_VERSIONS.some((v) => v.physics === r.physics) && r.oldBoard.trim().length > 0 && r.oldBoard.length <= 24))
  );
  RESETS[TRACK] = [{ physics: PHYSICS_VERSION, oldBoard: 'Old kerbs', why: 'a check' }];
  try {
    check(
      'circuits: a restart folds into every car\'s revision there, the LC26\'s offset kept',
      circuitRevision(TRACK) === 1 && lapPhysicsVersion('mx5-cup', TRACK) === 1010 && lapPhysicsVersion('lc26', TRACK) === 1540 && currentBoardBase(TRACK) === 1010,
      `p${lapPhysicsVersion('mx5-cup', TRACK)} / p${lapPhysicsVersion('lc26', TRACK)}`
    );
    const olderRestarted = onOlderEngine(inRestart);
    check('circuits: a restart moves the LC26 the same whichever engine a browser chose (V4 drives the one LC26)', olderRestarted === 1540 && fresh.restarted === 1540 && older.restarted === 1540, `p${olderRestarted} / p${fresh.restarted}`);
    check('circuits: the other circuits keep their boards', lapPhysicsVersion('mx5-cup', 'spielberg') === 10 && lapPhysicsVersion('lc26', 'spielberg') === 540 && circuitRevision('spielberg') === 0);
    const choices = boardChoices(TRACK);
    check(
      'circuits: the board from before the restart stays in the picker, under its version',
      choices.map((c) => `${c.id}:${c.base}:${c.label}`).join() === '10:1010:Physics V4 (New),10-0:10:Physics V4 · Old kerbs,9:9:Physics V3,8:8:Physics V2,7:7:Physics V1',
      choices.map((c) => c.id).join()
    );
    check(
      'circuits: a pick is found again on each circuit, or falls back to its version',
      boardChoiceOf(TRACK, '10-0').base === 10 && boardChoiceOf('spielberg', '10-0').id === '10' && boardChoiceOf(TRACK, null).current && boardChoiceOf(TRACK, 'junk').id === '10' &&
        boardChoiceOf(TRACK, '9').base === 9 && boardChoiceOf(TRACK, '8').base === 8
    );
    check(
      'circuits: a lap finds its board, before and after the restart',
      revisionOnBoard(10, 'lc26') === 540 && revisionOnBoard(1010, 'lc26') === 1540 && boardChoiceOfLap(TRACK, 'lc26', 540) === '10-0' && boardChoiceOfLap(TRACK, 'lc26', 1540) === '10' &&
        boardChoiceOfLap(TRACK, 'mx5-cup', 1010) === '10' && boardChoiceOfLap(TRACK, 'mx5-cup', 9) === '9' && boardChoiceOfLap(TRACK, 'mx5-cup', 8) === '8' && boardChoiceOfLap(TRACK, 'mx5-cup', 7) === '7' &&
        boardChoiceOfLap(TRACK, 'mx5-cup', 1009) === null && boardChoiceOfLap(TRACK, 'mx5-cup', 1008) === null && boardChoiceOfLap(TRACK, 'mx5-cup', 1007) === null
    );
    check(
      'circuits: only the restarted board takes laps there',
      isCurrentLapPhysics('lc26', 1540, TRACK) && isCurrentLapPhysics('lc26', 1010, TRACK) && !isCurrentLapPhysics('lc26', 540, TRACK) && !isCurrentLapPhysics('mx5-cup', 10, TRACK) &&
        isCurrentLapPhysics('mx5-cup', 10, 'spielberg') && parseLapConditions({ ...real.conditions, physicsVersion: 1540 }) !== null
    );
    const recorder = new LapRecorder({ trackLengthM: 1000, turns: [], trackId: TRACK, vehicle: 'mx5-cup', driverName: 'Rec', driverCode: 'REC' });
    const recorded = () => (recorder as unknown as { physicsVersion: number }).physicsVersion;
    const gt3 = recorded();
    recorder.setContext({ vehicle: 'lc26' });
    check('circuits: the lap recorder ranks laps on the restarted board, for a car set later too', gt3 === 1010 && recorded() === 1540, `p${gt3} / p${recorded()}`);
    const now = lapConditionsNow({ assists: 'pro', compound: 'soft', lineWaterMm: 0, realism: 'full', vehicle: 'lc26', trackId: TRACK });
    check(
      'circuits: the personal best and the online board are kept per restart',
      lapBoardClass(now) === 'p1540-pro-full-dry' && boardKeyOf({ trackId: TRACK, vehicle: 'lc26', conditions: now }) === `${TRACK}|lc26|p1540-pro-full-dry`
    );
  } finally {
    delete RESETS[TRACK];
  }
  // Barbagallo's new track limits on Novus Corner's exit (1 Dec 2026) start with the Physics V3 boards: no restart of
  // its own, like every circuit at the V3 reset
  check(
    'circuits: Barbagallo has no restart of its own under Physics V3',
    circuitRevision('barbagallo') === 0 && VEHICLE_MODEL_IDS.every((v) => lapPhysicsVersion(v, 'barbagallo') === carPhysicsVersion(v)),
    `p${lapPhysicsVersion('amg-gt3', 'barbagallo')}`
  );

  // A car's own restart (src/lib/car-board-resets.ts): the GT cars' boards started again for their new tyres
  const GT: readonly VehicleModelId[] = ['amg-gt3', 'lc-gt3', 'bmw-m6-gt3', 'aston-vantage-gte', 'ferrari-488-gte', 'porsche-911-rsr'];
  check(
    'cars: the six GT cars started again once, under Physics V4, each restart well formed',
    Object.keys(CAR_BOARD_RESETS).sort().join() === [...GT].sort().join() &&
      Object.values(CAR_BOARD_RESETS).every((list) => list.length === 1 && list.every((r) => r.physics === 10 && r.oldBoard.trim().length > 0 && r.oldBoard.length <= 24))
  );
  check(
    'cars: a GT car ranks ten up, the versions before as they were',
    GT.every((v) => carRevision(v) === 1 && carPhysicsVersion(v) === 20 && lapPhysicsVersion(v, TRACK) === 20 && shippingLapPhysicsVersion(v, TRACK) === 20 &&
      [7, 8, 9].every((p) => carRevision(v, p) === 0 && boardPhysicsVersion(p, v) === p)),
    GT.map((v) => lapPhysicsVersion(v, TRACK)).join()
  );
  check(
    'cars: every other car keeps its number, the LC26\'s 540 and the LC-LMDH\'s 20',
    VEHICLE_MODEL_IDS.filter((v) => !GT.includes(v)).every((v) => carRevision(v) === 0 && lapPhysicsVersion(v, TRACK) === (v === 'lc26' ? 540 : v === 'lc-lmdh' ? 20 : 10))
  );
  check(
    'cars: only the new revision takes a GT lap',
    GT.every((v) => isCurrentLapPhysics(v, 20, TRACK) && !isCurrentLapPhysics(v, 10, TRACK) && !isCurrentLapPhysics(v, 9, TRACK) && !isCurrentLapPhysics(v, 30, TRACK))
  );
  const labels = (vehicle?: VehicleModelId) => boardChoices(TRACK, vehicle).map((c) => `${c.id}:${c.base}:${revisionOnChoice(c, vehicle)}:${c.label}`).join();
  check(
    'cars: a GT car\'s picker keeps the board from before the new tyres',
    GT.every((v) => labels(v) === '10:10:20:Physics V4 (New),10-car0:10:10:Physics V4 · Before the new tyres,9:9:9:Physics V3,8:8:8:Physics V2,7:7:7:Physics V1' &&
      boardChoices(TRACK, v).filter((c) => c.current).map((c) => c.id).join() === '10'),
    labels('amg-gt3')
  );
  check(
    'cars: every other car\'s picker is as it was',
    VEHICLE_MODEL_IDS.filter((v) => !GT.includes(v)).every((v) => JSON.stringify(boardChoices(TRACK, v)) === JSON.stringify(boardChoices(TRACK)))
  );
  check(
    'cars: a pick of the closed board is found for a GT car, and falls back for another',
    revisionOnChoice(boardChoiceOf(TRACK, '10-car0', 'lc-gt3'), 'lc-gt3') === 10 && boardChoiceOf(TRACK, '10-car0', 'liana').id === '10' && boardChoiceOf(TRACK, '10-car0').id === '10' &&
      boardChoiceOf(TRACK, null, 'lc-gt3').id === '10'
  );
  check(
    'cars: a GT lap finds its board, before and after the restart',
    GT.every((v) => boardChoiceOfLap(TRACK, v, 20) === '10' && boardChoiceOfLap(TRACK, v, 10) === '10-car0' && boardChoiceOfLap(TRACK, v, 9) === '9' &&
      boardChoiceOfLap(TRACK, v, 7) === '7' && boardChoiceOfLap(TRACK, v, 30) === null && boardChoiceOfLap(TRACK, v, 19) === null)
  );
  RESETS[TRACK] = [{ physics: PHYSICS_VERSION, oldBoard: 'Old kerbs', why: 'a check' }];
  try {
    check(
      'cars: with a circuit restart too, every board a GT lap could be on has its own number',
      labels('amg-gt3') === '10:1010:1020:Physics V4 (New),10-car0:1010:1010:Physics V4 · Before the new tyres,10-0:10:20:Physics V4 · Old kerbs,'
        + '10-0-car0:10:10:Physics V4 · Old kerbs · Before the new tyres,9:9:9:Physics V3,8:8:8:Physics V2,7:7:7:Physics V1' &&
        [1020, 1010, 20, 10].map((r) => boardChoiceOfLap(TRACK, 'amg-gt3', r)).join() === '10,10-car0,10-0,10-0-car0' &&
        isCurrentLapPhysics('amg-gt3', 1020, TRACK) && !isCurrentLapPhysics('amg-gt3', 1010, TRACK) && !isCurrentLapPhysics('amg-gt3', 20, TRACK) &&
        boardChoiceOf(TRACK, '10-0-car0', 'liana').id === '10-0',
      labels('amg-gt3')
    );
  } finally {
    delete RESETS[TRACK];
  }
  // No two states of a car, under any version, share a revision, and every one reads back as its own version
  const clashes: string[] = [];
  for (const vehicle of VEHICLE_MODEL_IDS) {
    const seen = new Map<number, string>();
    for (const v of PHYSICS_VERSIONS) {
      const offsets: number[] = vehicle === 'lc26' ? [0, v.lc26Offset, ...('priorLc26Offsets' in v ? v.priorLc26Offsets : [])]
        : vehicle === 'lc-lmdh' ? [v.lmdhOffset, ...('priorLmdhOffsets' in v ? v.priorLmdhOffsets : [])] : [0];
      for (let n = 0; n <= carRevision(vehicle, v.physics); n++) {
        for (const offset of new Set(offsets)) {
          const r = v.physics + CAR_REVISION_STEP * n + offset;
          if (seen.has(r) || r >= CIRCUIT_REVISION_STEP || physicsIdOf(r) !== v.name.toLowerCase() || physicsIdOf(r + CIRCUIT_REVISION_STEP) !== v.name.toLowerCase()) {
            clashes.push(`${vehicle} ${r} ${v.name} (${seen.get(r) ?? physicsIdOf(r)})`);
          }
          seen.set(r, v.name);
        }
      }
    }
  }
  check('cars: no revision is two states\' or two versions\', and each reads back as its version', clashes.length === 0, clashes.join('; '));
}
{
  // A lap posts itself when it beats this browser's lap on its online board, not its local personal best: a best set
  // before the board began never went up. Each board (circuit, car, class) keeps its own time; a slower time never
  // replaces a faster one
  const g = globalThis as { localStorage?: unknown };
  const kept = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
  const key = boardKeyOf(real);
  const other = boardKeyOf({ ...real, trackId: 'dunsfold', vehicle: 'liana' });
  const before = key ? loadBoardBest(key) : -1;
  if (key) {
    saveBoardBest(key, 90_000);
    saveBoardBest(key, 95_000);
  }
  const after = key ? loadBoardBest(key) : -1;
  const elsewhere = other ? loadBoardBest(other) : -1;
  if (key) saveBoardBest(key, 88_000);
  const faster = key ? loadBoardBest(key) : -1;
  delete g.localStorage;
  check(
    'a board with no lap from this browser takes the next one; each board keeps its own best, never a slower one',
    key === `rwanda_official_short|lc26|${lapBoardClass(real.conditions!)}` && boardKeyOf({ ...real, conditions: undefined }) === null && before === null && after === 90_000 && elsewhere === null && faster === 88_000,
    `${before} → ${after} → ${faster}`
  );
}
check('a recording without its realism level is refused', validateLapRecording({ ...real, conditions: { ...real.conditions, realism: undefined } }) === null);
check(
  'an autopilot lap is shown but never ranks',
  autopilotLap !== null && autopilotLap.summary.autopilot && !autopilotLap.summary.isPersonalBest && autopilotLap.recording.conditions?.realism === 'full',
  autopilotLap ? `valid ${autopilotLap.summary.valid}, PB ${autopilotLap.summary.isPersonalBest}` : 'no third lap'
);
check('a lap keeps the input that drove most of it', real.conditions?.input === 'wheel', real.conditions?.input);
{
  const idle = { throttle: 0, brake: 0, steer: 0 };
  const frame = (f: Partial<Parameters<typeof drivingInputOf>[0]>) =>
    drivingInputOf({ touch: null, source: null, mouseSteer: false, keys: false, pad: idle, setting: 'keyboard', ...f });
  const cases: [string, ReturnType<typeof drivingInputOf>, ReturnType<typeof drivingInputOf>][] = [
    ['phone, throttle on the screen', frame({ touch: { throttle: 1, brake: 0, steer: 0 } }), 'touch'],
    ['phone, coasting with nothing touched', frame({ touch: idle }), null],
    ['keys held with the on-screen controls showing', frame({ touch: idle, keys: true }), 'keyboard'],
    ['keys held with an idle pad plugged in', frame({ source: 'controller', keys: true }), 'keyboard'],
    ['an idle pad and nothing held', frame({ source: 'controller' }), null],
    ['a pad being used', frame({ source: 'controller', pad: { throttle: 0.8, brake: 0, steer: 0.2 } }), 'controller'],
    ['a bound wheel, pedals up', frame({ source: 'wheel', setting: 'wheel' }), 'wheel'],
    ['an unbound non-standard pad with the wheel setting', frame({ source: 'legacy', setting: 'wheel', pad: { throttle: 1, brake: 0, steer: 0 } }), 'wheel'],
    ['a non-standard pad with the controller setting', frame({ source: 'legacy', setting: 'controller', pad: { throttle: 1, brake: 0, steer: 0 } }), 'controller'],
    ['mouse steering', frame({ mouseSteer: true }), 'keyboard'],
  ];
  const wrong = cases.filter(([, got, want]) => got !== want).map(([name, got]) => `${name}: ${got}`);
  check('input: each frame is put down to what is being used', wrong.length === 0, wrong.join('; '));
}
check('validation keeps the input', validateLapRecording(JSON.parse(JSON.stringify(real)))?.conditions?.input === 'wheel');
check(
  'an unknown or missing input drops the icon, not the lap',
  validateLapRecording({ ...real, conditions: { ...real.conditions, input: 'joystick' } })?.conditions?.input === undefined &&
    validateLapRecording({ ...real, conditions: { ...real.conditions, input: undefined } }) !== null,
);
check('validation keeps the conditions', validateLapRecording(JSON.parse(JSON.stringify(real)))?.conditions?.assists === 'assisted');
check('malformed conditions are refused', validateLapRecording({ ...real, conditions: { ...real.conditions, surface: 'snow' } }) === null);
const { conditions: _dropped, ...older } = real;
check('an older lap without conditions still loads', validateLapRecording(older) !== null);

// 2. Sample consistency ------------------------------------------------------------------------------------------------
const S = LAP_SAMPLE_STRIDE;
const scaled = (k: number): LapRecording => {
  const data = real.data.slice();
  for (let i = 0; i < data.length; i += S) data[i] = Math.round(data[i] * k * 1000) / 1000;
  return { ...real, lapTimeMs: Math.round(real.lapTimeMs * k), sectorTimesMs: real.sectorTimesMs.map((x) => Math.round(x * k)) as [number, number, number], data };
};
/** The real lap driven `k` times slower all the way round (times longer, speeds lower, the same positions) */
const slowed = (k: number): LapRecording => {
  const data = real.data.slice();
  for (let i = 0; i < data.length; i += S) {
    data[i] = Math.round(data[i] * k * 1000) / 1000;
    data[i + 9] /= k;
  }
  return { ...real, lapTimeMs: Math.round(real.lapTimeMs * k), sectorTimesMs: real.sectorTimesMs.map((x) => Math.round(x * k)) as [number, number, number], data };
};
const n = real.data.length / S;
const cut: LapRecording = {
  ...real,
  data: real.data.filter((_, i) => {
    const row = Math.floor(i / S);
    return row <= n / 3 || row >= (2 * n) / 3;
  }),
};
check('a real lap is consistent', lapPlausibilityProblem(real.data) === null, String(lapPlausibilityProblem(real.data)));
check('a lap 5 % faster on a rescaled clock is refused', lapPlausibilityProblem(scaled(0.95).data) !== null, String(lapPlausibilityProblem(scaled(0.95).data)));
check('a lap with a third cut out is refused', lapPlausibilityProblem(cut.data) !== null, String(lapPlausibilityProblem(cut.data)));
const open = { ...real, data: real.data.slice(0, Math.floor(n * 0.9) * S) };
check('a lap that stops short of the line is refused', lapPlausibilityProblem(open.data) !== null, String(lapPlausibilityProblem(open.data)));
// Point-to-point (hill climb) open runs (#191): must start from a standing start, not a flying start
const makeOpenRun = (startKmh: number) => {
  const rows: number[] = [];
  let s = 0;
  for (let i = 0; i <= 100; i++) {
    const t = i * 0.2;
    const kmh = Math.min(180, startKmh + i * 2);
    if (i > 0) {
      const prevKmh = Math.min(180, startKmh + (i - 1) * 2);
      s += ((prevKmh + kmh) / 2 / 3.6) * 0.2;
    }
    rows.push(t, s, s, 0, 0, 0, 0, 0, 1, kmh, 1, 0, 0, 3);
  }
  return rows;
};
check('point-to-point run from a standing start is accepted', lapPlausibilityProblem(makeOpenRun(40), { open: true }) === null, String(lapPlausibilityProblem(makeOpenRun(40), { open: true })));
check('point-to-point run with a flying start is refused (#191)', lapPlausibilityProblem(makeOpenRun(110), { open: true }) !== null, String(lapPlausibilityProblem(makeOpenRun(110), { open: true })));
// Sustained acceleration, measured from the positions: a car can't gain speed faster than it can (the board's
// 27 Nov 2026 laps gained 13 to 162 km/h in a second in the LC26, 2 g in the GT3)
/**
 * A closed lap round a circle at 20 Hz: from `lowKmh` the car gains speed at `gainG` to `highKmh`, brakes at 3 g back
 * to `lowKmh`, and again, corner exit after corner exit (`gainG` 0: `lowKmh` all the way)
 */
const makeLoop = (lowKmh: number, gainG: number, highKmh: number, seconds = 60) => {
  const dt = 0.05;
  const speeds: number[] = [];
  let kmh = lowKmh;
  let gaining = true;
  for (let t = 0; t <= seconds + 1e-9; t += dt) {
    speeds.push(kmh);
    if (gainG <= 0) continue;
    if (gaining) {
      kmh += gainG * 9.81 * 3.6 * dt;
      if (kmh >= highKmh) [kmh, gaining] = [highKmh, false];
    } else {
      kmh -= 3 * 9.81 * 3.6 * dt;
      if (kmh <= lowKmh) [kmh, gaining] = [lowKmh, true];
    }
  }
  let total = 0;
  for (let i = 1; i < speeds.length; i++) total += ((speeds[i - 1] + speeds[i]) / 2 / 3.6) * dt;
  const r = total / (2 * Math.PI);
  const rows: number[] = [];
  let s = 0;
  speeds.forEach((v, i) => {
    if (i > 0) s += ((speeds[i - 1] + v) / 2 / 3.6) * dt;
    const a = s / r;
    rows.push(+(i * dt).toFixed(3), s, r * Math.cos(a), 0, r * Math.sin(a), 0, 0, 0, 1, v, 1, 0, 0, 4);
  });
  return rows;
};
const lc26Cap = MAX_SUSTAINED_ACCEL_G.lc26;
check(
  'the real lap is within its car\'s acceleration',
  sustainedAccelG(real.data) < lc26Cap && lapPlausibilityProblem(real.data, { vehicle: 'lc26' }) === null,
  `${sustainedAccelG(real.data).toFixed(2)} g, cap ${lc26Cap} g`
);
check(
  'every car has an acceleration cap between 0.6 and 4 g',
  VEHICLE_MODEL_IDS.every((v) => MAX_SUSTAINED_ACCEL_G[v] >= 0.6 && MAX_SUSTAINED_ACCEL_G[v] <= 4)
);
const flying = makeLoop(260, 0, 260);
check(
  'a flying lap at 260 km/h is no acceleration at all',
  sustainedAccelG(flying) < 0.05 && VEHICLE_MODEL_IDS.every((v) => lapPlausibilityProblem(flying, { vehicle: v }) === null),
  `${sustainedAccelG(flying).toFixed(3)} g`
);
const loopAt = (g: number) => makeLoop(80, g, 250);
check(
  'the measure reads the acceleration the positions show',
  Math.abs(sustainedAccelG(loopAt(1.2)) - 1.2) < 0.05,
  `${sustainedAccelG(loopAt(1.2)).toFixed(3)} g for 1.2 g`
);
const underCap = VEHICLE_MODEL_IDS.filter((v) => lapPlausibilityProblem(loopAt(0.85 * MAX_SUSTAINED_ACCEL_G[v]), { vehicle: v }) !== null);
check('every car keeps a lap gaining speed under its cap', underCap.length === 0, underCap.join(', '));
const overCap = VEHICLE_MODEL_IDS.filter((v) => lapPlausibilityProblem(loopAt(1.2 * MAX_SUSTAINED_ACCEL_G[v]), { vehicle: v }) === null);
check('every car refuses a lap gaining speed past its cap', overCap.length === 0, overCap.join(', '));
check(
  'an LC26 lap with a 4 g launch is refused',
  lapPlausibilityProblem(makeLoop(13, 4, 240), { vehicle: 'lc26' }) === 'The car gains speed faster than it can' &&
    lapPlausibilityProblem(makeLoop(13, 4, 240)) === null
);
check(
  'the GT3 is held to its own cap, not the LC26\'s',
  MAX_SUSTAINED_ACCEL_G['amg-gt3'] < lc26Cap &&
    lapPlausibilityProblem(loopAt(0.9 * lc26Cap), { vehicle: 'lc26' }) === null &&
    lapPlausibilityProblem(loopAt(0.9 * lc26Cap), { vehicle: 'amg-gt3' }) !== null
);
check('the server refuses a lap gaining speed past its car\'s cap', (() => {
  const data = makeLoop(13, 4, 240);
  const t = data[data.length - LAP_SAMPLE_STRIDE];
  const ms = Math.round(t * 1000);
  const third = Math.floor(ms / 3);
  const answer = checkLap({ ...real, vehicle: 'lc26', data, lapTimeMs: ms, sectorTimesMs: [third, third, ms - 2 * third] });
  return !answer.ok && answer.error === 'The car gains speed faster than it can';
})());

// 3. The board API -----------------------------------------------------------------------------------------------------
// With the boards' order kept per driver (0017) and per realism (0021): the reads take it; the pre-0009 board below still ranks the laps.
// With each lap's damage (0022); the pre-0022 board in the damage checks takes laps without it
const schema = ['0001_lap_boards.sql', '0007_lap_input.sql', '0009_lap_setup.sql', '0017_board_best.sql', '0021_board_best_realism.sql', '0022_lap_damage.sql'].map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8')).join('\n');
const ghosts = fakeR2();
// A Wednesday noon in a week whose challenge is the test lap's circuit and car (RISE Motordrome's short lap, the 2026 prototype)
let nowMs = Date.UTC(2026, 10, 11, 12);
while (challengeAt(nowMs).trackId !== 'rwanda_official_short' || challengeAt(nowMs).vehicle !== 'lc26') nowMs += 7 * 86_400_000;
const week = challengeAt(nowMs);
/** A lap of the test week ran its fixed setup (the week, in January 2027, is one: `WeeklyChallenge.fixedSetup`) */
const FIXED = { fixedSetup: true as const };
const deps: BoardDeps = { db: fakeD1(schema), ghosts, eventRule: challengeProblem, now: () => nowMs };
const KEY_A = 'a'.repeat(43);
const KEY_B = 'b'.repeat(43);

type PostAnswer = { ok: boolean; rank?: number; total?: number; eventRank?: number; eventTotal?: number; eventError?: string; error?: string; notFaster?: boolean };
let ipCounter = 0;
const post = async (rec: unknown, driverKey: string | null = KEY_A, extra: Record<string, unknown> = {}, ip?: string) => {
  const res = await submitLap(
    deps,
    new Request('https://librecorsa.test/api/laps', {
      method: 'POST',
      body: JSON.stringify({ rec, ...(driverKey === null ? {} : { driverKey }), ...extra }),
      headers: { 'CF-Connecting-IP': ip ?? `10.0.${Math.floor(ipCounter / 250)}.${ipCounter++ % 250}` },
    })
  );
  return { status: res.status, body: res.body as PostAnswer };
};
type Row = { id: string; name: string; lapTimeMs: number; conditions: { assists: string; realism: string; surface: string; physicsVersion: number; input?: string } };
type ListAnswer = { laps: Row[]; total: number; physics: number[]; me: { rank: number; lap: Row; aboveMs: number | null } | null };
const list = async (query = '', physics = CURRENT) => {
  const res = await listLaps(deps, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${physics}${query}`));
  return { status: res.status, body: res.body as ListAnswer };
};
/** The real lap driven by someone else, a little slower or faster, under other conditions (defaults to full realism for open-board tests) */
const variant = (k: number, driverName: string, conditions: Partial<NonNullable<LapRecording['conditions']>> = {}): LapRecording => ({
  ...scaled(k),
  driverName,
  driverCode: driverName.slice(0, 3).toUpperCase(),
  conditions: { ...real.conditions!, realism: 'full', ...conditions },
});

async function main(): Promise<void> {
  {
    const res = await post(older);
    check('board: a lap without conditions is refused', res.status === 400 && !res.body.ok, res.body.error);
  }
  {
    const res = await post(scaled(0.95));
    check('board: a rescaled lap is refused', res.status === 400 && !res.body.ok, res.body.error);
  }
  {
    const res = await post(real, null);
    check('board: a lap without a driver key is refused', res.status === 400 && !res.body.ok, res.body.error);
  }
  {
    // `real` was driven with a moment on Casual -> ranks on the Casual leaderboard, NOT the default Full leaderboard
    const res = await post(real);
    check('board: a real casual lap is ranked on the casual board', res.status === 200 && res.body.ok && res.body.rank === 1 && res.body.total === 1, res.body.error ?? `rank ${res.body.rank}`);
  }
  {
    const def = (await list('&name=test%20driver')).body;
    check('board: default query is full realism only (casual lap stays off default board)', def.laps.length === 0 && def.total === 0 && def.me === null);
    const { body } = await list('&realism=casual&name=test%20driver');
    check('board: casual lap is listed on the casual board with what it was driven with', body.laps.length === 1 && body.laps[0].conditions.assists === 'assisted' && body.laps[0].conditions.realism === 'casual');
    check('board: the driver finds their own place on the casual board', body.me?.rank === 1 && body.total === 1);
    const ghost = ghosts.objects.get(`laps/${body.laps[0].id}.json`);
    check('board: the ghost is kept beside the row', ghost !== undefined && validateLapRecording(JSON.parse(ghost)) !== null);
  }
  {
    // The same driver, slower, on Full realism (no assists): another realism class, so it goes on the default Full board
    // while their faster Casual lap stays on the Casual board (never displacing Full!)
    const res = await post(variant(1.02, 'Test Driver', { assists: 'pro', realism: 'full' }));
    check('board: a slower full-realism lap is kept and ranks P1 of 1 on the full board', res.status === 200 && res.body.ok && res.body.rank === 1 && res.body.total === 1, res.body.error ?? JSON.stringify(res.body));
    const fullDef = (await list()).body;
    check('board: default board shows only the full-realism lap, not the faster casual lap', fullDef.laps.length === 1 && fullDef.total === 1 && fullDef.laps[0].conditions.realism === 'full' && fullDef.laps[0].conditions.assists === 'pro');
    // Same driver, slightly faster assisted lap still on Full realism -> driver still appears once on Full with their fastest Full lap
    const assistedFull = await post(variant(1.015, 'Test Driver', { assists: 'assisted', realism: 'full' }));
    const fullAfter = (await list()).body;
    check('board: a driver appears once on full, with their fastest full-realism lap', assistedFull.body.ok === true && fullAfter.laps.length === 1 && fullAfter.total === 1 && fullAfter.laps[0].conditions.assists === 'assisted' && fullAfter.laps[0].conditions.realism === 'full');
    const pro = (await list('&assists=pro')).body;
    check('board: narrowed to no assists on full, their no-assist full lap shows', pro.laps.length === 1 && pro.laps[0].conditions.assists === 'pro' && pro.laps[0].lapTimeMs > fullAfter.laps[0].lapTimeMs);
    const allRealisms = (await list('&realism=all')).body;
    check('board: realism=all combines all realisms when explicitly requested', allRealisms.laps.length === 1 && allRealisms.laps[0].conditions.realism === 'casual');
    check('board: an unknown filter value is refused', (await list('&assists=cheats')).status === 400 && (await list('&realism=arcade')).status === 400);
  }
  {
    const res = await post(variant(1.03, 'Test Driver', { assists: 'pro', realism: 'full' }));
    check('board: a slower lap of the same class is refused, marked as only not faster', res.status === 409 && !res.body.ok && res.body.notFaster === true, res.body.error);
    const before = ghosts.objects.size;
    const faster = await post(variant(1.01, 'Test Driver', { assists: 'pro', realism: 'full' }));
    check('board: a faster lap of the same class replaces it, ghost included', faster.body.ok === true && ghosts.objects.size === before, `${ghosts.objects.size} ghosts`);
  }
  {
    // Someone else, faster, no assists, Full realism
    const res = await post(variant(0.99, 'Quick Rival', { assists: 'pro', realism: 'full' }), KEY_B);
    check('board: a faster full-realism driver takes first on the full board', res.body.ok === true && res.body.rank === 1 && res.body.total === 2, res.body.error);
    // A faster Casual driver must NOT displace Quick Rival on the default Full board, and ranks within Casual!
    const KEY_CASUAL = 'z'.repeat(43);
    const casualWr = await post(variant(0.975, 'Casual Ace', { assists: 'assisted', realism: 'casual' }), KEY_CASUAL);
    check('board: uploading a faster casual lap ranks P1 on the casual board (total 2), not full', casualWr.status === 200 && casualWr.body.ok === true && casualWr.body.rank === 1 && casualWr.body.total === 2, JSON.stringify(casualWr.body));
    // A faster Standard realism driver also stays on the Standard board and never pollutes Full or Casual
    const KEY_STD = 'y'.repeat(43);
    const stdWr = await post(variant(0.98, 'Standard Ace', { assists: 'semi_pro', realism: 'standard' }), KEY_STD);
    check('board: uploading a standard lap ranks P1 on the standard board (total 1)', stdWr.status === 200 && stdWr.body.ok === true && stdWr.body.rank === 1 && stdWr.body.total === 1, JSON.stringify(stdWr.body));

    const { body } = await list('&name=Test%20Driver');
    check('board: fastest first on default full board, casual & standard excluded', body.laps.length === 2 && body.laps[0].name === 'Quick Rival' && body.laps[1].name === 'Test Driver' && body.laps.every((l) => l.conditions.realism === 'full'));
    check('board: the first driver is now second of two on full', body.me?.rank === 2 && body.total === 2);
    check('board: their place says the time of the place above', body.me?.aboveMs === body.laps[0].lapTimeMs, String(body.me?.aboveMs));
    const casualBoard = (await list('&realism=casual&name=Test%20Driver')).body;
    check('board: casual leaderboard ranks only casual laps (Casual Ace P1, Test Driver P2)', casualBoard.total === 2 && casualBoard.laps.map((l) => l.name).join(',') === 'Casual Ace,Test Driver' && casualBoard.me?.rank === 2, JSON.stringify(casualBoard.laps.map((l) => l.name)));
    const standardBoard = (await list('&realism=standard')).body;
    check('board: standard leaderboard ranks only standard laps (Standard Ace P1)', standardBoard.total === 1 && standardBoard.laps[0]?.name === 'Standard Ace');
    const top = (await list('&name=Quick%20Rival')).body;
    check('board: at the top there is no place above', top.me?.rank === 1 && top.me.aboveMs === null);
    const parse = (me: unknown) => parseRemoteBoard({ ...body, me }, 'rwanda_official_short', 'lc26', CURRENT, {});
    check(
      'board: the game reads the place above, and only a time faster than the player\'s own',
      parse(body.me)?.me?.aboveMs === body.laps[0].lapTimeMs &&
        parse({ ...body.me, aboveMs: undefined })?.me?.aboveMs === null &&
        parse({ ...body.me, aboveMs: body.me!.lap.lapTimeMs + 1 })?.me?.aboveMs === null &&
        parse({ ...body.me, aboveMs: 'x' })?.me?.rank === 2
    );
    const assisted = (await list('&assists=assisted&name=Test%20Driver')).body;
    check('board: narrowed to assisted laps on full, only the assisted full driver, first', assisted.laps.length === 1 && assisted.total === 1 && assisted.me?.rank === 1 && assisted.laps[0].conditions.realism === 'full');
  }
  {
    const res = await post(variant(0.985, '  test   DRIVER ', {}), KEY_B);
    check('board: a claimed name needs its key (case and spaces ignored)', res.status === 409 && !res.body.ok && res.body.notFaster === undefined, res.body.error);
    check('name key: outer spaces off, inner runs as one, lower case', driverNameKey('  Test \t Driver ') === 'test driver');
  }
  {
    // The weekly challenge: this week's circuit and car, its assists and realism, a dry track
    check('challenge: weeks run Monday to Monday (UTC), named by ISO week', isoWeekId(Date.UTC(2026, 10, 9)) === '2026-W46' && isoWeekId(Date.UTC(2026, 11, 28)) === '2026-W53' && isoWeekId(Date.UTC(2027, 0, 4)) === '2027-W01');
    const monday = Date.UTC(2026, 10, 9);
    check('challenge: one challenge from Monday 00:00 to Sunday 23:59', challengeAt(monday).id === '2026-W46' && challengeAt(monday + 7 * 86_400_000 - 1).id === '2026-W46' && challengeAt(monday - 1).id === '2026-W45' && challengeAt(monday).endsMs - challengeAt(monday).startsMs === 7 * 86_400_000);
    {
      // The weeks the home page's board lists: this week first, back to the first week, never one before it
      const soFar = challengesSoFar(Date.UTC(2026, 10, 25, 12));
      check('challenge: the weeks so far run newest first back to 2026-W46', soFar.map((w) => w.id).join(',') === '2026-W48,2026-W47,2026-W46' && soFar[2].trackId === 'dunsfold', soFar.map((w) => w.id).join(','));
      check('challenge: before the first week there are none, and the list is capped', challengesSoFar(monday - 1).length === 0 && challengesSoFar(Date.UTC(2030, 0, 1), 5).length === 5);
    }
    {
      // Which circuits a week may be on, and how circuits and cars are paired
      type Listed = { id: string; quality: string };
      const listed = JSON.parse(readFileSync(join(__dirname, '../../public/tracks/index.json'), 'utf8')) as Listed[];
      // Listed, and the project's own or a circuit made for a simulator: not one converted from a Sketchfab model
      const sketchfab = (id: string) => !['original', 'sim'].includes(listed.find((x) => x.id === id)?.quality ?? '');
      const offTrial = CHALLENGE_ROTATION.filter((c) => sketchfab(c.trackId));
      const offRace = CHALLENGE_ROTATION.filter((c) => sketchfab(c.race.trackId) || c.race.trackId === 'dunsfold');
      check('challenge: no week is on a circuit converted from a Sketchfab model', offTrial.length === 0, offTrial.map((c) => c.trackId).join(', '));
      check('challenge: no week\'s races are on such a circuit, or at Dunsfold', offRace.length === 0, offRace.map((c) => c.race.trackId).join(', '));
      const first = challengeAt(monday);
      check('challenge: the rotation starts the week of 9 November 2026 with the Liana at Dunsfold, a time trial only', first.trackId === 'dunsfold' && first.vehicle === 'liana' && first.race.trackId === 'rwanda_official' && first.race.vehicle === 'lc26' && challengeAt(monday - 1).trackId === CHALLENGE_ROTATION[CHALLENGE_ROTATION.length - 1].trackId);
      const elsewhere = CHALLENGE_ROTATION.filter((c) => c.race.trackId !== c.trackId || c.race.vehicle !== c.vehicle);
      check('challenge: only the Dunsfold weeks race on another circuit and car', elsewhere.length > 0 && elsewhere.every((c) => c.trackId === 'dunsfold'));
      type Kind = { id: string; type?: string };
      const climbs = CHALLENGE_ROTATION.filter((c) => (listed as Kind[]).find((x) => x.id === c.race.trackId)?.type === 'hillclimb');
      check('challenge: no week is on a hill climb', climbs.length === 0, climbs.map((c) => c.trackId).join(', '));
      // The weeks as they come, through the list and twice round again (from 2027-W01, weekly-challenge.ts REPEAT_FROM)
      const run = Array.from({ length: CHALLENGE_ROTATION.length * 3 }, (_, i) => challengeAt(monday + i * 7 * 86_400_000));
      const notPro = run.filter((c, i) => (c.assists === 'pro') !== (i % 4 === 3)).map((c) => c.id);
      check('challenge: every fourth week has no assists, also when the list goes round again', notPro.length === 0, notPro.slice(0, 3).join(', '));
      // A venue's layouts share the start of their id ("okayama", "okayama_piper")
      const venue = (id: string) => id.split('_')[0];
      const twice = run.slice(1).filter((c, i) => venue(c.trackId) === venue(run[i].trackId)).map((c) => `${c.id} ${c.trackId}`);
      check('challenge: no venue two weeks running, also when the list goes round again', twice.length === 0, twice.slice(0, 3).join(', '));
      const dunsfold = CHALLENGE_ROTATION.filter((c) => c.trackId === 'dunsfold');
      check('challenge: a Dunsfold week\'s races name no car', dunsfold.every((c) => c.race.car === undefined));
      const cars = new Set(CHALLENGE_ROTATION.map((c) => c.vehicle));
      const weekCars = ['lc26', 'lc25', 'lc-lmdh', 'audi-r8-hit', 'amg-gt3', 'mtr-496r', 'ligier-jsp4', 'copa-montana', 'liana', 'nissan-r33-jgtc', 'nissan-r32-jtcc', 'mx5-cup', 'fr35-2014', 'euronascar', 'mclaren-mp4-13', 'lc-gt3'];
      check('challenge: every car but the F1 team cars has its weeks', weekCars.every((v) => cars.has(v as never)) && cars.size === weekCars.length, [...cars].join(', '));
      check('challenge: a week\'s races are 3 to 14 laps (ten minutes or so on the shortest and the longest lap)', CHALLENGE_ROTATION.every((c) => c.race.laps >= 3 && c.race.laps <= 14), CHALLENGE_ROTATION.map((c) => c.race.laps).join(' '));
    }
    check('challenge: the next week is the next entry of the rotation', challengeAt(monday + 7 * 86_400_000).trackId === CHALLENGE_ROTATION[1].trackId && challengeAt(monday + 14 * 86_400_000).trackId === CHALLENGE_ROTATION[2].trackId);
    check('challenge: time left reads in days, hours, minutes', timeLeftLabel(week.endsMs, week.endsMs - 3 * 86_400_000 - 4 * 3_600_000) === '3 d 4 h' && timeLeftLabel(week.endsMs, week.endsMs - 5 * 60_000) === '5 min');
    const fit = variant(1.015, 'Weekly Hero', { assists: week.assists, realism: week.realism, compound: challengeCompound(week.vehicle), ...FIXED });
    check('challenge: a lap to the rules fits, one with other assists does not', fitsChallenge(fit, week) && !fitsChallenge(variant(1.015, 'x', { assists: 'assisted', realism: week.realism, compound: challengeCompound(week.vehicle) }), week) && !fitsChallenge({ ...fit, conditions: { ...fit.conditions!, surface: 'wet' } }, week));
    check('challenge: a lap on another tyre does not fit', !fitsChallenge({ ...fit, conditions: { ...fit.conditions!, compound: 'medium' } }, week) && challengeProblem({ ...fit, conditions: { ...fit.conditions!, compound: 'medium' } }, week.id, nowMs) !== null);

    const res = await post(fit, 'd'.repeat(43), { event: week.id });
    check('challenge: a lap to the rules goes on the week\'s board', res.body.ok === true && res.body.eventRank === 1 && res.body.eventTotal === 1 && res.body.eventError === undefined, res.body.error ?? res.body.eventError);
    const board = (await list(`&event=${week.id}&name=Weekly%20Hero`)).body;
    check('challenge: its board lists only challenge laps', board.laps.length === 1 && board.laps[0].name === 'Weekly Hero' && board.me?.rank === 1);
    check('challenge: the lap counts on its realism open board too', (await list(`&realism=${week.realism}&name=Weekly%20Hero`)).body.me !== null);

    const off = await post(variant(0.995, 'Weekly Hero', { assists: 'pro', realism: 'full' }), 'd'.repeat(43), { event: week.id });
    check('challenge: a lap not to the rules still counts on the open board, with the reason', off.body.ok === true && off.body.eventRank === undefined && typeof off.body.eventError === 'string', off.body.eventError);
    check('challenge: and stays off the week\'s board', (await list(`&event=${week.id}`)).body.total === 1);
    const late = await post(variant(1.01, 'Weekly Hero', { assists: week.assists, realism: week.realism, compound: challengeCompound(week.vehicle) }), 'd'.repeat(43), { event: '2020-W01' });
    check('challenge: a lap sent for a past week counts on the open board only', late.body.ok === true && late.body.eventError === 'That weekly challenge has ended', late.body.eventError);
    const junk = await post(variant(1.03, 'Weekly Hero', { assists: week.assists, realism: week.realism }), 'd'.repeat(43), { event: 'nope' });
    check('challenge: nothing to store and a bad event: refused with the reason', junk.status === 409 && junk.body.error === 'Unknown event', junk.body.error);

    // Permanent Middle Gear Lap Board (Suzuki Liana at Dunsfold, always active alongside the week's three trials)
    const active = activeChallenges(nowMs);
    check(
      'middle-gear: four active trials (the week\'s three + permanent Middle Gear Lap Board on Dunsfold / Liana fixed setup)',
      active.length === 4 && active.slice(0, 3).map((a) => a.id).join() === `${week.id},${week.id}-classic,${week.id}-stage` &&
        !active.slice(0, 3).some(isPermanentChallenge) && isPermanentChallenge(active[3]) &&
        active[3].id === MIDDLE_GEAR_CHALLENGE_ID && active[3].trackId === 'dunsfold' && active[3].vehicle === 'liana' &&
        active[3].fixedSetup === true && permanentChallengeById(MIDDLE_GEAR_CHALLENGE_ID)?.id === MIDDLE_GEAR_CHALLENGE_ID,
      active.map((a) => a.id).join(', ')
    );
    const lianaPhys = lapPhysicsVersion('liana', 'dunsfold');
    // The LC26's lap driven as slowly as the Liana gains speed (an LC26's acceleration is past the Liana's limit)
    const mgLap: LapRecording = {
      ...variant(1.01, 'Stig Cousin', { assists: MIDDLE_GEAR_CHALLENGE.assists, realism: MIDDLE_GEAR_CHALLENGE.realism, compound: 'soft', physicsVersion: lianaPhys }),
      ...(({ data, lapTimeMs, sectorTimesMs }) => ({ data, lapTimeMs, sectorTimesMs }))(slowed(2)),
      trackId: 'dunsfold',
      vehicle: 'liana',
    };
    check(
      'middle-gear: qualifying Dunsfold Liana lap matches Middle Gear at any date and posts to its permanent board',
      fitsChallenge(mgLap, MIDDLE_GEAR_CHALLENGE) &&
        challengeProblem(mgLap, MIDDLE_GEAR_CHALLENGE_ID, Date.UTC(2030, 5, 1)) === null &&
        challengeOf(mgLap, nowMs) === MIDDLE_GEAR_CHALLENGE_ID &&
        challengeOf(mgLap, Date.UTC(2026, 10, 11, 12), MIDDLE_GEAR_CHALLENGE_ID) === MIDDLE_GEAR_CHALLENGE_ID,
    );
    const mgDeps: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const mgPostReq = async (rec: LapRecording, driverKey: string, event: string) => {
      const res = await submitLap(
        mgDeps,
        new Request('https://librecorsa.test/api/laps', {
          method: 'POST',
          body: JSON.stringify({ rec, driverKey, event }),
          headers: { 'CF-Connecting-IP': `10.8.0.${ipCounter++ % 250}` },
        })
      );
      return { status: res.status, body: res.body as PostAnswer };
    };
    const mgPost = await mgPostReq(mgLap, 'e'.repeat(43), MIDDLE_GEAR_CHALLENGE_ID);
    const mgBoard = await listLaps(mgDeps, new URL(`https://librecorsa.test/api/laps?track=dunsfold&vehicle=liana&physics=${lianaPhys}&event=${MIDDLE_GEAR_CHALLENGE_ID}&name=Stig%20Cousin`));
    const mgBody = mgBoard.body as ListAnswer;
    check(
      'middle-gear: board API accepts and lists permanent event laps cleanly',
      mgPost.status === 200 && mgPost.body.ok && mgPost.body.eventRank === 1 && mgBody.total === 1 && mgBody.laps[0]?.name === 'Stig Cousin',
      mgPost.body.error ?? mgPost.body.eventError ?? `total=${mgBody.total}`
    );
    const mgWrongCar = await mgPostReq(variant(1.012, 'Wrong Car', { assists: 'semi_pro', realism: 'standard', compound: 'soft' }), 'f'.repeat(43), MIDDLE_GEAR_CHALLENGE_ID);
    check(
      'middle-gear: a lap in another car counts on open board only with eventError',
      mgWrongCar.body.ok === true && mgWrongCar.body.eventRank === undefined && mgWrongCar.body.eventError === CHALLENGE_MISS_TEXT.circuit,
      mgWrongCar.body.eventError
    );
    // The boards' launch week under Physics V4: realism is no rule. An honest V4 lap (always Full) under that week's rules,
    // and one on Middle Gear, is taken by the page and the server, though both name the Standard they were written with
    {
      const before = nowMs;
      nowMs = V4_LAUNCH_MS + 3_600_000;
      for (const [k, event] of [challengeAt(nowMs), MIDDLE_GEAR_CHALLENGE].entries()) {
        const honest: LapRecording = {
          ...slowed(2),
          trackId: event.trackId,
          vehicle: event.vehicle,
          driverName: `Launch Driver ${k}`,
          driverCode: 'LCH',
          conditions: lapConditionsNow({
            assists: event.assists, compound: challengeCompound(event.vehicle), lineWaterMm: 0, realism: 'full',
            vehicle: event.vehicle, trackId: event.trackId, fixedSetup: true, sim: 'v4', simRev: 7,
          }),
        };
        const sent = await post(honest, String(k + 1).repeat(43), { event: event.id });
        check(
          `launch: an honest V4 lap on ${event.id} is taken by the page and the server`,
          event.realism === 'standard' && fitsChallenge(honest, event) && challengeOf(honest, nowMs, event.id) === event.id && sent.body.ok === true && sent.body.eventError === undefined && sent.body.eventRank !== undefined,
          sent.body.error ?? sent.body.eventError ?? `rank ${sent.body.eventRank} of ${sent.body.eventTotal}`
        );
      }
      nowMs = before;
    }
    // Multi-trial localStorage challenge bests (both weekly and middle-gear kept independently)
    {
      const g = globalThis as { localStorage?: unknown };
      const store = new Map<string, string>();
      g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
      saveChallengeBest(week.id, 9, 91_000);
      saveChallengeBest(MIDDLE_GEAR_CHALLENGE_ID, 9, 104_500);
      saveChallengeBest(MIDDLE_GEAR_CHALLENGE_ID, 9, 106_000); // slower ignored
      const wBest = loadChallengeBest(week.id, 9);
      const mBest = loadChallengeBest(MIDDLE_GEAR_CHALLENGE_ID, 9);
      check('middle-gear: challenge bests remember both active trials independently', wBest === 91_000 && mBest === 104_500, `${wBest} / ${mBest}`);
      // The week's boards started again (a physics version, revision 8 to 9): the best from the board before holds back
      // no lap on the new one, and neither does one kept without its revision (from before bests were kept with it)
      saveChallengeBest(week.id, 8, 80_000);
      const onWeek = [loadChallengeBest(week.id, 8), loadChallengeBest(week.id, 9), loadChallengeBest(week.id, 1009), loadChallengeBest(week.id, undefined)];
      store.set('lc.challengeBest', JSON.stringify({ id: week.id, lapTimeMs: 80_000 }));
      const unkeptSingle = loadChallengeBest(week.id, 9);
      store.set('lc.challengeBest', JSON.stringify({ byId: { [week.id]: 80_000 } }));
      const unkeptById = loadChallengeBest(week.id, 9);
      delete g.localStorage;
      check(
        'a board started again: the challenge best from the one before, or kept without its revision, holds back no lap',
        onWeek.join() === '80000,91000,,' && unkeptSingle === null && unkeptById === null,
        `week ${onWeek.join(' / ')}, unkept ${unkeptSingle} / ${unkeptById}`
      );
    }
  }
  {
    // A lap of an older physics version (a tab left open from before the update) is refused: those boards are read only
    const V1 = boardPhysicsVersion(PHYSICS_VERSIONS[0].physics, 'lc26');
    const stale = variant(0.98, 'Old Timer', { physicsVersion: V1 });
    const res = await post(stale, 'c'.repeat(43));
    check('board: a lap of an older physics version is refused, its board read only', res.status === 409 && res.body.error === OLDER_PHYSICS, res.body.error);
    const claimed = await deps.db.prepare('SELECT COUNT(*) AS n FROM drivers WHERE name_key = ?').bind('old timer').first<{ n: number }>();
    check('board: and nothing of it is kept, not even a claim on the name', claimed?.n === 0 && (await list('', V1)).body.total === 0);

    // A V1 lap stored before the update stays on its board, read as it was
    const id = '00000000-0000-4000-8000-000000000001';
    await ghosts.put(`laps/${id}.json`, JSON.stringify(stale));
    await deps.db
      .prepare(
        'INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, input, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .bind(id, stale.trackId, stale.vehicle, V1, '', 'pro', 'full', 'dry', 'medium', null, 'old timer', 'Old Timer', 'OLD', stale.lapTimeMs, ...stale.sectorTimesMs, stale.recordedAt, nowMs)
      .run();
    const now = (await list()).body;
    check('board: the current one leaves it off, and lists both revisions', now.total === 3 && now.physics.join() === `${CURRENT},${V1}`, now.physics.join());
    check('board: the older board has it', (await list('', V1)).body.laps[0]?.name === 'Old Timer');
  }
  {
    // A GT lap from before the new tyres (src/lib/car-board-resets.ts), sent after them: on a board of its own
    const own: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const send = async (physicsVersion: number, key: string) => {
      const rec: LapRecording = { ...slowed(1.6), vehicle: 'amg-gt3', driverName: 'Gt Driver', driverCode: 'GTD', conditions: { ...real.conditions!, realism: 'full', physicsVersion } };
      const res = await submitLap(own, new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key }), headers: { 'CF-Connecting-IP': `10.8.0.${ipCounter++ % 250}` } }));
      return { status: res.status, body: res.body as PostAnswer };
    };
    const stale = await send(10, 'g'.repeat(43));
    check('car restart: a GT lap from before the new tyres is refused', stale.status === 409 && stale.body.error === OLDER_PHYSICS, stale.body.error);
    const fresh = await send(20, 'g'.repeat(43));
    check('car restart: a GT lap after them goes up', fresh.status === 200 && fresh.body.ok === true && fresh.body.rank === 1 && fresh.body.total === 1, fresh.body.error);
  }
  {
    // A circuit's boards start again on their own (src/lib/circuit-board-resets.ts): on a board of its own, so the counts
    // above stay as they are. Put in for these checks and taken out again
    const own: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const send = async (rec: LapRecording, key: string, extra: Record<string, unknown> = {}) => {
      const res = await submitLap(
        own,
        new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key, ...extra }), headers: { 'CF-Connecting-IP': `10.7.0.${ipCounter++ % 250}` } })
      );
      return { status: res.status, body: res.body as PostAnswer };
    };
    const read = async (query: string) => {
      const res = await listLaps(own, new URL(`https://librecorsa.test/api/laps?track=${TRACK}${query}`));
      return { status: res.status, body: res.body as ListAnswer & { current?: Record<string, number> } };
    };
    // Before the restart: a lap on the board as it was
    const before = await send(variant(0.99, 'Before Fix', { physicsVersion: CURRENT }), 'e'.repeat(43));
    RESETS[TRACK] = [{ physics: PHYSICS_VERSION, oldBoard: 'Old kerbs', why: 'a check' }];
    try {
      const NEW = lapPhysicsVersion('lc26', TRACK);
      const stale = await send(variant(0.98, 'Before Fix', { physicsVersion: CURRENT }), 'e'.repeat(43));
      check('circuit restart: a lap from before it is refused, its board read only', before.body.ok === true && stale.status === 409 && stale.body.error === OLDER_PHYSICS, stale.body.error);
      const rules = { assists: week.assists, realism: week.realism, compound: challengeCompound(week.vehicle), surface: 'dry' as const, ...FIXED };
      const after = await send(variant(1.0, 'After Fix', { ...rules, physicsVersion: NEW }), 'f'.repeat(43), { event: week.id });
      check('circuit restart: a lap on the restarted board goes up, to the week\'s board too', after.body.ok === true && after.body.rank === 1 && after.body.total === 1 && after.body.eventRank === 1, after.body.error ?? after.body.eventError);
      check(
        'circuit restart: the week\'s rules go by the restarted board',
        challengeProblem(variant(1.0, 'x', { ...rules, physicsVersion: NEW }), week.id, nowMs) === null && challengeProblem(variant(1.0, 'x', { ...rules, physicsVersion: CURRENT }), week.id, nowMs) !== null
      );
      await send(variant(1.01, 'After Fix', { assists: 'pro', realism: 'full', physicsVersion: NEW }), 'f'.repeat(43));
      const newBoard = (await read(`&vehicle=lc26&physics=${NEW}`)).body;
      const oldBoard = (await read(`&vehicle=lc26&physics=${CURRENT}`)).body;
      check(
        'circuit restart: one car\'s boards, before and after, each with its own laps',
        newBoard.laps.map((r) => r.name).join() === 'After Fix' && oldBoard.laps.map((r) => r.name).join() === 'Before Fix' && newBoard.physics.join() === `${NEW},${CURRENT}`,
        newBoard.physics.join()
      );
      const all = (await read('&vehicle=all')).body;
      const allOld = (await read('&vehicle=all&version=10')).body;
      check(
        'circuit restart: every car\'s board is the restarted one, and version=10 the one before it',
        all.laps.map((r) => r.name).join() === 'After Fix' && all.current?.lc26 === NEW && allOld.laps.map((r) => r.name).join() === 'Before Fix' && allOld.current?.lc26 === CURRENT
      );
      const asked = await Promise.all(['1010', '9', '8', '7', '1009', '1008', '1007', '2010'].map(async (v) => (await read(`&vehicle=all&version=${v}`)).status));
      check('circuit restart: a board the circuit never had is refused', asked.join() === '200,200,200,200,400,400,400,400', asked.join());
      const elsewhere = (await listLaps(own, new URL('https://librecorsa.test/api/laps?track=spielberg&vehicle=all&version=1010'))).status;
      check('circuit restart: and another circuit has no restarted board', elsewhere === 400);
    } finally {
      delete RESETS[TRACK];
    }
  }
  {
    let last = { status: 0, body: {} as PostAnswer };
    for (let i = 0; i < 31; i++) last = await post(older, KEY_A, {}, '10.9.9.9');
    check('board: upload 31 in an hour from one address is refused', last.status === 429, last.body.error);
  }
  {
    // Seven months later the claim has lapsed: a new key takes the name, and the old owner's laps go
    nowMs += 213 * 24 * 3600 * 1000;
    const res = await post(variant(1.028, 'Test Driver', { assists: 'pro', realism: 'full' }), KEY_B);
    check('board: a lapsed name can be claimed with a new key', res.body.ok === true, res.body.error);
    const { body } = await list('&name=Test%20Driver');
    check("board: the previous owner's laps went with the claim", body.me?.lap.lapTimeMs === variant(1.028, 'x').lapTimeMs && body.total === 3);
    const stored = (await deps.db.prepare('SELECT COUNT(*) AS n FROM laps').first<{ n: number }>())?.n;
    check('board: every row has its ghost and every ghost its row', ghosts.objects.size === stored, `${ghosts.objects.size} ghosts, ${stored} rows`);
  }
  {
    // Through the API: switched on and off; a page that says where a driver stands is never cached (a page anyone
    // may read is kept half a minute: verify-board-stats.ts)
    const env = { ONLINE_BOARD: 'on', BOARD_DB: deps.db, GHOSTS: ghosts } as unknown as Env;
    const api = (path: string, e: Env) => {
      const url = new URL(`https://librecorsa.org${path}`);
      return handleApi(new Request(url), e, url);
    };
    const listed = await api(`/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}&name=Test%20Driver`, env);
    const rows = ((await listed.json()) as ListAnswer).laps;
    check('api: GET /api/laps lists the board, never cached with a name', listed.status === 200 && rows.length === 3 && listed.headers.get('Cache-Control') === 'no-store');
    const ghost = await api(`/api/laps/${rows[0].id}`, env);
    check('api: GET /api/laps/<id> returns the ghost', ghost.status === 200 && validateLapRecording(await ghost.json()) !== null);
    check('api: an unknown lap is 404', (await api('/api/laps/00000000-0000-4000-8000-000000000000', env)).status === 404);
    check('api: the board switched off answers 404', (await api('/api/laps?track=rwanda_official_short&vehicle=lc26&physics=2', { ...env, ONLINE_BOARD: 'off' })).status === 404);
    check('api: no database bound: off', boardDeps({} as Env, () => null) === null);
  }

  {
    // Carrying the old Supabase board over (scripts/online/migrate-supabase-board.ts), onto an empty board
    const db = fakeD1(schema);
    const run = async (sql: string[]) => {
      for (const statement of sql) await db.prepare(statement).run();
    };
    const hash = (c: string) => c.repeat(64);
    const stamp = '2026-10-01T10:00:00Z';
    const oldDrivers: SupabaseDriver[] = [
      { name_key: 'mira tanaka', key_hash: hash('a'), claimed_at: stamp, last_seen: stamp },
      { name_key: 'jonas weber', key_hash: hash('b'), claimed_at: stamp, last_seen: stamp },
      { name_key: 'bad', key_hash: 'nope', claimed_at: stamp, last_seen: stamp },
    ];
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const oldLaps: SupabaseLap[] = [
      { id: id(1), rec: variant(1.0, 'Mira Tanaka', { assists: 'pro', realism: 'full' }), created_at: stamp },
      { id: id(2), rec: variant(1.01, 'Jonas Weber', {}), created_at: stamp },
      { id: id(3), rec: older, created_at: stamp },
      { id: id(4), rec: variant(1.02, 'Nobody Claimed', {}), created_at: stamp },
      { id: id(5), rec: scaled(0.9), created_at: stamp },
    ];
    const plan = planImport(oldLaps, oldDrivers, new Map());
    check('migration: valid laps under claimed names are carried over, the rest left out with a reason', plan.laps === 2 && plan.drivers === 2 && plan.ghosts.size === 2 && Object.values(plan.skipped).reduce((a, b) => a + b, 0) === 4, JSON.stringify(plan.skipped));
    await run(plan.sql);
    await run(plan.sql);
    const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
    check('migration: running it twice writes each row once', (await count('laps')) === 2 && (await count('drivers')) === 2);
    const mira = await db.prepare("SELECT key_hash FROM drivers WHERE name_key = 'mira tanaka'").first<{ key_hash: string }>();
    check('migration: a name keeps the hash of its key', mira?.key_hash === hash('a'));
    const migrated: BoardDeps = { db, ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const listed = (await listLaps(migrated, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}&name=Mira%20Tanaka`))).body as ListAnswer;
    check('migration: the carried-over laps show on the new board', listed.total === 2 && listed.laps[0].name === 'Mira Tanaka' && listed.me?.rank === 1);

    // Later: the driver went faster on the old board from a browser still on the old game; someone else took a name here
    const again = planImport(
      [{ id: id(6), rec: variant(0.99, 'Mira Tanaka', { assists: 'pro', realism: 'full' }), created_at: stamp }, { id: id(7), rec: variant(1.03, 'Mira Tanaka', { assists: 'pro', realism: 'full' }), created_at: stamp }, oldLaps[1]],
      oldDrivers.slice(0, 2),
      new Map([['mira tanaka', hash('a')], ['jonas weber', hash('f')]]),
    );
    await run(again.sql);
    const best = await db.prepare("SELECT id, lap_time_ms FROM laps WHERE name_key = 'mira tanaka'").all<{ id: string; lap_time_ms: number }>();
    check('migration: a second run keeps the faster lap of a driver and class', best.results.length === 1 && best.results[0].id === id(6), best.results.map((r) => r.id).join());
    check('migration: a name claimed by someone else on the new board keeps its new owner', again.drivers === 1 && again.laps === 2 && again.skipped['lap under a name claimed by someone else on the new board'] === 1, JSON.stringify(again.skipped));
  }

  // Names: the filter, and a rename that takes the driver's laps and race results along -----------------------------
  {
    const raceSchema = readFileSync(join(__dirname, '../../cloudflare/migrations/0002_race_results.sql'), 'utf8');
    // Back in the week of the test lap's challenge (the checks above moved the clock on)
    const weekNow = week.startsMs + 2 * 86_400_000;
    const r: BoardDeps = { db: fakeD1(`${schema}\n${raceSchema}`), ghosts: fakeR2(), eventRule: challengeProblem, now: () => weekNow };
    let ip = 0;
    const req = (path: string, body: unknown) =>
      new Request(`https://librecorsa.test${path}`, { method: 'POST', body: JSON.stringify(body), headers: { 'CF-Connecting-IP': `10.9.${Math.floor(ip / 250)}.${ip++ % 250}` } });
    const upload = async (rec: LapRecording, driverKey = KEY_A) => {
      const a = await submitLap(r, req('/api/laps', { rec, driverKey, event: week.id }));
      return { status: a.status, body: a.body as PostAnswer & { taken?: boolean } };
    };
    const rename = async (from: string, to: string, driverKey = KEY_A, code?: string) => {
      const a = await renameDriver(r, req('/api/drivers/rename', { from, to, driverKey, ...(code ? { code } : {}) }));
      return { status: a.status, body: a.body as { ok: boolean; moved?: number; error?: string; taken?: boolean } };
    };
    const rows = async () =>
      (await r.db.prepare('SELECT driver_name AS name, driver_code AS code, name_key AS k, lap_time_ms AS t, event, assists FROM laps ORDER BY event, lap_time_ms').all<{ name: string; code: string; k: string; t: number; event: string; assists: string }>()).results;
    // A lap of this week's challenge: it goes on the open board and the week's
    const fit = (k: number, name: string) => variant(k, name, { assists: week.assists, realism: week.realism, compound: challengeCompound('lc26'), surface: 'dry', ...FIXED });

    const bad = await upload(fit(1, 'Big Dick 9'));
    check('names: a lap under a name the filter refuses is turned down', bad.status === 400 && bad.body.error === 'Pick another name' && (await rows()).length === 0, bad.body.error);
    const first = await upload(fit(1.01, 'Apex Falcon 27'));
    await upload(variant(1.02, 'Apex Falcon 27', { assists: 'pro', realism: 'full' }));
    await r.db
      .prepare("INSERT INTO race_cars (race_id, position, name_key, name, code, laps, dnf, grid) VALUES ('race-1', 1, 'apex falcon 27', 'Apex Falcon 27', 'FAL', 5, 0, 2)")
      .run();
    check('names: a made-up name posts on both boards', first.body.ok === true && first.body.eventRank === 1 && (await rows()).length === 3, first.body.error ?? first.body.eventError);

    const moved = await rename('Apex Falcon 27', 'Mira Tanaka', KEY_A, 'MIR');
    const after = await rows();
    const race = await r.db.prepare("SELECT name, code, name_key FROM race_cars WHERE race_id = 'race-1'").first<{ name: string; code: string; name_key: string }>();
    const oldClaim = await r.db.prepare("SELECT 1 AS x FROM drivers WHERE name_key = 'apex falcon 27'").first();
    check(
      'names: a rename moves every lap (open and challenge) and race result to the new name, and frees the old one',
      moved.body.ok === true && moved.body.moved === 3 && after.every((l) => l.name === 'Mira Tanaka' && l.k === 'mira tanaka' && l.code === 'MIR') && race?.name === 'Mira Tanaka' && race.code === 'MIR' && race.name_key === 'mira tanaka' && oldClaim === null,
      `${moved.body.error ?? `${moved.body.moved} moved`}: ${after.map((l) => l.name).join(', ')}`
    );
    const list = (await listLaps(r, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}&name=Mira%20Tanaka`))).body as ListAnswer;
    check('names: the board lists the driver once, under the new name', list.total === 1 && list.laps[0].name === 'Mira Tanaka' && list.me?.rank === 1);

    const freed = await upload(fit(1.04, 'Apex Falcon 27'), KEY_B);
    const theirs = (await rows()).filter((l) => l.k === 'apex falcon 27');
    check('names: the freed name can be taken by someone else, with none of the old laps', freed.body.ok === true && theirs.length === 2 && theirs.every((l) => l.t > after[0].t), `${theirs.length} rows`);

    const taken = await rename('Mira Tanaka', 'apex  FALCON 27');
    check('names: a name someone else holds is refused, and nothing moves', taken.status === 409 && taken.body.taken === true && (await rows()).filter((l) => l.k === 'mira tanaka').length === 3, taken.body.error);
    const stranger = await rename('Mira Tanaka', 'Sneaky Name', KEY_B);
    check('names: renaming from a name another key holds claims the new one but moves nothing', stranger.body.ok === true && stranger.body.moved === 0 && (await rows()).filter((l) => l.k === 'mira tanaka').length === 3);
    const rude = await rename('Mira Tanaka', 'sh1t driver');
    check('names: a rename to a name the filter refuses is turned down', rude.status === 400 && rude.body.error === 'Pick another name');

    // The same driver had raced under a second name too: renaming back keeps the fastest lap of each class
    await upload(fit(0.98, 'Second Name'));
    const merge = await rename('Second Name', 'Mira Tanaka');
    const mine = (await rows()).filter((l) => l.k === 'mira tanaka');
    const classes = new Set(mine.map((l) => `${l.event}|${l.assists}`));
    check('names: renaming onto a name the driver already holds keeps one lap per class, the fastest', merge.body.ok === true && classes.size === mine.length && mine.length === 3 && Math.min(...mine.map((l) => l.t)) === Math.min(...(await rows()).filter((l) => l.k === 'mira tanaka').map((l) => l.t)), `${mine.length} rows, ${classes.size} classes`);
    const fastest = mine.filter((l) => l.assists === week.assists);
    check('names: the merged laps are the faster ones', fastest.every((l) => l.t === Math.round(real.lapTimeMs * 0.98) || Math.abs(l.t - real.lapTimeMs * 0.98) < 5), fastest.map((l) => l.t).join());

    const cased = await rename('Mira Tanaka', 'MIRA tanaka');
    check('names: a change of letter case only rewrites how the name shows', cased.body.ok === true && (await rows()).filter((l) => l.k === 'mira tanaka').every((l) => l.name === 'MIRA tanaka'));

    const realNames = ['Daniel Johansson', 'Gabrius78', 'Cockburn', 'Dickens', 'Hancock', 'Scunthorpe', 'Therapist Joe', 'Nazir', 'Niger Delta', 'Sikora', 'Amina', 'Titan', 'Spicer', 'Şükrü Ağaoğlu', 'İsmail'];
    const caught = realNames.filter((n) => nameProblem(n) !== null);
    check('names: real names tried pass the filter', caught.length === 0, caught.join(', '));
    const rudeNames = ['F.u.u.c.k', 'a$$', 'Big Dicks', 'Orospu Çocuğu', 'AMK', 'amına koyayım', 'LibreCorsa', 'Libre Corsa', 'Admin'];
    const missed = rudeNames.filter((n) => nameProblem(n) === null);
    check('names: spelled with symbols, spaces, repeats or Turkish letters, refused names are still caught', missed.length === 0, missed.join(', '));
  }

  {
    // What drove the lap, on a board of its own: kept with the row, never part of its class
    const own: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const send = async (rec: LapRecording, key: string) =>
      (await submitLap(own, new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key }), headers: { 'CF-Connecting-IP': `10.9.0.${ipCounter++ % 250}` } }))).body as PostAnswer;
    const rows = async () =>
      ((await listLaps(own, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}`))).body as ListAnswer).laps;
    const wheel = await send(variant(1.02, 'Wheel Driver', { input: 'wheel' }), KEY_A);
    const bare = await send(variant(1.03, 'Old Build', { input: undefined }), KEY_B);
    let laps = await rows();
    check('input: stored and listed with the lap', wheel.ok && laps.find((l) => l.name === 'Wheel Driver')?.conditions.input === 'wheel');
    check('input: a lap without one is taken, listed without one', bare.ok && laps.some((l) => l.name === 'Old Build' && !('input' in l.conditions)));
    const pad = await send(variant(1.01, 'Wheel Driver', { input: 'controller' }), KEY_A);
    laps = await rows();
    const mine = laps.filter((l) => l.name === 'Wheel Driver');
    check('input: another device in the same class replaces the row, not a second one', pad.ok && mine.length === 1 && mine[0].conditions.input === 'controller', `${mine.length} rows`);
    const slower = await send(variant(1.03, 'Wheel Driver', { input: 'touch' }), KEY_A);
    laps = await rows();
    check('input: a slower lap on another device is refused as not faster', slower.notFaster === true && laps.find((l) => l.name === 'Wheel Driver')?.conditions.input === 'controller');
  }

  {
    // Shared setups attached to laps (#148): sanitized on upload, flagged `hasSetup` on rows, preserved in R2 ghost JSON
    const own: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const post = async (rec: unknown, key: string) =>
      submitLap(own, new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key }), headers: { 'CF-Connecting-IP': `10.10.0.${ipCounter++ % 250}` } }));
    const withSetup: LapRecording = {
      ...variant(1.01, 'Setup Sharer'),
      setup: {
        v: 1,
        vehicle: 'lc26',
        name: 'Unmoderated Name',
        aero: 'low_downforce',
        compound: 'soft',
        chassis: { frontWingClicks: 999, rearWingClicks: -3, rideHeightFrontMm: -15 },
        tuner: { brakeBiasPct: 54.5, tcSlipAngleLevel: 12 },
      },
    };
    const posted = await post(withSetup, KEY_A);
    const listRes = (await listLaps(own, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}`))).body as { laps: Array<{ id: string; name: string; hasSetup?: boolean }> };
    const row = listRes.laps.find((l) => l.name === 'Setup Sharer');
    const storedText = row ? await (await own.ghosts.get(`laps/${row.id}.json`))?.text() : null;
    const storedLap = storedText ? validateLapRecording(JSON.parse(storedText)) : null;
    check(
      'setup: uploaded lap flags hasSetup on board row, strips server name, and clamps to car sheet in R2 JSON',
      posted.status === 200 &&
        row?.hasSetup === true &&
        storedLap?.setup?.name === undefined &&
        storedLap?.setup?.aero === 'low_downforce' &&
        storedLap?.setup?.chassis?.frontWingClicks === 25 &&
        storedLap?.setup?.chassis?.rearWingClicks === -3 &&
        storedLap?.setup?.chassis?.rideHeightFrontMm === -5 &&
        storedLap?.setup?.tuner?.tcSlipAngleLevel === undefined,
      `status=${posted.status} hasSetup=${String(row?.hasSetup)} name=${String(storedLap?.setup?.name)} fw=${String(storedLap?.setup?.chassis?.frontWingClicks)} rhF=${String(storedLap?.setup?.chassis?.rideHeightFrontMm)}`,
    );

    const mismatched = await post({ ...variant(1.02, 'Wrong Car'), setup: { v: 1, vehicle: 'amg-gt3', aero: 'balanced' } }, KEY_B);
    check('setup: setup for a different vehicle is refused on upload', mismatched.status === 400);

    // Unknown/future setup schema (e.g. v: 2) is dropped gracefully rather than refusing a valid PB lap
    const futureSetup = await post({ ...variant(1.02, 'Future Client'), setup: { v: 2, vehicle: 'lc26', aero: 'balanced' } }, KEY_B);
    check('setup: future/unrecognised setup schema is dropped without refusing a valid lap', futureSetup.status === 200);

    // Pre-0009 database (without has_setup column) still accepts uploads with setups cleanly (zero-downtime deploy)
    const pre0009 = ['0001_lap_boards.sql', '0007_lap_input.sql'].map((f) => readFileSync(join(__dirname, '../../cloudflare/migrations', f), 'utf8')).join('\n');
    const oldDeps: BoardDeps = { db: fakeD1(pre0009), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const oldPost = await submitLap(oldDeps, new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec: withSetup, driverKey: KEY_A }), headers: { 'CF-Connecting-IP': '10.10.1.1' } }));
    check('setup: pre-0009 schema without has_setup column still stores lap cleanly', oldPost.status === 200);
  }

  // --- Mod content stays off the boards (src/lib/mods) ---
  {
    const rec = lap as LapRecording;
    check('mods: a lap of the game\'s own car and circuit goes on the boards', lapGoesOnBoards(rec));
    check('mods: a lap marked mod (a mod car) does not', !lapGoesOnBoards({ ...rec, mod: true }));
    check('mods: nor one on a mod circuit, mark or not', !lapGoesOnBoards({ ...rec, trackId: 'mod:jdoe.pack/ring' }));
    check('mods: the mark survives a save and reload', validateLapRecording({ ...rec, mod: true })?.mod === true && validateLapRecording(rec)?.mod === undefined);
    const madeUp = checkLap({ ...rec, trackId: 'made_up_circuit' });
    check('mods: the server refuses a lap on a circuit the game does not ship', !madeUp.ok && /Unknown circuit/.test(madeUp.error), madeUp.ok ? 'accepted' : madeUp.error);
    const marked = checkLap({ ...rec, mod: true });
    check('mods: and a lap marked mod', !marked.ok && /mod/.test(marked.error), marked.ok ? 'accepted' : marked.error);
    check('mods: a lap on a shipped circuit still passes the server check', checkLap(rec).ok);
  }

  // --- Damage on each lap (migration 0022): on, off or unknown; unknown never reads as on ---
  {
    const dmgPost = async (d: BoardDeps, rec: LapRecording, key: string, ip: string) =>
      submitLap(d, new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key }), headers: { 'CF-Connecting-IP': ip } }));
    const dmgList = async (d: BoardDeps, query = '') => {
      const res = await listLaps(d, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}${query}`));
      return { status: res.status, body: res.body as ListAnswer & { error?: string } };
    };
    const full = { assists: 'pro' as const, realism: 'full' as const };
    const on = variant(1.02, 'Damage On', { ...full, damage: true });
    const off = variant(1.01, 'Damage Off', { ...full, damage: false });
    const { damage: _unsaid, ...unsaidConditions } = { ...real.conditions!, ...full };
    const unsaid: LapRecording = { ...variant(1.0, 'Old Game'), conditions: unsaidConditions };
    const db = fakeD1(schema);
    const d: BoardDeps = { db, ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const stored = [
      await dmgPost(d, on, 'c'.repeat(43), '10.20.0.1'),
      await dmgPost(d, off, 'd'.repeat(43), '10.20.0.2'),
      await dmgPost(d, unsaid, 'e'.repeat(43), '10.20.0.3'),
    ];
    check('damage: laps with damage on, off and unsaid all go on the board', stored.every((r) => r.status === 200), stored.map((r) => r.status).join('/'));
    const cols = (await db.prepare('SELECT name_key, damage FROM laps ORDER BY name_key').all<{ name_key: string; damage: number | null }>()).results;
    check('damage: stored as 1, 0 and NULL', cols.map((r) => `${r.name_key}=${r.damage}`).join(',') === 'damage off=0,damage on=1,old game=null', cols.map((r) => `${r.name_key}=${r.damage}`).join(','));
    const all = (await dmgList(d)).body;
    const said = Object.fromEntries(all.laps.map((l) => [l.name, (l.conditions as { damage?: boolean }).damage]));
    check('damage: the board says on, off, and nothing for unknown', all.total === 3 && said['Damage On'] === true && said['Damage Off'] === false && !('damage' in (all.laps.find((l) => l.name === 'Old Game')?.conditions ?? {})), JSON.stringify(said));
    const onOnly = (await dmgList(d, '&damage=1&name=old%20game')).body;
    check('damage: damage=1 keeps only laps with damage on (unknown is not on)', onOnly.total === 1 && onOnly.laps.length === 1 && onOnly.laps[0].name === 'Damage On' && onOnly.me === null, onOnly.laps.map((l) => l.name).join(','));
    // The menu's default board, every car's: the filter holds there too
    const everyCar = (await listLaps(d, new URL('https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=all&damage=1'))).body as ListAnswer;
    check('damage: damage=1 on every car\'s board too', everyCar.total === 1 && everyCar.laps.map((l) => l.name).join(',') === 'Damage On', everyCar.laps.map((l) => l.name).join(','));
    for (const bad of ['0', 'yes', 'true']) {
      const r = await dmgList(d, `&damage=${bad}`);
      check(`damage: damage=${bad} is refused`, r.status === 400 && r.body.error === 'Unknown filter value', `${r.status} ${r.body.error ?? ''}`);
    }
    check('damage: an empty damage= is no filter', (await dmgList(d, '&damage=')).body.total === 3);
    // Damage is not part of a lap's class: a faster lap with damage off takes the place of a slower one with it on
    const faster = await dmgPost(d, variant(1.005, 'Damage On', { ...full, damage: false }), 'c'.repeat(43), '10.20.0.4');
    const after = (await dmgList(d, '&damage=1')).body;
    check('damage: one lap per driver and class, the fastest, whatever its damage', faster.status === 200 && after.total === 0, `${faster.status}, ${after.total} on the damage board`);

    // A board before migration 0022 (a rolling deploy): it takes laps and answers the filter with an empty board
    const pre0022 = schema.replace(readFileSync(join(__dirname, '../../cloudflare/migrations/0022_lap_damage.sql'), 'utf8'), '');
    const oldDb = fakeD1(pre0022);
    const old: BoardDeps = { db: oldDb, ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const oldStored = await dmgPost(old, on, 'c'.repeat(43), '10.20.1.1');
    check('damage: a board without the column still takes a lap with damage on', oldStored.status === 200, String(oldStored.status));
    const oldFilter = await dmgList(old, '&damage=1');
    check('damage: and answers the damage filter with an empty board', oldFilter.status === 200 && oldFilter.body.total === 0 && oldFilter.body.laps.length === 0, `${oldFilter.status} ${oldFilter.body.total}`);
    // Then migrated: the lap stored before reads as unknown, never as on
    await oldDb.prepare(readFileSync(join(__dirname, '../../cloudflare/migrations/0022_lap_damage.sql'), 'utf8').replace(/^--.*$/gm, '').trim()).run();
    const migrated = (await dmgList(old)).body;
    check('damage: after the migration an older lap reads as unknown', migrated.total === 1 && !('damage' in migrated.laps[0].conditions), JSON.stringify(migrated.laps[0]?.conditions));
    check('damage: and the damage filter leaves it out', (await dmgList(old, '&damage=1')).body.total === 0);

    // The game's side: the filter and the saved toggles
    const row = (damage?: boolean) => ({ ...all.laps[0], trackId: 'rwanda_official_short', vehicle: 'lc26', code: 'DMG', sectorTimesMs: [1, 1, 1], recordedAt: nowMs, conditions: { ...all.laps[0].conditions, damage } });
    const fits = () => true;
    check('damage: the game keeps a lap with damage on under the filter', parseBoardEntry(row(true), 'rwanda_official_short', fits, { damage: true })?.conditions?.damage === true);
    check('damage: and leaves out laps with damage off or unknown', parseBoardEntry(row(false), 'rwanda_official_short', fits, { damage: true }) === null && parseBoardEntry(row(undefined), 'rwanda_official_short', fits, { damage: true }) === null);
    check('damage: without the filter every lap stays', parseBoardEntry(row(undefined), 'rwanda_official_short', fits, {}) !== null);
    check('damage: the toggle is saved and read back', parseBoardFilterPrefs({ damageOnly: true }).damageOnly && !parseBoardFilterPrefs({ noAssists: true, wetOnly: true }).damageOnly);
    check('damage: off by default', DEFAULT_BOARD_FILTER_PREFS.damageOnly === false && parseBoardFilterPrefs(null).damageOnly === false && parseBoardFilterPrefs({ damageOnly: 'yes' }).damageOnly === false);
  }

  // Driver key import & POST /api/drivers/lookup (#227) ------------------------------------------------------------
  {
    const raceSchema = readFileSync(join(__dirname, '../../cloudflare/migrations/0002_race_results.sql'), 'utf8');
    const accountsBoardSchema = readFileSync(join(__dirname, '../../cloudflare/migrations/0011_accounts.sql'), 'utf8');
    let lookupNow = week.startsMs + 2 * 86_400_000;
    const db = fakeD1(`${schema}\n${raceSchema}\n${accountsBoardSchema}`);
    const deps: BoardDeps = { db, ghosts: fakeR2(), eventRule: challengeProblem, now: () => lookupNow };
    const env = { BOARD_DB: db, GHOSTS: deps.ghosts, ONLINE_BOARD: 'on' } as unknown as Env;
    let ip = 1;
    const postJson = (path: string, body: unknown) =>
      new Request(`https://librecorsa.test${path}`, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `10.12.0.${ip++}` },
      });
    type LookupBody = { ok: boolean; name?: string | null; code?: string | null; nameKey?: string | null; error?: string };
    const lookup = async (body: unknown) => {
      const a = await lookupDriver(deps, postJson('/api/drivers/lookup', body));
      return { status: a.status, body: a.body as LookupBody };
    };

    const empty = await lookup({ driverKey: KEY_A });
    check(
      'driver key lookup: unclaimed key returns null identity',
      empty.status === 200 && empty.body.ok === true && empty.body.name === null && empty.body.code === null && empty.body.nameKey === null,
    );

    // Upload a lap as BlazinG with custom code BLZ
    const blazingLap: LapRecording = { ...variant(1.01, 'BlazinG'), driverCode: 'BLZ' };
    const posted = await submitLap(deps, postJson('/api/laps', { rec: blazingLap, driverKey: KEY_A }));
    check('driver key lookup: test lap uploaded under BlazinG', posted.status === 200);

    const foundViaApi = await handleApi(postJson('/api/drivers/lookup', { driverKey: KEY_A }), env, new URL('https://librecorsa.test/api/drivers/lookup'));
    const foundText = await foundViaApi.text();
    const foundBody = JSON.parse(foundText) as LookupBody;
    check(
      'driver key lookup: POST /api/drivers/lookup recovers exact cased name & code with no-store and no private fields',
      foundViaApi.status === 200 &&
        foundViaApi.headers.get('Cache-Control') === 'no-store' &&
        foundBody.ok === true &&
        foundBody.name === 'BlazinG' &&
        foundBody.code === 'BLZ' &&
        foundBody.nameKey === 'blazing' &&
        !foundText.includes('key_hash') &&
        !foundText.includes(KEY_A) &&
        !foundText.includes('claimed_at') &&
        !foundText.includes('last_seen'),
      foundText,
    );

    // If the key also later claimed a generated name (e.g. uploaded before the fix), a file hinting BlazinG still resolves BlazinG
    lookupNow += 60_000;
    await submitLap(deps, postJson('/api/laps', { rec: { ...variant(1.02, 'Wild Orca 62'), driverCode: 'ORC' }, driverKey: KEY_A }));
    const hinted = await lookup({ driverKey: KEY_A, name: 'BlazinG' });
    const unhinted = await lookup({ driverKey: KEY_A });
    check(
      'driver key lookup: hint prefers still-owned name from key file; without hint picks most recently seen',
      hinted.body.name === 'BlazinG' && hinted.body.code === 'BLZ' && unhinted.body.name === 'Wild Orca 62' && unhinted.body.code === 'ORC',
      `hinted=${hinted.body.name}/${hinted.body.code} unhinted=${unhinted.body.name}/${unhinted.body.code}`,
    );

    // After renaming BlazinG -> BlazePro (with an older key file still saying BlazinG), lookup resolves the new name
    lookupNow += 60_000;
    await renameDriver(deps, postJson('/api/drivers/rename', { from: 'BlazinG', to: 'BlazePro', code: 'BZP', driverKey: KEY_A }));
    const afterRename = await lookup({ driverKey: KEY_A, name: 'BlazinG' });
    check(
      'driver key lookup: stale hint name after rename falls back to the active claimed name',
      afterRename.body.name === 'BlazePro' && afterRename.body.code === 'BZP' && afterRename.body.nameKey === 'blazepro',
      JSON.stringify(afterRename.body),
    );

    // Driver with only race_cars (no laps) still resolves display name & code
    const keyRace = 'r'.repeat(43);
    const raceHash = await sha256Hex(keyRace);
    await db.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('racer only', ?, ?, ?)").bind(raceHash, lookupNow, lookupNow).run();
    await db.prepare("INSERT INTO race_cars (race_id, position, name_key, name, code, laps, dnf, grid) VALUES ('r-lookup', 1, 'racer only', 'Racer Only', 'RCR', 5, 0, 1)").run();
    const fromRace = await lookup({ driverKey: keyRace });
    check(
      'driver key lookup: falls back to race_cars when driver has no laps',
      fromRace.body.name === 'Racer Only' && fromRace.body.code === 'RCR' && fromRace.body.nameKey === 'racer only',
    );

    // Claim with neither laps nor race_cars returns nameKey only so client can preserve file casing
    const keyClaimOnly = 'c'.repeat(43);
    await renameDriver(deps, postJson('/api/drivers/rename', { from: '', to: 'Fresh Claim', driverKey: keyClaimOnly }));
    const claimOnly = await lookup({ driverKey: keyClaimOnly });
    check(
      'driver key lookup: claim without laps or races returns name=null and canonical nameKey',
      claimOnly.body.ok === true && claimOnly.body.name === null && claimOnly.body.code === null && claimOnly.body.nameKey === 'fresh claim',
    );

    // Account-linked second key resolves the account's name and never lapses
    const keyAcct1 = '1'.repeat(43);
    const keyAcct2 = '2'.repeat(43);
    const h1 = await sha256Hex(keyAcct1);
    const h2 = await sha256Hex(keyAcct2);
    await db.prepare("INSERT INTO account_keys (key_hash, account_id, label, added_at) VALUES (?, 'acct-1', 'Old PC', ?), (?, 'acct-1', 'New PC', ?)").bind(h1, lookupNow, h2, lookupNow).run();
    await submitLap(deps, postJson('/api/laps', { rec: { ...variant(1.01, 'Acct Driver'), driverCode: 'ACT' }, driverKey: keyAcct1 }));
    // Jump past 6 months: unlinked claims lapse, account claims survive
    lookupNow += 200 * 86_400_000;
    const lapsed = await lookup({ driverKey: keyClaimOnly });
    const survived = await lookup({ driverKey: keyAcct2 });
    check(
      'driver key lookup: lapsed unlinked claim returns null while account-linked key still resolves',
      lapsed.body.nameKey === null && survived.body.name === 'Acct Driver' && survived.body.code === 'ACT',
      `lapsed=${JSON.stringify(lapsed.body)} survived=${JSON.stringify(survived.body)}`,
    );

    // Pre-0002 / pre-0011 minimal schema (no account_id, no race_cars) works cleanly
    const minDb = fakeD1(schema);
    const minDeps: BoardDeps = { db: minDb, ghosts: fakeR2(), eventRule: challengeProblem, now: () => week.startsMs + 2 * 86_400_000 };
    await minDb.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('old db', ?, ?, ?)").bind(await sha256Hex(KEY_B), minDeps.now(), minDeps.now()).run();
    const minAns = await lookupDriver(minDeps, postJson('/api/drivers/lookup', { driverKey: KEY_B }));
    const minBody = minAns.body as LookupBody;
    check('driver key lookup: works on pre-0002/pre-0011 schema without race_cars or account_id', minAns.status === 200 && minBody.nameKey === 'old db' && minBody.name === null);

    // Bad inputs and board-off gate
    const badKey = await lookup({ driverKey: 'short' });
    const offRes = await handleApi(postJson('/api/drivers/lookup', { driverKey: KEY_A }), { ...env, ONLINE_BOARD: 'off' }, new URL('https://librecorsa.test/api/drivers/lookup'));
    check('driver key lookup: rejects malformed key (400) and respects ONLINE_BOARD=off (404)', badKey.status === 400 && offRes.status === 404);

    // Client key import + profile restoration (#227)
    const store = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    try {
      const makeFile = (obj: unknown) =>
        new File([JSON.stringify(obj)], 'librecorsa-driver-key.json', { type: 'application/json' });
      const imp = await importDriverKeyFile(makeFile({ type: 'librecorsa-driver-key', version: 1, name: 'BlazinG', key: KEY_A }));
      check(
        'driver key client: imports v1 file, saves key to localStorage, and returns saved name',
        imp.ok === true && imp.name === 'BlazinG' && imp.code === '' && loadDriverKey() === KEY_A,
      );
      const impWithCode = await importDriverKeyFile(makeFile({ type: 'librecorsa-driver-key', version: 1, name: 'BlazinG', code: 'BLZ', key: KEY_B }));
      check(
        'driver key client: imports optional code field when present',
        impWithCode.ok === true && impWithCode.name === 'BlazinG' && impWithCode.code === 'BLZ' && loadDriverKey() === KEY_B,
      );

      const generated = { ...DEFAULT_DRIVER_PROFILE, name: 'Wild Orca 62', code: 'ORC', color: '#00D2BE', generated: true };
      const restoredFromFile = applyImportedDriverIdentity(generated, { name: 'BlazinG', code: '' });
      check(
        'driver key client: replaces generated Wild Orca profile with imported BlazinG name, derived code, and generated=false',
        restoredFromFile.name === 'BlazinG' &&
          restoredFromFile.code === 'BLA' &&
          restoredFromFile.generated === false &&
          restoredFromFile.color === '#00D2BE',
      );
      const refinedFromServer = applyImportedDriverIdentity(generated, { name: 'BlazinG', code: 'BLZ', nameKey: 'blazing' }, { name: 'BlazinG', code: '' });
      check(
        'driver key client: server lookup upgrades custom three-letter code',
        refinedFromServer.name === 'BlazinG' && refinedFromServer.code === 'BLZ' && refinedFromServer.generated === false,
      );
      const staleFileRenamed = applyImportedDriverIdentity(generated, { name: 'BlazePro', code: null, nameKey: 'blazepro' }, { name: 'OldName', code: 'OLD' });
      check(
        'driver key client: stale file code is not carried over when server resolves a renamed driver',
        staleFileRenamed.name === 'BlazePro' && staleFileRenamed.code === 'BLA' && staleFileRenamed.generated === false,
      );
      const preserveCasing = applyImportedDriverIdentity(generated, { name: null, code: null, nameKey: 'blazing' }, { name: 'BlazinG', code: 'BZG' });
      check(
        'driver key client: preserves key file casing and code when server has claim-only nameKey',
        preserveCasing.name === 'BlazinG' && preserveCasing.code === 'BZG' && resolveImportedDriverName({ name: null, nameKey: 'blazing' }, { name: 'BlazinG' }) === 'BlazinG',
      );
      const namelessFile = applyImportedDriverIdentity(generated, { name: '', code: '' });
      check('driver key client: empty file name leaves generated profile untouched until server lookup', namelessFile === generated);
      const sameCustom = { ...DEFAULT_DRIVER_PROFILE, name: 'BlazinG', code: 'BZG', generated: false };
      const reimportedSame = applyImportedDriverIdentity(sameCustom, { name: 'BlazinG', code: '' });
      check('driver key client: re-importing key for same driver preserves existing custom code', reimportedSame === sameCustom);
      const blockedName = applyImportedDriverIdentity(generated, { name: 'Admin', code: '' });
      check('driver key client: tampered key file with forbidden name is not applied', blockedName === generated && resolveImportedDriverName({ name: 'Admin' }) === null);
    } finally {
      if (prevStorage === undefined) delete (globalThis as { localStorage?: unknown }).localStorage;
      else (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
    }
  }

  // Bans: a driver barred by hand loses their laps, and their key, name and account can't post or rename -------------
  {
    const banSchema = readFileSync(join(__dirname, '../../cloudflare/migrations/0012_driver_bans.sql'), 'utf8');
    const b: BoardDeps = { db: fakeD1(`${schema}\n${banSchema}`), ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    let ip = 0;
    const req = (path: string, body: unknown, method = 'POST') =>
      new Request(`https://librecorsa.test${path}`, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'CF-Connecting-IP': `10.14.${Math.floor(ip / 250)}.${ip++ % 250}` } });
    const upload = async (rec: LapRecording, driverKey: string) => {
      const a = await submitLap(b, req('/api/laps', { rec, driverKey }));
      return { status: a.status, body: a.body as PostAnswer };
    };
    const names = async () =>
      ((await listLaps(b, new URL(`https://librecorsa.test/api/laps?track=rwanda_official_short&vehicle=lc26&physics=${CURRENT}`))).body as ListAnswer).laps.map((l) => l.name);
    const KEY_C = 'c'.repeat(43);
    const KEY_D = 'd'.repeat(43);
    const KEY_E = 'e'.repeat(43);
    const first = await upload(variant(0.97, 'Cheat Driver'), KEY_C);
    await upload(variant(1.02, 'Honest Driver'), KEY_D);
    check('bans: both drivers are on the board first', first.status === 200 && (await names()).includes('Cheat Driver') && (await names()).includes('Honest Driver'));
    const banned = await adminBanDriver(b.db, b.ghosts, 'Cheat Driver', req('/api/admin/bans/Cheat%20Driver', { reason: 'cheated laps' }), nowMs);
    const answer = banned.body as { ok: boolean; nameKey: string; key: boolean; deleted: number };
    check('bans: a ban takes the driver\'s laps off the board', banned.status === 200 && answer.key && answer.deleted >= 1 && !(await names()).includes('Cheat Driver') && (await names()).includes('Honest Driver'), JSON.stringify(answer));
    const again = await upload(variant(0.97, 'Cheat Driver'), KEY_C);
    const renamed = await upload(variant(0.97, 'Fresh Start'), KEY_C);
    check('bans: the key is refused under its name and under a new one', again.status === 403 && again.body.error === BANNED && renamed.status === 403 && renamed.body.error === BANNED, `${again.status} ${renamed.status}`);
    const otherKey = await upload(variant(0.97, 'cheat driver'), KEY_E);
    check('bans: the barred name is refused from another key', otherKey.status === 403 && otherKey.body.error === BANNED, String(otherKey.status));
    const rename = await renameDriver(b, req('/api/drivers/rename', { from: 'Cheat Driver', to: 'New Me', driverKey: KEY_C }));
    check('bans: a barred key can\'t rename', rename.status === 403 && (rename.body as { error?: string }).error === BANNED, String(rename.status));
    const honest = await upload(variant(1.01, 'Honest Driver'), KEY_D);
    check('bans: everyone else posts as before', honest.status === 200, String(honest.status));
    const listed = await adminListBans(b.db);
    const listText = JSON.stringify(listed.body);
    check('bans: the list names the driver and the reason, never the key', listText.includes('"nameKey":"cheat driver"') && listText.includes('cheated laps') && !listText.includes(await sha256Hex(KEY_C)), listText);
    const lifted = await adminLiftBan(b.db, 'Cheat Driver');
    const back = await upload(variant(0.99, 'Cheat Driver'), KEY_C);
    check('bans: lifting a ban lets the driver post again', lifted.status === 200 && back.status === 200, `${lifted.status} ${back.status}`);
    check('bans: lifting a ban nobody has is a 404', (await adminLiftBan(b.db, 'Nobody Here')).status === 404);
    check('bans: a database without the bans table bars nobody', (await isBanned(fakeD1(schema), await sha256Hex(KEY_C), ['cheat driver'])) === false);
  }

  {
    // The lap card shows the boards' answers in the player's language (board-words.ts): every sentence the game and the
    // Worker send there has a message, word for word as the code says it
    const rec = lap as LapRecording;
    const unknown = checkLap({ ...rec, trackId: 'made_up_circuit' });
    const marked = checkLap({ ...rec, mod: true });
    const hitWall = checkLap({ ...rec, wallHit: true });
    const sent = [BOARD_UNREACHABLE, BOARD_UNREACHABLE_GAVE_UP, OLDER_PHYSICS_LAP, MOD_LAP, LAP_REFUSED, OLDER_PHYSICS, BANNED, unknown.ok ? '' : unknown.error, marked.ok ? '' : marked.error, hitWall.ok ? '' : hitWall.error];
    const missing = sent.filter((s) => !Object.hasOwn(BOARD_SENTENCES, s));
    check('board words: the game\'s and the Worker\'s lap answers each have a message', missing.length === 0, missing.join(' | '));
    // A recording whose samples don't agree: every reason the game gives before uploading (lap-plausibility.ts, read from
    // its source so a new one needs a message too), and the Worker's refusal of positions too far apart
    const plausibilitySource = readFileSync(join(process.cwd(), 'src/lib/sim/lap-plausibility.ts'), 'utf8');
    const plausibility = [...plausibilitySource.matchAll(/return "([^"]+)"/g)].map((m) => m[1]);
    const recorded = [...plausibility, 'Positions imply a speed above 420 km/h'];
    const untranslated = recorded.filter((s) => !Object.hasOwn(BOARD_SENTENCES, s));
    check(
      'board words: a recording\'s refusals (the game\'s own check and the Worker\'s) each have a message',
      plausibility.length >= 5 && untranslated.length === 0,
      `${plausibility.length} reasons; ${untranslated.join(' | ')}`,
    );
    const sources = ['src/lib/net/leaderboard.ts', 'src/lib/net/challenge-upload.ts', 'cloudflare/api/board.ts', 'cloudflare/api/index.ts', 'cloudflare/api/lap-check.ts', 'src/lib/net/name-filter.ts', 'src/lib/net/weekly-challenge.ts', 'src/lib/sim/lap-plausibility.ts', 'src/lib/sim/wall-hit.ts']
      .map((f) => readFileSync(join(process.cwd(), f), 'utf8'))
      .join('\n');
    const stale = Object.keys(BOARD_SENTENCES).filter((s) => !sources.includes(s));
    check('board words: each sentence is one the code still sends', stale.length === 0, stale.join(' | '));
    bindText((key) => `[${key}]`, () => 'xx');
    check(
      'board words: a board sentence comes back as its message, an account one through the account words, anything else as it came',
      Object.entries(BOARD_SENTENCES).every(([s, key]) => boardWords(s) === `[${key}]`) &&
        boardWords('Missing driver key. Reload the game and try again') === '[game.account.server.missingKey]' &&
        boardWords('Body is not valid JSON') === 'Body is not valid JSON' &&
        boardWords(null) === null,
    );
    // #9: a German lap card said "The lap board had a problem, try again in a moment". Every answer the Worker gives on
    // the boards' routes has a message, and any refusal the game has no words for reaches the card as its own sentence
    const workerSource = readFileSync(join(process.cwd(), 'cloudflare/api/index.ts'), 'utf8');
    const boardRoutes = ['The lap board had a problem. Try again in a moment', 'The lap boards are off', 'Too many requests, try again later', 'Too many requests', 'Origin not allowed', 'Not faster than your best lap'];
    const warn = console.warn;
    console.warn = () => {};
    const refusals = [lapRefusal('Invalid setup', 400), lapRefusal('Lap time does not match the samples', 400), lapRefusal(null, 502), lapRefusal('The lap board had a problem. Try again in a moment', 500), lapRefusal('Missing driver key. Reload the game and try again', 401)];
    console.warn = warn;
    check(
      'board words: the Worker\'s answers on the boards\' routes each have a message; an unknown refusal becomes one the card can say',
      boardRoutes.every((s) => Object.hasOwn(BOARD_SENTENCES, s) && (workerSource.includes(s) || s === 'Not faster than your best lap')) &&
        refusals[0] === LAP_REFUSED && refusals[1] === LAP_REFUSED && refusals[2] === LAP_REFUSED &&
        refusals[3] === 'The lap board had a problem. Try again in a moment' && refusals[4] === 'Missing driver key. Reload the game and try again',
      JSON.stringify(refusals)
    );
    // The board picker's names go through the game's words too (they were built in English in code once)
    check(
      'board words: the physics picker names its boards through the translated words',
      physicsVersionLabel(PHYSICS_VERSION) === '[game.board.physicsNew]' &&
        physicsVersionLabel(7) === '[game.board.physics]' &&
        boardChoices(TRACK).every((c) => c.label.startsWith('[game.board.')),
      boardChoices(TRACK).map((c) => c.label).join(' | '),
    );
  }

  // The weekly challenge's fixed setup from 2026-W50, its locks, and what the time trial panel says of an upload --------
  {
    const DAY = 86_400_000;
    const w49 = challengeById('2026-W49')!;
    const w50 = challengeById('2026-W50')!;
    check(
      'fixed setup: W49 (30 Nov) keeps the player\'s own setup, W50 (7 Dec) on are fixed, from Monday 00:00 UTC',
      w49.fixedSetup === undefined && w50.fixedSetup === true && w50.startsMs === WEEKLY_FIXED_SETUP_FROM_MS &&
        challengeAt(WEEKLY_FIXED_SETUP_FROM_MS - 1).fixedSetup === undefined && challengeAt(WEEKLY_FIXED_SETUP_FROM_MS).fixedSetup === true &&
        challengesSoFar(WEEKLY_FIXED_SETUP_FROM_MS + 60 * DAY).every((c) => (c.startsMs >= WEEKLY_FIXED_SETUP_FROM_MS) === (c.fixedSetup === true)),
      `${w49.id}:${w49.fixedSetup} ${w50.id}:${w50.fixedSetup}`
    );
    // The rules each trial is driven to: W49 its tyre only, W50 the whole fixed setup at the week's time of day, Middle
    // Gear as it was. Each given a night circuit's own time: only W50 takes it
    const r49 = timeTrialRulesFor(w49, 'night');
    const r50 = timeTrialRulesFor(w50, undefined);
    const r50Night = timeTrialRulesFor(w50, 'night');
    const rMg = timeTrialRulesFor(MIDDLE_GEAR_CHALLENGE, 'night');
    /** A session's sky at a time of day, its clock where that time puts it (or `clockH`) */
    const sky = (timeOfDay: keyof typeof TIME_OF_DAY_HOURS, timeScale = 0, clockH = TIME_OF_DAY_HOURS[timeOfDay]) => ({ conditions: { timeOfDay, timeScale }, clockH });
    const WEEK_TIME = 'midday' as const;
    const weekSky = sky(WEEK_TIME);
    check(
      'fixed setup: W49 runs the player\'s setup, W50 the car\'s own with its aero package and time of day, Middle Gear its chassis and tyres only',
      !r49.fixedSetup && !r49.fixedAero && r49.timeOfDay === undefined && r50.fixedSetup === true && r50.fixedAero === true &&
        rMg.fixedSetup === true && !rMg.fixedAero && rMg.timeOfDay === undefined &&
        !runsFixedSetup(r49, weekSky) && runsFixedSetup(r50, weekSky) && !runsFixedSetup(rMg, weekSky) && r50.eventId === '2026-W50' && rMg.eventId === MIDDLE_GEAR_CHALLENGE_ID,
      JSON.stringify({ r49, r50, rMg })
    );
    check(
      'time of day: a fixed-setup week is driven at the circuit\'s own time, else at the week\'s: midday (14:00) from W50, written by date, not read from the settings default',
      r50.timeOfDay === WEEK_TIME && w50.timeOfDay === WEEK_TIME && w49.timeOfDay === undefined && WEEKLY_MIDDAY_FROM_MS === WEEKLY_FIXED_SETUP_FROM_MS &&
        weekTimeOfDayAt(WEEKLY_MIDDAY_FROM_MS) === 'midday' && weekTimeOfDayAt(WEEKLY_MIDDAY_FROM_MS - 1) === 'golden_hour' &&
        r50Night.timeOfDay === 'night' && weeklyTimeOfDay(undefined, 'midday') === 'midday' && weeklyTimeOfDay('dusk', 'midday') === 'dusk',
      JSON.stringify({ r50: r50.timeOfDay, r50Night: r50Night.timeOfDay, w49: w49.timeOfDay })
    );
    {
      // No week's board mixes two times of day: before W50 no week has a time (any lap's sky, as since W46), and every
      // week from W50 has one time for the whole week, which a lap must hold to say it ran the fixed setup
      const weeks = challengesSoFar(WEEKLY_FIXED_SETUP_FROM_MS + 400 * DAY, 200);
      const before = weeks.filter((c) => c.startsMs < WEEKLY_FIXED_SETUP_FROM_MS);
      const after = weeks.filter((c) => c.startsMs >= WEEKLY_FIXED_SETUP_FROM_MS);
      const atMidday = after.every((c) => c.timeOfDay === 'midday' && challengeAt(c.startsMs).timeOfDay === challengeAt(c.endsMs - 1).timeOfDay);
      const goldenLap = runsFixedSetup(r50, sky('golden_hour'));
      check(
        'time of day: W46-W49 keep no time of their own, every week from W50 is midday for the whole week, and a golden-hour lap of W50 is not a fixed-setup lap',
        before.length === 4 && before.every((c) => c.timeOfDay === undefined && !c.fixedSetup) && after.length > 50 && atMidday && !goldenLap && runsFixedSetup(r50, sky('midday')),
        `${before.map((c) => c.id).join(',')} | ${after.length} weeks from W50`
      );
    }
    check(
      'time of day: a W50 lap is fixed only at the week\'s time with the clock stood still; W49 and Middle Gear never ask',
      weekTimeHeld(r50, weekSky) && !weekTimeHeld(r50, sky('noon')) && !weekTimeHeld(r50, sky(WEEK_TIME, 1)) &&
        !weekTimeHeld(r50, sky(WEEK_TIME, 0, TIME_OF_DAY_HOURS[WEEK_TIME] + 0.01)) &&
        !runsFixedSetup(r50, sky('noon')) && !runsFixedSetup(r50Night, weekSky) && runsFixedSetup(r50Night, sky('night')) &&
        weekTimeHeld(r49, sky('noon', 60)) && weekTimeHeld(rMg, sky('dusk', 5)) && weekTimeHeld(null, sky('noon', 60))
    );
    {
      // The sky itself: the week's time put on stands still however long the trial runs; a moving clock is caught
      const wx = new WeatherState(5000, timeTrialConditions({ ...DEFAULT_SESSION_CONDITIONS, timeOfDay: 'noon', timeScale: 60, weather: 'heavy_rain' }, r50));
      for (let i = 0; i < 600; i++) wx.step(1);
      const still = weekTimeHeld(r50, wx) && wx.conditions.weather === 'clear' && wx.clockH === TIME_OF_DAY_HOURS[WEEK_TIME];
      const moving = new WeatherState(5000, { ...timeTrialConditions(DEFAULT_SESSION_CONDITIONS, r50), timeScale: 60 });
      moving.step(1);
      check('time of day: put on with the clock stood still, ten minutes on the week\'s sky has not moved; a running clock is not the week\'s', still && !weekTimeHeld(r50, moving), `clock ${wx.clockH}`);
    }
    // A lap of each week, to the week's rules
    const lapOf = (c: typeof w49, fixed: boolean): LapRecording => ({
      ...variant(1.2, 'Rule Check', {
        assists: c.assists,
        realism: c.realism,
        compound: challengeCompound(c.vehicle),
        surface: 'dry',
        physicsVersion: lapPhysicsVersion(c.vehicle, c.trackId),
        ...(fixed ? FIXED : {}),
      }),
      trackId: c.trackId,
      vehicle: c.vehicle,
    });
    check(
      'fixed setup: a W49 lap fits without the field; a W50 lap only with it; Middle Gear\'s rules are unchanged',
      challengeMiss(lapOf(w49, false), w49) === null &&
        challengeProblem(lapOf(w49, false), w49.id, w49.startsMs + 2 * DAY) === null &&
        challengeMiss(lapOf(w50, false), w50) === 'fixedSetup' &&
        challengeProblem(lapOf(w50, false), w50.id, w50.startsMs + 2 * DAY) === CHALLENGE_MISS_TEXT.fixedSetup &&
        challengeProblem(lapOf(w50, true), w50.id, w50.startsMs + 2 * DAY) === null &&
        challengeMiss({ ...lapOf(w50, false), trackId: 'dunsfold', vehicle: 'liana', conditions: { ...lapOf(w50, false).conditions!, compound: 'soft', physicsVersion: lapPhysicsVersion('liana', 'dunsfold'), assists: MIDDLE_GEAR_CHALLENGE.assists, realism: MIDDLE_GEAR_CHALLENGE.realism } }, MIDDLE_GEAR_CHALLENGE) === null
    );
    check(
      'fixed setup: the lap conditions carry the field only as true, and only when the lap says so',
      parseLapConditions({ ...lapOf(w50, true).conditions })?.fixedSetup === true &&
        parseLapConditions({ ...lapOf(w50, false).conditions, fixedSetup: 'yes' })?.fixedSetup === undefined &&
        parseLapConditions({ ...lapOf(w50, false).conditions, fixedSetup: false })?.fixedSetup === undefined &&
        lapConditionsNow({ assists: 'pro', compound: 'soft', lineWaterMm: 0, realism: 'full', trackId: TRACK, fixedSetup: true }).fixedSetup === true &&
        lapConditionsNow({ assists: 'pro', compound: 'soft', lineWaterMm: 0, realism: 'full', trackId: TRACK }).fixedSetup === undefined &&
        lapBoardClass(lapOf(w50, true).conditions!) === lapBoardClass(lapOf(w50, false).conditions!)
    );
    check(
      'fixed setup: the game sends a W50 lap without the field for no challenge board (the open board only)',
      challengeOf(lapOf(w50, false), w50.startsMs + 2 * DAY, w50.id) === undefined && challengeOf(lapOf(w50, true), w50.startsMs + 2 * DAY, w50.id) === w50.id
    );

    // The Worker (cloudflare/api/board.ts with challengeProblem) on a fixed-setup week: the test week, January 2027
    const fixedNow = week.startsMs + 2 * DAY;
    const wDeps: BoardDeps = { db: fakeD1(schema), ghosts: fakeR2(), eventRule: challengeProblem, now: () => fixedNow };
    let wIp = 0;
    const wPost = async (rec: LapRecording, key: string) => {
      const res = await submitLap(
        wDeps,
        new Request('https://librecorsa.test/api/laps', { method: 'POST', body: JSON.stringify({ rec, driverKey: key, event: week.id }), headers: { 'CF-Connecting-IP': `10.11.0.${wIp++}` } })
      );
      return { status: res.status, body: res.body as PostAnswer };
    };
    const weekRules = { assists: week.assists, realism: week.realism, compound: challengeCompound(week.vehicle), surface: 'dry' as const };
    const old = await wPost(variant(1.01, 'Old Client', weekRules), 'g'.repeat(43));
    check(
      'worker: a fixed-setup week\'s lap without the field (an old cached game) counts on the open board only, with the reason',
      week.fixedSetup === true && old.status === 200 && old.body.ok === true && old.body.rank === 1 && old.body.eventRank === undefined && old.body.eventError === CHALLENGE_MISS_TEXT.fixedSetup,
      JSON.stringify(old.body)
    );
    const fresh = await wPost(variant(1.02, 'New Client', { ...weekRules, ...FIXED }), 'h'.repeat(43));
    check(
      'worker: the same week\'s lap with the field goes on the week\'s board',
      fresh.status === 200 && fresh.body.ok === true && fresh.body.eventRank === 1 && fresh.body.eventTotal === 1 && fresh.body.eventError === undefined,
      JSON.stringify(fresh.body)
    );
    const weekBoard = (await listLaps(wDeps, new URL(`https://librecorsa.test/api/laps?track=${TRACK}&vehicle=lc26&physics=${CURRENT}&event=${week.id}`))).body as ListAnswer;
    check('worker: the week\'s board lists only the fixed-setup lap', weekBoard.total === 1 && weekBoard.laps[0]?.name === 'New Client', weekBoard.laps.map((l) => l.name).join());
    const ghost = await wDeps.ghosts.get(`laps/${(weekBoard.laps[0] as { id?: string })?.id}.json`).catch(() => null);
    check('worker: the stored lap keeps the field (no migration: the board\'s columns are unchanged)', ghost !== null && (await ghost.text()).includes('"fixedSetup":true'));
    const slowerOld = await wPost(variant(1.03, 'Old Client', weekRules), 'g'.repeat(43));
    check(
      'worker: an old client\'s slower lap, taken by neither board, is refused with the fixed-setup reason (an old game shows it on its lap card)',
      slowerOld.status === 409 && slowerOld.body.ok === false && slowerOld.body.error === CHALLENGE_MISS_TEXT.fixedSetup && slowerOld.body.notFaster === undefined,
      JSON.stringify(slowerOld.body)
    );

    // Every miss has its words, both ways, and in the board's sentences
    const misses = Object.entries(CHALLENGE_MISS_TEXT) as [keyof typeof CHALLENGE_MISS_TEXT, string][];
    check(
      'reasons: each rule a lap can miss reads back from the board\'s answer, older answers as the catch-all',
      misses.every(([miss, text]) => challengeMissOf(text) === miss) &&
        challengeMissOf("This lap was not driven to this challenge's rules") === 'rules' &&
        challengeMissOf('Too many uploads, try again later') === null &&
        misses.every(([, text]) => Object.hasOwn(BOARD_SENTENCES, text)),
      misses.filter(([, text]) => !Object.hasOwn(BOARD_SENTENCES, text)).map(([m]) => m).join()
    );
    const base = lapOf(w50, true);
    const k = base.conditions!;
    check(
      'reasons: the first rule missed is named',
      challengeMiss({ ...base, trackId: 'spielberg' }, w50) === 'circuit' &&
        challengeMiss({ ...base, vehicle: 'amg-gt3' }, w50) === 'car' &&
        challengeMiss({ ...base, conditions: undefined }, w50) === 'conditions' &&
        challengeMiss({ ...base, conditions: { ...k, surface: 'wet' } }, w50) === 'surface' &&
        challengeMiss({ ...base, conditions: { ...k, compound: 'medium' } }, w50) === 'compound' &&
        challengeMiss({ ...base, conditions: { ...k, assists: 'assisted' } }, w50) === 'assists' &&
        // (realism is no rule under Physics V4)
        challengeMiss({ ...base, conditions: { ...k, realism: w50.realism === 'full' ? 'standard' : 'full' } }, w50) === null &&
        challengeProblem(base, w49.id, w50.startsMs + DAY) === CHALLENGE_MISS_TEXT.ended
    );

    // The locks: what a trial holds, and that changes to it are refused
    const lock50 = timeTrialLockOf(r50, w50.vehicle, 'practice', true);
    const lock49 = timeTrialLockOf(r49, w49.vehicle, 'practice', true);
    const lockMg = timeTrialLockOf(rMg, 'liana', 'practice', false);
    check(
      'locks: W50 holds the setup, aero package and time of day (not the electronics); W49 the tyre and rules only; Middle Gear its setup; none in another car or a race',
      lock50?.setup === true && lock50.aero === true && lock50.timeOfDay === true && !('aeroTuner' in lock50) && lock49 !== null && !lock49.setup && !lock49.aero && !lock49.timeOfDay &&
        lockMg?.setup === true && !lockMg.aero && !lockMg.timeOfDay && !lockMg.weekly &&
        timeTrialLockOf(r50, 'lc26', 'practice', true) === (w50.vehicle === 'lc26' ? lock50 : null) &&
        timeTrialLockOf(r50, w50.vehicle, 'ai', true) === null && timeTrialLockOf(null, w50.vehicle, 'practice', true) === null,
      JSON.stringify({ lock50, lock49, lockMg })
    );
    const before = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'semi_pro' as const, realism: 'standard' as const };
    const tried = {
      ...before,
      assistPreset: 'assisted' as const,
      realism: 'casual' as const,
      camera: 'chase' as typeof before.camera,
      conditions: { ...before.conditions, weather: 'heavy_rain' as const, surfacePreset: 'green' as never, timeOfDay: 'dusk' as typeof before.conditions.timeOfDay },
    };
    const held = holdTimeTrialSettings(before, tried);
    check(
      'locks: a trial keeps its assists, realism, weather and grip; the rest of a change (camera, time of day) goes through',
      held.assistPreset === 'semi_pro' && held.realism === 'standard' && held.conditions.weather === before.conditions.weather &&
        held.conditions.surfacePreset === before.conditions.surfacePreset && held.camera === tried.camera && held.conditions.timeOfDay === tried.conditions.timeOfDay &&
        holdTimeTrialSettings(before, before) === before
    );
    // W49 and Middle Gear give the time of day through; a fixed-setup week holds it, its clock and the player's pick
    const heldW49 = holdTimeTrialSettings(before, tried, lock49);
    const heldMg = holdTimeTrialSettings(before, tried, lockMg);
    const tried50 = { ...tried, timeOfDayChosen: !before.timeOfDayChosen, conditions: { ...tried.conditions, timeScale: 60 } };
    const held50 = holdTimeTrialSettings(before, tried50, lock50);
    const onlyCamera = holdTimeTrialSettings(before, { ...before, camera: 'chase' as typeof before.camera }, lock50);
    check(
      'locks: a fixed-setup week also keeps its time of day, clock and pick; W49 and Middle Gear let the time of day through',
      heldW49.conditions.timeOfDay === 'dusk' && heldMg.conditions.timeOfDay === 'dusk' &&
        held50.conditions.timeOfDay === before.conditions.timeOfDay && held50.conditions.timeScale === before.conditions.timeScale &&
        held50.timeOfDayChosen === before.timeOfDayChosen && held50.assistPreset === 'semi_pro' && held50.conditions.weather === before.conditions.weather &&
        held50.camera === 'chase' && onlyCamera.conditions === before.conditions && holdTimeTrialSettings(before, before, lock50) === before,
      JSON.stringify({ w49: heldW49.conditions.timeOfDay, w50: held50.conditions })
    );
    // The trial's conditions from the player's own: a dry track, and the week's time on a fixed-setup week only; the
    // player's own (kept by the simulator) are untouched for their return
    const own = { ...DEFAULT_SESSION_CONDITIONS, weather: 'light_rain' as const, timeOfDay: 'dusk' as const, timeScale: 15 };
    const c50 = timeTrialConditions(own, r50Night);
    const c49 = timeTrialConditions(own, r49);
    const cMg = timeTrialConditions(own, rMg);
    check(
      'time of day: the week\'s put on at the start with its clock stood still; W49, Middle Gear and the week\'s race keep the player\'s; theirs comes back unchanged',
      c50.weather === 'clear' && c50.timeOfDay === 'night' && c50.timeScale === 0 &&
        c49.weather === 'clear' && c49.timeOfDay === 'dusk' && c49.timeScale === 15 && cMg.timeOfDay === 'dusk' && cMg.timeScale === 15 &&
        timeTrialConditions(own, null).timeOfDay === 'dusk' && own.timeOfDay === 'dusk' && own.timeScale === 15 && own.weather === 'light_rain',
      JSON.stringify({ c50, c49 })
    );

    // What the time trial panel says, from the upload's own answer
    const sent = { event: w50.id };
    const states = [
      trialUploadOf({ ok: true, rank: 4, total: 9, eventRank: 2, eventTotal: 5, ...sent }, w50.id),
      trialUploadOf({ ok: true, rank: 4, total: 9, eventError: CHALLENGE_MISS_TEXT.assists, ...sent }, w50.id),
      trialUploadOf({ ok: true, rank: 4, total: 9, ...sent }, w50.id),
      trialUploadOf({ ok: false, notFaster: true, error: 'Not faster than your best lap', ...sent }, w50.id),
      trialUploadOf({ ok: false, error: CHALLENGE_MISS_TEXT.fixedSetup, ...sent }, w50.id),
      trialUploadOf({ ok: false, unreachable: true, error: BOARD_UNREACHABLE, ...sent }, w50.id),
      trialUploadOf({ ok: false, limited: true, error: 'Too many uploads, try again later', ...sent }, w50.id),
      trialUploadOf({ ok: true, rank: 4, eventRank: 0 as number, ...sent }, w50.id),
    ];
    check(
      'status: Uploaded · P#, Not eligible with the reason, Uploaded without a place, not faster, Not eligible when neither board took it, Retry on a failure',
      JSON.stringify(states.slice(0, 7)) ===
        JSON.stringify([
          { state: 'uploaded', place: 2, total: 5 },
          { state: 'notEligible', reason: CHALLENGE_MISS_TEXT.assists },
          { state: 'uploaded', place: null, total: null },
          { state: 'notFaster' },
          { state: 'notEligible', reason: CHALLENGE_MISS_TEXT.fixedSetup },
          { state: 'failed', reason: BOARD_UNREACHABLE, waiting: true },
          { state: 'failed', reason: 'Too many uploads, try again later', waiting: true },
        ]),
      JSON.stringify(states)
    );
    check('status: never P0', states[7].state === 'uploaded' && states[7].place === null, JSON.stringify(states[7]));
    check(
      'status: automatic posting off is its own state, never Not eligible, and no board answer turns into it',
      states.every((u) => u.state !== 'autoOff')
    );
    check(
      'status: the game\'s own check before uploading is the Worker\'s, word for word',
      trialLapMiss(lapOf(w50, false), w50, w50.startsMs + DAY) === challengeProblem(lapOf(w50, false), w50.id, w50.startsMs + DAY) &&
        trialLapMiss(lapOf(w50, true), w50, w50.startsMs + DAY) === null &&
        trialLapMiss(lapOf(w49, false), w49, w49.startsMs + DAY) === null
    );
    const t0 = targetAfterUpload(null, 61_000, 3, false);
    const t1 = targetAfterUpload({ bestMs: 61_500, leaderMs: 60_000, rank: 3, gapAboveMs: 120 }, 61_200, 3, false);
    const t2 = targetAfterUpload({ bestMs: 61_500, leaderMs: 60_000, rank: 3, gapAboveMs: 120 }, 59_900, 1, true);
    const t3 = targetAfterUpload({ bestMs: 61_000, leaderMs: 60_000, rank: 3, gapAboveMs: 120 }, 61_000, 3, false);
    check(
      'status: Your best and the place come from the answer (no board read): first lap, a better one, a new leader, nothing moved',
      t0.bestMs === 61_000 && t0.rank === 3 && t0.leaderMs === null && t0.gapAboveMs === null &&
        t1.bestMs === 61_200 && t1.rank === 3 && t1.gapAboveMs === null && t1.leaderMs === 60_000 &&
        t2.bestMs === 59_900 && t2.leaderMs === 59_900 && t2.rank === 1 && t2.permanent === true &&
        t3.gapAboveMs === 120,
      JSON.stringify({ t0, t1, t2, t3 })
    );
  }
  {
    // Two of one driver's laps of one class sent at the same moment (a queue of laps going up again while a new best is
    // sent): both pass the look at the driver's lap there before either is written. The board keeps the faster, neither
    // upload fails, and only the kept lap's ghost is left. A board of its own, so the counts above don't move. The
    // in-memory database would run one upload to the end before the next looks: the look at the driver's lap of the
    // class is held until both uploads have made it, as two Worker requests at once would
    const raw = fakeD1(schema);
    const gate = { size: 0, held: [] as (() => void)[], met: 0 };
    const classLook = /^SELECT (id, )?lap_time_ms FROM laps WHERE track_id = \? AND vehicle = \? AND physics = \? AND event = \? AND assists = \?/;
    const holding = (st: D1PreparedStatement): D1PreparedStatement => ({
      ...st,
      bind: (...values: unknown[]) => holding(st.bind(...values)),
      first: async <T,>() => {
        const row = await st.first<T>();
        if (gate.size > 0) {
          await new Promise<void>((go) => {
            gate.held.push(go);
            if (gate.held.length < gate.size) return;
            const all = gate.held;
            gate.met += all.length;
            gate.held = [];
            gate.size = 0;
            for (const release of all) release();
          });
        }
        return row;
      },
    });
    const db: D1Database = { ...raw, prepare: (sql: string) => (classLook.test(sql) ? holding(raw.prepare(sql)) : raw.prepare(sql)) };
    const solo: BoardDeps = { db, ghosts: fakeR2(), eventRule: challengeProblem, now: () => nowMs };
    const send = async (rec: LapRecording) => {
      const res = await submitLap(
        solo,
        new Request('https://librecorsa.test/api/laps', {
          method: 'POST',
          body: JSON.stringify({ rec, driverKey: KEY_A }),
          headers: { 'CF-Connecting-IP': `10.9.${Math.floor(ipCounter / 250)}.${ipCounter++ % 250}` },
        })
      );
      return { status: res.status, body: res.body as PostAnswer };
    };
    const kept = async () => (await solo.db.prepare('SELECT id, lap_time_ms FROM laps').all<{ id: string; lap_time_ms: number }>()).results;
    const first = await send(variant(1.01, 'Same Moment'));
    check('board: at once: the driver\'s first lap (their name claimed) goes in', first.status === 200 && first.body.ok, first.body.error);
    for (const [what, a, b] of [
      ['the faster second', 1.006, 1.002],
      ['the faster first', 0.994, 0.998],
    ] as const) {
      const lapA = variant(a, 'Same Moment');
      const lapB = variant(b, 'Same Moment');
      gate.size = 2;
      gate.met = 0;
      const answers = await Promise.all([send(lapA), send(lapB)]);
      check(`board: two laps of one class at once (${what}): both looked before either was written`, gate.met === 2, `${gate.met} held`);
      const rows = await kept();
      const faster = Math.min(lapA.lapTimeMs, lapB.lapTimeMs);
      const ghostKeys = [...(solo.ghosts as ReturnType<typeof fakeR2>).objects.keys()];
      check(
        `board: two laps of one class at once (${what}): neither fails, the faster is kept`,
        answers.every((r) => r.status === 200 || (r.status === 409 && r.body.notFaster === true)) && rows.length === 1 && rows[0].lap_time_ms === faster,
        `${answers.map((r) => `${r.status} ${r.body.error ?? ''}`).join(', ')}; kept ${rows.map((r) => r.lap_time_ms).join(', ')} (faster ${faster})`
      );
      check(
        `board: two laps of one class at once (${what}): only the kept lap's ghost is left`,
        ghostKeys.length === 1 && ghostKeys[0] === `laps/${rows[0]?.id}.json`,
        `${ghostKeys.length} ghost(s)`
      );
    }
  }

  {
    // #9: a clean-looking lap of the weekly left the time trial panel at "no time" without a word. Each lap that is
    // never sent now says why, in words the panel has in every language
    const clean = { valid: true, wallContact: false, autopilot: false };
    const said = [
      trialLapSkipped({ ...clean, valid: false }, false),
      trialLapSkipped({ ...clean, valid: false, wallContact: true }, false),
      trialLapSkipped({ ...clean, autopilot: true }, false),
      trialLapSkipped(clean, true),
    ];
    const reasons = said.map((u) => (u && u.state === 'notEligible' ? u.reason : ''));
    const chang = { trackId: 'chang', vehicle: 'mtr-496r' as VehicleModelId };
    check(
      'time trial: a lap that is never sent says why (track limits, the wall, the autopilot, mod content), a clean one goes on',
      reasons[0] === TRIAL_LAP_LIMITS && reasons[1] === TRIAL_LAP_WALL && reasons[2] === TRIAL_LAP_AUTOPILOT && reasons[3] === MOD_LAP &&
        trialLapSkipped(clean, false) === null &&
        [...reasons, TRIAL_BOARD_OFF].every((r) => Object.hasOwn(BOARD_SENTENCES, r)),
      JSON.stringify(said)
    );
    check(
      'time trial: a lap belongs to the trial driven on its circuit in its car only',
      trialOfLap(chang, { trackId: 'chang', vehicle: 'mtr-496r' as VehicleModelId }) === chang &&
        trialOfLap(chang, { trackId: 'chang', vehicle: 'lc26' as VehicleModelId }) === null &&
        trialOfLap(chang, { trackId: 'vir', vehicle: 'mtr-496r' as VehicleModelId }) === null &&
        trialOfLap(null, { trackId: 'chang', vehicle: 'mtr-496r' as VehicleModelId }) === null
    );
  }

  {
    // #9: a board shows its top 20; a player further down gets their own place and best pinned under it, after a gap
    const top = Array.from({ length: 20 }, (_, i) => ({ rank: i + 1, mine: false as boolean | undefined, gapBefore: undefined as boolean | undefined }));
    const pinned = pinOwnRow(top, { rank: 412, mine: undefined, gapBefore: undefined });
    const next = pinOwnRow(top, { rank: 21, mine: undefined, gapBefore: undefined });
    const inTop = pinOwnRow(top.map((r) => (r.rank === 7 ? { ...r, mine: true } : r)), { rank: 7, mine: undefined, gapBefore: undefined });
    const above = pinOwnRow(top.map((r) => ({ ...r, rank: r.rank + 40 })), { rank: 12, mine: undefined, gapBefore: undefined });
    check(
      'board: the player below the rows shown is pinned at the bottom after a gap; in the rows, above them or without a place they are not',
      pinned.length === 21 && pinned[20].rank === 412 && pinned[20].mine === true && pinned[20].gapBefore === true &&
        next.length === 21 && next[20].gapBefore === false &&
        inTop.length === 20 && above.length === 20 && pinOwnRow(top, null).length === 20,
      JSON.stringify(pinned[20])
    );
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll leaderboard checks passed.');
}

void main();
