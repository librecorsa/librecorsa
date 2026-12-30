/**
 * A private room's race with AI drivers on Physics V4 (src/lib/sim/room-ai.ts), headless: the host's car and the room's
 * AI cars in one V4 world on the real st build, a guest over a delayed link (scripts/lib/room-race-harness.ts
 * `RoomAiRace`), on the Test Pad, so it needs no hosted file. The wire and the lobby are verify-room-ai.ts's, what goes
 * wrong is verify-room-ai-trouble.ts's, contact by the room's rule verify-ghost-lap-one.ts's.
 *
 * 1. A race from the room's practice to its result and another after it: the grid, the lights, what the guest sees, a
 *    wrecked AI car, the finish order, the lobby and race control; the second race with the AI cars anew.
 * 2. Contact, one hit each: an AI car into the host's car as V4 has it, into the guest's as the guest's own game
 *    resolves its half, and none at all in Ghost mode.
 * 3. The AI drivers of a room are those of an AI race at the same level: the pace V4 is given for each, and a lap.
 * 4. A rolling start, an early chequered flag, six AI cars, a mandatory stop (RISE short, when it is here).
 * 5. The race director's flags: a virtual safety car that ends, a full-course yellow's and a red flag's speed limit.
 *
 *   npx tsx scripts/verify/verify-room-ai-race.ts
 */
import type { ResultMessage } from '../../src/lib/net/official-result';
import { AI_SKILL_LEVELS } from '../../src/lib/sim/ai-tuning';
import { newV4SessionState } from '../../src/lib/v4-session-inputs';
import type { V4AiField } from '../../src/lib/sim/v4-ai-field';
import { loadCircuit } from '../lib/room-race-harness';
import { botsOf, cars, isBot, racing, room, until } from '../lib/room-ai-check';
import { startV4PageRace } from '../lib/v4-page-race';
import { FCY_TOLERANCE_KMH, FLAG_GRACE_S, GREEN_DELAY_S, RED_LIMIT_KMH } from '../../src/lib/net/steward/race-flags';
import type { RaceFlagRequest } from '../../src/lib/net/wire';
import { pitBoxIndex } from '../../src/lib/sim/pit/ai-pit';
import { hasV4Wasm } from '../lib/v4-session';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const section = (title: string) => console.log(`\n-- ${title}`);
const quantile = (xs: number[], q: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * q))] ?? NaN;

