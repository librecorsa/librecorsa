/**
 * The 30 fps cap's pacing (src/lib/render/frame-pacer.ts): which animation frames draw on 60, 90, 120, 144, 165 and
 * 240 Hz screens with the browser's timestamp jitter, so every one averages 30 fps (a 120 Hz screen too, not 60) with
 * even intervals where the screen's rate allows; no frames drawn back to back after a missed vsync or a stall; and
 * the cap off drawing every frame.
 *
 *   npx tsx scripts/verify/verify-frame-pacer.ts
 */
import "../lib/needs-rise";
import { vehicleModelSpec } from "../../src/lib/cars/vehicle-models";
import { pacedBudgetMs, percentile, STEP_DOWN } from "../../src/lib/render/adaptive-quality";
import { FramePacer, TOLERANCE_MS } from "../../src/lib/render/frame-pacer";
import { FPS_CAP_MAX, FPS_CAP_MIN } from "../../src/lib/settings/player-settings";
import { createSimHost, loopbackTransport } from "../../src/lib/sim/runtime/sim-host";
import { getActiveTrackData } from "../../src/lib/track-data";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

/** A deterministic jitter in [-amp, amp] (ms) */
function jitter(i: number, amp: number): number {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return (x - Math.floor(x) - 0.5) * 2 * amp;
}

/** Runs a pacer over `seconds` of a `hz` screen; returns the drawn frames' timestamps */
function run(pacer: FramePacer, hz: number, seconds: number, jitterMs = 0, start = 1000): number[] {
  const drawn: number[] = [];
  const period = 1000 / hz;
  const frames = Math.round(seconds * hz);
  for (let i = 0; i < frames; i++) {
    const t = start + i * period + jitter(i, jitterMs);
    if (pacer.shouldDraw(t)) drawn.push(t);
  }
  return drawn;
}

const intervals = (ts: number[]) => ts.slice(1).map((t, i) => t - ts[i]);
const fpsOf = (ts: number[]) => (ts.length - 1) / ((ts[ts.length - 1] - ts[0]) / 1000);
const range = (xs: number[]) => `${Math.min(...xs).toFixed(1)}-${Math.max(...xs).toFixed(1)} ms`;

check("The tolerance is under half a frame of a 144 Hz screen (else it would draw at 36 fps there)", TOLERANCE_MS < (1000 / 144) * 0.6);

// --- Cap off ---
{
  const p = new FramePacer(0);
  const drawn = run(p, 120, 5);
  check("Cap off: every frame of a 120 Hz screen draws", drawn.length === 600);
}

// --- Screens that are a multiple of 30 Hz: even pacing ---
for (const [hz, every] of [
  [60, 2],
  [90, 3],
  [120, 4],
] as const) {
  const p = new FramePacer(30);
  const drawn = run(p, hz, 20, 1.5);
  const iv = intervals(drawn);
  const fps = fpsOf(drawn);
  const period = 1000 / hz;
  check(`${hz} Hz with ±1.5 ms jitter: 30 fps`, Math.abs(fps - 30) < 0.2, fps.toFixed(2));
  check(
    `${hz} Hz: every ${every}th frame draws, all intervals within the jitter of 33.3 ms`,
    iv.every((v) => Math.abs(v - every * period) < 3.1),
    range(iv)
  );
}

// --- Without jitter, exactly even ---
{
  const p = new FramePacer(30);
  const iv = intervals(run(p, 60, 10));
  check("60 Hz without jitter: every interval 33.33 ms", iv.every((v) => Math.abs(v - 1000 / 30) < 1e-6));
}

// --- Screens that aren't a multiple, or so fast the jitter is most of a frame: the average holds, no short frames ---
for (const hz of [144, 165, 240]) {
  const p = new FramePacer(30);
  const drawn = run(p, hz, 20, 1);
  const iv = intervals(drawn);
  const fps = fpsOf(drawn);
  check(`${hz} Hz with ±1 ms jitter: averages 30 fps`, Math.abs(fps - 30) < 0.5, fps.toFixed(2));
  check(`${hz} Hz: no interval under 25 ms (nothing near 40 fps)`, iv.every((v) => v > 25), range(iv));
}

