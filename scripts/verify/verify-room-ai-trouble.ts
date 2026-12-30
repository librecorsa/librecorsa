/**
 * A private room's AI drivers when things go wrong or somebody goes (src/lib/sim/room-ai.ts), headless on Physics V4
 * (scripts/lib/room-race-harness.ts `RoomAiRace`), on the Test Pad:
 *
 * 1. The host in its pause menu, with its tab hidden, watching another car, in another car for the next race.
 * 2. A guest leaves; the host leaves, in the race or once it has taken its own flag.
 * 3. The host's V4 late (its page still loading at the lights): they go once it is there. V4 can't run them (failed
 *    before the race or in it, a build without what a room's race needs): the room races without them and says so on
 *    every screen, and nothing else drives them.
 * 4. A timed race ends them with everybody else.
 * 5. Players who never leave the grid: the AI cars behind them race.
 *
 *   npx tsx scripts/verify/verify-room-ai-trouble.ts
 */
import { v4SessionCar, hasV4Wasm } from '../lib/v4-session';
import { botsOf, cars, isBot, racing, room, until } from '../lib/room-ai-check';
import type { RoomAiRace, RoomAiRaceOptions, Side } from '../lib/room-race-harness';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};
const section = (title: string) => console.log(`\n-- ${title}`);
const dists = (h: RoomAiRace) => cars(h).map((c) => c.clock.distM);
const m = (xs: number[]) => xs.map((x) => x.toFixed(0)).join(',');

async function hostAway(): Promise<void> {
  section('1. The host away from its car');
  await room({ aiDrivers: 2, laps: 9 }, async (h) => {
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 8);
    const V4_0 = () => h.play.followPose;
    const at = () => ({ x: V4_0()!.pos[0], z: V4_0()!.pos[2] });
    const [d0, p0, t0] = [dists(h), at(), h.host.frame!.raceTimeS];
    h.hostPaused = true;
    // (V4 hears of it with the frame's rules, and takes them with the next frame's step)
    for (let i = 0; i < 2; i++) await h.step();
    const p1 = at();
    let seen = 0;
    for (let i = 0; i < 300; i++) {
      await h.step();
      if (botsOf(h.guest!).length === 2) seen++;
    }
    const d1 = dists(h);
    const p2 = at();
    check('paused: the AI cars race on', d1.every((d, i) => d - d0[i] > 100), `${m(d0)} -> ${m(d1)} m in ${(h.host.frame!.raceTimeS - t0).toFixed(1)} s`);
    check('and the guest sees them all the while', seen > 295, `${seen}/300 frames`);
    check("the host's car stands where it was, in V4 too", Math.hypot(p2.x - p1.x, p2.z - p1.z) < 0.01 && Math.hypot(p1.x - p0.x, p1.z - p0.z) < 3, `${Math.hypot(p2.x - p1.x, p2.z - p1.z).toFixed(3)} m`);
    // An AI car sent through it: out of play, nothing touches it
    const hits = () => [...h.host.hits.values()].reduce((a, b) => a + b, 0) + h.field!.contactCheck.v4;
    const before = hits();
    await h.move(1, h.host.car.sMeters - 15, h.host.car.lateralOffsetM, 30);
    for (let i = 0; i < 45; i++) await h.step();
    const by = cars(h)[0].sim.sMeters - h.host.car.sMeters;
    check('an AI car drives through it', hits() === before && by > 0 && by < 60, `${by.toFixed(0)} m past it`);
    h.hostPaused = false;
    const back = h.host.car.sMeters;
    for (let i = 0; i < 60; i++) await h.step();
    check('driven again, it goes on from there as fast as it was', h.host.car.sMeters - back > 5 && h.host.car.sMeters - back < 120, `${(h.host.car.sMeters - back).toFixed(0)} m in a second`);

    // A hidden tab: no frame for 5 s, then one. V4 is given a tenth of a second: they lose the distance, they don't leap
    const b = dists(h);
    await h.stepAfterGap(5000);
    await h.step();
    const jump = Math.max(...dists(h).map((d, i) => d - b[i]));
    check('back from a tab hidden for 5 s: no leap', jump < 15, `${jump.toFixed(1)} m`);
    const g0 = botsOf(h.guest!).length;
    for (let i = 0; i < 120; i++) await h.step();
    check('and the race goes on', g0 === 2 && dists(h).every((d, i) => d - b[i] > 20), m(dists(h)));

    // ---- The next race, with the host in another car
    h.host.mp.abortRace();
    for (let i = 0; i < 20; i++) await h.step();
    h.swapHostCar(v4SessionCar('amg-gt3', h.track, h.root));
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 6);
    check("the next race in another car: the AI cars are the host's new model, and race", cars(h).length === 2 && cars(h).every((c) => c.sim.vehicleId === 'amg-gt3' && c.clock.distM > 50 && !c.retired), `${cars(h).map((c) => `${c.sim.vehicleId} ${c.clock.distM.toFixed(0)} m`).join(', ')}`);
  });
}