async function twoRaces(): Promise<void> {
  section('1. A race and another after it: host, guest and three AI cars');
  await room({ aiDrivers: 3, laps: 2, stewards: true, damage: 'full' }, async (h) => {
    const g = h.guest!;
    const L = h.track.totalLengthM;
    let bots = 0;
    for (let i = 0; i < 60; i++) {
      await h.step();
      bots += botsOf(h.host).length + botsOf(g).length + (h.field ? 1 : 0);
    }
    check("no AI car in the room's practice", bots === 0, String(bots));

    const start = (await h.startRace(500))!;
    const grid = start.grid;
    check('the grid: the players first, then the AI cars', grid.length === 5 && !grid.slice(0, 2).some(isBot) && grid.slice(2).every(isBot), grid.join(' '));
    check('the guest has the same grid', g.race?.start.id === start.id && g.race?.start.grid.join() === grid.join());
    await until(h, 20, () => h.host.frame?.phase === 'lights');
    const place = (s: number) => (((s + L / 2) % L) + L) % L;
    const row = [h.host.car.sMeters, g.car.sMeters, ...cars(h).map((c) => c.sim.sMeters)].map(place);
    check('they stand in that order on the road', row.every((s, i) => i === 0 || s < row[i - 1] - 3), row.map((s) => s.toFixed(0)).join(' '));

    // ---- To the flag, the second AI car wrecked in its first lap
    let onGridMaxKmh = 0;
    let guestSawAll = 0;
    let frames = 0;
    const launched = new Map<string, number>();
    const errs: number[] = [];
    const disconnected = new Set<string>();
    let wreckedAtS: number | null = null;
    // (typed by their casts: the closures set them, which an annotation alone would narrow away)
    let lastInS = null as number | null;
    let finalAtS = null as number | null;
    const out = 'bot_2';
    const ended = await until(h, 200, () => {
      const f = h.host.frame!;
      const mine = botsOf(h.host);
      if (!racing(h)) {
        for (const b of mine) onGridMaxKmh = Math.max(onGridMaxKmh, b.speedKmh);
        return false;
      }
      frames++;
      const seen = botsOf(g);
      if (seen.length === mine.length && mine.length === 3) guestSawAll++;
      for (const b of mine) if (b.speedKmh > 20 && !launched.has(b.peerId)) launched.set(b.peerId, f.raceTimeS);
      for (const b of seen) {
        const at = mine.find((p) => p.peerId === b.peerId);
        if (at && at.speedKmh > 30) errs.push(b.position.distanceTo(at.position));
      }
      if (wreckedAtS === null && f.raceTimeS > 25) {
        wreckedAtS = f.raceTimeS;
        const car = (h.field as unknown as { cars: { ai: unknown; retired: boolean; retiredAtS: number; control: { retire(): void } }[] }).cars.filter((c) => c.ai)[1];
        car.retired = true;
        car.retiredAtS = f.raceTimeS;
        car.control.retire();
      }
      for (const s of g.race!.status(g.frame!, 0).standings) if (s.dnfReason === 'disconnected') disconnected.add(s.driverCode);
      const inS = (h.host.result?.rows ?? []).flatMap((r) => (r.timeS === null ? [] : [r.timeS - r.penaltyS]));
      if (inS.length > 0) lastInS = Math.max(...inS);
      if (h.host.result?.final) finalAtS ??= f.raceTimeS;
      return h.host.result?.final === true && g.result?.final === true;
    });
    check('the AI cars stand on the grid until the lights go out', onGridMaxKmh < 1, `${onGridMaxKmh.toFixed(2)} km/h`);
    const reactions = [...launched.values()];
    check('they launch at lights out, each after its reaction', reactions.length === 3 && reactions.every((t) => t > 0.1 && t < 3), reactions.map((t) => t.toFixed(2)).join(', '));
    check('the guest draws them all race', frames > 0 && guestSawAll / frames > 0.97, `${guestSawAll}/${frames} frames`);
    check('where the host has them (30 ms each way)', quantile(errs, 0.5) < 0.5 && quantile(errs, 0.95) < 1.5, `median ${quantile(errs, 0.5).toFixed(2)} m, p95 ${quantile(errs, 0.95).toFixed(2)} m`);
    const rows = h.host.result?.rows ?? [];
    const row2 = rows.find((r) => r.peer === out);
    check('the race ends with a result on both sides, the same', ended && JSON.stringify(h.host.result) === JSON.stringify(g.result), `${rows.length} rows`);
    const running = rows.filter((r) => !r.dnf);
    check('every car running did its two laps', running.length === 4 && running.every((r) => r.laps === 2 && r.timeS !== null && (r.bestLapMs ?? 0) > 20_000), running.map((r) => `${r.peer} ${r.timeS?.toFixed(1)}`).join(', '));
    check('in the order of their times', running.every((r, i) => r.position === i + 1 && (i === 0 || r.timeS! >= running[i - 1].timeS!)));
    check('the wrecked one is out: no time, last', row2?.dnf === true && row2.timeS === null && row2.position === 5, JSON.stringify(row2));
    check("and doesn't hold the result up", finalAtS !== null && lastInS !== null && finalAtS - lastInS < 2, `last car in at ${lastInS?.toFixed(1)} s, final at ${finalAtS?.toFixed(1)} s`);
    const board = g.race!.status(g.frame!, 0);
    const outRow = board.standings.find((s) => s.retired);
    check('the guest shows it retired, never disconnected', outRow?.dnfReason === 'damage' && disconnected.size === 0, `${outRow?.dnfReason}, disconnected: ${[...disconnected].join() || 'none'}`);
    check('the tower and the results mark the AI cars, and only them', board.standings.filter((s) => s.ai).length === 3 && (board.results ?? []).filter((r) => r.ai && !r.isPlayer).length === 3 && board.standings.length === 5);
    check('the lobby says it is out', [h.host, g].every((s) => s.mp.lobby?.ai?.find((a) => a.id === out)?.out === true));
    const onBots = [...h.host.calls, ...g.calls].filter((c) => isBot(c.peer));
    check('race control never calls an AI car', onBots.length === 0, JSON.stringify(onBots));
    const told = newV4SessionState();
    h.host.car.v4SessionState?.(told);
    check("the host's car races on a room's terms: no AI race's fuel load", Number.isNaN(told.raceFuelNeedKg) && !told.burnsFuel);

    // ---- Back to the lobby, and another
    h.host.mp.abortRace();
    let after = 0;
    for (let i = 0; i < 30; i++) {
      await h.step();
      if (i > 5) after += botsOf(g).length + botsOf(h.host).length + (h.field ? 1 : 0);
    }
    check('back in the lobby the AI cars are gone', after === 0, String(after));
    h.host.mp.setLobbySettings({ laps: 1, aiDrivers: 2 });
    h.host.result = g.result = null;
    const again = (await h.startRace(500))!;
    const field2 = h.field;
    check('another race in the room has its AI cars anew', again.id !== start.id && field2 !== null && cars(h).length === 2 && again.grid.filter(isBot).length === 2, again.grid.join(' '));
    const early: number[] = [];
    const done = await until(h, 120, () => {
      if (!racing(h)) early.push(...botsOf(h.host).map((p) => p.speedKmh));
      return h.host.result?.final === true && g.result?.final === true;
    });
    const rows2 = (h.host.result as ResultMessage | null)?.rows ?? [];
    check('they stand for its lights, race it and are in its result', early.length > 0 && Math.max(...early) < 1 && done && rows2.filter((r) => isBot(r.peer) && !r.dnf && r.laps === 1).length === 2, rows2.map((r) => `${r.position} ${r.peer} ${r.timeS?.toFixed(1)}`).join(', '));
  });
}