// --- What the tolerance is for ---
{
  // 60 Hz timestamps that come a hair early: a strict `>= 33.33` would skip them and draw every third (20 fps)
  const p = new FramePacer(30);
  const drawn: number[] = [];
  for (let i = 0; i < 600; i++) {
    const t = 1000 + i * (1000 / 60) - (i % 2 ? 0.02 : 0);
    if (p.shouldDraw(t)) drawn.push(t);
  }
  check("60 Hz frames stamped a hair early still draw: 30 fps, not 20", Math.abs(fpsOf(drawn) - 30) < 0.2, fpsOf(drawn).toFixed(2));
}

// --- No catching up ---
{
  // A missed vsync at 60 Hz: the late frame draws, the next one a whole interval later (not the next vsync)
  const p = new FramePacer(30);
  const times: number[] = [];
  for (let i = 0; i < 120; i++) if (i !== 30) times.push(1000 + i * (1000 / 60));
  const drawn = times.filter((t) => p.shouldDraw(t));
  const iv = intervals(drawn);
  check("A missed vsync: no two frames drawn a vsync apart afterwards", iv.every((v) => v > 30), range(iv));
}
{
  // A 2 s stall (a hidden tab): the first frame back draws, then 30 fps again, no burst
  const p = new FramePacer(30);
  const before = run(p, 60, 2, 0, 1000);
  const after = run(p, 60, 2, 0, 5000);
  const iv = intervals(after);
  check("After a 2 s stall: the first frame back draws", after[0] === 5000 && before.length > 0);
  check("...and the rest 33.3 ms apart, no burst to catch up", iv.every((v) => Math.abs(v - 1000 / 30) < 1e-6), range(iv));
}

// --- Switching ---
{
  const p = new FramePacer(30);
  run(p, 60, 1);
  p.setCap(0);
  const free = run(p, 60, 1, 0, 3000);
  p.setCap(30);
  const capped = run(p, 60, 1, 0, 5000);
  check("Cap off mid-session: every frame draws from the next", free.length === 60);
  check("Cap on again: the first frame draws, then every other", capped[0] === 5000 && capped.length === 30, String(capped.length));
}
{
  // The system's own 30 Hz (iOS Low Power Mode) under the cap: every frame draws, none is skipped down to 15
  const p = new FramePacer(30);
  const drawn = run(p, 30, 10, 1.5);
  check("A 30 Hz system cap under the 30 fps cap: every frame draws (not 15 fps)", drawn.length === 300, String(drawn.length));
}

// --- Higher caps (60, 90, 120 fps): exact divisors, non-multiples, and screens at or below the cap ---
for (const [cap, hz, every, amp] of [
  [60, 60, 1, 1.5],
  [60, 120, 2, 1],
  [60, 240, 4, 0.5],
  [90, 90, 1, 1.5],
  [120, 120, 1, 1],
  [120, 240, 2, 1],
] as const) {
  const p = new FramePacer(cap);
  const drawn = run(p, hz, 10, amp);
  const iv = intervals(drawn);
  const fps = fpsOf(drawn);
  const period = 1000 / hz;
  check(`${cap} fps cap on ${hz} Hz with ±${amp} ms jitter: ${cap} fps`, Math.abs(fps - cap) < 0.4, fps.toFixed(2));
  check(
    `${cap} fps cap on ${hz} Hz: every ${every === 1 ? "" : `${every}th `}frame draws`,
    iv.every((v) => Math.abs(v - every * period) < amp * 2 + 0.2),
    range(iv)
  );
}
for (const [cap, hz] of [
  [60, 144],
  [60, 165],
  [60, 240],
  [90, 120],
  [90, 144],
  [90, 165],
  [90, 240],
  [120, 144],
  [120, 165],
] as const) {
  const p = new FramePacer(cap);
  const drawn = run(p, hz, 20, 1);
  const fps = fpsOf(drawn);
  check(`${cap} fps cap on ${hz} Hz with ±1 ms jitter: averages ${cap} fps`, Math.abs(fps - cap) < 1.2, fps.toFixed(2));
}
for (const [cap, hz] of [
  [60, 30],
  [90, 60],
  [120, 60],
  [120, 90],
] as const) {
  const p = new FramePacer(cap);
  const drawn = run(p, hz, 5, 1.5);
  check(`${cap} fps cap on slower ${hz} Hz screen: every frame draws`, drawn.length === hz * 5, `${drawn.length}/${hz * 5}`);
}
{
  // A missed vsync at 120 Hz under the 60 fps cap: no back-to-back catch-up frame
  const p = new FramePacer(60);
  const times: number[] = [];
  for (let i = 0; i < 240; i++) if (i !== 60) times.push(1000 + i * (1000 / 120));
  const drawn = times.filter((t) => p.shouldDraw(t));
  const iv = intervals(drawn);
  check("60 fps cap missed vsync at 120 Hz: no two frames drawn a vsync apart", iv.every((v) => v > 15), range(iv));
}

