/**
 * A room's race starts after a short "Race starting" countdown (playtest: guests were pulled out of the lobby onto the
 * grid with no warning). The host's Start arms it, the lobby tells everyone how long is left (`startingInMs`, an
 * optional field an older build drops), the host can cancel it, and the race is launched when it runs out. A host
 * alone in its room starts at once, and so does a start with a lights delay of its own (the harnesses' `startRace`).
 *
 *   npx tsx scripts/verify/verify-mp-launch-countdown.ts
 *
 * No network: the guest's hello is handed to the host's manager as its channel would.
 */
import { MultiplayerSyncManager } from '../../src/lib/sim/multiplayer-sync';
import { PROTOCOL_VERSION, MAX_ROOM_AI, sanitizeLobby, type LobbyState } from '../../src/lib/net/wire';
import { carPhysicsVersion } from '../../src/lib/sim/lap-types';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Starting = LobbyState & { startingInMs?: number };
type Inner = { handleEnvelope(env: unknown, via: unknown): void };
type Knobs = { launchCountdownMs?: number };

function room(guests: number) {
  const m = new MultiplayerSyncManager();
  m.setIdentity({ name: 'Host', code: 'HST', color: '#FF0000' }, 'lc26', 'spielberg');
  m.hostLocal();
  for (let i = 0; i < guests; i++) {
    (m as unknown as Inner).handleEnvelope(
      { ctl: { type: 'hello', name: `Guest ${i}`, code: 'GST', color: '#00FF00', vehicle: 'lc26', trackId: 'spielberg', proto: PROTOCOL_VERSION, sim: carPhysicsVersion('lc26'), ai: true, aiMax: MAX_ROOM_AI, timed: true }, from: `peer_guest0${i}` },
      null,
    );
  }
  const starts: string[] = [];
  m.onRaceStart = (s) => starts.push(s.id);
  const lobbies: Starting[] = [];
  m.onLobbyChange = (l) => {
    if (l) lobbies.push(l as Starting);
  };
  return { m, starts, lobbies, knobs: m as unknown as Knobs, lobby: () => m.lobby as Starting | null };
}

async function main() {
  console.log('\n-- The wire: an optional field of the lobby');
  const raw = { hostId: 'peer_h', players: [], settings: { trackId: 'spielberg', laps: 5, collisions: 'on', carClass: 'any' }, race: null };
  check('a lobby says how long until its race starts', (sanitizeLobby({ ...raw, startingInMs: 3200 }) as Starting | null)?.startingInMs === 3200);
  check('absent (an older host): no countdown', (sanitizeLobby(raw) as Starting | null)?.startingInMs === undefined);
  check('nonsense is dropped or held to a minute', (sanitizeLobby({ ...raw, startingInMs: 'soon' }) as Starting | null)?.startingInMs === undefined && ((sanitizeLobby({ ...raw, startingInMs: 9e9 }) as Starting | null)?.startingInMs ?? 0) <= 60_000);

  console.log('\n-- A host with a guest: Start arms the countdown');
  {
    const { m, starts, lobbies, knobs, lobby } = room(1);
    check('the guest is in the room', m.lobby?.players.length === 2, String(m.lobby?.players.length));
    check('the countdown is five seconds unless set', knobs.launchCountdownMs === 5000, String(knobs.launchCountdownMs));
    knobs.launchCountdownMs = 300;
    const got = m.startSession();
    check('Start does not launch the race yet', got === null && starts.length === 0 && m.lobby?.race === null);
    const inMs = lobby()?.startingInMs;
    check('the lobby tells everyone the race is starting, and in how long', inMs !== undefined && inMs > 0 && inMs <= 300, String(inMs));
    m.startSession();
    check('Start pressed again changes nothing', starts.length === 0 && lobby()?.startingInMs !== undefined);
    await wait(120);
    await wait(260);
    check('when it runs out the race is launched, once', starts.length === 1 && m.lobby?.race?.id === starts[0], `${starts.length} start(s)`);
    check('…and the lobby no longer says "starting"', lobby()?.startingInMs === undefined);
    check('the guest is on its grid', m.lobby?.race?.grid.length === 2);
  }

  console.log('\n-- The host cancels');
  {
    const { m, starts, knobs, lobby } = room(1);
    knobs.launchCountdownMs = 150;
    m.startSession();
    check('counting down', lobby()?.startingInMs !== undefined);
    m.abortRace();
    check('cancelled: the lobby is back as it was', lobby()?.startingInMs === undefined && m.lobby?.race === null);
    await wait(260);
    check('…and no race starts later', starts.length === 0 && m.lobby?.race === null);
    m.startSession();
    await wait(260);
    check('Start again counts down again and launches', starts.length === 1);
    m.abortRace();
    check('a race under way is still ended by the same call', m.lobby?.race === null);
  }

  console.log('\n-- Leaving the room during the countdown');
  {
    const { m, starts, knobs } = room(1);
    knobs.launchCountdownMs = 120;
    m.startSession();
    m.hostLocal();
    const again = m.lobby as Starting | null;
    check('a room hosted again is not "starting"', again?.startingInMs === undefined);
    await wait(220);
    check('the old room\'s countdown launches nothing', starts.length === 0);
  }

  console.log('\n-- Nobody to warn: at once');
  {
    const { m, starts } = room(0);
    const got = m.startSession();
    check('a host alone in its room starts at once', got !== null && starts.length === 1);
  }
  {
    const { m, starts } = room(1);
    const got = m.startRace(500);
    check('startRace (a lights delay of its own, the harnesses\') starts at once', got !== null && starts.length === 1);
  }
  {
    const { m, starts, knobs } = room(1);
    knobs.launchCountdownMs = 0;
    check('a countdown set to none starts at once', m.startSession() !== null && starts.length === 1);
  }

  console.log('\n-- Qualifying is counted down the same way');
  {
    const { m, knobs, lobby } = room(1);
    knobs.launchCountdownMs = 100;
    m.setLobbySettings({ qualifyingMinutes: 10 });
    let quali = 0;
    m.onQualifyingStart = () => quali++;
    m.startSession();
    check('counting down, no session yet', lobby()?.startingInMs !== undefined && m.activeQualifying === null);
    await wait(200);
    check('then qualifying starts', quali === 1 && m.activeQualifying !== null);
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll launch countdown checks passed');
  process.exit(0);
}

void main();
