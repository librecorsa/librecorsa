/**
 * Headless checks of the ACC-Like layout's readings (src/components/hud/gt-sim-data.ts, a GT3 sim's race screen): the
 * relative list windowed round the player (lapping and lapped cars, the pit lane, retirements, a short field, the
 * start line), the standings in the same rows, the gap trend and its colour, the fuel estimate, the predicted lap,
 * the race-message banner's queue and the shared notices that take over with it switched off, the tyre, brake,
 * pressure and wear colour bands, the fit to the screen, the layout's own settings and its list key.
 *
 *   npx tsx scripts/verify/verify-gt-sim-hud.ts
 */
import type { BannerItem } from '../../src/components/hud/gt-sim-data';
import type { CarTelemetry, RaceStandingEntry, RaceStatus, TrackLimitsStatus } from '../../src/types/f1';
import {
  BANNER_PRIORITY,
  BannerQueue,
  GapTrends,
  RelativeBoard,
  bannerItems,
  fillStandingsRows,
  fuelEstimate,
  gapTone,
  GT_SIM_BLOCKS,
  gtSimEdge,
  gtSimFit,
  gtSimRadarLift,
  gtSimTopClearance,
  predictedLap,
  raceLapsToGo,
} from '../../src/components/hud/gt-sim-data';
import { GT_SIM_RADAR_SCALE, GT_SIM_RADAR_SIZES } from '../../src/lib/settings/gt-sim-hud';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};
const near = (a: number | null, b: number, eps = 1e-6) => a !== null && Math.abs(a - b) <= eps;

// ---- A race on a 5 km lap, a 100 s reference lap: 50 m of road is one second

const L = 5000;
const entry = (code: string, s: number, raceDist: number, extra: Partial<RaceStandingEntry> = {}): RaceStandingEntry => ({
  driverCode: code,
  teamColorHex: '#ffffff',
  isPlayer: false,
  lap: Math.floor(raceDist / L) + 1,
  gapToLeaderS: 0,
  trackS: s,
  raceDistM: raceDist,
  ...extra,
});
// The running order: the leader laps the player, the player is 4th, a car behind on the road is a lap down
const standings: RaceStandingEntry[] = [
  // 150 m ahead on the road, a lap up: lapping the player
  entry('LDR', 4950, 4 * L + 4950, { gapToLeaderS: 0 }),
  // 400 m ahead, across the start line from the player
  entry('SEC', 200, 4 * L + 200, { gapToLeaderS: 30 }),
  // 50 m ahead, in the pit lane
  entry('PIT', 4850, 3 * L + 4850, { gapToLeaderS: 40, inPit: true }),
  entry('YOU', 4800, 3 * L + 4800, { isPlayer: true, gapToLeaderS: 42 }),
  // 100 m behind on the road
  entry('BHD', 4700, 3 * L + 4700, { gapToLeaderS: 44 }),
  // 250 m behind, a lap down
  entry('LAP', 4550, 2 * L + 4550, { gapToLeaderS: 120 }),
  // Out of the race: never listed
  entry('RET', 4780, 3 * L + 4780, { gapToLeaderS: 200, retired: true }),
  entry('FIN', 4810, 3 * L + 4810, { gapToLeaderS: 0, finished: true }),
  // 400 m behind, then 2 km behind: beyond the three kept that side
  entry('MID', 4400, 3 * L + 4400, { gapToLeaderS: 60 }),
  entry('FAR', 2800, 3 * L + 2800, { gapToLeaderS: 150 }),
];
const tel = (st: RaceStandingEntry[]): Pick<CarTelemetry, 'race' | 'bestLapTimeMs' | 'lastLapTimeMs'> => ({
  race: { standings: st } as RaceStatus,
  bestLapTimeMs: 100_000,
  lastLapTimeMs: 101_000,
});

