/**
 * The opening lap's ghost says when it ends (playtest: cars went solid with no warning). Under `ghost_lap1` and
 * `protected` race control counts the player's own car down to the end of its ghost ("Contact on in 3", 2, 1: seconds
 * at its speed to the line that starts lap 2, or to OPENING_LAP_GHOST_MAX_M on a longer lap), then says "Contact on"
 * for a few seconds. Never under full contact or Ghost mode, and never to a spectator. The notice at the start is
 * verify-ghost-lap-one.ts's.
 *
 *   npx tsx scripts/verify/verify-ghost-lap-end-notice.ts
 *
 * No circuit is loaded: the race is given a lap length and the car's distance and speed.
 */
import type { CollisionMode, RaceStartInfo } from '../../src/lib/net/wire';
import * as contact from '../../src/lib/sim/mp-contact';
import { OPENING_LAP_GHOST_MAX_M } from '../../src/lib/sim/mp-contact';
import * as session from '../../src/lib/sim/race-session';
import { MultiplayerRace } from '../../src/lib/sim/race-session';
import { text } from '../../src/lib/text';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

const countdown = (contact as { openingLapGhostCountdown?: (distM: number, speedMs: number, lapLengthM: number) => number | null }).openingLapGhostCountdown;
const END_NOTICE_S = (session as { OPENING_LAP_END_NOTICE_S?: number }).OPENING_LAP_END_NOTICE_S ?? 0;

console.log('\n-- The count (mp-contact.ts openingLapGhostCountdown)');
check('the count is there to ask', typeof countdown === 'function');
if (countdown) {
  check('far from the end: nothing', countdown(1000, 60, 3000) === null && countdown(-20, 0, 3000) === null);
  check('3 s from the line at the car\'s speed: 3', countdown(3000 - 170, 60, 3000) === 3, String(countdown(3000 - 170, 60, 3000)));
  check('…then 2, then 1', countdown(3000 - 110, 60, 3000) === 2 && countdown(3000 - 50, 60, 3000) === 1 && countdown(3000 - 1, 60, 3000) === 1);
  check('past the line: nothing more to count', countdown(3000, 60, 3000) === null && countdown(3400, 60, 3000) === null);
  check(
    `a lap longer than ${OPENING_LAP_GHOST_MAX_M / 1000} km counts to the ghost's distance, not the line`,
    countdown(OPENING_LAP_GHOST_MAX_M - 100, 80, 13_626) === 2 && countdown(13_626 - 100, 80, 13_626) === null,
  );
  check('a slow car is not told for long: counted at a walking pace at least', countdown(3000 - 40, 0, 3000) === null && countdown(3000 - 10, 0, 3000) === 2);
}

console.log('\n-- Race control\'s notice (race-session.ts)');
const LIGHTS_START = 10_000;
const HOLD_MS = 500;
const startInfo = (collisions: CollisionMode): RaceStartInfo => ({
  id: `end-${collisions}`,
  lightsStartHostMs: LIGHTS_START,
  holdMs: HOLD_MS,
  laps: 3,
  collisions,
  carClass: 'proto',
  vehicle: 'lc-lmdh',
  trackId: 'rwanda_official_short',
  grid: ['a', 'b'],
  startType: 'standing',
});
const roster = [
  { peerId: 'a', name: 'Alpha', code: 'AAA', color: '#ff0000' },
  { peerId: 'b', name: 'Bravo', code: 'BBB', color: '#0000ff' },
];
const ENDING = (seconds: number) => text('game.raceControl.openingLapGhostEnding', { seconds });
const ENDED = text('game.raceControl.openingLapGhostEnded');
const L = 3000;
const SPEED = 60;

/**
 * A race whose car is put at `fromM` of race distance (driven there unseen, before race control is asked anything),
 * then driven straight down the road at SPEED for `seconds`, a frame at a time. `seen`: what race control said about
 * the ghost's end, in order; `last`: what it says on the last frame
 */
function drive(collisions: CollisionMode, fromM: number, seconds: number, spectating = false) {
  const start = startInfo(collisions);
  const race = new MultiplayerRace(start, L, 'a', roster[0], roster, { spectating });
  const lightsOut = start.lightsStartHostMs + 5000 + start.holdMs;
  // On the grid 20 m short of the line; the lap clock counts race distance from it
  race.lapClock.reset(L - 20);
  let s = L - 20;
  let distM = -20;
  const advance = (step: number, raceTimeS: number) => {
    distM += step;
    s = (((s + step) % L) + L) % L;
    race.lapClock.update(s, raceTimeS, start.laps);
  };
  while (distM < fromM) advance(Math.min(500, fromM - distM), 19);
  const seen: string[] = [];
  let last: string[] = [];
  const dt = 1 / 60;
  for (let t = 20; t < 20 + seconds; t += dt) {
    const frame = race.frame(lightsOut + t * 1000);
    advance(SPEED * dt, frame.raceTimeS);
    last = (race.status(frame, SPEED).raceControl ?? []).map((m) => m.text);
    for (const m of last) if ((m === ENDED || [1, 2, 3].some((n) => m === ENDING(n))) && seen[seen.length - 1] !== m) seen.push(m);
  }
  return { seen, last, distM: race.lapClock.distM };
}

check('the words are there (game.raceControl.openingLapGhostEnding / openingLapGhostEnded)', ENDED === 'Contact on' && ENDING(3) === 'Contact on in 3', `${ENDING(3)} · ${ENDED}`);
check('"Contact on" stays a few seconds', END_NOTICE_S >= 2 && END_NOTICE_S <= 8, `${END_NOTICE_S} s`);
{
  const run = drive('ghost_lap1', L - 400, 12);
  check('the car went over the line during the run', run.distM > L, `${run.distM.toFixed(0)} m`);
  check(
    'a room (ghost_lap1): "Contact on in 3", 2, 1, then "Contact on"',
    run.seen.join(' | ') === [ENDING(3), ENDING(2), ENDING(1), ENDED].join(' | '),
    run.seen.join(' | ') || 'nothing said',
  );
  const open = drive('protected', L - 400, 12);
  check('an open race (protected) says the same', open.seen.join('|') === run.seen.join('|') && open.seen.length === 4, open.seen.join(' | ') || 'nothing said');
}
{
  // 400 m at 60 m/s: over the line 6.7 s in
  const still = drive('ghost_lap1', L - 400, 6.7 + END_NOTICE_S - 1.5);
  const after = drive('ghost_lap1', L - 400, 6.7 + END_NOTICE_S + 1);
  check('…still on screen shortly after the line', still.last.includes(ENDED));
  check(`…and gone ${END_NOTICE_S} s after it`, after.seen.includes(ENDED) && !after.last.includes(ENDED));
}
check('full contact (on): nothing to say', drive('on', L - 400, 12).seen.length === 0);
check('Ghost mode (off): nothing to say, contact never comes on', drive('off', L - 400, 12).seen.length === 0);
check('a spectator has no car to count down', drive('ghost_lap1', L - 400, 12, true).seen.length === 0);
{
  // Taken up past the ghost (a car back in the race after a reload): no "Contact on" out of nowhere
  const late = drive('ghost_lap1', L + 500, 6);
  check('a car first seen past the ghost is not told "Contact on"', late.seen.length === 0, late.seen.join(' | '));
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll opening-lap end notice checks passed');
