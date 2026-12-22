/**
 * Headless checks of the scheduled races run on the car's own setup (playtest 2 Dec 2026 follow-up):
 * - the rule (race-rotation.ts `fixedSetupSlot`): from 2026-W50 the race at half past the hour, one in four, the
 *   weekly race where one runs (the hourly long race at :00 runs each driver's own setup); none before;
 * - what the server says (cloudflare/api/race.ts `publicPair`, the welcome, the split hand-on, /api/races/waiting):
 *   `fixedSetup: true` on those races only, the other races' words unchanged, and the welcome a live-build game reads
 *   (it ignores the rule and races on its own setup: nothing refuses it);
 * - what the game reads of it (race-results.ts `parseScheduledRace`, race-entry.ts `scheduledRaceRules`);
 * - the car (race-fixed-setup.ts): the car's own setup on, the player's back after, and the garage's lock.
 *
 *   npx tsx scripts/verify/verify-race-fixed-setup.ts
 */
import { raceWaiting, routeRaceSocket } from '../../cloudflare/api/index';
import { publicPair, RaceServer } from '../../cloudflare/api/race';
import type { Env } from '../../cloudflare/api/types';
import { RACE_SCHEDULE_VERSION, raceSlot } from '../../src/lib/net/race-schedule';
import { fixedSetupSlot, isWeeklySlot, scheduledRace, weeklyRaceRuns, type ScheduledRace } from '../../src/lib/net/race-rotation';
import { raceObjectName, SPILL_STATUS } from '../../src/lib/net/race-splits';
import { parseRaceWaiting, parseScheduledRace } from '../../src/lib/net/race-results';
import { raceSeatsOn } from '../../src/lib/net/grid-slots';
import { WEEKLY_FIXED_SETUP_FROM_MS } from '../../src/lib/net/weekly-challenge';
import { PROTOCOL_VERSION } from '../../src/lib/net/wire';
import { scheduledRaceRules } from '../../src/lib/sim/race-entry';
import { FakeSocket, fakeState } from '../lib/fake-cloudflare';
import { roomSimRevision } from '../../src/lib/sim/v4-realism';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

// The Workers runtime's globals the race server uses
Object.assign(globalThis, {
  WebSocketRequestResponsePair: class {
    constructor(
      public request: string,
      public response: string,
    ) {}
  },
  WebSocketPair: class {
    0 = new FakeSocket();
    1 = new FakeSocket();
  },
});

const SLOT_S = 900;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const V = String(PROTOCOL_VERSION);
/** The physics a page says on its race socket (`&sim=`): the race server takes only its own */
const SIM = String(roomSimRevision(0, true));
const token = (c: string) => c.repeat(16);
const welcomeOf = (ws: FakeSocket) => ws.sent.find((m) => m.t === 'welcome') as Record<string, unknown> | undefined;
const slotAt = (ms: number) => Math.ceil(ms / (SLOT_S * 1000));
const racesOn = (fromMs: number, toMs: number, slotS = SLOT_S): ScheduledRace[] => {
  const out: ScheduledRace[] = [];
  for (let i = Math.ceil(fromMs / (slotS * 1000)); i * slotS * 1000 < toMs; i++) out.push(scheduledRace(i, slotS));
  return out;
};

/** A race namespace of real race servers on stand-in state (as verify-race-splits.ts), on the clock `now` */
function racesOf(now: () => number) {
  const objects = new Map<string, { server: RaceServer; state: ReturnType<typeof fakeState> }>();
  const objectOf = (name: string) => {
    let o = objects.get(name);
    if (!o) {
      const state = fakeState();
      o = { server: new RaceServer(state, {} as Env, now, 'inline'), state };
      objects.set(name, o);
    }
    return o;
  };
  const ns = {
    idFromName: (name: string) => ({ toString: () => name }),
    get: (id: { toString(): string }) => ({
      fetch: async (r: Request) =>
        objectOf(id.toString())
          .server.fetch(r)
          .catch(() => new Response('taken', { status: 200 })),
    }),
  };
  const cars = (name: string) => (objects.get(name)?.state.sockets ?? []).filter((s) => s.tags.includes('car'));
  return { ns: ns as unknown as Parameters<typeof routeRaceSocket>[0], objects, objectOf, cars };
}

const socketRequest = (peer: string, tok: string) =>
  new Request(`https://librecorsa.org/api/races/next?peer=${peer}&token=${tok}&v=${V}&sched=${RACE_SCHEDULE_VERSION}&sim=${SIM}`, { headers: { Upgrade: 'websocket' } });