async function leaving(): Promise<void> {
  section('2. Somebody leaves');
  await room({ aiDrivers: 2, laps: 9 }, async (h) => {
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 5);
    const g = h.guest!;
    const before = botsOf(g).length;
    // As the game does when a guest leaves a race: out of it, back to practice (laps there go to the boards)
    g.mp.leaveRace();
    g.race = null;
    let after = 0;
    const d0 = dists(h);
    for (let i = 0; i < 150; i++) {
      await h.step();
      if (i > 0) after += botsOf(g).length;
    }
    check('a guest back in practice never sees the AI cars, which race on', before === 2 && after === 0 && dists(h).every((d, i) => d - d0[i] > 50), `${before} before, ${after} after`);
  });
  await room({ aiDrivers: 2, laps: 9 }, async (h) => {
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 5);
    const before = botsOf(h.guest!).length;
    h.hostLeaves();
    await h.step();
    const { state, statusText } = h.guest!.mp.status;
    check('the host leaves: the guest is told', state === 'error', statusText);
    for (let i = 0; i < 300; i++) await h.step();
    check('and the AI cars go with it, as its own car does', before === 2 && h.guest!.peers.length === 0, `${before} before, ${h.guest!.peers.length} after`);
  });
  // The host home, with the others still racing, back to its practice: its AI cars can't race on in there
  await room({ aiDrivers: 2, laps: 1 }, async (h) => {
    const g = h.guest!;
    const home = (s: Side) => (s.race?.lapClock.finishTimeS ?? null) !== null;
    await h.startRace(300);
    // (the first AI car put close to the line, once a lap's time is one the book believes, so it is home as well)
    await until(h, 60, () => racing(h) && h.host.frame!.raceTimeS > 25);
    const L = h.track.totalLengthM;
    for (const at of [L / 3, (2 * L) / 3, L - 200]) {
      await h.move(1, at, 0, 50);
      for (let i = 0; i < 4; i++) await h.step();
    }
    const both = await until(h, 90, () => home(h.host) && home(g) && cars(h)[0].clock.finishTimeS !== null);
    const racingOn = cars(h)[1].clock.finishTimeS === null;
    h.hostStepsOut();
    const from = g.frame!.raceTimeS;
    const final = await until(h, 5, () => g.result?.final === true);
    const row = (id: string) => g.result?.rows.find((r) => r.peer === id);
    check('the host leaves after its flag: the result waits for no AI car', both && racingOn && final, `final ${final ? `${(g.frame!.raceTimeS - from).toFixed(1)} s on` : 'not within 5 s'}`);
    check('the one still racing retired, the one home classified', row('bot_2')?.dnf === true && row('bot_1')?.dnf === false && row('bot_1')?.timeS != null, g.result?.rows.map((r) => `${r.peer} ${r.dnf ? 'DNF' : r.timeS?.toFixed(1)}`).join(', '));
    check('and the guest is not told there were none', told(g) === 0);
  });
}

/** Race control's word on `s`'s screen that the race has no AI drivers */
const told = (s: Side) => (s.race?.status(s.frame!, 0).raceControl ?? []).filter((x) => /AI drivers/.test(x.text)).length;

