/**
 * Headless checks of a drive's rules as a session overlay (src/lib/sim/session-rules.ts, playtest 4 Dec 2026 #3b, owner
 * decision D5 and the owner's answers of 4 Dec): the player's own settings are the only ones saved, a scheduled race's
 * rules lie over them while entered and racing, and the saved settings in storage are byte for byte the same before and
 * after a scheduled race session in which the rows the race fixes were edited. Edits made outside a race are saved.
 *
 * A race holds its assist preset, realism, weather, time of day (a night circuit's night, else midday), clock and grip.
 * The driving aids (racing line, gearbox, clutch, pedal helps) stay the player's to switch, and saved, in a race too; the
 * car's own dials (TC and ABS levels, brake bias, engine map) stay the driver's in practice, on the grid and in the race,
 * as in practice under the same preset (checked on a GT3 car).
 *
 * The steps follow LibreCorsaSimulator's: the save is `savePlayerSettings(own)` after every change of the player's own
 * settings, every edit goes through `setSettings` (`holdRulesOverlay` while a race holds its rules), the entry's
 * overlay through `scheduledEntryOverlay`, and the settings reach the car as drive-session.ts's applySettings does.
 *
 *   npx tsx scripts/verify/verify-session-rules.ts
 */
import { scheduledRaceRules, withTrialRules } from '../../src/lib/sim/race-entry';
import {
  careerOverlay,
  conditionsUnderOverlay,
  GUIDED_OVERLAY,
  holdDriveRules,
  holdRulesOverlay,
  overlayAfterConditions,
  overlayAfterOwnEdit,
  overlayWithoutLine,
  SCHEDULED_RACE_GRIP,
  scheduledEntryOverlay,
  scheduledRaceConditions,
  scheduledRaceOverlay,
  scheduledRaceTimeOfDay,
  trialOverlay,
  withRulesOverlay,
  type RulesOverlay,
} from '../../src/lib/sim/session-rules';
import { challengeById } from '../../src/lib/net/weekly-challenge';
import { resolveTimeOfDay, DEFAULT_SESSION_CONDITIONS, type TimeOfDayId } from '../../src/lib/sim/weather';
import { DEFAULT_PLAYER_SETTINGS, loadPlayerSettings, savePlayerSettings, type PlayerSettings } from '../../src/lib/settings/player-settings';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { LC_LMDH_SIM_PROFILE } from '../../src/lib/sim/proto/LcLmdhSim';
import { createFlatTestTrack } from '../lib/flat-track';
import type { LiveTunerPatch } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failures.push(name);
};

/** This browser's storage, stood in for */
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;
/** Everything saved, as the bytes in storage */
const saved = () => JSON.stringify([...store.entries()].sort(([a], [b]) => a.localeCompare(b)));

const WEEK = '2026-W51';
const week = challengeById(WEEK)!;
/** The race's rules on a circuit (its own time of day: `night` for one raced under lights) */
const raceRulesOn = (circuit?: TimeOfDayId) => () => scheduledRaceOverlay(scheduledRaceRules({ week: WEEK }, Date.now(), circuit));
const raceRules = raceRulesOn(undefined);

/** The car's side of a settings change, as drive-session.ts's applySettings puts the preferences on the car */
type Car = ReturnType<typeof createAmgGt3Sim>;
function applyToCar(car: Car, prev: PlayerSettings, next: PlayerSettings): void {
  if (next.assistPreset !== prev.assistPreset) car.assistPreset = next.assistPreset;
  if (next.gamepadAssist !== prev.gamepadAssist) car.gamepadAssistEnabled = next.gamepadAssist;
  if (next.autoGearbox !== prev.autoGearbox) car.autoGearbox = next.autoGearbox;
  if (next.autoOvertake !== prev.autoOvertake) car.autoOvertake = next.autoOvertake;
  if (next.autoClutch !== prev.autoClutch) car.autoClutch = next.autoClutch;
}