async function main() {
  // --- The rule ---
  const w49 = racesOn(Date.UTC(2026, 10, 30), WEEKLY_FIXED_SETUP_FROM_MS);
  check('before 2026-W50 no scheduled race runs a fixed setup (boards and races as they were)', w49.length === 7 * 96 && w49.every((r) => r.fixedSetup === undefined), `${w49.length} races`);
  const firstDay = racesOn(WEEKLY_FIXED_SETUP_FROM_MS, WEEKLY_FIXED_SETUP_FROM_MS + DAY_MS);
  const fixedFirstDay = firstDay.filter((r) => r.fixedSetup === true);
  check('from 2026-W50 one race in four runs the car\'s own setup (24 a day)', fixedFirstDay.length === 24 && firstDay.length === 96, `${fixedFirstDay.length} / ${firstDay.length}`);
  check(
    'those are the races at half past, :30 (the long race at :00 is on the drivers\' own setups)',
    fixedFirstDay.every((r) => new Date(r.startsMs).getUTCMinutes() === 30) && firstDay.filter((r) => r.fixedSetup !== true).every((r) => new Date(r.startsMs).getUTCMinutes() !== 30),
  );
  const boundary = scheduledRace(slotAt(WEEKLY_FIXED_SETUP_FROM_MS + HOUR_MS / 2), SLOT_S);
  const lastBefore = scheduledRace(slotAt(WEEKLY_FIXED_SETUP_FROM_MS - HOUR_MS / 2), SLOT_S);
  check(
    'the first is the race at Monday 7 December 2026 00:30 UTC; the :30 race an hour before is not',
    boundary.fixedSetup === true && boundary.startsMs === WEEKLY_FIXED_SETUP_FROM_MS + HOUR_MS / 2 && lastBefore.fixedSetup === undefined,
  );
  // Four weeks on: where the week's pair races, the fixed race is the weekly race (the week's time trial's car and circuit)
  const month = racesOn(WEEKLY_FIXED_SETUP_FROM_MS, WEEKLY_FIXED_SETUP_FROM_MS + 28 * DAY_MS);
  const weeksWithRace = month.filter((r) => weeklyRaceRuns(r.startsMs));
  check(
    'in a week whose pair races, the fixed-setup races are exactly its weekly races',
    weeksWithRace.length > 0 && weeksWithRace.every((r) => (r.fixedSetup === true) === r.weekly),
    `${weeksWithRace.filter((r) => r.weekly).length} weekly races in the weeks that have them`,
  );
  const weeksWithout = month.filter((r) => !weeklyRaceRuns(r.startsMs));
  check(
    'in a week without one, still the :30 race (a list pair): "half past every hour" either way',
    weeksWithout.every((r) => (r.fixedSetup === true) === isWeeklySlot(r.index, SLOT_S) && !r.weekly),
    `${weeksWithout.length} races in weeks without a weekly race`,
  );
  const allSlots = month.every((r) => (r.fixedSetup === true) === fixedSetupSlot(r.index, SLOT_S));
  check('every race says what fixedSetupSlot says of its slot (splits and the look ahead agree)', allSlots);
  // 20-minute slots: the first race from half past on (:40)
  const old = racesOn(WEEKLY_FIXED_SETUP_FROM_MS, WEEKLY_FIXED_SETUP_FROM_MS + DAY_MS, 1200);
  check(
    'on 20-minute slots, the first race from half past on, at :40 (one in three)',
    old.filter((r) => r.fixedSetup).length === 24 && old.length === 72 && old.filter((r) => r.fixedSetup).every((r) => new Date(r.startsMs).getUTCMinutes() === 40),
  );

  // --- What the server says ---
  const fixedRace = boundary;
  const ownRace = scheduledRace(fixedRace.index + 1, SLOT_S);
  check('the server tells the game a fixed-setup race is one', publicPair(fixedRace).fixedSetup === true);
  check(
    'and says nothing new of any other race (the words are as before)',
    !('fixedSetup' in publicPair(ownRace)) && Object.keys(publicPair(ownRace)).sort().join() === ['laps', 'trackId', 'vehicle', 'weekly', 'week', ...(ownRace.car ? ['car'] : [])].sort().join(),
    Object.keys(publicPair(ownRace)).join(','),
  );
  check('a race kept from before the rule (no field) reads as on the drivers\' own setups', !('fixedSetup' in publicPair({ ...fixedRace, fixedSetup: undefined })));

  // The welcome: a game on the live build reads t, now, startsMs and index only; this one reads the race too
  let nowMs = fixedRace.startsMs - 5 * 60_000;
  const now = () => nowMs;
  {
    const state = fakeState();
    const server = new RaceServer(state, {} as Env, now, 'inline');
    const ws = new FakeSocket();
    const outcome = await server.connect(ws, 'peer_old', token('o'), raceSlot(fixedRace.index, SLOT_S), V);
    const w = welcomeOf(ws);
    check('a fixed-setup race takes a car as any race does (no setup is asked for or checked)', outcome === 'taken' && state.sockets.includes(ws) && ws.closed === null);
    check(
      'its welcome is one the live build reads (t, now, startsMs, index)',
      w?.t === 'welcome' && typeof w.now === 'number' && w.startsMs === fixedRace.startsMs && w.index === fixedRace.index,
    );
    const said = parseScheduledRace(w?.race);
    check('and this game reads the race as a fixed-setup one', said?.fixedSetup === true && said.week === fixedRace.week, JSON.stringify(w?.race));
    check('so the Races card and the grid say "Fixed setup"', scheduledRaceRules(said).ownSetup === false);
  }
  {
    const state = fakeState();
    const server = new RaceServer(state, {} as Env, now, 'inline');
    const ws = new FakeSocket();
    await server.connect(ws, 'peer_own', token('p'), raceSlot(ownRace.index, SLOT_S), V);
    const said = parseScheduledRace(welcomeOf(ws)?.race);
    check('another race\'s welcome carries no fixedSetup, and the game reads its own setup', said !== null && said.fixedSetup === undefined && scheduledRaceRules(said).ownSetup, JSON.stringify(welcomeOf(ws)?.race));
  }

  // Split 2 is handed Split 1's pair: the rule with it
  {
    nowMs = fixedRace.startsMs - 5 * 60_000;
    const seats = raceSeatsOn(fixedRace.trackId);
    const r = racesOf(now);
    for (let i = 0; i < seats + 2; i++) {
      const res = await routeRaceSocket(r.ns, socketRequest(`peer_${i}`, token('a')), SLOT_S, fixedRace.index);
      if (res.status === SPILL_STATUS) check(`car ${i} was handed a spill answer`, false);
    }
    const inS2 = r.cars(raceObjectName(SLOT_S, fixedRace.index, 2));
    const w2 = welcomeOf(inS2[0]);
    const meta2 = r.objectOf(raceObjectName(SLOT_S, fixedRace.index, 2)).state.store.get('meta') as { pair?: ScheduledRace } | undefined;
    check(`Split 2 (car ${seats + 1} on) runs the car's own setup too`, inS2.length === 2 && meta2?.pair?.fixedSetup === true && parseScheduledRace(w2?.race)?.fixedSetup === true, `${inS2.length} cars`);
    // The look ahead: the races list says which races run a fixed setup
    const ahead = await raceWaiting(r.ns, SLOT_S, new URL('https://librecorsa.org/api/races/waiting'), fixedRace.startsMs - 10 * 60_000);
    const read = parseRaceWaiting({ ...ahead, now: Date.now() });
    const flags = (read?.races ?? []).map((x) => x.fixedSetup === true);
    check('the Races card\'s list says it of each race (the :30 race only)', flags.length >= 2 && flags[0] === true && flags.slice(1, 4).every((f) => !f), flags.join(','));
  }

  // --- What the game reads ---
  const base = { trackId: 'spielberg', vehicle: 'amg-gt3', laps: 5, weekly: true, week: '2026-W50', startsMs: 1, index: 2 };
  check('the game reads fixedSetup: true', parseScheduledRace({ ...base, fixedSetup: true })?.fixedSetup === true);
  check('and nothing else as one ("true", 1, false)', [ 'true', 1, false ].every((v) => parseScheduledRace({ ...base, fixedSetup: v })?.fixedSetup === undefined));
  check('a race from an older server (no field) reads, on the drivers\' own setups', parseScheduledRace(base) !== null && parseScheduledRace(base)?.fixedSetup === undefined);
  check('no race named (before the schedule is read): own setup', scheduledRaceRules(null).ownSetup && scheduledRaceRules(undefined).ownSetup);

  console.log(failures.length === 0 ? '\nAll fixed-setup race checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main();
