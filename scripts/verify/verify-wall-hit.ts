/**
 * The online boards' hard barrier hit (src/lib/sim/wall-hit.ts):
 *
 *   npx tsx scripts/verify/verify-wall-hit.ts
 *
 * On a straight wall over the flat test pad, for the F1 (the Prototype on the rigid-body engine), the GT3 and the
 * f12026-car model: the car driven at the wall at a spread of angles and speeds, coasting. A brush (a shallow angle at
 * any speed, a car sliding in beside a kerb) leaves `wallHardHits` alone; a real hit counts; placing the car zeroes it.
 * Then the lap recorder (a real lap round RISE Motordrome): a rise of the count during a lap marks it `wallHit` whatever
 * the damage setting, a drop (the car placed) does not, nor hits from before the lap. Then everything after: the lap
 * stays a lap (valid, a best, a ghost) but never goes on a board, every upload path gives the same reason, and the
 * Worker refuses a lap that says it. WALL_HIT_REPORT=1 prints every run.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { getActiveTrackData } from '../../src/lib/track-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { TrackWallQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { HARD_WALL_HIT_MS, isHardWallHit, WALL_HIT_OFF_BOARDS } from '../../src/lib/sim/wall-hit';
import { LapRecorder, validateLapRecording, type CompletedLap } from '../../src/lib/sim/lap-recorder';
import { lapGoesOnBoards, lapPhysicsVersion, parseLapConditions, type LapRecording } from '../../src/lib/sim/lap-types';
import { checkLap } from '../../cloudflare/api/lap-check';
import { trialLapSkipped } from '../../src/lib/net/challenge-upload';
import { boardStatusOf, lapToEntry } from '../../src/lib/net/leaderboard';
import { BOARD_SENTENCES } from '../../src/lib/net/board-words';
import { createFlatTestTrack } from '../lib/flat-track';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};
const REPORT = process.env.WALL_HIT_REPORT === '1';

// 1. The impact on a wall -------------------------------------------------------------------------------------------
type Pt = [number, number];
type CarKind = 'f1' | 'gt3' | 'f12026';
const CARS: CarKind[] = ['f1', 'gt3', 'f12026'];
const flat = createFlatTestTrack();
const Z0 = 2000;
/** The wall: the car's right of the pad (x = −4), 1.2 m tall, from 300 m before Z0 to 800 m after it */
const WALL_X = -4;
function wallMesh(): THREE.Mesh {
  const a: Pt = [WALL_X, Z0 - 300];
  const b: Pt = [WALL_X, Z0 + 800];
  const [y0, y1] = [-0.5, 1.2];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([a[0], y0, a[1], b[0], y0, b[1], b[0], y1, b[1], a[0], y0, a[1], b[0], y1, b[1], a[0], y1, a[1]], 3));
  const m = new THREE.Mesh(g);
  m.name = 'Track_Collider_Wall_Props';
  return m;
}
const makeCar = (kind: CarKind): F12026CarSim => {
  const car = kind === 'gt3' ? createAmgGt3Sim(flat, null) : kind === 'f12026' ? new F12026CarSim(flat, null) : createLc26Sim(flat, null);
  car.vehicle.setWalls(new TrackWallQuery([wallMesh()]));
  return car;
};
interface F12026Channels {
  f12026?: { wallContact?: boolean; wallImpact?: { speedMs: number; atMs: number } | null; wallHardHits?: number };
}
const channels = (car: F12026CarSim) => (car.telemetry as unknown as F12026Channels).f12026;

interface Run {
  /** Speed at the first contact (m/s) */
  atSpeed: number;
  /** Impact events and the hardest of them (m/s into the wall) */
  impacts: number;
  hardest: number;
  /** The channel's count after the run */
  hardHits: number;
  contact: boolean;
}
/**
 * The car placed with its centre `offM` off the wall, turned `deg` toward it at `speed` m/s, coasting until a second
 * after its first contact
 */