async function contacts(): Promise<void> {
  section('2. One hit for a contact, and none in Ghost mode');
  for (const collisions of ['on', 'off'] as const) {
    await room({ aiDrivers: 2, laps: 3, collisions, stewards: true }, async (h) => {
      const g = h.guest!;
      await h.startRace(300);
      await until(h, 30, () => racing(h) && h.host.frame!.raceTimeS > 6);
      const field = h.field as V4AiField;
      // On the back straight, clear of each other: the AI cars a long way ahead, the host's and the guest's as they are
      const from = h.host.car.sMeters;
      await h.move(1, from + 500, 0, 20);
      await h.move(2, from + 700, 0, 20);
      for (let i = 0; i < 20; i++) await h.step();
      const aiMs = () => h.host.peers.find((p) => p.peerId === 'bot_1')!.speedKmh / 3.6;
      const counts = () => ({ host: h.host.hits.get('bot_1') ?? 0, guest: h.roomAi.current!.playerContacts.get(`bot_1>${g.mp.localPeerId}`) ?? 0, own: g.hits.get('bot_1') ?? 0 });
      /** AI car 1 put `aheadM` of a car at its line, `fasterMs` faster: what each one's speed jumps by in the next half second */
      const crash = async (at: { s: number; lat: number; vMs: number }, speedOf: () => number, aheadM: number, fasterMs: number) => {
        const before = counts();
        await h.move(1, at.s + aheadM, at.lat, at.vMs + fasterMs);
        for (let i = 0; i < 5 && Math.abs(aiMs() - at.vMs - fasterMs) > 3; i++) await h.step();
        let ai = aiMs();
        let other = speedOf();
        let aiJump = 0;
        let otherJump = 0;
        for (let i = 0; i < 30; i++) {
          await h.step();
          const [a, o] = [aiMs(), speedOf()];
          // (over a frame: the hit, not the pedals)
          if (Math.abs(a - ai) > 1.5) aiJump += a - ai;
          if (Math.abs(o - other) > 1.5) otherJump += o - other;
          [ai, other] = [a, o];
        }
        const after = counts();
        return { aiJump, otherJump, host: after.host - before.host, guest: after.guest - before.guest, own: after.own - before.own };
      };
      const c = h.host.car;
      const byHost = await crash({ s: c.sMeters, lat: c.lateralOffsetM, vMs: c.vxMs }, () => h.host.car.vxMs, 7.5, -12);
      await h.move(1, h.host.car.sMeters + 500, 0, 20);
      for (let i = 0; i < 60; i++) await h.step();
      const q = h.host.peers.find((p) => p.peerId === g.mp.localPeerId)!;
      const on = h.track.projectWorldToTrack(q.position.x, q.position.z, q.trackS);
      const byGuest = await crash({ s: on.s, lat: on.lateralOffset, vMs: q.speedKmh / 3.6 }, () => g.car.vxMs, 7.5, -12);
      const jumps = (r: typeof byHost) => `AI car ${r.aiJump.toFixed(1)} m/s, the other ${r.otherJump.toFixed(1)} m/s`;
      if (collisions === 'on') {
        // Two cars as heavy, 12 m/s apart: each takes some 6 m/s and a little for the bounce. Hit twice, it would be 12
        const once = (v: number) => v > 3 && v < 9;
        check("the host's car into the back of an AI car: V4 records it and each takes its share, once", byHost.host > 0 && once(byHost.aiJump) && once(-byHost.otherJump), `${jumps(byHost)}, recorded ${byHost.host}`);
        check("the guest into the back of an AI car: the host's V4 moves that, the guest's game its own", byGuest.guest > 0 && byGuest.own > 0 && once(byGuest.aiJump), `${jumps(byGuest)}, recorded ${byGuest.guest}, the guest's frames ${byGuest.own}`);
        check("the page's own contact pass touches no car of a room", field.contactCheck.field === 0, `${field.contactCheck.field}`);
      } else {
        check("Ghost mode: the host's car and the guest's go through an AI car", byHost.host + byHost.own + byGuest.guest + byGuest.own + field.contactCheck.v4 === 0 && [byHost, byGuest].every((r) => r.aiJump === 0 && r.otherJump === 0), `${jumps(byHost)}; ${jumps(byGuest)}`);
      }
    });
  }
}

