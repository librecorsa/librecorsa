/**
 * Headless checks of the anonymous usage counter (cloudflare/api/usage.ts on an in-memory SQLite): every field is
 * checked, the minutes are capped, reports add up per day, circuit, car, mode and country, and the switch turns it off.
 * The extras (input, device, weather, assists, build, and how the game ran: renderer, quality, fps, hitches, stutter,
 * hold, gpu) are kept each on its own, the one crossed field (fps_device: the frame-rate band with the kind of screen)
 * as one more, and a bad one never costs the report. The stutter rule and the hold are checked on made-up frames.
 * The owner's numbers (cloudflare/api/admin.ts) answer only to the admin key, and as an unknown path otherwise; so do
 * Cloudflare's own numbers (cloudflare/api/analytics.ts), read here from a stand-in for its GraphQL API.
 *
 *   npx tsx scripts/verify/verify-usage.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { handleApi, handleScheduled, onlineConfig } from '../../cloudflare/api/index';
import { recordUsage, requestCountry, rollUpUsage, rollUpUsageTo, utcDay, type UsageDeps } from '../../cloudflare/api/usage';
import { adminKeyMatches, adminStats, statsDays, type AdminStats } from '../../cloudflare/api/admin';
import { cloudflareStats, type CloudflareStats, type Fetcher } from '../../cloudflare/api/analytics';
import type { Env, RateLimit } from '../../cloudflare/api/types';
import { parseOnlineConfig } from '../../src/lib/net/online-config';
import { isUsageMode, sendUsage, USAGE_EXTRAS, USAGE_MODES, UsageClock, type UsageLine } from '../../src/lib/net/usage';
import { PAUSE_USES, pauseUsesOf, usageExtrasOf } from '../../src/lib/net/usage-modes';
import { onChallenge, usageDevice, usageExtras, usageModeOf } from '../../src/lib/net/use-usage-counter';
import { autoStepBucket, coresBand, fpsBucket, frameHoldOf, gpuClass, hitchBucket, holdBucket, noteUsageAutoStep, noteUsagePressure, noteUsageQuality, noteUsageRecovery, noteUsageRender, ramBand, takeUsageStretchExtras, usageChannelOf, usageFpsDeviceOf, usageFpsQualityOf, usageFramesOf, usageRenderNow } from '../../src/lib/net/usage-render';
import { noteDrivingFrame, resetFrameStats, takeStretchFrames, type FrameHold, type StretchFrames } from '../../src/lib/render/frame-stats';
import { challengeAt } from '../../src/lib/net/weekly-challenge';
import { parsePlayerSettings } from '../../src/lib/settings/player-settings';
import { fakeD1 } from '../lib/fake-cloudflare';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(62)} ${detail}`);
  if (!ok) failures.push(name);
};

const migrations = join(__dirname, '..', '..', 'cloudflare', 'migrations');
const sql = (...files: string[]) => files.map((f) => readFileSync(join(migrations, f), 'utf8')).join('\n');
// The race results' tables are added later in the checks, to read the numbers both without and with them. The extras
// wait in usage_reports (0018) until they are added up: the checks of them add them up first
const schema = sql('0001_lap_boards.sql', '0003_usage.sql', '0004_admin_numbers.sql', '0018_usage_reports.sql');
// Before migration 0018: each extra added to its row as the report comes in
const schemaBefore0018 = sql('0001_lap_boards.sql', '0003_usage.sql', '0004_admin_numbers.sql');

const DAY_MS = 24 * 3_600_000;
// Wednesday 11 November 2026, midday UTC
const NOON = Date.UTC(2026, 10, 11, 12);

/** A request as Cloudflare hands it over, with the country it puts on it */
function report(body: unknown, country?: string, ip = '10.0.0.1'): Request {
  const request = new Request('https://librecorsa.org/api/usage', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8', 'CF-Connecting-IP': ip },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  if (country !== undefined) Object.defineProperty(request, 'cf', { value: { country } });
  return request;
}

type Row = { day: string; track_id: string; vehicle: string; mode: string; country: string; sessions: number; minutes: number };

async function main() {
  // 1. The counter on its own ------------------------------------------------------------------------------------------
  const db = fakeD1(schema);
  let nowMs = NOON;
  const deps: UsageDeps = { db, now: () => nowMs };
  const rows = async () => (await db.prepare('SELECT * FROM usage_daily ORDER BY day, track_id, vehicle, mode, country').all<Row>()).results;
  const good = { trackId: 'rwanda_official_short', vehicle: 'lc26', mode: 'practice', minutes: 12.34 };

  {
    const res = await recordUsage(deps, report(good, 'RW'));
    const [row] = await rows();
    check('a report is counted', res.status === 200 && row?.sessions === 1, JSON.stringify(row));
    check('its minutes to a tenth, its day, its country', row?.minutes === 12.3 && row.day === '2026-11-11' && row.country === 'RW');
  }
  {
    await recordUsage(deps, report({ ...good, minutes: 5 }, 'RW'));
    const [row] = await rows();
    check('a second report on the same day adds to the same row', row?.sessions === 2 && Math.abs(row.minutes - 17.3) < 1e-9, JSON.stringify(row));
  }
  {
    await recordUsage(deps, report({ ...good, mode: 'time_trial' }, 'RW'));
    await recordUsage(deps, report(good, 'DE'));
    await recordUsage(deps, report({ ...good, vehicle: 'amg-gt3' }, 'RW'));
    nowMs += DAY_MS;
    await recordUsage(deps, report(good, 'RW'));
    const all = await rows();
    check('another mode, country, car or day is a row of its own', all.length === 5, all.map((r) => `${r.day}/${r.vehicle}/${r.mode}/${r.country}`).join(' '));
    check('the next day starts its own totals', all.some((r) => r.day === '2026-11-12' && r.sessions === 1));
  }
  {
    nowMs = NOON + 2 * DAY_MS;
    const res = await recordUsage(deps, report({ ...good, minutes: 10_000 }));
    const row = (await rows()).find((r) => r.day === '2026-11-13');
    check('minutes are capped at 240', res.status === 200 && row?.minutes === 240, JSON.stringify(row));
    check('no country on the request: XX', row?.country === 'XX');
    check('a country that is not two letters: XX', requestCountry(report(good, 'nowhere')) === 'XX' && requestCountry(report(good, 'T1')) === 'XX');
    check('the day is the UTC day', utcDay(Date.UTC(2026, 10, 11, 23, 59)) === '2026-11-11' && utcDay(Date.UTC(2026, 10, 12, 0, 0)) === '2026-11-12');
  }
  {
    const before = (await rows()).length;
    const refused: [string, unknown][] = [
      ['not JSON', 'circuit=rwanda'],
      ['not an object', '42'],
      ['a circuit id with a slash', { ...good, trackId: '../etc' }],
      ['a circuit id too long', { ...good, trackId: 'x'.repeat(65) }],
      ['no circuit', { ...good, trackId: undefined }],
      ['an unknown car', { ...good, vehicle: 'sf26' }],
      ['an unknown mode', { ...good, mode: 'drift' }],
      ['minutes as text', { ...good, minutes: '12' }],
      ['minutes not a number', { ...good, minutes: null }],
      ['under half a minute', { ...good, minutes: 0.4 }],
      ['negative minutes', { ...good, minutes: -5 }],
      ['a body over 2 KB', { ...good, pad: 'x'.repeat(2100) }],
    ];
    for (const [what, body] of refused) {
      const res = await recordUsage(deps, report(body));
      check(`refused: ${what}`, res.status === 400 || res.status === 413, String(res.status));
    }
    check('nothing refused was counted', (await rows()).length === before);
    const stored = JSON.stringify(await rows());
    check('no address is stored', !stored.includes('10.0.0.1'));
  }
  {
    // The extras: each on its own row, never with the circuit, car, mode or country
    type Extra = { day: string; name: string; value: string; sessions: number; minutes: number };
    const extraRows = async () => {
      await rollUpUsage(db);
      return (await db.prepare('SELECT * FROM usage_extra ORDER BY name, value').all<Extra>()).results;
    };
    const full = { ...good, minutes: 10, input: 'wheel', device: 'desktop', weather: 'wet', assists: 'pro', build: 'abc1234' };
    const sessionsNow = async () => (await rows()).reduce((n, r) => n + r.sessions, 0);
    const counted = await sessionsNow();
    const res = await recordUsage(deps, report(full, 'RW'));
    await recordUsage(deps, report({ ...full, input: 'touch', device: 'phone' }, 'RW'));
    const ex = await extraRows();
    const at = (name: string, value: string) => ex.find((r) => r.name === name && r.value === value);
    check('extras: a report with extras is counted', res.status === 200 && (await sessionsNow()) === counted + 2);
    check('extras: one row per field and value, with sessions and minutes', at('input', 'wheel')?.sessions === 1 && at('input', 'touch')?.minutes === 10 && at('weather', 'wet')?.sessions === 2 && at('build', 'abc1234')?.minutes === 20, JSON.stringify(ex));
    const columns = Object.keys(ex[0] ?? {}).sort().join();
    check('extras: no circuit, car, mode or country beside them', columns === 'day,minutes,name,sessions,value', columns);
    const before = ex.length;
    const bad = await recordUsage(deps, report({ ...good, input: 'joystick', device: 'fridge', weather: 'snow', assists: 'max', build: 'main', extra: 'x' }, 'RW'));
    check('extras: unknown values are left out, the report still counts', bad.status === 200 && (await extraRows()).length === before);
    check('extras: the allowed values', usageExtrasOf({ input: 'controller', build: 'ABC1234' }).input === 'controller' && usageExtrasOf({ build: 'ABC1234' }).build === undefined && usageExtrasOf({ build: '0123abc' }).build === '0123abc');
    check('extras: every input the game can send is allowed', ['keyboard', 'controller', 'wheel', 'touch'].every((v) => (USAGE_EXTRAS.input as readonly string[]).includes(v)));

    // How the game ran: the same table, one row per field and value, no migration of its own
    const hw = { ...good, minutes: 4, renderer: 'webgl_fallback', quality: 'ultra', fps: '60_90', hitches: 'lt1', stutter: '1_5', hold: 'system30', fps_device: 'tablet_60_90', fps_quality: 'ultra_60_90', auto_step: 'floor', pressure: 'serious', recovery: 'oom', ram: '8_up', cores: '5_8', channel: 'launcher', engine: 'chromium', gpu: 'nvidia' };
    const hwRes = await recordUsage(deps, report(hw, 'RW'));
    const hwRows = await extraRows();
    const hwAt = (name: string, value: string) => hwRows.find((r) => r.name === name && r.value === value);
    const hwNames = ['renderer', 'quality', 'fps', 'hitches', 'stutter', 'hold', 'fps_device', 'fps_quality', 'auto_step', 'pressure', 'recovery', 'ram', 'cores', 'channel', 'engine', 'gpu'];
    check('hardware: renderer, quality, fps, hitches, stutter, hold, fps splits, auto_step, pressure, recovery, ram, cores, channel, engine and gpu are counted', hwRes.status === 200 && ['renderer:webgl_fallback', 'quality:ultra', 'fps:60_90', 'hitches:lt1', 'stutter:1_5', 'hold:system30', 'fps_device:tablet_60_90', 'fps_quality:ultra_60_90', 'auto_step:floor', 'pressure:serious', 'recovery:oom', 'ram:8_up', 'cores:5_8', 'channel:launcher', 'engine:chromium', 'gpu:nvidia'].every((k) => hwAt(...(k.split(':') as [string, string]))?.sessions === 1), JSON.stringify(hwRows.filter((r) => hwNames.includes(r.name))));
    const hwBefore = hwRows.length;
    const hwBad = await recordUsage(deps, report({ ...good, renderer: 'ANGLE (NVIDIA GeForce RTX 4090)', quality: 'insane', fps: 59.9, hitches: 3, stutter: 7, hold: 33.3, fps_device: 'desktop_59.9', fps_quality: 'ultra_59.9', ram: 16, cores: 12, gpu: 'NVIDIA GeForce RTX 4090' }, 'RW'));
    check('hardware: a raw renderer string, a number or an unknown value is never kept', hwBad.status === 200 && (await extraRows()).length === hwBefore && !(await extraRows()).some((r) => /geforce|angle|rtx|59\.9|33\.3/i.test(r.value)));
    const crossBad = await recordUsage(deps, report({ ...good, fps_device: 'fridge_60_90', fps_quality: 'insane_60_90', hold: 'battery', stutter: 'lots', recovery: 'bsod' }, 'RW'));
    check('hardware: an fps split, hold, stutter or recovery outside their lists is left out', crossBad.status === 200 && (await extraRows()).length === hwBefore);
    check(
      'hardware: fps_device (24) and fps_quality (24) are the only crossed fields',
      USAGE_EXTRAS.fps_device.length === 24 &&
        USAGE_EXTRAS.device.every((d) => USAGE_EXTRAS.fps.every((f) => (USAGE_EXTRAS.fps_device as readonly string[]).includes(`${d}_${f}`))) &&
        USAGE_EXTRAS.fps_quality.length === 24 &&
        USAGE_EXTRAS.quality.every((q) => USAGE_EXTRAS.fps.every((f) => (USAGE_EXTRAS.fps_quality as readonly string[]).includes(`${q}_${f}`))) &&
        Object.keys(USAGE_EXTRAS).filter((k) => k.startsWith('fps_') && !['fps_device', 'fps_quality'].includes(k)).length === 0,
    );
    // An old Worker: its check knows none of the new fields (the report minus them is what it reads)
    const oldExtrasOf = (raw: Record<string, unknown>) => Object.fromEntries(Object.entries(usageExtrasOf(raw)).filter(([k]) => ['input', 'device', 'weather', 'assists', 'build'].includes(k)));
    check('hardware: an old Worker reads a new report as before', JSON.stringify(oldExtrasOf(hw)) === '{}' && JSON.stringify(oldExtrasOf({ ...hw, input: 'wheel' })) === '{"input":"wheel"}');

    // The pause menu's uses: the same table under the name "pause", one row a use, the stretches that used it
    const pz = { ...good, minutes: 6, pause: ['opened', 'tab_garage', 'mirror', 'opened', 'drift', 7, 'link_ffb'] };
    const pzRes = await recordUsage(deps, report(pz, 'RW'));
    const pzRows = (await extraRows()).filter((r) => r.name === 'pause');
    check('pause: each use once, unknown ones left out', pzRes.status === 200 && pzRows.map((r) => r.value).sort().join() === 'link_ffb,mirror,opened,tab_garage' && pzRows.every((r) => r.sessions === 1 && r.minutes === 6), JSON.stringify(pzRows));
    check('pause: only a list of names counts', pauseUsesOf('opened').length === 0 && pauseUsesOf({ 0: 'opened' }).length === 0 && pauseUsesOf(null).length === 0);
    const everything = { ...good, minutes: 239.9, laps: 1439, pause: [...PAUSE_USES], input: 'controller', device: 'desktop', weather: 'dry', assists: 'semi_pro', build: 'abc1234', renderer: 'webgl_fallback', quality: 'medium', fps: '90_144', hitches: 'none', stutter: 'lt1', hold: 'system30', fps_device: 'desktop_90_144', fps_quality: 'medium_90_144', auto_step: 'floor', pressure: 'critical', recovery: 'webgpu_fail', ram: '8_up', cores: '9_up', channel: 'launcher', engine: 'chromium', gpu: 'imagination' };
    // On a database of its own: its rows would be counted by the admin checks below
    const fits = await recordUsage({ db: fakeD1(schema), now: () => nowMs }, report(everything, 'RW'));
    check('pause: a report with every use and every extra fits the size limit', fits.status === 200 && JSON.stringify(everything).length < 2048, String(JSON.stringify(everything).length));

    // A database from before migration 0004: the report counts, the extras are dropped
    const older = fakeD1(sql('0001_lap_boards.sql', '0003_usage.sql'));
    const old = await recordUsage({ db: older, now: () => nowMs }, report(full, 'RW'));
    const oldRows = (await older.prepare('SELECT * FROM usage_daily').all<Row>()).results;
    check('extras: no extras table yet, the report still counts', old.status === 200 && oldRows.length === 1 && oldRows[0].sessions === 1);
  }

  // 1b. The extras waiting to be added up (migration 0018) -------------------------------------------------------------
  {
    type Extra = { day: string; name: string; value: string; sessions: number; minutes: number };
    const extrasOf = async (d: typeof db) => (await d.prepare('SELECT * FROM usage_extra ORDER BY day, name, value').all<Extra>()).results;
    const waiting = async (d: typeof db) => Number((await d.prepare('SELECT COUNT(*) AS n FROM usage_reports').first<{ n: number }>())?.n ?? -1);
    // The same reports, at random, into a database from before 0018 (added up as they come) and one with it, whose
    // waiting reports are added up at random moments, now and then by two roll-ups at once
    let seed = 20261205;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
    const before = fakeD1(schemaBefore0018);
    const after = fakeD1(schema);
    let t = NOON - 12 * 3_600_000 + 1;
    let queued = 0;
    const both = async (body: Record<string, unknown>) => {
      const a = await recordUsage({ db: before, now: () => t }, report(body, 'RW'));
      const was = await waiting(after);
      const b = await recordUsage({ db: after, now: () => t }, report(body, 'RW'));
      queued += (await waiting(after)) - was;
      return a.status === 200 && b.status === 200;
    };
    let allOk = true;
    let rolled = 0;
    let stale = 0;
    for (let i = 0; i < 600; i++) {
      // Across three UTC days, a report every few minutes
      t += Math.floor(rand() * 10 * 60_000);
      const body: Record<string, unknown> = { ...good, minutes: Math.round((0.5 + rand() * 60) * 100) / 100, laps: Math.floor(rand() * 20) };
      for (const [name, values] of Object.entries(USAGE_EXTRAS)) if (rand() < 0.8) body[name] = pick(values as readonly string[]);
      if (rand() < 0.7) body.pause = PAUSE_USES.filter(() => rand() < 0.2);
      if (rand() < 0.05) body.input = 'joystick';
      allOk = (await both(body)) && allOk;
      const r = rand();
      if (r < 0.08) rolled += await rollUpUsage(after);
      else if (r < 0.1) rolled += (await Promise.all([rollUpUsage(after), rollUpUsage(after)])).reduce((n, x) => n + x, 0);
      else if (r < 0.12) {
        // A roll-up that read its last row, then another ran whole and more reports came, then the first one's transaction
        const top = Number((await after.prepare('SELECT MAX(id) AS id FROM usage_reports').first<{ id: number | null }>())?.id ?? 0);
        rolled += await rollUpUsage(after);
        await both({ ...good, minutes: 3, input: 'wheel', pause: ['opened'] });
        if (top > 0) {
          rolled += await rollUpUsageTo(after, top);
          stale++;
        }
      }
    }
    const waitingBefore = await waiting(after);
    rolled += await rollUpUsage(after);
    const want = await extrasOf(before);
    const got = await extrasOf(after);
    const same = want.length === got.length && want.every((w, i) => {
      const g = got[i];
      return g.day === w.day && g.name === w.name && g.value === w.value && g.sessions === w.sessions && Math.abs(g.minutes - w.minutes) < 1e-6;
    });
    check('waiting: every report taken', allOk);
    check('waiting: the totals come out as added up report by report', same && want.length > 50, `${want.length} rows, ${stale} stale roll-ups`);
    check('waiting: each report added up once, then gone', (await waiting(after)) === 0 && waitingBefore > 0 && rolled === queued && queued > 500, `${queued} queued, ${rolled} added up`);
    check('waiting: over three UTC days, each on its own day', new Set(got.map((g) => g.day)).size >= 3, [...new Set(got.map((g) => g.day))].join());
    const daily = async (d: typeof db) => JSON.stringify((await d.prepare('SELECT * FROM usage_daily ORDER BY day, track_id, vehicle, mode, country').all()).results);
    check('waiting: the day\'s totals as before, at once', (await daily(before)) === (await daily(after)));

    // One row a report until added up: nothing in usage_extra before
    const fresh = fakeD1(schema);
    await recordUsage({ db: fresh, now: () => NOON }, report({ ...good, input: 'wheel', device: 'desktop', pause: ['opened', 'mirror'] }, 'RW'));
    const row = await fresh.prepare('SELECT * FROM usage_reports').first<{ day: string; minutes: number; extras: string }>();
    check('waiting: a report is one row with its extras, no address, circuit or car', (await extrasOf(fresh)).length === 0 && row?.day === '2026-11-11' && row.minutes === 12.3 && row.extras === '[["input","wheel"],["device","desktop"],["pause","opened"],["pause","mirror"]]' && Object.keys(row).sort().join() === 'day,extras,id,minutes', JSON.stringify(row));
    const noExtras = fakeD1(schema);
    await recordUsage({ db: noExtras, now: () => NOON }, report(good, 'RW'));
    check('waiting: a report without extras writes no row for them', (await waiting(noExtras)) === 0);
    check('waiting: nothing waiting, nothing to do', (await rollUpUsage(noExtras)) === 0);
    check('waiting: a database from before 0018 has nothing to add up', (await rollUpUsage(fakeD1(schemaBefore0018))) === 0);

    // The owner's numbers add up what is waiting first; so does the cron
    const kept = await adminStats({ db: fresh, now: () => NOON }, new URL('https://librecorsa.org/api/admin/stats?days=1'));
    const kb = kept.body as AdminStats;
    check('waiting: the admin numbers count the reports still waiting', kb.extras?.input?.[0]?.id === 'wheel' && kb.extras.device?.[0]?.id === 'desktop' && (await waiting(fresh)) === 0, JSON.stringify(kb.extras?.input));
    const cron = fakeD1(schema);
    await recordUsage({ db: cron, now: () => NOON }, report({ ...good, input: 'touch' }, 'RW'));
    await handleScheduled({ BOARD_DB: cron } as unknown as Env);
    await handleScheduled({} as Env);
    check('waiting: the cron adds them up; with no database it does nothing', (await waiting(cron)) === 0 && (await extrasOf(cron))[0]?.value === 'touch');
    // A fault in the roll-up leaves the reports waiting for the next one
    const faulty = fakeD1(schema);
    await recordUsage({ db: faulty, now: () => NOON }, report({ ...good, input: 'touch' }, 'RW'));
    await faulty.prepare('DROP TABLE usage_extra').run();
    const errors: unknown[] = [];
    const realError = console.error;
    console.error = (...a: unknown[]) => void errors.push(a);
    try {
      await handleScheduled({ BOARD_DB: faulty } as unknown as Env);
    } finally {
      console.error = realError;
    }
    check('waiting: a roll-up that fails keeps the reports and says so', (await waiting(faulty)) === 1 && errors.length === 1);
  }

  // 2. Through the API: the switch, the limit, the config ------------------------------------------------------------
  {
    // A database of its own: the API counts on the real clock, and section 3 totals the shared one on this test's clock
    const apiDb = fakeD1(schema);
    const env = { ONLINE_USAGE: 'on', BOARD_DB: apiDb } as unknown as Env;
    const post = (e: Env, body: unknown = good, ip?: string) => {
      const request = report(body, 'FR', ip);
      return handleApi(request, e, new URL(request.url));
    };
    const res = await post(env);
    check('api: POST /api/usage counts, never cached', res.status === 200 && res.headers.get('Cache-Control') === 'no-store');
    const apiRows = (await apiDb.prepare('SELECT * FROM usage_daily').all<Row>()).results;
    check('api: the request keeps its country through the API', apiRows.some((r) => r.country === 'FR'));
    check('api: switched off it answers 404', (await post({ ...env, ONLINE_USAGE: 'off' })).status === 404);
    check('api: no database: 404', (await post({ ONLINE_USAGE: 'on' } as unknown as Env)).status === 404);
    check('api: a bad report is 400', (await post(env, { ...good, mode: 'drift' })).status === 400);
    check('api: GET is not a route', (await handleApi(new Request('https://librecorsa.org/api/usage'), env, new URL('https://librecorsa.org/api/usage'))).status === 404);

    // The rate limit is keyed by address (the binding counts; only the key is checked here)
    const seen: string[] = [];
    const limit: RateLimit = { limit: async ({ key }) => (seen.push(key), { success: seen.filter((k) => k === key).length <= 2 }) };
    const limited = { ...env, USAGE_LIMIT: limit } as Env;
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await post(limited, good, '10.1.1.1')).status);
    statuses.push((await post(limited, good, '10.2.2.2')).status);
    check('api: the third report in the limit from one address is 429', statuses.join() === '200,200,429,200', statuses.join());

    check('config: usage on with the switch and the database', onlineConfig(env).usage && !onlineConfig({ ...env, ONLINE_USAGE: 'off' }).usage && !onlineConfig({ ONLINE_USAGE: 'on' } as Env).usage);
    check('config: usage needs no lap board switch', onlineConfig({ ...env, ONLINE_BOARD: 'off' }).usage);
    check('config from the network: usage only when true', parseOnlineConfig({ usage: true }).usage && !parseOnlineConfig({ usage: 'yes' }).usage && !parseOnlineConfig(null).usage);
    const served = await handleApi(new Request('https://librecorsa.org/api/config'), env, new URL('https://librecorsa.org/api/config'));
    check('config: GET /api/config says usage', ((await served.json()) as { usage?: boolean }).usage === true);
  }

  // 3. The owner's numbers -------------------------------------------------------------------------------------------
  {
    const KEY = 'a-test-key-not-a-real-one';
    const env = { ONLINE_USAGE: 'on', BOARD_DB: db, ADMIN_KEY: KEY } as unknown as Env;
    const stats = (e: Env, key?: string, query = '') => {
      const url = new URL(`https://librecorsa.org/api/admin/stats${query}`);
      return handleApi(new Request(url, { headers: key === undefined ? {} : { Authorization: `Bearer ${key}` } }), e, url);
    };
    const notFound = await (await handleApi(new Request('https://librecorsa.org/api/nothing'), env, new URL('https://librecorsa.org/api/nothing'))).text();
    const hidden = async (what: string, res: Promise<Response>) => {
      const r = await res;
      check(`admin: ${what}: 404 as any unknown path`, r.status === 404 && (await r.text()) === notFound, String(r.status));
    };
    await hidden('no key', stats(env));
    await hidden('a wrong key', stats(env, 'a-test-key-not-a-real-onE'));
    await hidden('a key one character short', stats(env, KEY.slice(0, -1)));
    await hidden('no secret set', stats({ ...env, ADMIN_KEY: undefined }, KEY));
    await hidden('an empty secret and an empty key', stats({ ...env, ADMIN_KEY: '' }, ''));
    await hidden('the key in the URL instead of the header', stats(env, undefined, `?key=${KEY}`));
    const url = new URL('https://librecorsa.org/api/admin/stats');
    await hidden('the key in the old X-Admin-Key header', handleApi(new Request(url, { headers: { 'X-Admin-Key': KEY } }), env, url));
    await hidden('the key without "Bearer"', handleApi(new Request(url, { headers: { Authorization: KEY } }), env, url));
    check('admin: equal keys match, others do not', (await adminKeyMatches(KEY, KEY)) && !(await adminKeyMatches(`${KEY} `, KEY)) && !(await adminKeyMatches(null, KEY)));
    check('admin: days 1 to 90, else 30', statsDays('7') === 7 && statsDays('90') === 90 && statsDays('91') === 30 && statsDays('0') === 30 && statsDays('2.5') === 30 && statsDays(null) === 30);

    // A preflight from a development page may send the key
    const preflight = await handleApi(
      new Request('https://librecorsa.org/api/admin/stats', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:3315' } }),
      { ...env, DEV_ORIGINS: 'http://127.0.0.1:3315' } as Env,
      new URL('https://librecorsa.org/api/admin/stats'),
    );
    const allowed = preflight.headers.get('Access-Control-Allow-Headers') ?? '';
    check('admin: the preflight allows the Authorization header and names no admin key', preflight.status === 204 && /Authorization/.test(allowed) && !/admin/i.test(allowed), allowed);

    // Some board rows to count
    // 'a' claimed long ago and seen in the range (returning), 'b' long ago and not seen, 'c' new in the range
    await db.prepare("INSERT INTO drivers (name_key, key_hash, claimed_at, last_seen) VALUES ('a', 'x', 0, ?), ('b', 'y', 0, 0), ('c', 'z', ?, ?)").bind(NOON, NOON, NOON).run();
    const lap = "INSERT INTO laps (id, track_id, vehicle, physics, event, assists, realism, surface, compound, name_key, driver_name, driver_code, lap_time_ms, s1_ms, s2_ms, s3_ms, recorded_at, created_at) VALUES (?, ?, 'lc26', 3, '', 'pro', 'full', 'dry', 'soft', 'a', 'A', 'AAA', 90000, 30000, 30000, 30000, 0, ?)";
    await db.prepare(lap).bind('l1', 'rwanda_official_short', NOON).run();
    await db.prepare(lap).bind('l2', 'rwanda_official', NOON - 200 * DAY_MS).run();
    // Usage before the range, for the comparison with the days before it
    await db.prepare("INSERT INTO usage_daily (day, track_id, vehicle, mode, country, sessions, minutes) VALUES ('2026-11-04', 'rwanda_official', 'lc26', 'practice', 'RW', 3, 30)").run();

    // Through the API on the real clock; the numbers themselves on this test's clock
    const res = await stats(env, KEY, '?days=7');
    const served = (await res.json()) as AdminStats;
    check('admin: the right key gets the numbers, never cached', res.status === 200 && served.ok && served.days === 7 && Array.isArray(served.perDay) && res.headers.get('Cache-Control') === 'no-store');
    nowMs = NOON + 2 * DAY_MS;
    const read = async (query: string) => (await adminStats({ db, now: () => nowMs }, new URL(`https://librecorsa.org/api/admin/stats${query}`))).body as AdminStats;
    const body = await read('?days=7');
    check('admin: the range is the last 7 UTC days', body.days === 7 && body.from === '2026-11-07' && body.to === '2026-11-13', `${body.from}..${body.to}`);
    const all = (await rows()).filter((r) => r.day >= body.from);
    const sessions = all.reduce((n, r) => n + r.sessions, 0);
    const minutes = all.reduce((n, r) => n + r.minutes, 0);
    check('admin: the totals are every session and minute in the range', body.totals.sessions === sessions && Math.abs(body.totals.minutes - minutes) < 0.05, JSON.stringify(body.totals));
    check('admin: one row per day, in order', body.perDay.map((d) => d.day).join() === '2026-11-11,2026-11-12,2026-11-13' && body.perDay.reduce((n, d) => n + d.sessions, 0) === sessions);
    check('admin: by circuit, car, mode and country, most minutes first', body.byCircuit[0]?.id === 'rwanda_official_short' && body.byCar.some((c) => c.id === 'amg-gt3') && body.byMode.map((m) => m.id).includes('time_trial') && body.byCountry.map((c) => c.id).includes('XX') && body.byCountry.every((c, i, a) => i === 0 || a[i - 1].minutes >= c.minutes));
    check('admin: the days before the range are its comparison', body.previous.sessions === 3 && body.previous.minutes === 30, JSON.stringify(body.previous));
    check('admin: circuits split by mode', body.circuitModes.some((c) => c.trackId === 'rwanda_official_short' && c.mode === 'time_trial') && body.circuitModes.every((c, i, a) => i === 0 || a[i - 1].minutes >= c.minutes));
    check('admin: the extras, each on its own', body.extras?.input.map((g) => g.id).sort().join() === 'touch,wheel' && body.extras.weather[0]?.id === 'wet' && body.extras.weather[0]?.sessions === 2 && body.extras.build[0]?.id === 'abc1234', JSON.stringify(body.extras));
    check('admin: how the game ran, each field on its own', body.extras?.renderer?.[0]?.id === 'webgl_fallback' && body.extras.fps?.[0]?.id === '60_90' && body.extras.gpu?.[0]?.id === 'nvidia' && body.extras.quality?.length === 1 && body.extras.hitches?.length === 1, JSON.stringify({ r: body.extras?.renderer, f: body.extras?.fps }));
    check('admin: stutter, hold, fps splits, auto_step, recovery and hardwarePerDay', body.extras?.stutter?.[0]?.id === '1_5' && body.extras.hold?.[0]?.id === 'system30' && body.extras.fps_device?.[0]?.id === 'tablet_60_90' && body.extras.fps_quality?.[0]?.id === 'ultra_60_90' && body.extras.auto_step?.[0]?.id === 'floor' && body.extras.recovery?.[0]?.id === 'oom' && Boolean(body.hardwarePerDay?.some((r) => r.name === 'recovery' && r.value === 'oom' && r.sessions === 1)), JSON.stringify({ s: body.extras?.stutter, h: body.extras?.hold, d: body.extras?.fps_device, q: body.extras?.fps_quality, hp: body.hardwarePerDay?.length }));
    check('admin: board counts (names, active names, laps, laps in range)', body.board.drivers === 3 && body.board.driversActive === 2 && body.board.laps === 2 && body.board.lapsInRange === 1, JSON.stringify({ ...body.board, boards: undefined }));
    check('admin: new names and returning ones', body.board.driversNew === 1 && body.board.driversReturning === 1 && body.board.namesPerDay.map((d) => `${d.id}:${d.n}`).join() === '2026-11-11:1', JSON.stringify(body.board.namesPerDay));
    check('admin: times set per day, and what with', body.board.lapsPerDay.map((d) => `${d.id}:${d.n}`).join() === '2026-11-11:1' && body.board.lapsBy.assists[0]?.id === 'pro' && body.board.lapsBy.surface[0]?.id === 'dry' && body.board.lapsBy.compound[0]?.n === 1 && body.board.lapsBy.realism[0]?.id === 'full', JSON.stringify(body.board.lapsBy));
    check('admin: laps and drivers per board', body.board.boards.length === 2 && body.board.boards.every((b) => b.laps === 1 && b.drivers === 1 && b.vehicle === 'lc26' && b.physics === 3));
    check('admin: most times set in the range, by name', body.board.topDrivers.length === 1 && body.board.topDrivers[0].name === 'A' && body.board.topDrivers[0].laps === 1 && body.board.topDrivers[0].boards === 1);
    check('admin: no weekly challenge laps yet: none listed', body.board.challenges.length === 0);
    check('admin: no race results table: races is null', body.races === null);
    check('admin: no race server: nothing live', body.live === null);
    const withLive = (await adminStats({ db, now: () => nowMs, nextRace: async () => ({ startsMs: 123, waiting: 4 }) }, new URL('https://librecorsa.org/api/admin/stats'))).body as AdminStats;
    check('admin: who waits for the next race', withLive.live?.waiting === 4 && withLive.live.startsMs === 123);
    const failingLive = (await adminStats({ db, now: () => nowMs, nextRace: async () => { throw new Error('down'); } }, new URL('https://librecorsa.org/api/admin/stats'))).body as AdminStats;
    check('admin: a race server that fails leaves the rest', failingLive.live === null && failingLive.totals.sessions > 0);
    const olderDb = fakeD1(sql('0001_lap_boards.sql', '0003_usage.sql'));
    const olderStats = (await adminStats({ db: olderDb, now: () => nowMs }, new URL('https://librecorsa.org/api/admin/stats'))).body as AdminStats;
    check('admin: before migration 0004 the extras are null, the rest answers', olderStats.ok && olderStats.extras === null);
    const old = await read('?days=1');
    check('admin: a shorter range leaves the older days out', old.perDay.length === 1 && old.perDay[0].day === '2026-11-13');

    // With the race results stored (migration 0002_race_results.sql): finished races in the range, by kind
    for (const statement of sql('0002_race_results.sql').replace(/--.*$/gm, '').split(';').filter((q) => q.trim())) await db.prepare(statement).run();
    const race = "INSERT INTO races (id, week, kind, track_id, vehicle, laps, finished_ms) VALUES (?, '2026-W46', ?, 'rwanda_official_short', 'lc26', 5, ?)";
    await db.prepare(race).bind('r1', 'open', NOON).run();
    await db.prepare(race).bind('r2', 'room', NOON + DAY_MS).run();
    await db.prepare(race).bind('r3', 'open', NOON - 100 * DAY_MS).run();
    // In r1 'Ana' wins and 'Bo' does not finish; in r2 'Bo' wins
    const car = "INSERT INTO race_cars (race_id, position, name_key, name, code, laps, dnf, grid) VALUES (?, ?, ?, ?, 'XXX', 5, ?, ?)";
    for (const [id, p, key, name, dnf] of [['r1', 1, 'ana', 'Ana', 0], ['r1', 2, null, 'Cy', 0], ['r1', 3, 'bo', 'Bo', 1], ['r2', 1, 'bo', 'Bo', 0], ['r2', 2, 'ana', 'Ana', 0], ['r3', 1, 'ana', 'Ana', 0]] as const) {
      await db.prepare(car).bind(id, p, key, name, dnf, p).run();
    }
    const withRaces = await read('?days=30');
    check('admin: races in the range by kind, and their cars', withRaces.races?.open === 1 && withRaces.races.room === 1 && withRaces.races.cars === 5 && withRaces.races.dnf === 1, JSON.stringify(withRaces.races));
    check('admin: races per week and per circuit', withRaces.races?.perWeek.map((w) => `${w.week}:${w.races}/${w.cars}`).join() === '2026-W46:2/5' && withRaces.races.byCircuit[0]?.races === 2, JSON.stringify(withRaces.races?.perWeek));
    const top = withRaces.races?.topDrivers ?? [];
    check('admin: race drivers by wins, a finish out of the podium no podium, a DNF no win', top.length === 3 && top.every((d) => d.wins === 1 || d.name === 'Cy') && top.find((d) => d.name === 'Ana')?.podiums === 2 && top.find((d) => d.name === 'Bo')?.podiums === 1, JSON.stringify(top));
    check('admin: the 100-day-old race is outside 30 days', withRaces.races?.topDrivers.find((d) => d.name === 'Ana')?.races === 2);
  }

  // 4. The game's side: stretches, their mode, the request -----------------------------------------------------------
  {
    let t = 0;
    const sent: UsageLine[] = [];
    const clock = new UsageClock((line) => sent.push(line), () => t);
    const at = { trackId: 'rwanda_official_short', vehicle: 'lc26' as const, mode: 'practice' as const };
    const MIN = 60_000;
    clock.set(at, true);
    t += 20_000;
    clock.set(null, false);
    check('game: a stretch under 30 seconds is not sent', sent.length === 0);
    clock.lap();
    clock.set(at, true);
    t += 5 * MIN;
    clock.lap();
    clock.lap();
    clock.set(at, false);
    t += 30 * MIN;
    clock.set(at, true);
    t += 2 * MIN;
    clock.lap();
    clock.set({ ...at, vehicle: 'amg-gt3' }, true);
    check('game: a change of car ends the stretch, paused time left out', sent.length === 1 && sent[0].minutes === 7 && sent[0].vehicle === 'lc26', JSON.stringify(sent));
    check('game: the laps of a stretch go with it, a lap outside one with none', sent[0].laps === 3, String(sent[0].laps));
    t += MIN;
    clock.set({ ...at, vehicle: 'amg-gt3' }, true, 'flag');
    check('game: taking the flag ends the stretch', sent.length === 2 && sent[1].minutes === 1 && sent[1].vehicle === 'amg-gt3' && sent[1].laps === 0);
    t += 300 * MIN;
    clock.end();
    check('game: a stretch is sent with at most 240 minutes', sent.length === 3 && sent[2].minutes === 240);
    clock.end();
    check('game: ending twice sends once', sent.length === 3);
    check('game: modes', usageModeOf('practice', false, false) === 'practice' && usageModeOf('practice', true, true) === 'time_trial' && usageModeOf('ai', false, true) === 'ai_race' && usageModeOf('mp', true, false) === 'open_race' && usageModeOf('mp', false, false) === 'room_race');
    const week = challengeAt(Date.now());
    const toRules = { trackId: week.trackId, vehicle: week.vehicle, assists: week.assists, realism: week.realism, wet: false };
    check('game: practice to the week\'s rules is its time trial', onChallenge(toRules));
    check('game: not on a wet track, other assists or another circuit', !onChallenge({ ...toRules, wet: true }) && !onChallenge({ ...toRules, assists: week.assists === 'pro' ? 'assisted' : 'pro' }) && !onChallenge({ ...toRules, trackId: `${week.trackId}_x` }));
    check('game: every mode the game sends is one the server takes', USAGE_MODES.every((m) => isUsageMode(m)) && USAGE_MODES.length === 5);
    check('game: kind of screen (desktop, phone, tablet, standalone VR)', usageDevice(false, 400) === 'desktop' && usageDevice(true, 390) === 'phone' && usageDevice(true, 820) === 'tablet' && usageDevice(false, 1200, true) === 'vr');
    check(
      'hardware: auto_step, ram, cores, channel, fps_quality and stretch extras',
      autoStepBucket(0, 5) === 'none' &&
        autoStepBucket(2, 5) === 'mild' &&
        autoStepBucket(5, 5) === 'floor' &&
        ramBand(2) === 'lt4' &&
        ramBand(4) === '4' &&
        ramBand(8) === '8_up' &&
        ramBand(null) === undefined &&
        coresBand(4) === 'le4' &&
        coresBand(8) === '5_8' &&
        coresBand(16) === '9_up' &&
        usageChannelOf({ appleApp: true }) === 'apple' &&
        usageChannelOf({ storeBuild: true }) === 'android' &&
        usageChannelOf({ installed: true, hostname: '127.0.0.1' }) === 'launcher' &&
        usageChannelOf({ installed: true, hostname: 'librecorsa.org' }) === 'pwa' &&
        usageChannelOf({ hostname: 'librecorsa.org' }) === 'web' &&
        usageFpsQualityOf('60_90', 'high') === 'high_60_90',
    );
    noteUsageAutoStep(2, 5);
    noteUsagePressure('fair');
    noteUsagePressure('serious');
    noteUsagePressure('nominal');
    noteUsageRecovery('oom');
    const discarded = takeUsageStretchExtras(false);
    check('hardware: discarded stretch resets auto/pressure but keeps queued recovery', discarded.auto_step === 'mild' && discarded.pressure === 'serious' && discarded.recovery === undefined);
    const consumed = takeUsageStretchExtras(true);
    const afterConsume = takeUsageStretchExtras(true);
    check('hardware: recovery is consumed once when a stretch is reported', consumed.recovery === 'oom' && afterConsume.recovery === undefined);
    const ex = usageExtras({ input: 'wheel', wet: true, assists: 'pro' }, 'desktop', 'abc1234');
    check('game: the extras sent beside a stretch', ex.input === 'wheel' && ex.weather === 'wet' && ex.assists === 'pro' && ex.device === 'desktop' && ex.build === 'abc1234' && usageExtras({ input: 'keyboard', wet: false, assists: 'assisted' }, undefined, undefined).build === undefined && !('build' in usageExtras({ input: 'keyboard', wet: false, assists: 'assisted' }, undefined, undefined)));
    check('game: what the game sends passes the server\'s check', JSON.stringify(usageExtrasOf(ex as Record<string, unknown>)) === JSON.stringify(ex));

    const sameFields = (a: object, b: object) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
    // How the game ran, in bands: never a measured number
    check('hardware: frame-rate bands catch a cap or a screen rate in its own band', fpsBucket(29.9 * 60, 60_000) === '30_45' && fpsBucket(59.9 * 60, 60_000) === '60_90' && fpsBucket(143.8 * 60, 60_000) === '144_up' && fpsBucket(119.9 * 60, 60_000) === '90_144' && fpsBucket(89.9 * 60, 60_000) === '90_144' && fpsBucket(24 * 60, 60_000) === 'lt30' && fpsBucket(50 * 60, 60_000) === '45_60' && fpsBucket(40 * 60, 60_000) === '30_45');
    const frames = (f: Partial<StretchFrames>): StretchFrames => ({ frames: 0, ms: 0, long: 0, stutter: 0, ownMs: 0, system30Ms: 0, ...f });
    check('hardware: no frame rate, hitches, stutter or hold from under 20 s of driving', fpsBucket(600, 10_000) === undefined && hitchBucket(0, 10_000) === undefined && JSON.stringify(usageFramesOf(frames({ frames: 600, ms: 10_000 }), 'desktop')) === '{}');
    check('hardware: hitches per minute, not per stretch', hitchBucket(0, 600_000) === 'none' && hitchBucket(5, 600_000) === 'lt1' && hitchBucket(30, 600_000) === '1_5' && hitchBucket(60, 600_000) === '5_up' && hitchBucket(2, 60_000) === '1_5');
    check('hardware: the GPU\'s maker only, nothing when masked', gpuClass('ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Max, Unspecified Version)') === 'apple' && gpuClass('NVIDIA GeForce RTX 3060/PCIe/SSE2') === 'nvidia' && gpuClass('AMD Radeon RX 6800 XT') === 'amd' && gpuClass('Samsung Xclipse 940') === 'amd' && gpuClass('Intel(R) UHD Graphics 620') === 'intel' && gpuClass('UHD Graphics 620') === 'intel' && gpuClass('Adreno (TM) 740') === 'qualcomm' && gpuClass('Mali-G78 MC14') === 'arm' && gpuClass('PowerVR Rogue GE8320') === 'imagination' && gpuClass('Google SwiftShader') === 'software' && gpuClass('Microsoft Direct3D11 WARP') === 'software' && gpuClass('Some New GPU') === 'other' && gpuClass('WebKit WebGL') === undefined && gpuClass('WebGL 2.0 (OpenGL ES 3.0 Chromium)') === undefined && gpuClass('ANGLE (Direct3D11 vs_5_0 ps_5_0)') === undefined && gpuClass('Unknown GPU') === undefined && gpuClass(null) === undefined);
    check('hardware: nothing about the renderer before a session has drawn', JSON.stringify(usageRenderNow()) === '{}');
    noteUsageRender({ webgpu: false, quality: 'ultra', wantsWebGPU: true, gpuName: 'NVIDIA GeForce RTX 4090' });
    check('hardware: Ultra drawn on WebGL is a fallback, the GPU by maker', JSON.stringify(usageRenderNow()) === '{"renderer":"webgl_fallback","quality":"ultra","gpu":"nvidia"}', JSON.stringify(usageRenderNow()));
    noteUsageRender({ webgpu: true, quality: 'ultra', wantsWebGPU: true, gpuName: 'WebKit WebGL' });
    noteUsageQuality('high');
    check('hardware: WebGPU, a preset changed mid-session, a masked GPU left out', JSON.stringify(usageRenderNow()) === '{"renderer":"webgpu","quality":"high"}', JSON.stringify(usageRenderNow()));
    const sentHw = { ...ex, ...usageRenderNow(), ...usageFramesOf(frames({ frames: 3594, ms: 60_000, long: 1, stutter: 2, system30Ms: 50_000 }), ex.device) };
    check('hardware: what the game sends passes the server\'s check', sameFields(usageExtrasOf(sentHw as Record<string, unknown>), sentHw) && sentHw.stutter === '1_5' && sentHw.hold === 'system30' && sentHw.fps_device === 'desktop_60_90', JSON.stringify(sentHw));

    // The one crossed field: the frame-rate band with the kind of screen, only when both are known
    check('hardware: fps by screen pairs the band with the screen, nothing without either', usageFpsDeviceOf('60_90', 'phone') === 'phone_60_90' && usageFpsDeviceOf(undefined, 'phone') === undefined && usageFpsDeviceOf('lt30', undefined) === undefined && !('fps_device' in usageFramesOf(frames({ frames: 3594, ms: 60_000 }))));
    check('hardware: every pair the game can make passes the server\'s check', USAGE_EXTRAS.device.every((d) => USAGE_EXTRAS.fps.every((f) => usageExtrasOf({ fps_device: usageFpsDeviceOf(f, d) }).fps_device === `${d}_${f}`)));

    // What held the frames: a system 30 fps hold beats a higher cap; otherwise the player's own cap, else none
    check('hardware: hold: the player\'s cap, then a page held near 30, else none', frameHoldOf(30, 1000 / 60, true) === 'own' && frameHoldOf(30, 33.3, true) === 'own' && frameHoldOf(60, 1000 / 120, true) === 'own' && frameHoldOf(60, 33.3, true) === 'system30' && frameHoldOf(120, 33.3, true) === 'system30' && frameHoldOf(0, 33.3, true) === 'system30' && frameHoldOf(0, 32.4, true) === 'system30' && frameHoldOf(0, 1000 / 60, true) === 'none' && frameHoldOf(0, 1000 / 120, true) === 'none');
    check('hardware: hold: not before the page\'s rate is measured, not a 48 or 50 Hz screen, not a loading screen under 25 fps', frameHoldOf(0, 33.3, false) === 'none' && frameHoldOf(0, 20, true) === 'none' && frameHoldOf(0, 20.8, true) === 'none' && frameHoldOf(0, 60, true) === 'none');
    check('hardware: a stretch\'s hold is what held most of it', holdBucket({ ms: 60_000, ownMs: 40_000, system30Ms: 0 }) === 'own' && holdBucket({ ms: 60_000, ownMs: 0, system30Ms: 31_000 }) === 'system30' && holdBucket({ ms: 60_000, ownMs: 20_000, system30Ms: 10_000 }) === 'none' && holdBucket({ ms: 60_000, ownMs: 0, system30Ms: 0 }) === 'none' && holdBucket({ ms: 10_000, ownMs: 10_000, system30Ms: 0 }) === undefined);
    // The stretch's frames: summed from the driving frames, counted afresh for each stretch, reported or not
    takeStretchFrames();
    for (let i = 0; i < 1500; i++) noteDrivingFrame(i % 300 === 0 ? 80 : 16.6, i);
    const taken = takeStretchFrames();
    noteDrivingFrame(100, 2000, false);
    check('hardware: a frame in the warm-up is not counted', takeStretchFrames().frames === 0);
    for (let i = 0; i < 1500; i++) noteDrivingFrame(i % 300 === 0 ? 80 : 16.6, i);
    const taken2 = takeStretchFrames();
    check('hardware: a stretch\'s frames, its long ones, then a fresh count', taken.frames === 1500 && taken.long === 5 && Math.abs(taken.ms - (1495 * 16.6 + 5 * 80)) < 0.5 && taken2.frames === 1500 && takeStretchFrames().frames === 0, JSON.stringify(taken));

    // Stutter: frames far longer than the stretch's own typical frame. Made-up minutes of frames on a frame clock
    const drive = (intervals: (i: number) => number, n: number, opts: { hold?: FrameHold; warm?: boolean } = {}) => {
      for (let i = 0; i < n; i++) {
        const ms = intervals(i);
        clockMs += ms;
        noteDrivingFrame(ms, clockMs, opts.warm ?? true, opts.hold ?? 'none');
      }
    };
    let clockMs = 0;
    const minuteOf = (intervals: (i: number) => number, opts?: { hold?: FrameHold }) => {
      resetFrameStats();
      clockMs = 100_000;
      // The warm-up's frames teach the typical frame (and are not counted), as on track
      drive(intervals, 60, { ...opts, warm: false });
      let n = 0;
      for (let ms = 0; ms < 60_000; n++) ms += intervals(n);
      drive(intervals, n, opts);
      return takeStretchFrames();
    };
    const band = (f: StretchFrames) => `${usageFramesOf(f).hitches}/${usageFramesOf(f).stutter}`;
    const steady25 = minuteOf(() => 40);
    const steady25At60 = minuteOf((i) => (i % 5 < 2 ? 50 : 1000 / 30));
    const steady19 = minuteOf(() => 52.6);
    check('stutter: a steady low frame rate is no stutter (hitches still see it)', band(steady25) === 'none/none' && band(steady25At60) === 'none/none' && band(steady19) === '5_up/none', `${band(steady25)} ${band(steady25At60)} ${band(steady19)}`);
    const gc120 = minuteOf((i) => (i % 1200 === 600 ? 60 : 1000 / 120));
    const slips120 = minuteOf((i) => (i % 900 === 450 ? 35 : 1000 / 120));
    check('stutter: 120 fps broken by spikes shows them, even under 50 ms', gc120.stutter === 6 && band(gc120) === '5_up/5_up' && slips120.stutter === 8 && band(slips120) === 'none/5_up', `${gc120.stutter} ${band(gc120)} ${slips120.stutter} ${band(slips120)}`);
    const dropped60 = minuteOf((i) => (i % 600 === 300 ? 1000 / 30 : 1000 / 60));
    const missed60 = minuteOf((i) => (i % 600 === 300 ? 50.1 : 1000 / 60));
    check('stutter: at 60 Hz a frame a refresh late is not one, two refreshes late is', dropped60.stutter === 0 && missed60.stutter === 6, `${dropped60.stutter} ${missed60.stutter}`);
    const cap30 = minuteOf((i) => (i % 300 === 150 ? 50 : 1000 / 30), { hold: 'own' });
    const cap30Spike = minuteOf((i) => (i % 300 === 150 ? 100 : i % 300 === 10 ? 66.7 : 1000 / 30), { hold: 'own' });
    check('stutter: under the 30 fps cap a frame a refresh or a frame late is not one, three frames long is', cap30.stutter === 0 && cap30Spike.stutter === 6 && usageFramesOf(cap30).hold === 'own', `${cap30.stutter} ${cap30Spike.stutter}`);
    const held = minuteOf(() => 1000 / 30, { hold: 'system30' });
    check('stutter: a page held at 30 by the system reads as such, with no stutter', usageFramesOf(held, 'phone').hold === 'system30' && usageFramesOf(held, 'phone').fps_device === 'phone_30_45' && held.stutter === 0);
    // A pause in between: the typical frame starts again, so slower graphics afterwards are not a run of stutters
    resetFrameStats();
    clockMs = 0;
    drive(() => 1000 / 60, 600);
    clockMs += 20_000;
    drive(() => 50, 600);
    check('stutter: after a pause the typical frame is learned again', takeStretchFrames().stutter === 0);
    resetFrameStats();
    clockMs = 0;
    drive(() => 1000 / 60, 600);
    drive(() => 1000, 1);
    check('stutter: a stall while driving is one, and the count starts afresh', takeStretchFrames().stutter === 1 && takeStretchFrames().stutter === 0);
    resetFrameStats();
    let endedN = 0;
    const endClock = new UsageClock(() => {}, () => t, () => endedN++);
    endClock.set(at, true);
    t += 10_000;
    endClock.set(null, false);
    endClock.set(at, true);
    t += MIN;
    endClock.end();
    check('hardware: every stretch\'s end is told, reported or not', endedN === 2);
    // The pause menu's uses go with the stretch they were made in, once each; a stretch without any sends none
    const pauseSent: UsageLine[] = [];
    const pc = new UsageClock((l) => pauseSent.push(l), () => t);
    pc.pauseUse('opened');
    pc.set(at, true);
    pc.pauseUse('opened');
    pc.pauseUse('mirror');
    pc.pauseUse('opened');
    t += MIN;
    pc.set({ ...at, vehicle: 'amg-gt3' }, true);
    t += MIN;
    pc.end();
    check('game: a stretch sends its pause uses once each, the next none', pauseSent.length === 2 && pauseSent[0].pause?.join() === 'opened,mirror' && !('pause' in pauseSent[1]), JSON.stringify(pauseSent));
    check('game: every pause use the game sends passes the server\'s check', pauseUsesOf([...PAUSE_USES]).length === PAUSE_USES.length);

    // The request: to the API, surviving the page, without cookies, a plain-text body (no preflight)
    const calls: { url: string; init: RequestInit }[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response('{}'))) as typeof fetch;
    try {
      sendUsage({ ...at, minutes: 3, laps: 2, input: 'wheel', device: 'desktop', weather: 'dry', assists: 'pro' }, 'https://librecorsa.test/api/usage');
      sendUsage({ ...at, minutes: 3, laps: 0 }, null);
    } finally {
      globalThis.fetch = realFetch;
    }
    const call = calls[0];
    check('game: one request, keepalive, no cookies, a string body', calls.length === 1 && call.init.keepalive === true && call.init.credentials === 'omit' && typeof call.init.body === 'string' && JSON.parse(call.init.body).minutes === 3, JSON.stringify(call));
    check('game: nothing but circuit, car, mode, minutes, laps and the extras', Object.keys(JSON.parse(String(call?.init.body))).sort().join() === 'assists,device,input,laps,minutes,mode,trackId,vehicle,weather');
    check('game: no online side, nothing sent', calls.length === 1);

    // Opt-out: discard drops the stretch under way, and anonymousUsage defaults on and respects false
    const dropped: UsageLine[] = [];
    let dt = 0;
    const dc = new UsageClock((l) => dropped.push(l), () => dt);
    dc.set(at, true);
    dt += 120_000;
    dc.lap();
    dc.discard();
    dc.end();
    check('game: discard drops the stretch without reporting', dropped.length === 0);
    check('game: anonymousUsage defaults true and parses false', parsePlayerSettings({}).profile.anonymousUsage === true && parsePlayerSettings({ profile: { anonymousUsage: false } }).profile.anonymousUsage === false);
  }

  // 5. Cloudflare's own numbers, from a stand-in for its GraphQL API --------------------------------------------------
  {
    const KEY = 'a-test-key-not-a-real-one';
    const asked: { query: string; variables: Record<string, unknown>; auth: string | null }[] = [];
    const answers: Record<string, unknown> = {
      workersInvocationsAdaptive: [{ sum: { requests: 1200, errors: 3, subrequests: 40 }, quantiles: { cpuTimeP50: 1500, cpuTimeP99: 9000 } }],
      d1AnalyticsAdaptiveGroups: [{ sum: { readQueries: 500, writeQueries: 50, rowsRead: 90000, rowsWritten: 300 } }],
      d1StorageAdaptiveGroups: [{ max: { databaseSizeBytes: 2_000_000 } }],
      r2OperationsAdaptiveGroups: [{ sum: { requests: 77 } }],
      r2StorageAdaptiveGroups: [{ max: { objectCount: 12, payloadSize: 3_000_000 } }],
      httpRequests1dGroups: [{ dimensions: { date: '2026-11-12' }, sum: { requests: 900, pageViews: 300, bytes: 5e8, cachedBytes: 4e8 }, uniq: { uniques: 120 } }],
    };
    const fetcher: Fetcher = async (_url, init) => {
      const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      asked.push({ ...body, auth: new Headers(init.headers).get('Authorization') });
      // The Durable Objects dataset answers as Cloudflare does a field it does not know: a 200 with errors
      if (body.query.includes('durableObjectsInvocationsAdaptiveGroups')) return new Response(JSON.stringify({ data: null, errors: [{ message: 'unknown field "requests"' }] }));
      const dataset = Object.keys(answers).find((d) => body.query.includes(`${d}(`));
      const scope = dataset === 'httpRequests1dGroups' ? 'zones' : 'accounts';
      return new Response(JSON.stringify({ data: { viewer: { [scope]: [{ rows: dataset ? answers[dataset] : [] }] } }, errors: null }));
    };
    const env = { BOARD_DB: db, ADMIN_KEY: KEY, CF_ANALYTICS_TOKEN: 'tok', ANALYTICS_ACCOUNT_ID: 'acct', ANALYTICS_D1_ID: 'db-id', ANALYTICS_ZONE_ID: 'zone' } as unknown as Env;
    const cf = await cloudflareStats(env, NOON, fetcher);
    check('cloudflare: the last 7 days', cf.from === '2026-11-05' && cf.to === '2026-11-11', `${cf.from}..${cf.to}`);
    check('cloudflare: the Worker, CPU time in ms', cf.worker?.requests === 1200 && cf.worker.errors === 3 && cf.worker.cpuP50Ms === 1.5 && cf.worker.cpuP99Ms === 9, JSON.stringify(cf.worker));
    check('cloudflare: the database and its size', cf.d1?.rowsRead === 90000 && cf.d1.sizeBytes === 2_000_000);
    check('cloudflare: both R2 buckets', cf.r2?.length === 2 && cf.r2.every((b) => b.requests === 77 && b.objects === 12));
    check('cloudflare: the site per day', cf.site?.[0]?.visitors === 120 && cf.site[0].pageViews === 300);
    check('cloudflare: a dataset Cloudflare refuses is a problem, the rest stands', cf.durableObjects === null && cf.problems.length === 1 && cf.problems[0].part === 'Durable Objects' && /unknown field/.test(cf.problems[0].message), JSON.stringify(cf.problems));
    check('cloudflare: one request per dataset, with the token', asked.length === 9 && asked.every((a) => a.auth === 'Bearer tok'), String(asked.length));
    const d1Query = asked.find((a) => a.query.includes('d1AnalyticsAdaptiveGroups'));
    check('cloudflare: ids go as variables, typed as strings; days as dates', d1Query?.variables.db === 'db-id' && /\$db: string!/.test(d1Query.query) && /\$d0: Date!/.test(d1Query.query) && !d1Query.query.includes('db-id'), d1Query?.query);
    const noZone = await cloudflareStats({ ...env, ANALYTICS_ZONE_ID: undefined, ANALYTICS_D1_ID: undefined } as Env, NOON, fetcher);
    check('cloudflare: no zone or database id, those parts are null', noZone.site === null && noZone.d1 === null && noZone.worker !== null);

    // Through the API: hidden without the key or the token
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string, init: RequestInit) => fetcher(url, init)) as typeof fetch;
    try {
      const route = (e: Env, key?: string) => {
        const url = new URL('https://librecorsa.org/api/admin/cloudflare');
        return handleApi(new Request(url, { headers: key === undefined ? {} : { Authorization: `Bearer ${key}` } }), e, url);
      };
      const notFound = await (await handleApi(new Request('https://librecorsa.org/api/nothing'), env, new URL('https://librecorsa.org/api/nothing'))).text();
      for (const [what, res] of [['no key', route(env)], ['a wrong key', route(env, 'nope')], ['no token set', route({ ...env, CF_ANALYTICS_TOKEN: undefined } as Env, KEY)]] as const) {
        const r = await res;
        check(`cloudflare route: ${what}: 404 as any unknown path`, r.status === 404 && (await r.text()) === notFound);
      }
      const ok = await route(env, KEY);
      const served = (await ok.json()) as CloudflareStats;
      check('cloudflare route: the key and a token get the numbers, never cached', ok.status === 200 && served.ok && served.worker?.requests === 1200 && ok.headers.get('Cache-Control') === 'no-store');
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll usage checks passed.');
}

void main();