async function without(): Promise<void> {
  section("3. V4 late, or it can't run them");
  await room({ aiDrivers: 2, laps: 9, v4: 'starting' }, async (h) => {
    await h.startRace(300);
    await until(h, 60, () => racing(h) && h.host.frame!.raceTimeS > 20);
    check('V4 not there at the lights: they are still in the race, nobody told otherwise', h.host.mp.lobby?.ai?.every((a) => a.out !== true) === true && told(h.host) === 0 && botsOf(h.guest!).length === 0);
    h.v4Now = undefined;
    for (let i = 0; i < 60 * 8; i++) await h.step();
    check('it comes 20 s on: they go from the grid, and the guest sees them', cars(h).length === 2 && cars(h).every((c) => !c.retired && c.clock.distM > 60 && c.clock.distM < 600) && botsOf(h.guest!).length === 2, `${m(dists(h))} m after 8 s`);
  });
  const cases: { name: string; opts: Partial<RoomAiRaceOptions>; during?: (h: RoomAiRace) => void; afterS: number }[] = [
    { name: 'V4 failed on this device', opts: { v4: 'failed' }, afterS: 0 },
    { name: 'V4 on its way at the lights, then failed', opts: { v4: 'starting' }, during: (h) => (h.v4Now = 'failed'), afterS: 3 },
    { name: "a build without the room's contact rules", opts: { lacks: ['set_contact_rules'] }, afterS: 0 },
    { name: 'a build without AI drivers', opts: { lacks: ['enable_ai_driver'] }, afterS: 0 },
    { name: 'V4 fails in the race', opts: {}, during: (h) => (h.v4Now = 'failed'), afterS: 3 },
  ];
  for (const { name, opts, during, afterS } of cases) {
    await room({ aiDrivers: 2, laps: 1, ...opts }, async (h) => {
      const g = h.guest!;
      await h.startRace(300);
      if (during) {
        await until(h, 30, () => racing(h) && h.host.frame!.raceTimeS > 3);
        during(h);
      }
      let worst = 0;
      let said = 0;
      await until(h, 40, () => {
        const f = h.host.frame!;
        if (racing(h) && f.raceTimeS > afterS + 0.5) worst = Math.max(worst, botsOf(h.host).length, botsOf(g).length);
        // (in the race already, a guest sees its AI cars retire)
        said = Math.max(said, during ? told(h.host) : Math.min(told(h.host), told(g)));
        return racing(h) && f.raceTimeS > afterS + 2;
      });
      const out = h.host.mp.lobby?.ai?.every((a) => a.out) === true && g.mp.lobby?.ai?.every((a) => a.out) === true;
      // (gone from the guest's road once its last packets are old)
      check(`${name}: no AI car on either side's road, out of the race for both`, out && h.field === null && (during !== undefined || worst === 0), `${worst} seen`);
      check(`… and ${during ? "the host's screen says" : 'both screens say'} so once`, said === 1, `${said}`);
      if (name !== cases[0].name) return;
      // The race itself goes on, and its result waits for nobody
      const done = await until(h, 90, () => h.host.result?.final === true && g.result?.final === true);
      const rows = h.host.result?.rows ?? [];
      check('… the players race to a final result, the AI drivers out of it', done && rows.filter((r) => !r.dnf).length === 2 && rows.filter((r) => isBot(r.peer)).every((r) => r.dnf), rows.map((r) => `${r.peer} ${r.dnf ? 'DNF' : r.timeS?.toFixed(1)}`).join(', '));
    });
  }
}

async function timed(): Promise<void> {
  section('4. A timed race');
  await room({ aiDrivers: 2, laps: 3, raceMinutes: 10, guest: false }, async (h) => {
    await h.startRace(300);
    await until(h, 40, () => racing(h) && h.host.frame!.raceTimeS > 8);
    // Most of it with the host's tab hidden
    await h.stepAfterGap((600 - 12) * 1000);
    const done = await until(h, 120, () => h.host.result?.final === true);
    const rows = h.host.result?.rows ?? [];
    const laps = new Set(rows.map((r) => r.laps));
    check('its time up, the AI cars take the flag at the end of the leader\'s lap', done && rows.length === 3 && rows.every((r) => !r.dnf && r.timeS !== null && r.timeS > 600) && laps.size === 1, rows.map((r) => `${r.peer} ${r.laps} lap(s) ${r.timeS?.toFixed(1)}`).join(', '));
  });
}

async function parked(): Promise<void> {
  section('5. Players who never leave the grid');
  for (const { collisions, withinS } of [{ collisions: 'ghost_lap1' as const, withinS: 12 }, { collisions: 'on' as const, withinS: 40 }]) {
    await room({ aiDrivers: 2, laps: 9, collisions }, async (h) => {
      await h.startRace(300);
      for (const s of h.sides()) s.car.aiAutopilot = false;
      const at = h.sides().map((s) => s.car.sMeters);
      const by = await until(h, 60, () => racing(h) && (h.host.frame!.raceTimeS > withinS || dists(h).every((d) => d > 50)));
      const still = h.sides().every((s, i) => Math.abs(s.car.sMeters - at[i]) < 5);
      check(`${collisions}: the AI cars behind two parked cars get by them`, by && still && dists(h).every((d) => d > 50) && cars(h).every((c) => !c.retired), `${m(dists(h))} m after ${h.host.frame!.raceTimeS.toFixed(0)} s`);
    });
  }
}

async function main(): Promise<void> {
  if (!hasV4Wasm()) {
    console.log('SKIP  no V4 build (public/wasm/st): scripts/build-wasm.sh makes it');
    process.exit(0);
  }
  const only = process.argv.slice(2);
  for (const [name, run] of Object.entries({ away: hostAway, leaving, without, timed, parked })) if (only.length === 0 || only.includes(name)) await run();
  console.log(failures.length === 0 ? '\nAll room AI trouble checks passed.' : `\n${failures.length} FAILED:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}
void main();