async function samePace(): Promise<void> {
  section("3. A room's AI drivers are an AI race's at the same level");
  const skill = AI_SKILL_LEVELS[2].value;
  const seed = 77;
  loadCircuit('test_pad');
  const paceOf = (f: V4AiField) => (f as unknown as { cars: { ai: unknown; basePace: number; code: string }[]; paceSent: number[] }).cars.flatMap((c) => (c.ai ? [c.basePace] : []));
  const solo = await startV4PageRace({ aiCars: 2, seed, skill });
  await solo.ready();
  solo.field.raceLaps = 2;
  solo.field.startRace(true);
  const soloPace = paceOf(solo.field);
  const lapsOf = (clocks: { bestLapMs: number | null }[]) => clocks.map((c) => (c.bestLapMs ?? NaN) / 1000);
  const soloClocks = () => (solo.field as unknown as { cars: { ai: unknown; clock: { bestLapMs: number | null; lapsDone: number } }[] }).cars.flatMap((c) => (c.ai ? [c.clock] : []));
  for (let i = 0; i < 60 * 130 && !soloClocks().every((c) => c.lapsDone >= 2); i++) await solo.frame(1 / 60, { brake: 1 });
  const soloLaps = lapsOf(soloClocks());
  await solo.close();
  await room({ aiDrivers: 2, laps: 2, guest: false, aiSkill: skill, seed }, async (h) => {
    await h.startRace(300);
    check('the pace each is given is the same', paceOf(h.field!).join() === soloPace.join(), `${soloPace.map((p) => p.toFixed(4)).join(', ')} at level ${skill}`);
    // (the host's car, first on the grid as the solo race's player is not, off their road)
    h.hostPaused = true;
    await until(h, 130, () => cars(h).every((c) => c.clock.lapsDone >= 2));
    const laps = lapsOf(cars(h).map((c) => c.clock));
    check('and so are their laps, to half a second', laps.every((t, i) => Math.abs(t - soloLaps[i]) < 0.5), `room ${laps.map((t) => t.toFixed(2)).join(', ')} s, AI race ${soloLaps.map((t) => t.toFixed(2)).join(', ')} s`);
  });
}

