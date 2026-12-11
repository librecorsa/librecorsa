/**
 * A private room's racing line rule (src/lib/sim/room-racing-line.ts, wire.ts `MpRaceRules.racingLine`):
 *   npx tsx scripts/verify/verify-room-racing-line.ts
 *
 * Verifies:
 *  - Which rule a player drives under: a private room's (its race's while one runs), else each player's own; an open
 *    race and an older host's room leave the line to each player.
 *  - Off and braking zones only lie over the player's own settings (the edge lines white with the line off), each
 *    player's own choice leaves them alone.
 *  - While the rule holds, the line's switch, what it shows and (off) the edge lines' colour can't be changed; the rest
 *    of the line's look can, and is saved.
 *  - Through a room session as LibreCorsaSimulator runs it, the saved settings never take the room's line, and the
 *    player's own is back as it was once out of the room.
 *  - The rule travels with the room's rules: kept by the sanitizers, filled in for older hosts, dropped from open races.
 */
import { roomRacingLineRule, withRoomRacingLine, holdRoomRacingLine, type RacingLineRoom } from '../../src/lib/sim/room-racing-line';
import { LOBBY_DEFAULTS, sanitizeLobbySettings, sanitizeRaceRules, withLobbyDefaults, type MpRaceRules } from '../../src/lib/net/wire';
import { DEFAULT_PLAYER_SETTINGS, type PlayerSettings } from '../../src/lib/settings/player-settings';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};

const rules = (racingLine?: MpRaceRules['racingLine']): MpRaceRules => ({ preset: 'classic', trackLimits: 'auto', ...(racingLine ? { racingLine } : {}) });
const room = (kind: 'private' | 'public' | undefined, lobbyRule?: MpRaceRules['racingLine'], raceRule?: MpRaceRules['racingLine']): RacingLineRoom => ({
  roomKind: kind,
  settings: { rules: rules(lobbyRule) },
  race: raceRule !== undefined ? { rules: rules(raceRule) } : null,
});

// 2. Over the player's own
const own: PlayerSettings = {
  ...DEFAULT_PLAYER_SETTINGS,
  racingLine: true,
  racingLineStyle: { ...DEFAULT_PLAYER_SETTINGS.racingLineStyle, shows: 'full', edges: true, edgeColour: 'braking', length: 'medium' },
};
const ownJson = JSON.stringify(own);
{
  const off = withRoomRacingLine(own, 'off');
  check('Off: no line, the edge lines white', !off.racingLine && off.racingLineStyle.edgeColour === 'white' && off.racingLineStyle.edges);
  check('Off: the rest of the look stays the player\'s', off.racingLineStyle.length === 'medium' && off.racingLineStyle.shows === 'full');
  const zones = withRoomRacingLine({ ...own, racingLine: false }, 'zones');
  check('Zones: the line on, showing the braking zones; edge colour the player\'s', zones.racingLine && zones.racingLineStyle.shows === 'zones' && zones.racingLineStyle.edgeColour === 'braking');
  check('Each player\'s own choice: the settings themselves', withRoomRacingLine(own, 'player') === own && withRoomRacingLine(own, undefined) === own);
  check('The player\'s own settings are never changed by it', JSON.stringify(own) === ownJson);
}

// 3. Edits while the rule holds
{
  const toggled = holdRoomRacingLine(own, { ...own, racingLine: false }, 'off');
  check('Off: the racing line key / switch is refused', toggled.racingLine === true);
  const shows = holdRoomRacingLine(own, { ...own, racingLineStyle: { ...own.racingLineStyle, shows: 'zones' } }, 'zones');
  check('Zones: what the line shows is refused', shows.racingLineStyle.shows === 'full');
  const edge = holdRoomRacingLine(own, { ...own, racingLineStyle: { ...own.racingLineStyle, edgeColour: 'white' } }, 'off');
  check('Off: the edge lines\' colour is refused', edge.racingLineStyle.edgeColour === 'braking');
  const edgeZones = holdRoomRacingLine(own, { ...own, racingLineStyle: { ...own.racingLineStyle, edgeColour: 'white' } }, 'zones');
  check('Zones: the edge lines\' colour stays the player\'s to change', edgeZones.racingLineStyle.edgeColour === 'white');
  const length = holdRoomRacingLine(own, { ...own, racingLine: false, racingLineStyle: { ...own.racingLineStyle, length: 'short', opacity: 0.5 } }, 'off');
  check('The rest of the look goes through with a refused switch', length.racingLineStyle.length === 'short' && length.racingLineStyle.opacity === 0.5 && length.racingLine);
  const other = { ...own, autoGearbox: !own.autoGearbox };
  check('Other settings pass untouched', holdRoomRacingLine(own, other, 'off') === other);
  const free = { ...own, racingLine: false };
  check('Each player\'s own choice: every edit goes through', holdRoomRacingLine(own, free, 'player') === free);
}