/**
 * The simulator's settings state, as LibreCorsaSimulator keeps it: the player's own (saved on every change), the drive's
 * overlay, and what holds it (a scheduled race's entry, the week's AI race while it runs). `car`: the car on track
 */
class SimulatorSettings {
  own: PlayerSettings;
  overlay: RulesOverlay | null = null;
  raceKind: 'practice' | 'ai' | 'mp' = 'practice';
  car: Car | null = null;
  constructor() {
    // Read after mount, then saved by the effect that saves every change
    this.own = loadPlayerSettings();
    savePlayerSettings(this.own);
  }
  get held(): boolean {
    return this.overlay?.source === 'online' || (this.overlay?.source === 'weekly' && this.raceKind === 'ai');
  }
  /** What the game drives on */
  get settings(): PlayerSettings {
    return withRulesOverlay(this.own, this.overlay);
  }
  /** Any change to the overlay or the player's own: what the car takes */
  private drive(change: () => void): void {
    const before = this.settings;
    change();
    if (this.car) applyToCar(this.car, before, this.settings);
  }
  /**
   * `setSettings`: an edit from any menu, key or button (what a race holds refused; the menus' `handleChangeSettings`
   * holds a time trial's too, `trialLock`), saved when it changed anything
   */
  edit(update: (prev: PlayerSettings) => PlayerSettings, trialLock: { timeOfDay: boolean } | null = null): void {
    this.drive(() => {
      const before = this.own;
      const asked = holdDriveRules(before, update(before), trialLock, this.held ? this.overlay : null);
      const next = this.held ? holdRulesOverlay(before, asked, this.overlay) : asked;
      if (next === before) return;
      this.own = next;
      savePlayerSettings(next);
      // An edit with nothing holding the overlay takes back the fields it changed
      if (!this.held && !trialLock) this.overlay = overlayAfterOwnEdit(this.overlay, before, next);
    });
  }
  /** The race entry's state as the effect sees it */
  entry(entered: boolean, rules = raceRules): void {
    this.drive(() => {
      this.overlay = scheduledEntryOverlay(this.overlay, { entered, inMpRace: this.raceKind === 'mp', inAiRace: this.raceKind === 'ai' }, rules);
    });
  }
  /** A drive's rules put on (startMpRace, the week's race against the AI) */
  lay(overlay: RulesOverlay | null): void {
    this.drive(() => {
      this.overlay = overlay;
    });
  }
}

/** The driving aids beside the assist preset (Settings > Driving > Assists), the player's to switch in a race too */
const AIDS = ['racingLine', 'pitGuide', 'autoGearbox', 'autoClutch', 'autoOvertake', 'gamepadAssist'] as const;
/** Every driving aid flipped (the pedal helps and the start's launch too) */
const flipAids = (p: PlayerSettings): PlayerSettings => ({
  ...p,
  racingLine: !p.racingLine,
  pitGuide: !p.pitGuide,
  autoGearbox: !p.autoGearbox,
  autoClutch: !p.autoClutch,
  autoOvertake: !p.autoOvertake,
  gamepadAssist: !p.gamepadAssist,
  keyboardTuning: { ...p.keyboardTuning, exitAssist: !p.keyboardTuning.exitAssist, brakeAssist: !p.keyboardTuning.brakeAssist },
  race: { ...p.race, launch: p.race.launch === 'manual' ? 'assisted' : 'manual' },
});
const aidsOf = (p: PlayerSettings) =>
  JSON.stringify([AIDS.map((k) => p[k]), p.keyboardTuning.exitAssist, p.keyboardTuning.brakeAssist, p.race.launch]);