// --- A named limit on a screen its fixed tolerances don't fit (60 on 75 Hz drew 37.5), and every other pair unchanged ---
{
  /** The named limits' rule as it was before: the fixed tolerances alone */
  const before = (cap: number) => {
    const interval = 1000 / cap;
    const early = Math.min(TOLERANCE_MS, interval * 0.18);
    const late = Math.min(7.5, interval * 0.82);
    let due = -Infinity;
    return (t: number) => {
      if (t - due < interval - early) return false;
      const d = t - due - interval;
      due = d >= -early && d <= late ? due + interval : t;
      return true;
    };
  };
  // The rates screens come in, and the same less a thousandth (NTSC) or as browsers measure them
  const rates = [30, 48, 50, 60, 72, 75, 85, 90, 100, 110, 120, 144, 155, 165, 170, 175, 180, 200, 240, 280, 300, 360, 480, 540];
  const odd = [47.95, 49.95, 59.94, 71.93, 74.97, 75.03, 84.99, 99.93, 119.88, 143.86, 143.98, 164.83, 179.82, 239.76];
  for (const cap of [30, 60, 90, 120]) {
    const changed: string[] = [];
    const missed: string[] = [];
    const backToBack: string[] = [];
    const fixed: string[] = [];
    let right = 0;
    for (const hz of [...rates, ...odd]) {
      for (const amp of [0, 0.1, 0.3, 0.5, 1]) {
        for (const drops of [false, true]) {
          const period = 1000 / hz;
          const frames: number[] = [];
          for (let i = 0; i < 20 * hz; i++) if (!drops || i % 37 !== 36) frames.push(1000 + i * period + jitter(i, amp));
          const old = frames.filter(before(cap));
          const p = new FramePacer(cap);
          const now = frames.filter((t) => p.shouldDraw(t));
          // (a refresh missed every so often costs any limit its share of frames: judged on the screen without them)
          const want = Math.min(cap, hz);
          const wasRight = drops ? Math.abs(fpsOf(old) - want) <= want * 0.05 : Math.abs(fpsOf(old) - want) <= want * 0.02;
          if (wasRight) {
            right++;
            if (old.length !== now.length || old.some((t, i) => t !== now[i])) changed.push(`${hz}@${amp}${drops ? " drops" : ""}`);
          } else if (!drops) {
            if (Math.abs(fpsOf(now) - want) > want * 0.02) missed.push(`${hz}@${amp}: ${fpsOf(now).toFixed(1)}`);
            const least = Math.min(Math.max(1, Math.floor(hz / want + 0.01)) * period, 750 / want) - 2 * amp - 0.01;
            if (Math.min(...intervals(now)) < least) backToBack.push(`${hz}@${amp}`);
            if (amp === 0.3) fixed.push(`${hz}`);
          }
        }
      }
    }
    check(`${cap} fps: every screen it already averaged right on draws the very same frames`, changed.length === 0 && right > 100, `${right} runs, ${changed.length} changed ${changed.slice(0, 4).join(" ")}`);
    check(`${cap} fps: every screen it missed now averages it within 2 %`, missed.length === 0, missed.slice(0, 4).join("; ") || `screens ${[...new Set(fixed)].join(" ")}`);
    check(`${cap} fps on those screens: no frame drawn to catch up`, backToBack.length === 0, backToBack.slice(0, 4).join(" "));
  }
  for (const [cap, hz] of [
    [60, 75],
    [90, 100],
    [30, 50],
    [30, 48],
  ] as const) {
    const drawn = run(new FramePacer(cap), hz, 20, 0.3);
    check(`${cap} fps limit on ${hz} Hz: ${cap} fps`, Math.abs(fpsOf(drawn) - cap) <= cap * 0.02, fpsOf(drawn).toFixed(2));
  }
}

