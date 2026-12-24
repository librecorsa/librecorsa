/**
 * Headless checks of the performance overlay (src/lib/perf-overlay, Settings > Display > Graphics): its four levels,
 * the carry from the old "Show frame rate" switch, the numbers from a recording of frames, which rows each level
 * writes (none the browser can't fill), that Off makes no probe and mounts nothing, and that only Advanced wraps the
 * renderer, and puts it back.
 *
 *   npx tsx scripts/verify/verify-perf-overlay.ts
 */
import { readFileSync } from 'node:fs';
import { hudClock } from '../../src/lib/perf-overlay/hud-clock';
import { placeInColumn } from '../../src/lib/perf-overlay/place';
import { PERF_OVERLAY_LEVELS } from '../../src/lib/perf-overlay/levels';
import { unionMs } from '../../src/lib/perf-overlay/stamps';
import { PerfProbe, judgeGpuTime, type GpuVerdict, type PerfProbeDeps, type PerfSnapshot } from '../../src/lib/perf-overlay/probe';
import { FrameRing, PERF_WINDOW_MS, ScreenRate, type FrameStats } from '../../src/lib/perf-overlay/stats';
import { PERF_ROW_IDS, compactCount, perfRows, type PerfText } from '../../src/lib/perf-overlay/view';
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from '../../src/lib/settings/player-settings';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

const source = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

// ---- Levels and old saves

const level = (hud: object) => parsePlayerSettings({ hud }).hud.perfOverlay;
check('the four levels', PERF_OVERLAY_LEVELS.join() === 'off,basic,medium,advanced', PERF_OVERLAY_LEVELS.join());
check('off unless the player turns it on', DEFAULT_PLAYER_SETTINGS.hud.perfOverlay === 'off' && level({}) === 'off');
for (const id of PERF_OVERLAY_LEVELS) check(`a saved "${id}" is kept`, level({ perfOverlay: id }) === id);
check('"Show frame rate" on becomes Basic', level({ showFps: true }) === 'basic');
check('"Show frame rate" off stays Off', level({ showFps: false }) === 'off');
check('a saved level wins over the old switch', level({ perfOverlay: 'off', showFps: true }) === 'off' && level({ perfOverlay: 'medium', showFps: false }) === 'medium');
check('an unknown level is Off', level({ perfOverlay: 'huge' }) === 'off');
check('the old switch is not kept', !('showFps' in parsePlayerSettings({ hud: { showFps: true } }).hud));

// ---- The numbers, against the same frames summed here

/** 12 s at 120 Hz with a slow frame every 37th and two long ones */
const recording: number[] = Array.from({ length: 1440 }, (_, i) => (i === 1300 ? 90 : i === 1400 ? 55 : i % 37 === 0 ? 16.67 : 8.33));
const ring = new FrameRing();
const times: number[] = [];
let now = 0;
for (const ms of recording) {
  now += ms;
  times.push(now);
  ring.add(now, ms);
}
const stats: FrameStats = { fps: 0, frameMs: 0, avgFps: 0, lowFps: 0, worstMs: 0, hitchMs: 0 };
check('a summary once there are frames', ring.summary(now, stats) && !new FrameRing().summary(now, stats));
ring.summary(now, stats);
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const inLast = (windowMs: number) => recording.filter((_, i) => now - times[i] <= windowMs);
const window10 = inLast(PERF_WINDOW_MS);
const second = inLast(1000);
const slowest = [...window10].sort((a, b) => b - a).slice(0, Math.round(window10.length / 100));
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
check('frames a second over the last second', near(stats.fps, (second.length * 1000) / sum(second)), stats.fps.toFixed(2));
check('frame time of those frames', near(stats.frameMs, sum(second) / second.length), stats.frameMs.toFixed(3));
check('average over the last 10 s', near(stats.avgFps, (window10.length * 1000) / sum(window10)), stats.avgFps.toFixed(2));
check('1 % low: the slowest hundredth of the frames', near(stats.lowFps, (slowest.length * 1000) / sum(slowest)), `${stats.lowFps.toFixed(2)} over ${slowest.length}`);
check('the slowest frame', near(stats.worstMs, 90), stats.worstMs.toFixed(1));
check('a hitch is 2.4 times the typical frame and over 30 ms', near(stats.hitchMs, 30), stats.hitchMs.toFixed(1));
const columns = new Float32Array(200);
ring.columns(now, columns);
check('the graph: the slowest frame stays visible, the newest at the right', Math.max(...columns) === 90 && columns[199] > 0);
ring.add(now + 5000, 5000);
ring.summary(now + 5000, stats);
check('a hidden tab\'s gap is not a frame', stats.worstMs < 2000);