{
  const board = new RelativeBoard(3);
  const ok = board.update(tel(standings), L);
  const rows = board.rows;
  const codes = rows.map((r) => (r.used ? r.code : '·')).join(' ');
  check('the relative list is seven rows, the player in the middle', ok && rows.length === 7 && board.playerRow === 3 && rows[3].isPlayer, codes);
  check('ahead from the furthest to the nearest, behind from the nearest', codes === 'SEC LDR PIT YOU BHD LAP MID', codes);
  check('gaps by road distance at the reference lap\'s pace', near(rows[2].gapS, 1) && near(rows[1].gapS, 3) && near(rows[4].gapS, -2) && near(rows[5].gapS, -5), rows.map((r) => r.gapS.toFixed(2)).join(' '));
  check('a car across the start line is ahead by the short way round', near(rows[0].gapS, 8), rows[0].gapS.toFixed(2));
  check('the leader lapping the player reads a lap up', rows[1].lapsAhead === 1);
  check('a car a lap down reads a lap down', rows[5].lapsAhead === -1);
  check('cars on the player\'s lap read level', rows[2].lapsAhead === 0 && rows[4].lapsAhead === 0 && rows[0].lapsAhead === 0);
  check('a car in the pit lane stays in the list, marked', rows[2].code === 'PIT' && rows[2].inPit && !rows[4].inPit);
  check('race positions come from the running order', rows[1].position === 1 && rows[3].position === 4 && rows[5].position === 6);
  check('retired and finished cars leave the list', !rows.some((r) => r.code === 'RET' || r.code === 'FIN'));
  check('only the three nearest a side are kept', !rows.some((r) => r.code === 'FAR'));
  check('the player\'s own pit lane marks their row', (board.update(tel(standings), L, true), board.rows[3].inPit));

  // Only one car ahead: the outer rows that side stay empty, the player keeps the middle row
  const short = [entry('ONE', 4900, 3 * L + 4900), entry('YOU', 4800, 3 * L + 4800, { isPlayer: true }), entry('TWO', 4700, 3 * L + 4700)];
  board.update(tel(short), L);
  check('a short field leaves the outer rows empty', !board.rows[0].used && !board.rows[1].used && board.rows[2].code === 'ONE' && board.rows[3].isPlayer && board.rows[4].code === 'TWO' && !board.rows[5].used);
  check('outside a race every row is empty', !board.update({ race: undefined, bestLapTimeMs: null, lastLapTimeMs: null }, L) && board.rows.every((r) => !r.used));

  // Without track positions: the running order's gaps
  const noRoad = standings.slice(2, 5).map((e) => ({ ...e, trackS: undefined, raceDistM: undefined }));
  board.update(tel(noRoad), L);
  check('without track positions the running order\'s gaps stand in', board.rows[2].code === 'PIT' && near(board.rows[2].gapS, 2) && near(board.rows[4].gapS, -2));

  // The same rows, every frame: no new row objects
  const before = board.rows[0];
  board.update(tel(standings), L);
  check('the rows are kept from frame to frame', board.rows[0] === before);
}

// ---- The standings in the same rows

{
  const field = Array.from({ length: 12 }, (_, i) => entry(`C${i + 1}`, 0, 0, { gapToLeaderS: i * 1.5, intervalS: i ? 1.5 : undefined, isPlayer: i === 8 }));
  const rows = new RelativeBoard(3).rows;
  fillStandingsRows(rows, { standings: field }, 'leader');
  check('standings: the leader, then a run round the player', rows.map((r) => r.code).join(' ') === 'C1 C7 C8 C9 C10 C11 C12', rows.map((r) => r.code).join(' '));
  check('standings: gaps to the leader, the player\'s row level', near(rows[1].gapS, 9) && rows[3].isPlayer && rows[3].gapS === 0);
  fillStandingsRows(rows, { standings: field }, 'interval');
  check('standings: or the interval to the car ahead', near(rows[1].gapS, 1.5) && rows[0].gapS === 0);
  fillStandingsRows(rows, { standings: field.slice(0, 4) }, 'leader');
  check('standings: a small field fits whole, the rest empty', rows.filter((r) => r.used).length === 4 && !rows[4].used);
  check('standings: the player near the end keeps the window in the field', (fillStandingsRows(rows, { standings: field.map((e, i) => ({ ...e, isPlayer: i === 11 })) }, 'leader'), rows[6].code === 'C12' && rows[0].code === 'C1'));
}

