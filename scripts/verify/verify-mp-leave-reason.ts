/**
 * Why a player is out of a room or a race (playtest: "kicked" with no idea why). The manager keeps one value,
 * `status.left`, until it is dismissed or the player hosts or joins again: taken out by the host, removed by race
 * control (with the rule: wrong way, or stopped on the track), another version of the game, the connection to the host
 * lost, or the graphics context lost. The Multiplayer panel shows it as a dialog.
 *
 *   npx tsx scripts/verify/verify-mp-leave-reason.ts
 *
 * No network: the host's messages are handed to the guest's manager as its channel would.
 */
import { MultiplayerSyncManager, type P2PConnectionStatus } from '../../src/lib/sim/multiplayer-sync';
import { PROTOCOL_VERSION, type StewardCall } from '../../src/lib/net/wire';
import { carPhysicsVersion } from '../../src/lib/sim/lap-types';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

type Left = { id: number; why: string; rule?: string };
type Inner = {
  hostId: string | null;
  handleEnvelope(env: unknown, via: unknown): void;
  emitPeersStatus(strictNat: boolean): void;
};
type Api = {
  dismissLeft?: () => void;
  reportLeft?: (reason: { why: string; rule?: string }) => void;
};
const HOST = 'peer_host01';
const leftOf = (m: MultiplayerSyncManager) => (m.status as P2PConnectionStatus & { left?: Left }).left;

/** A guest in HOST's room (its lobby taken, so it knows its host) */
function guest() {
  const m = new MultiplayerSyncManager();
  const inner = m as unknown as Inner;
  const api = m as unknown as Api;
  m.setIdentity({ name: 'Guest', code: 'GST', color: '#00FF00' }, 'lc26', 'spielberg');
  const lobby = {
    hostId: HOST,
    settings: { trackId: 'spielberg', laps: 5, collisions: 'ghost_lap1', carClass: 'any' },
    players: [{ peerId: HOST, name: 'Host', code: 'HST', color: '#FF0000', ready: true, isHost: true }],
    race: null,
    proto: PROTOCOL_VERSION,
    sim: carPhysicsVersion('lc26'),
    roomKind: 'private',
  };
  const fromHost = (ctl: unknown, via: unknown = null) => inner.handleEnvelope({ ctl, from: HOST, to: m.localPeerId }, via);
  inner.handleEnvelope({ ctl: { type: 'lobby', lobby }, from: HOST }, null);
  return { m, inner, api, fromHost, lobby };
}
const call = (peer: string, over: Partial<StewardCall>): StewardCall => ({ n: 1, kind: 'removed', reason: 'wrong_way', peer, atS: 42, ...over });

{
  const { m } = guest();
  check('in a room, nothing to say', m.lobby !== null && leftOf(m) === undefined);
}

console.log('\n-- Taken out by the host');
{
  const { m, api, fromHost } = guest();
  let kicked = 0;
  m.onKicked = () => kicked++;
  fromHost({ type: 'refuse', reason: 'kicked' });
  check('out of the room', m.lobby === null && m.status.state === 'error');
  check('the reason: kicked', leftOf(m)?.why === 'kicked', JSON.stringify(leftOf(m)));
  check('onKicked is told', kicked === 1);
  const first = leftOf(m)?.id;
  // The room server says it too, and the closing link looks like a lost host: still one notice, still "kicked"
  fromHost({ type: 'refuse', reason: 'kicked' });
  (m as unknown as Inner).emitPeersStatus(false);
  check('said twice, and the link closing after it: the same notice, not "lost connection"', leftOf(m)?.why === 'kicked' && leftOf(m)?.id === first, JSON.stringify(leftOf(m)));
  check('it stays while the status changes', leftOf(m) !== undefined);
  check('there is a way to dismiss it', typeof api.dismissLeft === 'function');
  api.dismissLeft?.();
  check('dismissed: gone', leftOf(m) === undefined);
}