// ---- The screen's rate

const rateOf = (intervals: number[]) => {
  const rate = new ScreenRate();
  for (const ms of intervals) rate.add(ms);
  return rate.hz;
};
const wobbly = Array.from({ length: 600 }, (_, i) => (i % 20 === 0 ? 6.7 : i % 20 === 1 ? 9.96 : 8.33));
check('a 120 Hz screen whose frame times wobble reads 120', rateOf(wobbly) === 120, String(rateOf(wobbly)));
check('a reading a little off a usual rate is that rate', rateOf(Array(120).fill(8.13)) === 120 && rateOf(Array(120).fill(6.94)) === 144);
check('an unusual rate is kept as read', Math.round(rateOf(Array(120).fill(1000 / 85)) ?? 0) === 85);
const dropping = Array.from({ length: 600 }, (_, i) => (i % 3 === 0 ? 16.67 : 8.33));
check('stretches with dropped frames are not read', rateOf(dropping) === null);
check('the fastest steady stretch wins', rateOf([...Array(120).fill(16.67), ...wobbly, ...Array(240).fill(33.33)]) === 120);

// ---- The rows

const echo: PerfText = (key, values) => `${key}:${Object.values(values ?? {}).join(',')}`;
const gauges: PerfSnapshot['gauges'] = {
  quality: 'high', width: 1920, height: 1080, renderer: 'WebGL', screenHz: null, fpsCap: 0, auto: null, pingMs: null, lossPct: null,
};
const bare: PerfSnapshot = {
  frames: stats,
  gauges,
  advanced: {
    scriptMs: 3, sceneMs: 2, hudMs: 0.4, otherMs: 0.6, drawCalls: 0, triangles: 0, textures: 0, geometries: 0,
    gpuMs: null, physics: null, heapMb: null,
  },
};
const written = (id: 'basic' | 'medium' | 'advanced', s = bare) =>
  Object.entries(perfRows(id, s, echo, (q) => q)).filter(([, text]) => text).map(([row]) => row).join();
const medium = 'fps,frameMs,avg,low,worst,quality,picture,renderer';
check('Basic writes the rate and the frame time', written('basic') === 'fps,frameMs', written('basic'));
check('Medium adds the averages and the picture', written('medium') === medium, written('medium'));
check('what the browser can\'t fill is left out', written('advanced') === `${medium},script,scene,hud,other,limit,auto`, written('advanced'));
const full: PerfSnapshot = {
  frames: stats,
  gauges: { ...gauges, screenHz: 120, fpsCap: 60, auto: { level: 2, floor: 5 }, pingMs: 42, lossPct: 0 },
  advanced: { ...bare.advanced!, drawCalls: 412, triangles: 1_234_000, textures: 85, geometries: 230, gpuMs: 5.2, physics: { stepMs: 0.05, busyPct: 12, behindMs: 4 }, heapMb: 412 },
};
const everyRow = Object.entries(perfRows('advanced', full, echo, (q) => q)).filter(([, text]) => text).map(([row]) => row);
check('with everything there, every row', everyRow.join() === PERF_ROW_IDS.join(), everyRow.join());
check('a measured 0 % loss is written', perfRows('advanced', full, echo, (q) => q).loss === 'percent:0.0');
check('large counts are short', compactCount(950) === '950' && compactCount(12_300) === '12 k' && compactCount(1_234_000) === '1.2 M');
const component = source('src/components/hud/PerfOverlay.tsx');
check('the panel has a row for every value', PERF_ROW_IDS.every((id) => id === 'fps' || id === 'frameMs' ? component.includes(`data-perf="${id}"`) : component.includes(`row("${id}"`)));

// ---- Whether the graphics timer can be used, judged per session

const verdict = (): GpuVerdict => ({ seen: false, under: 0, over: 0, unusable: false });
const judged = (stretches: [number, number][]) => {
  const v = verdict();
  for (const [gpu, frame] of stretches) judgeGpuTime(v, gpu, frame);
  return v;
};
const under: [number, number] = [5, 8.3];
const over: [number, number] = [20, 8.3];
check('the row waits for three stretches under their frames', !judged([under, under]).seen && judged([under, under, under]).seen);
const usable = judged([under, under, under, over, under]);
check('one stretch over its frames does not drop the timer', usable.seen && !usable.unusable);
check('two running over drop it for the session', judged([under, under, under, over, over, under]).unusable);
// (High on an Apple laptop: under its frames at first, then over them)
const lateBad = judged([[5.9, 12.2], [7, 9.9], [18.7, 10.6], [15.9, 9.2]]);
check('a timer that goes over early is never shown', lateBad.unusable && !lateBad.seen);