async function starts(): Promise<void> {
  section('4. A rolling start, an early flag, six AI cars, a mandatory stop');
  await room({ aiDrivers: 1, laps: 4, startType: 'rolling', guest: false }, async (h) => {
    await h.startRace(500);
    check('every rival is AI: no room race won or lost (race history)', h.host.race?.status(h.host.frame!, 0).aiRivalsOnly === true);
    let pace: number | undefined;
    let formationMax = 0;
    let greenAtS = null as number | null;
    let greenMax = 0;
    await until(h, 45, () => {
      const bot = h.host.peers.find((p) => p.bot);
      if (!racing(h) || !bot) return false;
      const p = h.host.race!.rollingTargetPaceMs;
      if (p !== undefined) {
        pace ??= p;
        formationMax = Math.max(formationMax, bot.speedKmh / 3.6);
      } else {
        greenAtS ??= h.host.frame!.raceTimeS;
        greenMax = Math.max(greenMax, bot.speedKmh / 3.6);
      }
      return greenAtS !== null && h.host.frame!.raceTimeS > greenAtS + 5;
    });
    check('rolling: the AI car holds the formation pace', pace !== undefined && formationMax > pace - 3 && formationMax <= pace + 2, `pace ${pace?.toFixed(1)} m/s, max ${formationMax.toFixed(1)} m/s`);
    check('and races once it goes green', greenAtS !== null && greenMax > (pace ?? 0) + 10, `green at ${greenAtS?.toFixed(1)} s, then ${greenMax.toFixed(1)} m/s`);
    // The race director's early chequered flag, with the host's car parked: the AI car takes it, and stops racing
    h.hostPaused = true;
    const flag = h.host.race!;
    const shown = flag.showFlag({ kind: 'chequered' });
    flag.setRaceFlag(shown ?? undefined);
    await until(h, 130, () => (cars(h)[0]?.clock.finishTimeS ?? null) !== null);
    const clock = cars(h)[0].clock;
    check("an early chequered flag: the AI car takes it on the leader's lap, not the race's", shown?.laps !== undefined && clock.finishLaps === shown.laps && shown.laps < 4, `flag after ${shown?.laps}, finished after ${clock.finishLaps}`);
    for (let i = 0; i < 120; i++) await h.step();
    check('and does no lap after it', clock.lapsDone === shown?.laps, String(clock.lapsDone));
  });
  await room({ aiDrivers: 6, laps: 5, guest: true }, async (h) => {
    const start = await h.startRace(300);
    const g = h.guest!;
    check('six AI cars: all on the grid and in the guest\'s lobby', start?.grid.filter(isBot).length === 6 && g.mp.lobby?.ai?.length === 6 && g.mp.roomAiIds().size === 6);
    let frames = 0;
    let all = 0;
    await until(h, 30, () => {
      if (!racing(h)) return false;
      frames++;
      if (botsOf(g).length === 6) all++;
      return h.host.frame!.raceTimeS > 10;
    });
    const d = cars(h).map((c) => c.clock.distM);
    check('all six race, and the guest draws them', d.length === 6 && d.every((m) => m > 150) && all / frames > 0.97, `${d.map((m) => m.toFixed(0)).join(' ')} m, ${all}/${frames} frames`);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
    console.log(`      the host's page a frame: ${mean(h.hostFrameMs).toFixed(2)} ms, of it the AI cars ${mean(h.aiMs).toFixed(2)} ms (V4 steps in its worker)`);
  });
  await room({ aiDrivers: 1, laps: 3, pitStops: 1, guest: false }, async (h) => {
    await h.startRace(300);
    check('no pit lane, no mandatory stop: none asked of a car, the AI car plans none', h.host.race!.pitStopsRequired === 0 && h.field!.pitStopsRequired === 0);
  });
  if (!loadCircuit('rwanda_official_short')) {
    console.log("SKIP  a mandatory stop: RISE Motordrome's short circuit isn't here (npm run fetch-dev-content)");
    return;
  }
  await room({ trackId: 'rwanda_official_short', aiDrivers: 1, laps: 3, pitStops: 1, guest: true }, async (h) => {
    const start = (await h.startRace(300))!;
    // (a player's box: drive-session.ts, by its slot on the room's grid)
    const boxes = start.grid.map((id, i) => (isBot(id) ? (h.field as unknown as { cars: { ai: unknown; pitBox: number }[] }).cars.find((c) => c.ai)!.pitBox : pitBoxIndex(h.track.pitLane!, i, start.grid.length)));
    check('each car has a pit box of its own, the AI car too', new Set(boxes).size === start.grid.length, start.grid.map((id, i) => `${id} ${boxes[i]}`).join(', '));
    await until(h, 30, () => racing(h) && h.host.frame!.raceTimeS > 5);
    h.hostPaused = true;
    // On to the end of its second lap, where it means to stop (each move short enough for its lap clock)
    const L = h.track.totalLengthM;
    for (let at = L / 3; at < 2 * L - 900; at += L / 3) {
      await h.move(1, at, 0, 40);
      for (let i = 0; i < 4; i++) await h.step();
    }
    await h.move(1, 2 * L - 900, 0, 50);
    let inLane = false;
    let ghostInLane = true;
    let boxed = false;
    const g = h.guest!;
    const back = await until(h, 120, () => {
      const seen = g.peers.find((p) => p.bot);
      const car = (h.field as unknown as { cars: { ai: unknown; pitStops: number; pitRun: { phase: string } | null }[] }).cars.find((c) => c.ai)!;
      if (car.pitRun?.phase === 'service') boxed = true;
      if (car.pitRun && seen?.inPit) {
        inLane = true;
        ghostInLane &&= seen.hazard === true;
      }
      return car.pitStops > 0 && car.pitRun === null;
    });
    check('a mandatory stop: the AI car serves it, seen in the pit lane by the guest', back && inLane && boxed, `in the lane ${inLane}, in the box ${boxed}, out again ${back}`);
    check('and every car passes through it there', ghostInLane);
    const book = (h.host.race as unknown as { stops: { stopsOf(id: string): number } }).stops;
    for (let i = 0; i < 30; i++) await h.step();
    check('and the host counts it as made', book.stopsOf('bot_1') === 1, String(book.stopsOf('bot_1')));
  });
}