// ---- Gap trends and their colour

{
  const tr = new GapTrends(1000, 0.02);
  check('a new car starts steady', tr.update('AAA', 1.5, 0) === 'steady');
  check('inside the window the trend holds', tr.update('AAA', 1.2, 500) === 'steady');
  check('a car ahead coming back reads closing', tr.update('AAA', 1.2, 1000) === 'closing');
  check('…and is good news', gapTone(1.2, 'closing') === 'gain');
  check('a car ahead pulling away is bad news', tr.update('AAA', 1.6, 2000) === 'opening' && gapTone(1.6, 'opening') === 'loss');
  check('a steady gap reads steady (inside the dead band)', tr.update('AAA', 1.61, 3000) === 'steady' && gapTone(1.61, 'steady') === 'neutral');
  tr.update('BBB', -2.0, 0);
  check('a car behind closing in is bad news', tr.update('BBB', -1.7, 1000) === 'closing' && gapTone(-1.7, 'closing') === 'loss');
  check('a car behind dropping back is good news', tr.update('BBB', -2.2, 2000) === 'opening' && gapTone(-2.2, 'opening') === 'gain');
  check('a pass (the gap changes side) starts again from steady', tr.update('BBB', 0.3, 3000) === 'steady');
  tr.update('CCC', 3, 0, 0);
  check('a change of lap starts again from steady', tr.update('CCC', 2, 1000, 1) === 'steady');
  tr.update('DDD', 3, 0);
  check('a car unseen for a while starts again', tr.update('DDD', 1, 9000) === 'steady');
  check('the player\'s own row is never coloured', gapTone(0, 'closing') === 'neutral');
}

// ---- Fuel and laps

{
  check('laps to go from where the car is', near(raceLapsToGo({ phase: 'racing', totalLaps: 10, lap: 4 }, 0.25), 6.75));
  check('no laps to go outside a lap race', raceLapsToGo({ phase: 'racing', totalLaps: undefined, lap: 4 }, 0.5) === null && raceLapsToGo(undefined, 0) === null);
  check('no laps to go once the player has the flag', raceLapsToGo({ phase: 'finished', totalLaps: 10, lap: 10 }, 0.1) === null);
  const enough = fuelEstimate(30, 2.5, 10);
  check('fuel lasts its kilos over the use per lap', near(enough.lapsLeft, 12) && near(enough.marginLaps, 2) && !enough.short && enough.shortKg === 0);
  const shy = fuelEstimate(20, 2.5, 10);
  check('fuel short of the flag: the laps short and the kilos to add', near(shy.marginLaps, -2) && shy.short && near(shy.shortKg, 5));
  const unknown = fuelEstimate(20, null, 10);
  check('no estimate before a lap\'s use is measured', unknown.lapsLeft === null && unknown.marginLaps === null && unknown.shortKg === null && !unknown.short);
  const practice = fuelEstimate(2, 2.5, null);
  check('outside a race: short when it lasts under a lap', near(practice.lapsLeft, 0.8) && practice.short && practice.marginLaps === null);
  check('a use too small to be real is no estimate', fuelEstimate(20, 0.001, 5).lapsLeft === null);
}

// ---- The predicted lap

{
  check('predicted lap: the best plus the live delta', predictedLap({ bestLapTimeMs: 100_000, outLap: false }, -0.214) === 99_786);
  check('predicted lap: none on the out-lap', predictedLap({ bestLapTimeMs: 100_000, outLap: true }, -0.2) === null);
  check('predicted lap: none without a best lap or a delta', predictedLap({ bestLapTimeMs: null, outLap: false }, 0.3) === null && predictedLap({ bestLapTimeMs: 100_000, outLap: false }, null) === null);
}

// ---- The race-message banner

const tl = (over: Partial<TrackLimitsStatus> = {}): TrackLimitsStatus => ({
  warnings: 1,
  strikesPerPenalty: 3,
  totalStrikes: 1,
  penaltyS: 0,
  pending: null,
  message: null,
  ...over,
});
const race = (over: Partial<RaceStatus> = {}) =>
  ({ phase: 'racing', totalLaps: 10, lap: 4, raceControl: undefined, ...over }) as RaceStatus;