function drive(car: F12026CarSim, deg: number, speed: number, offM = 3): Run {
  const th = (deg * Math.PI) / 180;
  const dir: Pt = [-Math.sin(th), Math.cos(th)];
  const run = Math.min(400, (offM - 0.8) / Math.max(Math.sin(th), 1e-3));
  car.restorePose({ x: WALL_X + offM, z: Z0 - run * Math.cos(th), yawRad: Math.atan2(dir[0], dir[1]), speedMs: speed, s: Z0 });
  let lastImpact = channels(car)?.wallImpact?.atMs ?? -1;
  const out: Run = { atSpeed: 0, impacts: 0, hardest: 0, hardHits: 0, contact: false };
  let touched = -1;
  for (let k = 0; k < 120 * 40; k++) {
    const before = car.vehicle.speedMs;
    const tel = car.step(1 / 120, { throttle: 0, brake: 0, analogSteer: 0 }) as unknown as F12026Channels;
    const imp = tel.f12026?.wallImpact;
    if (imp && imp.atMs !== lastImpact) {
      lastImpact = imp.atMs;
      out.impacts++;
      out.hardest = Math.max(out.hardest, imp.speedMs);
      if (touched < 0) touched = k;
    }
    if (tel.f12026?.wallContact && touched < 0) touched = k;
    if (touched === k) out.atSpeed = before;
    if (touched >= 0 && k - touched >= 120) break;
  }
  out.contact = touched >= 0;
  out.hardHits = channels(car)?.wallHardHits ?? -1;
  return out;
}

console.log(`\n== Hits on a straight wall (flat pad), hard from ${HARD_WALL_HIT_MS} m/s into the wall`);
check('the line itself', isHardWallHit(HARD_WALL_HIT_MS) && !isHardWallHit(HARD_WALL_HIT_MS - 0.01) && !isHardWallHit(Number.NaN), `${HARD_WALL_HIT_MS} m/s`);
/** A brush: the car's line meets the wall at a shallow angle, at road-course speeds and down a straight */
const BRUSHES: [number, number][] = [
  [1, 30],
  [1, 85],
  [2, 40],
  [2, 85],
  [3, 60],
  [3, 85],
];
/** A tyre against the wall beside a kerb: a car near parallel to it sliding in slowly, in a slow corner and a fast one */
const KERB_SIDE: [number, number][] = [
  [0.5, 25],
  [1.5, 25],
  [0.5, 60],
];
/** Real hits: a corner run wide into the wall, a spin across the track, a car nosing in at a hairpin */
const HITS: [number, number][] = [
  [8, 60],
  [12, 45],
  [20, 30],
  [30, 25],
  [45, 15],
];
const TABLE_ANGLES = [1, 2, 3, 4, 5, 6, 8, 10, 15, 20, 30, 45];
const TABLE_SPEEDS = [15, 30, 50, 70, 85];
for (const kind of CARS) {
  const car = makeCar(kind);
  const say = (tag: string, deg: number, speed: number, r: Run) =>
    `${tag} ${deg}° at ${speed} m/s: ${r.contact ? `${r.impacts} impacts, hardest ${r.hardest.toFixed(2)} m/s, count ${r.hardHits}` : 'no contact'}`;
  const counted = (list: [number, number][], tag: string, offM?: number) =>
    list.map(([deg, speed]) => {
      const r = drive(car, deg, speed, offM);
      if (REPORT) console.log(`      ${kind}: ${say(tag, deg, speed, r)}`);
      return { deg, speed, r };
    });
  const brushes = counted(BRUSHES, 'brush');
  const worstBrush = brushes.reduce((m, b) => Math.max(m, b.r.hardest), 0);
  check(`${kind}: a brush at up to 3° and 85 m/s is no hard hit`, brushes.every((b) => b.r.contact && b.r.hardHits === 0), `hardest ${worstBrush.toFixed(2)} m/s`);
  // Its side a few tens of centimetres off the wall, as beside a kerb
  const kerb = counted(KERB_SIDE, 'kerb side', 1.4);
  const worstKerb = kerb.reduce((m, b) => Math.max(m, b.r.hardest), 0);
  check(`${kind}: a tyre sliding into the wall beside a kerb is none`, kerb.every((b) => b.r.contact && b.r.hardHits === 0), `hardest ${worstKerb.toFixed(2)} m/s`);
  const hits = counted(HITS, 'hit');
  const softestHit = hits.reduce((m, b) => Math.min(m, b.r.hardest), Infinity);
  check(`${kind}: a real hit counts (8° at 60 m/s to 45° at 15 m/s)`, hits.every((b) => b.r.hardHits >= 1), `softest ${softestHit.toFixed(2)} m/s; ${hits.map((h) => h.r.hardHits).join('/')} counted`);
  // Placed again (a reset to the track, a restart, a flashback): the count starts over
  const placed = drive(car, 0, 0);
  check(`${kind}: placing the car zeroes the count`, placed.hardHits === 0, `count ${placed.hardHits}`);
  // The rule's numbers for the report: the hardest impact at each angle and speed
  const rows: string[] = [];
  for (const speed of TABLE_SPEEDS) {
    const cells = TABLE_ANGLES.map((deg) => {
      const r = drive(car, deg, speed);
      return `${r.hardest.toFixed(1).padStart(5)}${r.hardHits > 0 ? '*' : ' '}`;
    });
    rows.push(`      ${String(speed).padStart(3)} m/s ${cells.join('')}`);
  }
  console.log(`      ${kind}: hardest impact (m/s into the wall; * a hard hit) by angle\n             ${TABLE_ANGLES.map((d) => `${d}°`.padStart(6)).join('')}\n${rows.join('\n')}`);
}