/** The AI cars under the race director's flags as a player must be: down to the limit in the time a player has, and racing again on the green */
async function flags(): Promise<void> {
  section("5. The race director's flags");
  await room({ aiDrivers: 3, laps: 9, guest: false }, async (h) => {
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 12);
    const race = h.host.race!;
    const show = (request: RaceFlagRequest) => race.setRaceFlag(race.showFlag(request) ?? undefined);
    const kmh = () => cars(h).map((c) => c.sim.telemetry.speedKmh);
    const order = () => cars(h).map((c) => ({ code: c.code, m: c.clock.distM })).sort((a, b) => b.m - a.m).map((c) => c.code).join();
    /** The next `s` seconds: the fastest and slowest any of them went, and whether any was a hazard to the others */
    const watch = async (s: number) => {
      let [max, min, yellow] = [0, Infinity, false];
      for (let i = 0; i < s * 60; i++) {
        await h.step();
        max = Math.max(max, ...kmh());
        min = Math.min(min, ...kmh());
        yellow ||= cars(h).some((c) => h.field!.underYellow(c.sim.sMeters));
      }
      return { max, min, yellow, text: `${min.toFixed(0)}-${max.toFixed(0)} km/h` };
    };
    // The host's car out of it: the AI cars are held up by nobody
    h.hostPaused = true;

    show({ kind: 'vsc' });
    await watch(8);
    const vsc = h.field!.vscActive;
    show({ kind: 'green' });
    await watch(GREEN_DELAY_S - 0.5);
    const ending = h.field!.vscActive;
    await watch(1);
    check('a virtual safety car holds until its green comes, then it is over for them too', vsc && ending && !h.field!.vscActive, `${vsc} ${ending} ${h.field!.vscActive}`);
    const fast = await until(h, 45, () => Math.max(...kmh()) > 230);
    check('and they race again', fast, `${Math.max(...kmh()).toFixed(0)} km/h`);

    // At racing speed on the straight, the lowest limit there is
    show({ kind: 'fcy', limitKmh: 60 });
    const [was, before] = [Math.max(...kmh()), order()];
    await watch(1.5);
    const soon = Math.max(...kmh());
    await watch(FLAG_GRACE_S - 1.5);
    const fcy = await watch(3);
    check('a full-course yellow: at its limit once the time to slow down is over', fcy.max <= 60 + FCY_TOLERANCE_KMH && fcy.min > 50, fcy.text);
    check('slowing to it evenly, not on the spot', soon < was && soon > 120, `${was.toFixed(0)} km/h, ${soon.toFixed(0)} after 1.5 s`);
    check('nobody passes under it, nor is a car at the limit a hazard', order() === before && !fcy.yellow, `${before} -> ${order()}`);
    show({ kind: 'red' });
    const red = await watch(4);
    check("a red flag after it: no faster than its limit", red.max <= RED_LIMIT_KMH + FCY_TOLERANCE_KMH && red.max > 70, red.text);
    show({ kind: 'green' });
    await watch(GREEN_DELAY_S);
    const green = await watch(6);
    check('green: they race on, none of them a hazard getting back up to speed', green.max > 120 && !green.yellow, green.text);
  });
}

async function main(): Promise<void> {
  if (!hasV4Wasm()) {
    console.log('SKIP  no V4 build (public/wasm/st): scripts/build-wasm.sh makes it');
    process.exit(0);
  }
  const only = process.argv.slice(2);
  for (const [name, run] of Object.entries({ races: twoRaces, contacts, pace: samePace, starts, flags })) if (only.length === 0 || only.includes(name)) await run();
  console.log(failures.length === 0 ? '\nAll room AI race checks passed.' : `\n${failures.length} FAILED:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}
void main();