{
  const none = bannerItems({ trackLimits: tl(), offTrack: false, race: race(), pit: undefined });
  check('a quiet race says nothing', none.length === 0);
  const items = bannerItems({
    trackLimits: tl({ message: { kind: 'penalty', text: '+5 s', atMs: 1000 } }),
    offTrack: false,
    race: race({
      yellow: true,
      blueFlag: 'BLU',
      vsc: { phase: 'deployed', deltaS: 0.4, graceS: 0, speedKmh: 120 },
      raceControl: [{ id: 7, kind: 'investigation', text: 'Contact' }],
      lappedAhead: 'LAP',
    }),
    pit: { phase: 'approach', stopsMade: 0, stopsRequired: 1 },
  });
  const kinds = items.map((i) => i.kind).sort().join(',');
  check('every call becomes an item', kinds === 'blue,boxCall,feed,lapped,limits,vsc,yellow', kinds);
  check('a track-limits penalty is bad news, high priority', items.find((i) => i.kind === 'limits')?.priority === BANNER_PRIORITY.penalty && items.find((i) => i.kind === 'limits')?.tone === 'loss');
  check('flags and the VSC stand (sticky); messages take turns', items.filter((i) => i.sticky).map((i) => i.kind).sort().join() === 'blue,boxCall,lapped,vsc,yellow');
  check('the required stop shows only on the track, not while boxing', !items.some((i) => i.kind === 'pitWindow'));
  const stop = bannerItems({ trackLimits: undefined, offTrack: false, race: race({ lap: 9 }), pit: { phase: 'track', stopsMade: 0, stopsRequired: 1 } });
  check('a required stop late in the race is urgent', stop[0]?.kind === 'pitWindow' && stop[0].urgent === true && stop[0].tone === 'caution');
  check('a double yellow replaces the yellow', bannerItems({ trackLimits: undefined, offTrack: false, race: race({ yellow: true, doubleYellow: true }), pit: undefined }).map((i) => i.kind).join() === 'doubleYellow');
  check('a warned blue flag is bad news', bannerItems({ trackLimits: undefined, offTrack: false, race: race({ blueFlag: 'BLU', blueFlagWarn: true }), pit: undefined })[0]?.kind === 'blueWarn');
  check('off the track: under review', bannerItems({ trackLimits: tl(), offTrack: true, race: race(), pit: undefined })[0]?.kind === 'review');
  const owed = bannerItems({ trackLimits: tl({ pending: { stage: 'give_back', gainS: 0.4, progress: 0.2, remainingS: 3 } }), offTrack: false, race: race(), pit: undefined });
  check('a give-back stands until done, and is not also under review', owed.length === 1 && owed[0].kind === 'giveBack' && owed[0].sticky);
  check('after the flag the banner is quiet', bannerItems({ trackLimits: tl({ message: { kind: 'warning', text: 'w', atMs: 1 } }), offTrack: false, race: race({ phase: 'finished' }), pit: undefined }).length === 0);
}