// --- A limit of the player's own: any whole number on any screen ---
const SCREENS = [60, 75, 90, 120, 144, 165, 240, 360];
for (const cap of [24, 45, 50, 75, 100, 110, 141, 144, 200, 240]) {
  for (const hz of SCREENS) {
    const want = Math.min(cap, hz);
    const period = 1000 / hz;
    // Catching up is a frame drawn too soon after one: under three quarters of the limit's interval, or under the
    // limit's own pattern where the screen's steps are coarser than that (less the jitter at both ends)
    const least = Math.min(Math.max(1, Math.floor(hz / want + 0.01)) * period, 750 / want) - 2.01;
    const drawn = run(new FramePacer(cap), hz, 20, 1);
    const fps = fpsOf(drawn);
    check(`${cap} fps limit on ${hz} Hz with ±1 ms jitter: averages ${want} within 2 %`, Math.abs(fps - want) <= want * 0.02, fps.toFixed(2));
    // The same with a refresh missed every so often
    const p = new FramePacer(cap);
    const missed: number[] = [];
    for (let i = 0; i < 20 * hz; i++) if (i % 37 !== 36) missed.push(1000 + i * period + jitter(i, 1));
    const after = intervals(missed.filter((t) => p.shouldDraw(t)));
    check(`${cap} fps limit on ${hz} Hz: no frame drawn to catch up`, Math.min(...intervals(drawn), ...after) >= least, range([...intervals(drawn), ...after]));
  }
}

// --- Automatic quality never takes a limit for a slow computer: every limit on every screen, judged second by second ---
{
  const slow: string[] = [];
  for (const hz of [...SCREENS, 48, 50, 100]) {
    for (let cap = FPS_CAP_MIN; cap <= FPS_CAP_MAX; cap++) {
      const drawn = run(new FramePacer(cap), hz, 6, 0.3);
      const budget = pacedBudgetMs(cap, 1000 / hz);
      for (let from = drawn[0]; from + STEP_DOWN.windowMs <= drawn[drawn.length - 1]; from += STEP_DOWN.windowMs) {
        const second = intervals(drawn.filter((t) => t >= from && t < from + STEP_DOWN.windowMs)).sort((a, b) => a - b);
        const p90 = percentile(second, STEP_DOWN.percentile);
        if (p90 > budget * STEP_DOWN.overBudget) {
          slow.push(`${cap} on ${hz}: ${p90.toFixed(1)} > ${budget.toFixed(1)}`);
          break;
        }
      }
    }
  }
  check(`Limits ${FPS_CAP_MIN} to ${FPS_CAP_MAX}: no second of a computer that keeps up reads as slow`, slow.length === 0, `${slow.length} ${slow.slice(0, 4).join("; ")}`);
}
{
  // Frames that take 55 ms (18 fps) still read as slow under every limit from 30 up
  const blind: string[] = [];
  for (const hz of SCREENS) {
    for (let cap = 30; cap <= FPS_CAP_MAX; cap++) {
      const frame = Math.ceil(55 / (1000 / hz)) * (1000 / hz);
      if (frame <= pacedBudgetMs(cap, 1000 / hz) * STEP_DOWN.overBudget) blind.push(`${cap} on ${hz}`);
    }
  }
  check("...and one whose frames take 55 ms still does (limits from 30 up)", blind.length === 0, blind.slice(0, 4).join("; "));
}