// 2. The lap recorder -------------------------------------------------------------------------------------------------
console.log('\n== The lap recorder');
const TRACK = 'rwanda_official_short';
const CURRENT = lapPhysicsVersion('lc26', TRACK);
const track = getActiveTrackData();
const lc26 = new F1Physics2026(track);
lc26.aiAutopilot = true;
const recorder = new LapRecorder({ trackLengthM: track.totalLengthM, turns: [], trackId: TRACK, vehicle: 'lc26', driverName: 'Wall Test', driverCode: 'WAL' });
/**
 * Each lap's story, by laps completed so far (0 is the out lap, which starts with 2 hits from before):
 *   1: damage on all lap, a hard hit mid-lap                     → wallHit, damage on
 *   2: damage off for a moment, the car placed mid-lap (2 → 0)   → no wallHit, damage off
 *   3: damage never said (an older state), a hit                 → wallHit, damage unknown
 *   4: damage off all lap, a hit                                 → wallHit, damage off
 *   5: damage on all lap, no hit                                 → clean, damage on
 */
const done: CompletedLap[] = [];
let hits = 2;
let lastLapMs = 0;
for (let f = 0; f < 60 * 900 && done.length < 6; f++) {
  const t = lc26.step(1 / 60, {});
  // The frame a lap ends on is the next one's first moment too: there the damage is not said, as the two laps' differ
  const boundary = t.currentLapTimeMs < lastLapMs;
  lastLapMs = t.currentLapTimeMs;
  const lapsDone = done.length;
  const mid = t.currentLapTimeMs > 30_000 && t.currentLapTimeMs < 30_100;
  if (mid && lapsDone === 1 && hits === 2) hits = 3;
  if (mid && lapsDone === 2 && hits === 3) hits = 0;
  if (mid && lapsDone === 3 && hits === 0) hits = 1;
  if (mid && lapsDone === 4 && hits === 1) hits = 2;
  const damage = boundary ? undefined : lapsDone === 1 || lapsDone === 5 ? true : lapsDone === 2 ? !mid : lapsDone === 3 ? undefined : false;
  const lap = recorder.update({
    telemetry: t,
    position: lc26.worldPosition,
    quaternion: lc26.worldQuaternion,
    conditions: { assists: 'pro', compound: 'medium', surface: 'dry', realism: 'full', physicsVersion: CURRENT, sim: 'v4', simRev: 1, autopilot: false, ...(damage === undefined ? {} : { damage }) },
    input: 'wheel',
    wallHardHits: hits,
  });
  if (lap) done.push(lap);
}
if (done.length < 6) {
  console.error(`Only ${done.length} laps completed`);
  process.exit(1);
}
const [out, hitOn, placedOff, hitUnknown, hitOff, clean] = done;
const said = (l: CompletedLap) => `wallHit ${l.recording.wallHit ?? '-'}, damage ${l.recording.conditions?.damage ?? 'unknown'}`;
check('hits from before the lap do not mark it', out.recording.wallHit === undefined, said(out));
check('a hit with damage on marks the lap', hitOn.recording.wallHit === true && hitOn.summary.wallHit === true && hitOn.recording.conditions?.damage === true, said(hitOn));
check('the car placed mid-lap (the count drops) does not', placedOff.recording.wallHit === undefined && placedOff.summary.wallHit !== true, said(placedOff));
check('a moment with damage off makes the lap a damage-off lap', placedOff.recording.conditions?.damage === false, said(placedOff));
check('a hit with damage unknown marks the lap; damage stays unknown', hitUnknown.recording.wallHit === true && hitUnknown.recording.conditions?.damage === undefined, said(hitUnknown));
check('a hit with damage off marks the lap', hitOff.recording.wallHit === true && hitOff.recording.conditions?.damage === false, said(hitOff));
check('a clean lap with damage on all lap: damage on', clean.recording.wallHit === undefined && clean.recording.conditions?.damage === true, said(clean));
check('a hard hit leaves the lap valid (a best, a ghost)', hitOn.summary.valid && hitOff.summary.valid, `valid ${hitOn.summary.valid}/${hitOff.summary.valid}`);
check('without a count, hits are not judged', (() => {
  const r = new LapRecorder({ trackLengthM: track.totalLengthM, turns: [], trackId: TRACK, vehicle: 'lc26', driverName: 'Wall Test', driverCode: 'WAL' });
  const c = new F1Physics2026(track);
  c.aiAutopilot = true;
  let first: CompletedLap | null = null;
  for (let f = 0; f < 60 * 400 && !first; f++) {
    const t = c.step(1 / 60, {});
    first = r.update({ telemetry: t, position: c.worldPosition, quaternion: c.worldQuaternion });
  }
  return first !== null && first.recording.wallHit === undefined;
})());