{
  const msg = (key: string, priority: number): BannerItem => ({ key, kind: 'feed', tone: 'neutral', sticky: false, priority, text: key });
  const flag = (key: string, priority: number): BannerItem => ({ key, kind: 'yellow', tone: 'caution', sticky: true, priority });
  const q = new BannerQueue(4000, 15_000);
  let v = q.update(0, [msg('a', 60), msg('b', 60)]);
  check('queue: the first message shows, the next waits', v.current?.key === 'a' && v.waiting === 1 && v.nextChangeMs === 4000);
  v = q.update(1000, [msg('a', 60), msg('b', 60)]);
  check('queue: a message race control still lists is not queued again', v.current?.key === 'a' && v.waiting === 1);
  v = q.update(2000, [msg('b', 60), msg('c', 90)]);
  check('queue: a more important message jumps the queue, not the one on show', v.current?.key === 'a' && v.waiting === 2);
  v = q.update(4000, []);
  check('queue: after its turn, the most important waiting message shows', v.current?.key === 'c' && v.waiting === 1);
  v = q.update(8000, []);
  check('queue: then the next', v.current?.key === 'b' && v.waiting === 0);
  v = q.update(12_000, [flag('yellow', 46)]);
  check('queue: with no message, a standing flag shows', v.current?.key === 'yellow' && v.waiting === 0 && v.nextChangeMs === null);
  v = q.update(12_500, [flag('yellow', 46), msg('d', 60)]);
  check('queue: a message takes its turn over a standing flag', v.current?.key === 'd');
  v = q.update(16_500, [flag('yellow', 46)]);
  check('queue: and the flag comes back after it', v.current?.key === 'yellow');
  v = q.update(17_000, [flag('vsc', 80), msg('e', 60)]);
  check('queue: a message less important than a standing state waits', v.current?.key === 'vsc' && v.waiting === 1);
  v = q.update(32_000, [flag('vsc', 80)]);
  check('queue: a message left waiting too long is dropped as old news', v.current?.key === 'vsc' && v.waiting === 0);
  v = q.update(33_000, []);
  check('queue: nothing to say, nothing shown', v.current === null && v.waiting === 0);
  q.clear();
  check('queue: a new run forgets the messages seen', q.update(40_000, [msg('a', 60)]).current?.key === 'a');
}

// ---- Top clearance for shared notices

{
  // Where the shared notices start: right under what the layout has at the top centre, as switched. The group sits at
  // the corner inset, the notices' column 16 px down; at HUD size 1 on 16:9 screens the gap stays a few px
  const B = GT_SIM_BLOCKS;
  const gaps: string[] = [];
  for (const [session, banner] of [[true, true], [true, false], [false, true]] as const) {
    const group = (session ? B.sessionH : 0) + (session && banner ? B.topGap : 0) + (banner ? B.bannerH : 0);
    for (const W of [1280, 1366, 1600, 1920, 2560, 3840]) {
      const gap = 16 + gtSimTopClearance({ session, banner }) - (gtSimEdge(W) + group);
      if (gap < 4 || gap > 24) gaps.push(`${session ? 'bar' : ''}${banner ? '+banner' : ''} ${W}: ${gap.toFixed(1)} px`);
    }
  }
  check('notices: they start a few px under the session bar and banner, either one switched off', gaps.length === 0, gaps.join('; '));
  check('notices: with the banner off they move up by the banner and its gap', gtSimTopClearance({ session: true, banner: true }) - gtSimTopClearance({ session: true, banner: false }) === B.bannerH + B.topGap);
  check('notices: with nothing at the top centre they start at the top', gtSimTopClearance({ session: false, banner: false }) === 0);
}

// ---- Fit: the size the blocks still clear each other at

