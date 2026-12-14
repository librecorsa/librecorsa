/**
 * The host's last room settings are remembered (src/lib/net/room-config.ts, playtest: every room started from the
 * defaults again): kept in this browser under `bugesera.mp-room-config`, and the defaults of the next room the player
 * hosts. Never the circuit, the weather or the time of day (the room takes those from where the host is), never a
 * scheduled race's one car, and whatever is read back goes through the lobby's own sanitiser (wire.ts), so an old or
 * a damaged value cannot break a room.
 *
 *   npx tsx scripts/verify/verify-room-config.ts
 *
 * localStorage is stood in for; no network (the rooms are local-tab ones).
 */
export {};

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};

const KEY = 'bugesera.mp-room-config';
const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
});

async function main() {
  const { MultiplayerSyncManager } = await import('../../src/lib/sim/multiplayer-sync');
  const { MAX_ROOM_AI, withLobbyDefaults } = await import('../../src/lib/net/wire');
  const config = (await import('../../src/lib/net/room-config').catch(() => null)) as typeof import('../../src/lib/net/room-config') | null;
  check('the room config module is there (src/lib/net/room-config.ts)', config !== null);
  if (config) check('…under the key bugesera.mp-room-config', config.ROOM_CONFIG_KEY === KEY, config.ROOM_CONFIG_KEY);

  const host = (vehicle: 'lc26' | 'amg-gt3' = 'lc26', trackId = 'spielberg') => {
    const m = new MultiplayerSyncManager();
    m.setIdentity({ name: 'Host', code: 'HST', color: '#FF0000' }, vehicle, trackId);
    m.hostLocal();
    return m;
  };
  const settingsOf = (m: InstanceType<typeof MultiplayerSyncManager>) => withLobbyDefaults(m.lobby!.settings);

  console.log('\n-- A first room: the defaults, and nothing written until the host changes something');
  const first = host();
  check('the defaults: 5 laps, ghosted lap 1, any car', settingsOf(first).laps === 5 && settingsOf(first).collisions === 'ghost_lap1' && settingsOf(first).carClass === 'any');
  check('nothing is kept before a setting is changed', !store.has(KEY));

  console.log('\n-- The host sets the room up: it is kept');
  first.setLobbySettings({
    laps: 12,
    collisions: 'on',
    startType: 'rolling',
    gridOrder: 'reverse',
    qualifyingMinutes: 10,
    aiDrivers: 2,
    aiSkill: 80,
    watchDelayS: 30,
    rules: { ...settingsOf(first).rules, damage: 'full', penalties: false, trackLimits: 'off', stewards: true },
    weather: 'heavy_rain',
    timeOfDay: 'night',
    timeScale: 5,
  });
  check('written under the key', store.has(KEY), (store.get(KEY) ?? '').slice(0, 90));
  const kept = JSON.parse(store.get(KEY) ?? '{}') as { settings?: Record<string, unknown> };
  check(
    'without the circuit, its mod, the weather, the time of day, the clock speed or a spec car',
    kept.settings !== undefined && ['trackId', 'trackMod', 'weather', 'timeOfDay', 'timeScale', 'vehicle'].every((k) => !(k in kept.settings!)),
    Object.keys(kept.settings ?? {}).join(','),
  );

  console.log('\n-- The next room (a new page: a new manager), on another circuit');
  const next = host('lc26', 'monza');
  const s = settingsOf(next);
  check('laps, contact, start, grid order, qualifying', s.laps === 12 && s.collisions === 'on' && s.startType === 'rolling' && s.gridOrder === 'reverse' && s.qualifyingMinutes === 10, JSON.stringify({ laps: s.laps, c: s.collisions, st: s.startType, g: s.gridOrder, q: s.qualifyingMinutes }));
  check('AI drivers and their level, the spectators\' delay', s.aiDrivers === 2 && s.aiSkill === 80 && s.watchDelayS === 30, `${s.aiDrivers} AI at ${s.aiSkill}, ${s.watchDelayS} s`);
  check('damage, penalties, track limits, race control', s.rules.damage === 'full' && s.rules.penalties === false && s.rules.trackLimits === 'off' && s.rules.stewards === true, JSON.stringify(s.rules));
  check('the circuit is where the host is now, not the last room\'s', s.trackId === 'monza', s.trackId);
  check('the last room\'s rain, night and clock speed are not carried over', s.weather === undefined && s.timeOfDay === undefined && s.timeScale === undefined);
  // The start was picked by hand in the last room: picking a class in this one leaves it alone
  next.setLobbySettings({ carClass: 'f1' });
  check('a start picked by hand stays picked: a class pick does not change it', settingsOf(next).startType === 'rolling', settingsOf(next).startType);

  console.log('\n-- A class rule is kept only when the host\'s car is in it');
  const gt3 = host('amg-gt3');
  gt3.setLobbySettings({ carClass: 'gt3' });
  check('a GT3 host in a GT3 room: the next room is GT3 too', settingsOf(host('amg-gt3')).carClass === 'gt3');
  check('the same player now in another class of car: any car (never locked out of their own room)', settingsOf(host('lc26')).carClass === 'any', settingsOf(host('lc26')).carClass);

  console.log('\n-- A timed race is kept, and laps again once the host goes back to laps');
  const timed = host();
  timed.setLobbySettings({ raceMinutes: 30, carClass: 'any' });
  check('30 minutes', settingsOf(host()).raceMinutes === 30);
  timed.setLobbySettings({ raceMinutes: undefined });
  check('back to laps', settingsOf(host()).raceMinutes === undefined && settingsOf(host()).laps === 12);

  console.log('\n-- An old or damaged value cannot break a room');
  const defaults = () => {
    const d = settingsOf(host());
    return d.laps === 5 && d.collisions === 'ghost_lap1' && d.carClass === 'any' && (d.aiDrivers ?? 0) === 0 && d.startType === 'standing';
  };
  store.set(KEY, '{not json');
  check('not JSON: the defaults', defaults());
  store.set(KEY, '[1,2,3]');
  check('not an object: the defaults', defaults());
  store.set(KEY, JSON.stringify({ settings: 'x' }));
  check('settings that are no object: the defaults', defaults());
  store.set(KEY, JSON.stringify({ v: 1, settings: { laps: 1e9, collisions: 'explode', carClass: 'tanks', aiDrivers: 99, aiSkill: -4, gridOrder: 'luck', startType: 'jump', qualifyingMinutes: 7, watchDelayS: 3, raceMinutes: 12345, rules: { damage: 'max', preset: 'nope' }, trackId: 'mod:evil/track', vehicle: 'amg-gt3', weather: 'storm' } }));
  const odd = settingsOf(host('lc26', 'spielberg'));
  check('laps held to the lobby\'s range', odd.laps >= 1 && odd.laps <= 99, String(odd.laps));
  check('an unknown contact rule, class, grid order or start: the lobby\'s own values', ['on', 'ghost_lap1', 'off'].includes(odd.collisions) && odd.carClass === 'any' && ['qualifying', 'reverse', 'random'].includes(odd.gridOrder) && ['standing', 'rolling'].includes(odd.startType), JSON.stringify({ c: odd.collisions, k: odd.carClass, g: odd.gridOrder, st: odd.startType }));
  check('AI drivers held to what a room runs', (odd.aiDrivers ?? 0) <= MAX_ROOM_AI && (odd.aiSkill ?? 0) >= 0, `${odd.aiDrivers} at ${odd.aiSkill}`);
  check('a qualifying length, delay or race time the lobby doesn\'t offer is dropped', odd.qualifyingMinutes === 0 && odd.watchDelayS === undefined && odd.raceMinutes === undefined);
  check('its circuit, spec car and weather are ignored', odd.trackId === 'spielberg' && odd.vehicle === undefined && odd.weather === undefined, `${odd.trackId} ${odd.vehicle}`);
  check('the rules are whole', ['off', 'visual', 'full', 'light'].includes(String(odd.rules.damage)) || odd.rules.damage !== ('max' as never), JSON.stringify(odd.rules));

  console.log('\n-- A device that runs fewer AI drivers holds a kept count to its own');
  store.set(KEY, JSON.stringify({ settings: { aiDrivers: MAX_ROOM_AI } }));
  const phone = new MultiplayerSyncManager();
  phone.roomAiCap = 2;
  phone.setIdentity({ name: 'Host', code: 'HST', color: '#FF0000' }, 'lc26', 'spielberg');
  phone.hostLocal();
  check('held to the device\'s cap', (phone.lobby!.settings.aiDrivers ?? 0) <= 2, String(phone.lobby!.settings.aiDrivers));

  console.log('\n-- A guest\'s room is not its own to remember');
  store.delete(KEY);
  const guest = new MultiplayerSyncManager();
  guest.setLobbySettings({ laps: 40 });
  check('a player who is not hosting writes nothing', !store.has(KEY));

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll room config checks passed');
  process.exit(0);
}

void main();