function main(): void {
  // ---- The player's own settings, set as they like them, then saved
  store.clear();
  savePlayerSettings({
    ...DEFAULT_PLAYER_SETTINGS,
    assistPreset: 'assisted',
    realism: 'casual',
    cockpitFovDeg: 70,
    racingLine: false,
    autoGearbox: false,
    timeOfDayChosen: true,
    conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'golden_hour', timeScale: 4, seed: 7, surfacePreset: 'green', surfaceTimeScale: 0 },
  });
  const sim = new SimulatorSettings();
  const before = saved();
  const ownBefore = sim.own;

  // ---- Entered in the next scheduled race: its rules lie over the player's own, nothing written
  sim.entry(true);
  const s = sim.settings;
  check('entered: the week\'s assists and realism are driven', s.assistPreset === week.assists && s.realism === week.realism, `${s.assistPreset}, ${s.realism}`);
  const c = resolveTimeOfDay(s.conditions, s.timeOfDayChosen, undefined);
  check('entered on a day circuit: midday 14:00 on a dry track, the clock still (D5)', c.weather === 'clear' && c.timeOfDay === 'midday' && c.timeScale === 0 && c.weatherNodes === undefined && c.seed === 1, JSON.stringify(c));
  check('entered: the default grip ("natural"), building up as usual (1x)', c.surfacePreset === 'natural' && c.surfaceTimeScale === 1, `${c.surfacePreset}, ${c.surfaceTimeScale}x`);
  check('entered: the player\'s own driving aids, as they set them', aidsOf(s) === aidsOf(ownBefore));
  check('entered: the player\'s own settings untouched', sim.own === ownBefore && saved() === before);
  check('entered: the race holds its rules', sim.held);

  // ---- While entered and in the race, every row the race fixes is edited: refused, nothing saved
  const tries: [string, (p: PlayerSettings) => PlayerSettings][] = [
    ['assist preset', (p) => ({ ...p, assistPreset: 'pro' })],
    ['realism', (p) => ({ ...p, realism: 'full' })],
    ['weather', (p) => ({ ...p, conditions: { ...p.conditions, weather: 'light_rain' } })],
    ['time of day', (p) => ({ ...p, conditions: { ...p.conditions, timeOfDay: 'morning' }, timeOfDayChosen: false })],
    ['clock', (p) => ({ ...p, conditions: { ...p.conditions, timeScale: 1 } })],
    ['forecast', (p) => ({ ...p, conditions: { ...p.conditions, weather: 'dynamic', weatherNodes: [] } })],
    ['track grip', (p) => ({ ...p, conditions: { ...p.conditions, surfacePreset: 'saturated' } })],
    ['grip evolution', (p) => ({ ...p, conditions: { ...p.conditions, surfaceTimeScale: 5 } })],
    ['the whole conditions panel at once (as the panel sends them)', (p) => ({ ...p, conditions: { ...sim.settings.conditions, seed: 3 } })],
  ];
  for (const [what, update] of tries) {
    sim.edit(update);
    check(`practice while entered: an edit of the ${what} leaves the save as it was`, saved() === before);
  }
  // The race starts: the same rules put on again (startMpRace), then the race and its results
  sim.raceKind = 'mp';
  sim.lay(raceRules());
  sim.entry(true);
  for (const [, update] of tries) sim.edit(update);
  check('racing: the same edits change nothing saved', saved() === before);
  check('racing: still on the race\'s rules', sim.settings.assistPreset === week.assists && sim.settings.conditions.timeOfDay === 'midday' && sim.settings.conditions.surfacePreset === 'natural');
  check('racing: still on the player\'s own driving aids', aidsOf(sim.settings) === aidsOf(ownBefore));
  // The race server lets go after the flag; the results stay up in the race's session
  sim.entry(false);
  check('results: the race\'s rules stay on through its own session', sim.overlay?.source === 'online');
  for (const [, update] of tries) sim.edit(update);
  // Out of the race: the player's own back, the save the bytes it was
  sim.raceKind = 'practice';
  sim.entry(false);
  check('after: no rules over the player\'s own', sim.overlay === null);
  check('after: the settings driven are the player\'s own', JSON.stringify(sim.settings) === JSON.stringify(ownBefore));
  check('after: saved settings byte-identical to before the race session', saved() === before, `${before.length} bytes`);
  const reloaded = loadPlayerSettings();
  check(
    'after: a reload reads the player\'s own',
    reloaded.assistPreset === 'assisted' && reloaded.realism === 'casual' && reloaded.conditions.weather === 'heavy_rain' && reloaded.conditions.timeOfDay === 'golden_hour' && reloaded.conditions.surfacePreset === 'green' && !reloaded.racingLine && !reloaded.autoGearbox
  );

  // ---- An edit the race doesn't fix, made during it, is the player's own and saved
  {
    sim.entry(true);
    sim.edit((p) => ({ ...p, cockpitFovDeg: 82 }));
    check('during: a field of view picked in the race is saved', loadPlayerSettings().cockpitFovDeg === 82);
    sim.edit((p) => ({ ...flipAids(p), cockpitFovDeg: 84 }));
    check('during: the driving aids flipped with it are the player\'s, saved with the field of view', loadPlayerSettings().cockpitFovDeg === 84 && aidsOf(loadPlayerSettings()) === aidsOf(flipAids(ownBefore)));
    check('during: and driven at once', aidsOf(sim.settings) === aidsOf(flipAids(ownBefore)));
    sim.edit((p) => ({ ...p, assistPreset: 'pro', racingLine: !p.racingLine }));
    check('during: the assist level tile: its preset refused, the racing line switched and saved', sim.settings.assistPreset === week.assists && loadPlayerSettings().assistPreset === 'assisted' && loadPlayerSettings().racingLine === ownBefore.racingLine);
    sim.edit((p) => ({ ...flipAids(p), racingLine: ownBefore.racingLine }));
    check('during: switched back, the aids are as they were', aidsOf(loadPlayerSettings()) === aidsOf(ownBefore));
    check('during: and the race\'s rules are still the ones driven', sim.settings.assistPreset === week.assists && sim.settings.realism === week.realism);
    sim.entry(false);
    check('during: the player\'s own rules came through untouched', loadPlayerSettings().assistPreset === 'assisted' && loadPlayerSettings().conditions.weather === 'heavy_rain');
  }

  // ---- Edits outside races persist
  {
    sim.edit((p) => ({ ...p, assistPreset: 'pro', realism: 'full', conditions: { ...p.conditions, weather: 'light_rain', surfacePreset: 'heavy' } }));
    const r = loadPlayerSettings();
    check('outside races: assist preset, realism, weather and grip saved', r.assistPreset === 'pro' && r.realism === 'full' && r.conditions.weather === 'light_rain' && r.conditions.surfacePreset === 'heavy');
    sim.edit(flipAids);
    check('outside races: the driving aids saved', aidsOf(loadPlayerSettings()) === aidsOf(flipAids(ownBefore)));
    // ... and survive a race session afterwards
    const mid = saved();
    sim.entry(true);
    sim.edit((p) => ({ ...p, assistPreset: 'assisted' }));
    sim.entry(false);
    check('outside races: a race session after them leaves them saved', saved() === mid && loadPlayerSettings().assistPreset === 'pro');
  }

  // ---- A time trial keeps the locks it had: its assists, realism and dry track, not the driving aids
  {
    const trialLock = { timeOfDay: false };
    sim.lay(trialOverlay(week));
    const mid = saved();
    sim.edit((p) => ({ ...p, assistPreset: 'assisted', realism: 'casual' }), trialLock);
    check('trial: its assists and realism held', saved() === mid);
    sim.edit((p) => ({ ...p, racingLine: !p.racingLine }), trialLock);
    check('trial: the racing line stays the player\'s to switch (as before)', saved() !== mid && loadPlayerSettings().racingLine === sim.own.racingLine);
    sim.lay(null);
  }

  // ---- D5 and the night races: every player the same sky and road, whatever their own
  {
    const playerA: PlayerSettings = {
      ...DEFAULT_PLAYER_SETTINGS,
      timeOfDayChosen: true,
      conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'golden_hour', timeScale: 4, seed: 7, surfacePreset: 'green', surfaceTimeScale: 0 },
    };
    const playerB: PlayerSettings = {
      ...DEFAULT_PLAYER_SETTINGS,
      timeOfDayChosen: false,
      conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'dynamic', timeOfDay: 'morning', seed: 99, surfacePreset: 'saturated', surfaceTimeScale: 5 },
    };
    const pick = (x: PlayerSettings, circuit: TimeOfDayId | undefined) => {
      const r = resolveTimeOfDay(x.conditions, x.timeOfDayChosen, circuit);
      return JSON.stringify([r.weather, r.timeOfDay, r.timeScale, r.seed, r.weatherNodes ?? null, r.surfacePreset, r.surfaceTimeScale]);
    };
    const day = raceRules();
    const night = raceRulesOn('night')();
    check('D5: two players with other own conditions race the same ones on a day circuit', pick(withRulesOverlay(playerA, day), undefined) === pick(withRulesOverlay(playerB, day), undefined), pick(withRulesOverlay(playerA, day), undefined));
    check('night: and on a night circuit', pick(withRulesOverlay(playerA, night), 'night') === pick(withRulesOverlay(playerB, night), 'night'), pick(withRulesOverlay(playerA, night), 'night'));
    check('night: a circuit raced under lights races at night', resolveTimeOfDay(withRulesOverlay(playerA, night).conditions, true, 'night').timeOfDay === 'night');
    check('night: the rules say so (badge "Night, 21:30")', scheduledRaceRules({ week: WEEK }, Date.now(), 'night').timeOfDay === 'night');
    check('night: as a fixed-setup week of the time trial picks it (weeklyTimeOfDay)', scheduledRaceTimeOfDay('night') === 'night' && scheduledRaceTimeOfDay(undefined) === 'midday');
    check('D5: the conditions name midday 14:00 and a dry track', scheduledRaceConditions('midday').timeOfDay === 'midday' && scheduledRaceConditions('midday').weather === 'clear');
    const rules = scheduledRaceRules({ week: WEEK });
    check('D5: the race rules summary says midday, dry, natural grip', rules.timeOfDay === 'midday' && rules.dry && rules.grip === 'natural' && SCHEDULED_RACE_GRIP === 'natural');
    const weekly = withRulesOverlay(DEFAULT_PLAYER_SETTINGS, scheduledRaceOverlay(scheduledRaceRules({ week: WEEK }), 'weekly'));
    check('D5: the week\'s race against the AI (a scheduled race nobody else entered) runs at midday on natural grip too', weekly.conditions.timeOfDay === 'midday' && weekly.timeOfDayChosen && weekly.conditions.surfacePreset === 'natural');
    check('the week\'s race against the AI leaves the driving aids the player\'s', aidsOf(withRulesOverlay(flipAids(DEFAULT_PLAYER_SETTINGS), scheduledRaceOverlay(week, 'weekly'))) === aidsOf(flipAids(DEFAULT_PLAYER_SETTINGS)));
  }

  // ---- The car's own dials: the driver's in practice, on the grid and in the race, as in practice under the same preset
  {
    const pad = createFlatTestTrack(4000, 400);
    store.clear();
    savePlayerSettings({ ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'assisted' });
    const race = new SimulatorSettings();
    race.car = createAmgGt3Sim(pad, null);
    race.car.assistPreset = race.settings.assistPreset;
    const dials = () => {
      const t = race.car!.getLiveTunerState();
      return { tc: t.tcLevel, abs: t.absLevel, bias: t.brakeBiasPct, map: t.engineMap };
    };
    const asked: LiveTunerPatch = { tcLevel: 0, absLevel: 0, brakeBiasPct: 55, engineMap: 2 };
    // Entered: practice on the race's rules (the car on the race's preset)
    race.entry(true);
    check('dials: entered, the car runs the race\'s preset', race.car.assistPreset === week.assists);
    race.car.setLiveTuner({ tcLevel: 6 });
    check('dials: practice while entered: TC changed from the car', dials().tc === 6);
    // The grid and the race
    race.raceKind = 'mp';
    race.lay(raceRules());
    race.entry(true);
    race.car.setLiveTuner({ tcLevel: 5, absLevel: 7 });
    check('dials: on the grid: TC and ABS changed', dials().tc === 5 && dials().abs === 7);
    race.car.setLiveTuner(asked);
    const off = dials();
    check('dials: in the race: TC and ABS switched off, bias and engine map changed', off.tc === 0 && off.abs === 0 && off.bias === 55 && off.map === 2, JSON.stringify(off));
    for (const [, update] of tries) race.edit(update);
    check('dials: refused settings edits during the race leave the driver\'s dials as they set them', JSON.stringify(dials()) === JSON.stringify(off), JSON.stringify(dials()));
    race.car.setLiveTuner({ tcLevel: 4, absLevel: 3 });
    check('dials: in the race: TC and ABS back on', dials().tc === 4 && dials().abs === 3);
    // The same changes in practice on the same preset, with no race: the same dials
    const practice = createAmgGt3Sim(pad, null);
    practice.assistPreset = week.assists;
    practice.setLiveTuner({ tcLevel: 6 });
    practice.setLiveTuner({ tcLevel: 5, absLevel: 7 });
    practice.setLiveTuner(asked);
    practice.setLiveTuner({ tcLevel: 4, absLevel: 3 });
    const p = practice.getLiveTunerState();
    check('dials: the race\'s dials are those practice gives on the same preset', p.tcLevel === dials().tc && p.absLevel === dials().abs && p.brakeBiasPct === dials().bias && p.engineMap === dials().map);
    // A class without ABS (`absAllowed: false`, which no car sets now) gains none from the car, in a race as in practice
    const noAbs = new F12026CarSim(pad, null, { ...LC_LMDH_SIM_PROFILE, absAllowed: false });
    noAbs.assistPreset = week.assists;
    noAbs.setLiveTuner({ absLevel: 8, tcLevel: 2 });
    check('dials: a class without ABS gains none from the car on the race\'s preset; TC still the driver\'s', noAbs.absLevel === 0 && noAbs.getLiveTunerState().tcLevel === 2);
    race.raceKind = 'practice';
    race.entry(false);
    check('dials: out of the race, the player\'s own preset back on the car', race.car.assistPreset === 'assisted' && loadPlayerSettings().assistPreset === 'assisted');
  }

  // ---- The entry's overlay over time
  {
    const cases: [string, RulesOverlay | null, { entered: boolean; inMpRace: boolean; inAiRace: boolean }, RulesOverlay['source'] | null][] = [
      ['not entered, nothing on', null, { entered: false, inMpRace: false, inAiRace: false }, null],
      ['entered in practice', null, { entered: true, inMpRace: false, inAiRace: false }, 'online'],
      ['entered, a time trial on: the race\'s rules take over', trialOverlay(week), { entered: true, inMpRace: false, inAiRace: false }, 'online'],
      ['entered while an AI race runs: its own rules', null, { entered: true, inMpRace: false, inAiRace: true }, null],
      ['entered while a career round runs: the round\'s conditions', careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' }), { entered: true, inMpRace: false, inAiRace: true }, 'career'],
      ['left the queue in practice: gone', raceRules(), { entered: false, inMpRace: false, inAiRace: false }, null],
      ['the race\'s results after the entry ended: kept', raceRules(), { entered: false, inMpRace: true, inAiRace: false }, 'online'],
      ['a time trial left alone by an entry that never was', trialOverlay(week), { entered: false, inMpRace: false, inAiRace: false }, 'trial'],
    ];
    for (const [name, prev, state, want] of cases) {
      const got = scheduledEntryOverlay(prev, state, raceRules);
      check(`entry: ${name}`, (got?.source ?? null) === want, String(got?.source ?? null));
    }
    const on = raceRules();
    check('entry: the same rules keep the same overlay (no new state each render)', scheduledEntryOverlay(on, { entered: true, inMpRace: false, inAiRace: false }, raceRules) === on);
    check('entry: a night circuit\'s rules are other rules', scheduledEntryOverlay(on, { entered: true, inMpRace: false, inAiRace: false }, raceRulesOn('night'))?.conditions?.timeOfDay === 'night');
  }

  // ---- A time trial's overlay is the time trial's settings, as before
  {
    const own: PlayerSettings = { ...DEFAULT_PLAYER_SETTINGS, assistPreset: 'assisted', conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'afternoon' } };
    const viaOverlay = withRulesOverlay(own, trialOverlay(week, { timeOfDay: 'morning' }));
    const viaOld = withTrialRules(own, week, { timeOfDay: 'morning' });
    check('trial: the overlay gives the same settings the old write did', JSON.stringify(viaOverlay) === JSON.stringify(viaOld));
  }

  // ---- Nothing holding the overlay: an edit of a field it set takes that field back
  {
    const own: PlayerSettings = { ...DEFAULT_PLAYER_SETTINGS, conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear', timeOfDay: 'morning' } };
    const round = careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' });
    const grip = { ...own, conditions: { ...own.conditions, surfacePreset: 'green' as const } };
    check('free edit: an edit of another field keeps the overlay', overlayAfterOwnEdit(round, own, grip) === round);
    const rain = { ...own, conditions: { ...own.conditions, weather: 'heavy_rain' as const } };
    const left = overlayAfterOwnEdit(round, own, rain);
    check('free edit: the weather picked is the player\'s, the round\'s time stays', left?.conditions?.weather === undefined && left?.conditions?.timeOfDay === 'dusk', JSON.stringify(left));
    const time = { ...rain, conditions: { ...rain.conditions, timeOfDay: 'noon' as const }, timeOfDayChosen: true };
    const gone = overlayAfterOwnEdit(left, rain, time);
    check('free edit: the time picked too: the time and clock are the player\'s', gone?.conditions?.timeOfDay === undefined && gone?.conditions?.timeScale === undefined, JSON.stringify(gone));
    const trial = trialOverlay(week);
    const preset = overlayAfterOwnEdit(trial, own, { ...own, assistPreset: 'pro' });
    check('free edit: a time trial\'s assists taken back after it ended, its realism and dry track kept', preset?.assistPreset === undefined && preset?.realism === week.realism && preset?.conditions?.weather === 'clear');
    const all = overlayAfterOwnEdit(careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' }), own, { ...own, conditions: { ...own.conditions, weather: 'dynamic', timeOfDay: 'noon', weatherNodes: [], timeScale: 2 } });
    check('free edit: every field taken back: no overlay left', all === null, JSON.stringify(all));
    const weekly = scheduledRaceOverlay(week, 'weekly');
    const after = overlayAfterOwnEdit(weekly, own, { ...own, conditions: { ...own.conditions, surfacePreset: 'heavy' } });
    check('free edit: the week\'s race over, the grip picked is the player\'s, the rest kept', after?.conditions?.surfacePreset === undefined && after?.conditions?.weather === 'clear', JSON.stringify(after));
  }

  // ---- The guided first lap: dry, with a racing line that can be read, over the player's own
  {
    const style = { ...DEFAULT_PLAYER_SETTINGS.racingLineStyle, shows: 'zones' as const, shape: 'ribbon' as const, length: 'short' as const, opacity: 0.3 };
    const own: PlayerSettings = { ...DEFAULT_PLAYER_SETTINGS, racingLine: false, racingLineStyle: style, conditions: { ...DEFAULT_SESSION_CONDITIONS, weather: 'heavy_rain', timeOfDay: 'dusk' } };
    const on = withRulesOverlay(own, GUIDED_OVERLAY);
    check('guided: the line is on, all of it, with the braking colours', on.racingLine && on.racingLineStyle.shows === 'full' && on.racingLineStyle.colour === 'braking' && on.racingLineStyle.opacity >= 0.7 && on.racingLineStyle.length !== 'short');
    check('guided: dry, at the player\'s own time of day, with their own assists and the rest of the line\'s look', on.conditions.weather === 'clear' && on.conditions.timeOfDay === 'dusk' && on.assistPreset === own.assistPreset && on.racingLineStyle.shape === 'ribbon');
    check('guided: the player\'s own settings untouched', !own.racingLine && own.racingLineStyle === style && own.conditions.weather === 'heavy_rain');
    const edited = overlayAfterOwnEdit(GUIDED_OVERLAY, own, { ...own, racingLineStyle: { ...style, opacity: 0.5 } });
    check('guided: the line changed in the middle is the player\'s again, the dry track stays', edited?.racingLine === undefined && edited?.conditions?.weather === 'clear' && withRulesOverlay(own, edited).racingLine === false, JSON.stringify(edited));

    // The line switched off as it is shown, over an own switch that was off all along: off at once, nothing of theirs saved
    const lineOff = overlayWithoutLine(GUIDED_OVERLAY);
    check('guided: the line switched off is off at the first press, the dry track stays', lineOff?.racingLine === undefined && lineOff?.conditions?.weather === 'clear' && !withRulesOverlay(own, lineOff).racingLine, JSON.stringify(lineOff));
    check('guided: an overlay with no line is left as it is, one with nothing else is gone', overlayWithoutLine(lineOff) === lineOff && overlayWithoutLine({ source: 'guided', racingLine: true }) === null && overlayWithoutLine(null) === null);

    // The Conditions panel hands back all it showed, the lesson's dry track among it
    const nodes = [{ weather: 'light_rain' }] as unknown as PlayerSettings['conditions']['weatherNodes'];
    const forecast = { ...own.conditions, weatherNodes: nodes };
    const shown = withRulesOverlay({ ...own, conditions: forecast }, GUIDED_OVERLAY).conditions;
    for (const [what, edit] of [['time of day', { timeOfDay: 'noon' }], ['clock', { timeScale: 3 }], ['grip', { surfacePreset: 'heavy' }]] as const) {
      const next = { ...shown, ...edit } as PlayerSettings['conditions'];
      const kept = conditionsUnderOverlay(GUIDED_OVERLAY, forecast, next);
      check(`guided: a new ${what} saves the player's own weather and forecast, not the lesson's`, kept.weather === 'heavy_rain' && kept.weatherNodes === nodes && Object.entries(edit).every(([k, v]) => kept[k as keyof typeof kept] === v) && overlayAfterConditions(GUIDED_OVERLAY, next) === GUIDED_OVERLAY, JSON.stringify(kept));
    }
    const noForecast = conditionsUnderOverlay(GUIDED_OVERLAY, own.conditions, { ...shown, timeScale: 3 });
    check('guided: no forecast of their own: none is saved', !('weatherNodes' in noForecast) && noForecast.weather === 'heavy_rain');
    // Their own weather picked again: nothing of theirs changes, so the lesson's has to give way here
    const rain = { ...shown, weather: 'heavy_rain' as const };
    const picked = overlayAfterConditions(GUIDED_OVERLAY, rain);
    check('guided: a weather picked is the weather, their own included, with no old forecast over it', picked?.conditions === undefined && picked?.racingLine === true && conditionsUnderOverlay(GUIDED_OVERLAY, forecast, rain).weatherNodes === undefined, JSON.stringify(picked));
    // A career round's time of day: its clock moved takes the time with it, as a free edit does
    const round = careerOverlay({ weather: 'light_rain', timeOfDay: 'dusk' });
    const roundShown = withRulesOverlay(own, round).conditions;
    const faster = overlayAfterConditions(round, { ...roundShown, timeScale: 5 });
    check('round over: a new clock takes the time of day too, the weather stays the round\'s', faster?.conditions?.timeOfDay === undefined && faster?.timeOfDayChosen === undefined && faster?.conditions?.weather === 'light_rain', JSON.stringify(faster));
    const wetter = conditionsUnderOverlay(round, own.conditions, { ...roundShown, weather: 'dynamic' });
    check('round over: a new weather leaves their own time of day as it was', wetter.weather === 'dynamic' && wetter.timeOfDay === own.conditions.timeOfDay, JSON.stringify(wetter));
  }

  console.log(failures.length === 0 ? '\nAll session rules checks passed' : `\n${failures.length} failed:\n  ${failures.join('\n  ')}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

main();