console.log('\n-- Removed by race control');
{
  const { m, fromHost } = guest();
  const me = m.localPeerId;
  fromHost({ type: 'steward', id: 'r1', call: call('peer_other1', {}) });
  check('another car removed: nothing about this player', leftOf(m) === undefined);
  fromHost({ type: 'steward', id: 'r1', call: call(me, { kind: 'warning', next: 'removed', inS: 10 }) });
  check('a warning is not a removal', leftOf(m) === undefined);
  fromHost({ type: 'steward', id: 'r1', call: call(me, { reason: 'wrong_way' }) });
  check('removed for driving the wrong way: said, with the rule', leftOf(m)?.why === 'race_control' && leftOf(m)?.rule === 'wrong_way', JSON.stringify(leftOf(m)));
  check('still in the room (race control takes a car out of the race, not the room)', m.lobby !== null);
}
{
  const { m, fromHost } = guest();
  fromHost({ type: 'steward', id: 'r1', call: call(m.localPeerId, { reason: 'blocking' }) });
  check('removed for stopping on the track: the blocking rule', leftOf(m)?.why === 'race_control' && leftOf(m)?.rule === 'blocking', JSON.stringify(leftOf(m)));
}
{
  const { m, fromHost } = guest();
  fromHost({ type: 'steward', id: 'r1', call: call(m.localPeerId, {}), replay: true });
  check('a call sent again for the log (a reload) is not news', leftOf(m) === undefined);
}
{
  // A room's host is judged by its own race control: its call about itself never comes over the wire
  const host = new MultiplayerSyncManager();
  host.setIdentity({ name: 'Host', code: 'HST', color: '#FF0000' }, 'lc26', 'spielberg');
  host.hostLocal();
  host.sendSteward({ type: 'steward', id: 'r1', call: call(host.localPeerId, { reason: 'blocking' }) });
  check('a host its own race control removes is told too', leftOf(host)?.why === 'race_control' && leftOf(host)?.rule === 'blocking', JSON.stringify(leftOf(host)));
}

console.log('\n-- Another version of the game');
{
  const { m, fromHost } = guest();
  fromHost({ type: 'refuse', reason: 'version' }, { remoteId: 'x', pc: { close() {} } });
  check('refused for its version: out, and told so', m.lobby === null && leftOf(m)?.why === 'version', JSON.stringify(leftOf(m)));
}
{
  const { m, inner, lobby } = guest();
  inner.handleEnvelope({ ctl: { type: 'lobby', lobby: { ...lobby, proto: PROTOCOL_VERSION + 1 } }, from: HOST }, null);
  check('a host on another version: the same', m.lobby === null && leftOf(m)?.why === 'version', JSON.stringify(leftOf(m)));
}

console.log('\n-- The connection to the host lost');
{
  const { m, inner } = guest();
  inner.emitPeersStatus(false);
  check('lost: told so', leftOf(m)?.why === 'lost_host' && m.status.state === 'error', JSON.stringify(leftOf(m)));
}
{
  const { m, inner, lobby } = guest();
  inner.emitPeersStatus(false);
  inner.handleEnvelope({ ctl: { type: 'lobby', lobby }, from: HOST }, null);
  check('the host heard again: no longer said to be lost', leftOf(m) === undefined, JSON.stringify(leftOf(m)));
}
{
  const { m, inner, fromHost, lobby } = guest();
  fromHost({ type: 'steward', id: 'r1', call: call(m.localPeerId, {}) });
  inner.handleEnvelope({ ctl: { type: 'lobby', lobby }, from: HOST }, null);
  check('…but another reason stays through the host\'s next lobby', leftOf(m)?.why === 'race_control', JSON.stringify(leftOf(m)));
}
{
  // Leaving on purpose closes the connections with their handlers off: nothing is "lost"
  const { m } = guest();
  m.hostLocal();
  check('a room left for another: no reason shown', leftOf(m) === undefined, JSON.stringify(leftOf(m)));
}

console.log('\n-- The graphics context lost');
{
  const { m, api } = guest();
  check('the game can say so (reportLeft)', typeof api.reportLeft === 'function');
  api.reportLeft?.({ why: 'graphics' });
  check('told so', leftOf(m)?.why === 'graphics', JSON.stringify(leftOf(m)));
}

console.log('\n-- Hosting or joining again starts clean');
{
  const { m, fromHost } = guest();
  fromHost({ type: 'refuse', reason: 'kicked' });
  m.hostLocal();
  check('a room hosted after a kick shows no old reason', leftOf(m) === undefined, JSON.stringify(leftOf(m)));
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll leave reason checks passed');
process.exit(0);