// --- The car as drawn under the cap: the worker's 250 Hz states carried forward to each drawn frame ---
{
  // A 120 Hz page sending controls every frame and drawing every fourth; the worker on its own clock, waking every
  // 4 ms or so (setTimeout jitter). Each drawn frame should show the car where it is at that moment: its step from the
  // last drawn frame matching its speed over the interval. The worker's latest state as it is (no carrying forward)
  // is up to a tick old, a sawtooth of up to 4 ms of travel per drawn frame.
  const loop = loopbackTransport();
  // The page's clock is the frame's time; the loopback stamps each state with its wake's (both from 0)
  let pageNowMs = 0;
  const host = createSimHost(loop.transport, () => pageNowMs);
  const track = getActiveTrackData(1200);
  const twin = vehicleModelSpec("lc26").createSim(track, null);
  const car = host.adopt(twin, "lc26");
  // As the game sets a new car up (verify-sim-runtime's setUp)
  car.aiAutopilot = false;
  car.assistPreset = "semi_pro";
  car.autoGearbox = true;
  car.tireCompound = "medium";
  car.resetToStartGrid(false);
  host.endFrame(true);
  const pacer = new FramePacer(30);
  const STEP_MS = 0.25;
  let nextWake = 0;
  let lastWake = 0;
  let nextFrame = 0;
  let frameNo = 0;
  const drawn: { t: number; x: number; z: number; raw: { x: number; z: number }; v: number }[] = [];
  const sim = () => loop.runtime.simulatedCar!;
  // Eight seconds flat out down the straight (from the grid: 0 to about 250 km/h), drawn from 1.5 s on
  for (let t = 0; t <= 8000; t += STEP_MS) {
    // The worker's wake: whole ticks of the time since the last
    if (t >= nextWake) {
      loop.advance((t - lastWake) / 1000);
      lastWake = t;
      nextWake = t + 4 + Math.abs(jitter(Math.round(t * 4), 1.2));
    }
    // A page frame: controls out, the stand-in read (carried forward to now), the frame ended
    if (t >= nextFrame) {
      pageNowMs = t;
      car.step(1 / 120, { throttle: 1, brake: 0, analogSteer: 0 });
      host.endFrame(true);
      if (pacer.shouldDraw(t) && t > 1500) {
        const s = sim();
        drawn.push({ t, x: car.worldPosition.x, z: car.worldPosition.z, raw: { x: s.worldPosition.x, z: s.worldPosition.z }, v: Math.hypot(car.worldVelocity?.x ?? 0, car.worldVelocity?.z ?? 0) });
      }
      frameNo++;
      nextFrame = frameNo * (1000 / 120) + jitter(frameNo, 0.6);
    }
  }
  const errs: number[] = [];
  const rawErrs: number[] = [];
  for (let i = 1; i < drawn.length; i++) {
    const a = drawn[i - 1];
    const b = drawn[i];
    const expected = ((a.v + b.v) / 2) * ((b.t - a.t) / 1000);
    errs.push(Math.abs(Math.hypot(b.x - a.x, b.z - a.z) - expected) / expected);
    rawErrs.push(Math.abs(Math.hypot(b.raw.x - a.raw.x, b.raw.z - a.raw.z) - expected) / expected);
  }
  const worst = (xs: number[]) => Math.max(...xs);
  const speedKmh = drawn[drawn.length - 1].v * 3.6;
  check("The worker drove the car under the cap", host.remote && drawn.length > 180 && speedKmh > 200, `${drawn.length} drawn frames, ${speedKmh.toFixed(0)} km/h`);
  check(
    "Each drawn frame's step matches the car's speed over the interval within 2% (carried forward to the frame)",
    worst(errs) < 0.02,
    `worst ${(worst(errs) * 100).toFixed(2)}%`
  );
  check(
    "...where the worker's latest state as it is would be off by several % (a tick's sawtooth)",
    worst(rawErrs) > 4 * worst(errs),
    `worst ${(worst(rawErrs) * 100).toFixed(1)}%`
  );
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll frame pacing checks passed.");