// 3. After the lap ----------------------------------------------------------------------------------------------------
console.log('\n== After the lap: kept, never on a board');
const hit: LapRecording = hitOn.recording;
check('validateLapRecording keeps the mark', validateLapRecording(JSON.parse(JSON.stringify(hit)))?.wallHit === true);
check('a stored lap keeps damage (on, off, unknown)', [hitOn, placedOff, hitUnknown].map((l) => String(parseLapConditions(JSON.parse(JSON.stringify(l.recording.conditions)))?.damage)).join('/') === 'true/false/undefined');
check('parseLapConditions drops a damage that is not a boolean', parseLapConditions({ ...hit.conditions, damage: 1 })?.damage === undefined);
check('a hit lap does not go on the boards', !lapGoesOnBoards(hit) && lapGoesOnBoards(clean.recording));
{
  const skipped = trialLapSkipped(hitOn.summary, !lapGoesOnBoards(hit));
  const reason = skipped && 'reason' in skipped ? skipped.reason : null;
  check('the time trial says why', skipped?.state === 'notEligible' && reason === WALL_HIT_OFF_BOARDS, String(reason));
}
check('the time trial takes a clean lap', trialLapSkipped(clean.summary, !lapGoesOnBoards(clean.recording)) === null);
{
  const status = boardStatusOf(lapToEntry(hit, 'local'));
  check('Your best laps: off the boards, why, nothing to press', status !== null && !status.posted && status.error === WALL_HIT_OFF_BOARDS && status.offBoards === true, JSON.stringify(status));
}
check('the board refuses a lap that says it', (() => {
  const r = checkLap(JSON.parse(JSON.stringify(hit)));
  return !r.ok && r.error === WALL_HIT_OFF_BOARDS;
})());
check('the board takes the same lap without the mark', checkLap(JSON.parse(JSON.stringify({ ...hit, wallHit: undefined }))).ok);
check('the reason is a board sentence (in the player\'s language)', Object.hasOwn(BOARD_SENTENCES, WALL_HIT_OFF_BOARDS));

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll wall-hit checks passed');
process.exit(0);