{
  check('fit: a 1080p screen draws HUD size 1.5 as asked', gtSimFit(1.5, 1920, 1080, true) === 1.5);
  check('fit: 21:9 and 16:10 draw size 1.5 as asked', gtSimFit(1.5, 2560, 1080, false) === 1.5 && gtSimFit(1.5, 1920, 1200, false) === 1.5);
  const laptop = gtSimFit(1.35, 1366, 768, false);
  check('fit: a 1366 × 768 laptop at size 1.5 (1.35 after the fit to 900 px) draws smaller', laptop < 1.3 && laptop >= 0.9, String(laptop));
  // The timing column and the bottom-right row clear each other there, side by side or one above the other
  const e = 1366 * 0.0167;
  const sideBySide = e + 340 * laptop + 12 <= 1366 - e - 708 * laptop + 0.5;
  const stacked = e + 386 * laptop + 12 <= 768 - e - 230 * laptop + 0.5;
  check('fit: …and its timing column and bottom row clear each other', sideBySide || stacked);
  check('fit: never larger than asked', gtSimFit(0.75, 3840, 2160, false) === 0.75);
  check('fit: never under the 0.9 floor for the fit\'s sake', gtSimFit(1, 800, 500, true) === 0.9);
  check('fit: a force meter in the bottom-left stack takes room', gtSimFit(1.5, 1600, 900, true) <= gtSimFit(1.5, 1600, 900, false));
  check('fit: no frame size yet draws as asked', gtSimFit(1.2, 0, 0, false) === 1.2);

  // Every radar size, on 16:9 screens and a few others, at every HUD size: the blocks laid out as the layout places
  // them (GtSimHud.tsx) clear each other wherever the fit stays over its floor
  const b = GT_SIM_BLOCKS;
  type Box = { x0: number; y0: number; x1: number; y1: number };
  const apart = (p: Box, q: Box, gap: number) => p.x1 + gap <= q.x0 + 1 || q.x1 + gap <= p.x0 + 1 || p.y1 + gap <= q.y0 + 1 || q.y1 + gap <= p.y0 + 1;
  const screens: [number, number][] = [[1280, 720], [1366, 768], [1600, 900], [1920, 1080], [2560, 1440], [3840, 2160], [1920, 1200], [2560, 1080], [1024, 768]];
  const clash: string[] = [];
  let atFloor = 0;
  for (const size of GT_SIM_RADAR_SIZES) {
    const r = GT_SIM_RADAR_SCALE[size];
    for (const [W, H] of screens) {
      for (const asked of [0.75, 1, 1.25, 1.5]) {
        const f = gtSimFit(asked, W, H, true, r);
        if (f <= 0.9 && asked > 0.9) {
          atFloor++;
          continue;
        }
        const e = gtSimEdge(W);
        const rw = b.radarW * r * f;
        const rh = b.radarH * r * f;
        const lift = gtSimRadarLift(W, f, f * r);
        const cy = lift === null ? H / 2 : Math.min(H / 2, H - e - lift);
        const radar: Box = { x0: W / 2 - rw / 2, x1: W / 2 + rw / 2, y0: cy - rh / 2, y1: cy + rh / 2 };
        const top: Box = { x0: W / 2 - (460 * f) / 2, x1: W / 2 + (460 * f) / 2, y0: e, y1: e + b.topH * f };
        const row: Box = { x0: W - e - b.rowW * f, x1: W - e, y0: H - e - b.rowH * f, y1: H - e };
        const left: Box = { x0: e, x1: e + b.leftW * f, y0: e, y1: e + b.leftH * f };
        const stack: Box = { x0: e, x1: e + b.leftW * f, y0: H - e - (b.stackH + b.ffbH) * f, y1: H - e };
        const at = `${size} ${W}×${H} @${asked}→${f.toFixed(2)}`;
        if (!apart(radar, top, b.radarGap)) clash.push(`${at}: radar/banner`);
        if (!apart(radar, row, b.radarGap)) clash.push(`${at}: radar/bottom row`);
        if (!apart(radar, left, b.gap)) clash.push(`${at}: radar/timing column`);
        if (!apart(radar, stack, b.gap)) clash.push(`${at}: radar/bottom-left stack`);
        if (!apart(left, row, b.gap)) clash.push(`${at}: timing column/bottom row`);
      }
    }
  }
  check('fit: at every radar size the radar clears the banner, the bottom row and the left column', clash.length === 0, clash.slice(0, 4).join('; '));
  check('fit: …and none of these screens needs the 0.9 floor to get there', atFloor === 0, String(atFloor));
  check('fit: a larger radar never draws the HUD larger', [[1366, 768], [1280, 720], [1920, 1080]].every(([W, H]) => gtSimFit(1.5, W, H, false, 1.25) <= gtSimFit(1.5, W, H, false, 1) && gtSimFit(1.5, W, H, false, 1) <= gtSimFit(1.5, W, H, false, 0.8)));
  check('fit: 1080p draws HUD size 1.5 with the large radar as asked', gtSimFit(1.5, 1920, 1080, true, 1.25) === 1.5);
  check('fit: the radar switched off takes no room', gtSimFit(1.5, 1280, 720, false, 0) >= gtSimFit(1.5, 1280, 720, false, 1.25));
  check('fit: the radar stays mid-screen where the bottom row does not reach under it', gtSimRadarLift(2560, 1, 1) === null && gtSimRadarLift(1366, 1.2, 1.5) !== null);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll ACC-Like layout checks passed');