const loaded = verdict();
for (let i = 0; i < 4; i++) judgeGpuTime(loaded, 9, 8.3, 1.25);
check('a full WebGPU card a little past its frames is kept', loaded.seen && !loaded.unusable);

// ---- WebGPU's passes overlap: the time they cover, not their sum

/** Passes as the read-back holds them: nanosecond stamps in two 32-bit halves each, far past 2^32 */
const stamps = (passes: [number, number][]) =>
  new Uint32Array(new BigUint64Array(passes.flatMap((p) => p.map((ms) => (ms < 0 ? 0n : 9_000_000_000_000n + BigInt(Math.round(ms * 1e6)))))).buffer);
const covered = (passes: [number, number][]) => unionMs(stamps(passes), new Float64Array(16), new Float64Array(16));
check('passes over each other count once', near(covered([[0, 6], [2, 5], [4, 9]])!, 9), String(covered([[0, 6], [2, 5], [4, 9]])));
check('the gaps between passes do not count', near(covered([[0, 2], [5, 6], [1, 3]])!, 4));
check('a later pass may have started first', near(covered([[4, 6], [0, 5]])!, 6));
check('a stamp never written is left out', near(covered([[0, 2], [-1, -1], [3, 4]])!, 3) && covered([[-1, -1]]) === null);

// ---- Its place among the HUD's boxes (measured at 1280x720: the column's boxes, Advanced 380 high, its own place 172)
const box = (top: number, bottom: number) => ({ top, bottom });
const place = (...taken: { top: number; bottom: number }[]) => placeInColumn(taken, 172, 380, 720, 6);
const clear = (slot: { top: number; bottom: number }, taken: { top: number; bottom: number }[]) =>
  taken.every((b) => slot.bottom <= b.top || slot.top >= b.bottom);
const folded = [box(21, 164), box(580, 699), box(571, 602)];
const unfolded = [box(21, 164), box(580, 699), box(267, 602)];
check('its own place where all of it fits there', place(...folded).top === 172);
check('over an open MFD: only what fits above it', clear(place(...unfolded), unfolded) && place(...unfolded).bottom === 261);
const lower = [box(17, 220), box(416, 703)];
check('under a taller timing box, down to the cluster', clear(place(...lower), lower) && place(...lower).top === 226);
const high = [box(21, 59), box(507, 699)];
check('up where its own place is too short', place(...high).top === 65 && clear(place(...high), high));
check('a full column still gives a place inside the screen', place(box(0, 720)).top === 172);
check('Basic stays at the top over a box that starts 17 down', placeInColumn([box(17, 220)], 0, 19, 720, -2).top === 0);

// ---- What it costs while not asked for

check('Off mounts nothing', source('src/components/F1TelemetryHud.tsx').includes('hud && hud.perfOverlay !== "off" ? ('));
check('Off makes no probe', /level === "off"\s*\?\s*null\s*:\s*new PerfProbe\(/.test(source('src/lib/drive-session.ts')));
check('the frame loop goes straight through without one', source('src/lib/drive-session.ts').includes('else drawLoop(nowMs);'));

const render = () => {};
const info = { autoReset: true, render: { calls: 0, triangles: 0 }, memory: {} };
const renderer = { render, info, getContext: () => ({}) };
const deps = {
  renderer, gpuLayer: { timer: null }, webgpuSampler: null, webgpuBusy: null, worker: null, workerKeepsPerf: false,
  drawnAtMs: () => -1, stateAgeMs: () => null, gauges: () => gauges,
} as unknown as PerfProbeDeps;
for (const id of ['basic', 'medium'] as const) {
  const probe = new PerfProbe(id, deps);
  check(`${id} wraps nothing and times no HUD`, renderer.render === render && info.autoReset && !hudClock.on);
  probe.dispose();
}
const advanced = new PerfProbe('advanced', deps);
check('Advanced wraps the renders and times the HUD', renderer.render !== render && !info.autoReset && hudClock.on);
advanced.dispose();
check('and puts them back', renderer.render === render && info.autoReset && !hudClock.on);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll performance overlay checks passed');