// 4. A room session as the simulator runs it: own settings saved after every edit, edits through the hold
{
  let saved = JSON.stringify(own);
  let ownNow = own;
  let rule: ReturnType<typeof roomRacingLineRule> = 'player';
  const effective = () => withRoomRacingLine(ownNow, rule);
  const edit = (fn: (s: PlayerSettings) => PlayerSettings) => {
    ownNow = holdRoomRacingLine(ownNow, fn(ownNow), rule);
    saved = JSON.stringify(ownNow);
  };
  const before = saved;
  rule = roomRacingLineRule(room('private', 'off'));
  check('Joined a room with the line off: none drawn', !effective().racingLine);
  edit((s) => ({ ...s, racingLine: !s.racingLine })); // the racing line key
  edit((s) => ({ ...s, racingLineStyle: { ...s.racingLineStyle, shape: 'chevrons' } }));
  // A writer that hands back the whole effective object (a menu built on what the game drives on)
  edit(() => ({ ...effective(), autoClutch: !effective().autoClutch }));
  check('In the room the saved settings never take the room\'s line', !saved.includes('"racingLine":false') && JSON.parse(saved).racingLineStyle.edgeColour === 'braking');
  rule = roomRacingLineRule(room('private', 'zones', 'zones'));
  check('The host switched to braking zones only: the line on, zones only', effective().racingLine && effective().racingLineStyle.shows === 'zones');
  rule = roomRacingLineRule(null);
  const back = effective();
  check(
    'Out of the room: the player\'s own line is back as it was, with the edits that were theirs',
    back.racingLine && back.racingLineStyle.shows === 'full' && back.racingLineStyle.edgeColour === 'braking' && back.racingLineStyle.shape === 'chevrons' && back.autoClutch !== own.autoClutch,
  );
  check('Only the player\'s own edits changed the save', JSON.stringify({ ...JSON.parse(before), autoClutch: back.autoClutch, racingLineStyle: { ...own.racingLineStyle, shape: 'chevrons' } }) === saved);
}

// 5. On the wire
{
  check('The sanitizer keeps a valid rule', sanitizeRaceRules({ preset: 'classic', trackLimits: 'auto', racingLine: 'zones' })?.racingLine === 'zones');
  const bad = sanitizeRaceRules({ preset: 'classic', trackLimits: 'auto', racingLine: 'always' });
  check('... and drops anything else (each player\'s own)', bad !== undefined && !('racingLine' in bad));
  const older = sanitizeRaceRules({ preset: 'auto', trackLimits: 'off', penalties: false, damage: 'full', stewards: true });
  check('An older host\'s rules read as they always did (no rule)', older !== undefined && !('racingLine' in older) && older.preset === 'auto' && older.stewards === true);
  check('Filled in for an older host as each player\'s own', withLobbyDefaults({ rules: older }).rules.racingLine === 'player' && LOBBY_DEFAULTS.rules.racingLine === 'player');
  const priv = sanitizeLobbySettings({ trackId: 'x', laps: 3, rules: { preset: 'classic', trackLimits: 'auto', racingLine: 'off' } }, 'private');
  check('A private room\'s lobby keeps it', priv.rules?.racingLine === 'off');
  const pub = sanitizeLobbySettings({ trackId: 'x', laps: 3, rules: { preset: 'classic', trackLimits: 'auto', racingLine: 'off' } }, 'public');
  check('An open race\'s lobby drops it', pub.rules !== undefined && !('racingLine' in pub.rules));
  const trip = sanitizeLobbySettings(JSON.parse(JSON.stringify(withLobbyDefaults(priv))), 'private');
  check('It survives the trip through JSON and the sanitizer', trip.rules?.racingLine === 'off');
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll room racing line checks passed.');
