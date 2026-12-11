/**
 * Automatic quality (src/lib/render/adaptive-quality.ts): the ladder each preset steps down (and its floor, the
 * player's Lowest resolution: respected, 100% never lowering the resolution, the default as before), when a
 * second counts as slow (the 90th percentile over 1.3 x the budget, i.e. more than one frame in ten missing a 60 Hz
 * vsync), three slow seconds per step, the grace periods, the frame budget under the 30 fps cap and iOS Low Power Mode,
 * and the hysteresis: on touch never back up within a session; on desktop (recover) back up one rung after a long
 * fine run with headroom, the wait doubling after each flip back down, giving up after a few; one rung better at the
 * next session. The page's own work per frame as the CPU reading where no GPU timer runs. And the GPU timer's part: a
 * GPU-bound or CPU-bound reading moves the next rung to one that helps that side, keeping the rungs taken, the ladder's
 * length and (with no reading, or on touch) today's order. The CPU's rungs (slower mirrors, simpler distant cars, a
 * shorter draw distance): on every preset's ladder, Low's included, each turning down its own field only, first on a
 * CPU-bound reading, the only steps a CPU-bound Low has, the mirrors' off the ladder when no live mirror can draw, and
 * none of them in a weak GPU's start.
 *
 *   npx tsx scripts/verify/verify-adaptive-quality.ts
 */
import type { CpuPressureState } from "../../src/lib/render/cpu-pressure";
import { cpuPressure, hotPressure, msSinceHotPressure, notePressure, resetPressure } from "../../src/lib/render/cpu-pressure";
import {
  carriedLevel,
  carriedOrder,
  carriedWithoutResolution,
  isResolutionRung,
  resolutionStepRefused,
  CPU_BOUND_SHARE,
  DisplayRate,
  frameBound,
  frameBudgetMs,
  GPU_BOUND_SHARE,
  GPU_TIME_TRUSTED_RATIO,
  ladderFor,
  loweredSummary,
  orderForBound,
  resolutionLast,
  pixelRatioCap,
  planAt,
  presetPlan,
  QualityGovernor,
  rememberLevel,
  RENDER_SCALE_FLOOR,
  STEP_DOWN,
  STEP_UP,
  slowWindowsFor,
  hasHeadroom,
  workBound,
  stepBound,
  FrameWorkWindow,
  type GovernorEvent,
  type GraphicsQuality,
  type PlanOptions,
  type RungId,
  ULTRA_EXTRAS,
  UPSCALE_RUNGS,
  WEBGPU_UNBUILT_RUNGS,
  CPU_RUNGS,
  weakGpuStartLevel,
} from "../../src/lib/render/adaptive-quality";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

const HZ60 = 1000 / 60;

/**
 * Drives a governor with drawn frames for `seconds`: `interval(i)` gives each frame's interval (ms). Returns the events
 * with the time they came (s from the start)
 */
function drive(
  gov: QualityGovernor,
  seconds: number,
  interval: (i: number, tMs: number) => number,
  budgetMs = HZ60,
  startMs = 0,
  pressure: CpuPressureState | null = null,
  headroom = true
): { atS: number; event: GovernorEvent }[] {
  const out: { atS: number; event: GovernorEvent }[] = [];
  let t = startMs;
  for (let i = 0; t < startMs + seconds * 1000; i++) {
    const dt = interval(i, t - startMs);
    t += dt;
    const event = gov.frame(t, dt, budgetMs, pressure, headroom);
    if (event) out.push({ atS: (t - startMs) / 1000, event });
  }
  return out;
}

/** A frame pattern where `slowOf60` of every 60 frames miss a vsync (33.3 ms instead of 16.7) */
const mixed = (slowOf60: number) => (i: number) => ((i % 60) < slowOf60 ? 2 * HZ60 : HZ60);

// --- The ladder ---
const floorPlan = planAt("medium", 1, 99);
check(
  "Medium's floor: 70% resolution, no reflections, half mirrors, simpler cars, half shadows, short scenery",
  floorPlan.quality === "medium" &&
    Math.abs(floorPlan.renderScale - 0.7) < 1e-9 &&
    !floorPlan.reflections &&
    floorPlan.halfMirrors === true &&
    floorPlan.farCars === true &&
    !floorPlan.msaa &&
    floorPlan.shadows === "half" &&
    floorPlan.shortScenery === true,
  JSON.stringify(floorPlan)
);
check("The preset never changes on the way down (no sky swap, no scenery rebuild)", (["low", "medium", "high"] as const).every((q) => planAt(q, 1, 99).quality === q));
check(
  "Shadows never go off on the way down (that would recompile every lit material mid-race)",
  (["medium", "high"] as const).every((q) => [0, 1, 2, 3, 4, 5, 6, 7, 8].every((l) => planAt(q, 1, l).shadows !== "off"))
);
check(
  "The render scale never goes under the floor, or under the player's own when theirs is lower",
  [0.5, 0.6, 0.7, 0.8, 1, 1.25, 1.5].every((s) => planAt("medium", s, 99).renderScale >= Math.min(s, RENDER_SCALE_FLOOR) - 1e-9)
);
check("High at 150% (supersampling) steps to 127.5% and 105%", Math.abs(planAt("high", 1.5, 1).renderScale - 1.275) < 1e-9 && Math.abs(planAt("high", 1.5, 2).renderScale - 1.05) < 1e-9);
check("Level 0 is the preset as chosen", JSON.stringify(planAt("medium", 0.9, 0)) === JSON.stringify(presetPlan("medium", 0.9)));
check("Each level turns down one more thing than the last", [1, 2, 3, 4, 5, 6, 7].every((l) => JSON.stringify(planAt("medium", 1, l)) !== JSON.stringify(planAt("medium", 1, l - 1))));

// --- The CPU's rungs: fewer draws a frame (the mirrors, the distant cars, the scenery) ---
{
  const QUALITIES = ["low", "medium", "high", "ultra"] as const;
  const OPTS: PlanOptions[] = [{}, { touch: true }, { weakGpu: true }, { sharpLow: true }, { minScale: 1 }, { minScale: 0.8, touch: true }, { upscale: "native" }];
  const full = (p: ReturnType<typeof presetPlan>) => !p.halfMirrors && !p.farCars && !p.shortScenery;
  check("Every preset plan draws the mirrors, the AI cars and the scenery in full", QUALITIES.every((q) => OPTS.every((o) => full(presetPlan(q, 1, o)))));
  check(
    "Every preset's ladder has the three CPU rungs, whatever the device, floor or Sharp Low",
    QUALITIES.every((q) => OPTS.every((o) => CPU_RUNGS.every((id) => ladderFor(q, 1, o).some((r) => r.id === id))))
  );
  // Each rung turns its own field down and nothing else; the level before it has the field as chosen (the way back up)
  const fieldOf = { mirrors: "halfMirrors", farCars: "farCars", scenery: "shortScenery" } as const;
  const onlyItsField = QUALITIES.every((q) =>
    OPTS.every((o) => {
      const ladder = ladderFor(q, 1, o);
      return CPU_RUNGS.every((id) => {
        const i = ladder.findIndex((r) => r.id === id);
        const before = planAt(q, 1, i, o);
        const after = planAt(q, 1, i + 1, o);
        const field = fieldOf[id];
        const changed = Object.keys({ ...before, ...after }).filter((k) => JSON.stringify((before as unknown as Record<string, unknown>)[k]) !== JSON.stringify((after as unknown as Record<string, unknown>)[k]));
        return !before[field] && after[field] === true && changed.length === 1 && changed[0] === field;
      });
    })
  );
  check("Each CPU rung turns down its own field only (resolution, preset, shadows untouched), and the level before has it in full", onlyItsField);
  check(
    "The mirrors go before the car reflections (desktop and touch): the HUD mirror is the costliest pass after the view",
    ladderFor("medium", 1).map((r) => r.id).indexOf("mirrors") < ladderFor("medium", 1).map((r) => r.id).indexOf("reflections") &&
      ladderFor("high", 1, { touch: true }).map((r) => r.id)[0] === "mirrors"
  );
  // A CPU-bound Low (the GPU timer or the page's own work): the CPU's rungs first, the resolution ones refused
  const lowIds = (order: readonly RungId[]) => ladderFor("low", 1, { order }).map((r) => r.id).join(",");
  const cpuLow = lowIds(orderForBound("low", 1, 0, "cpu", undefined, true));
  const workLow = lowIds(orderForBound("low", 1, 0, stepBound(null, 14, HZ60).bound, undefined, stepBound(null, 14, HZ60).measured));
  check("Low, CPU-bound from a page-work reading alone (no GPU timer: many Intel desktops on WebGL): as with the timer", workLow === cpuLow, workLow);
  {
    // The session's handling: CPU-bound slow seconds for two minutes on Low at 50 % with a Lowest resolution of 60 %
    // (#381: "lowered: nothing" before). It takes the three CPU rungs and keeps asking
    const order = orderForBound("low", 0.5, 0, "cpu", undefined, true);
    const ladder = ladderFor("low", 0.5, { order }).map((r) => r.id);
    const g = new QualityGovernor(ladder.length, 0);
    let t = 0;
    const slow = 2.2 * HZ60;
    for (; t < 120_000; t += slow) {
      const e = g.frame(t, slow, HZ60);
      if (e?.kind === "floor" && g.capped) g.rearm();
      if (e?.kind === "step" && resolutionStepRefused(ladder[e.level - 1], "cpu", true, false)) g.capAt(e.level - 1);
    }
    check("Low at 50% CPU-bound for two minutes (#381): the three CPU steps taken", g.level === 3 && ladder.slice(0, 3).every((id) => (CPU_RUNGS as readonly string[]).includes(id)), `level ${g.level}: ${ladder.slice(0, g.level).join(",")}`);
  }
  check("GPU-bound: resolution and MSAA lead, the CPU's rungs after (High)", orderForBound("high", 1, 0, "gpu").join(",").startsWith("res85,res70,msaa,mirrors"));
  check("Ultra: its extras first, the CPU's rungs among High's after them", ladderFor("ultra", 1).slice(0, ULTRA_EXTRAS.length).every((r, i) => r.id === ULTRA_EXTRAS[i]) && CPU_RUNGS.every((id) => ladderFor("ultra", 1).findIndex((r) => r.id === id) >= ULTRA_EXTRAS.length));
  check("None of them is a resolution rung (never refused on a CPU-bound reading)", CPU_RUNGS.every((id) => !isResolutionRung(id) && !resolutionStepRefused(id, "cpu", true, false)));
  check(
    "A level carried with them keeps them (only the resolution rungs are left out)",
    carriedWithoutResolution("low", 1, 3, { order: orderForBound("low", 1, 0, "cpu", undefined, true) }).level === 3
  );
  // No live mirror (the HUD mirror off, Graphics > Mirrors off): the session leaves the mirrors rung off (skip)
  const noMirrors = (o: PlanOptions = {}): PlanOptions => ({ ...o, skip: [...(o.skip ?? []), "mirrors"] });
  check(
    "No live mirror: the mirrors rung is off every ladder, the others in their order",
    QUALITIES.every((q) =>
      OPTS.every((o) => {
        const with_ = ladderFor(q, 1, o).map((r) => r.id);
        const without = ladderFor(q, 1, noMirrors(o)).map((r) => r.id);
        return !without.includes("mirrors") && without.join(",") === with_.filter((id) => id !== "mirrors").join(",");
      })
    )
  );
  check("...and no level turns the mirrors down", [0, 1, 2, 3, 4, 5, 6, 7, 8, 99].every((l) => !planAt("low", 1, l, noMirrors()).halfMirrors));
  check(
    "...with WebGPU's own skips kept",
    (() => {
      const o = noMirrors({ upscale: "native", skip: WEBGPU_UNBUILT_RUNGS });
      const ids = ladderFor("ultra", 1, o).map((r) => r.id);
      return !ids.includes("mirrors") && WEBGPU_UNBUILT_RUNGS.every((id) => !ids.includes(id)) && ids.includes("farCars");
    })()
  );
}

// --- A weak GPU's start (#278): the ladder's floor of the rungs it had, the CPU's after it (an owner call) ---
{
  const weak = { weakGpu: true };
  check(
    "Medium and High start a weak GPU at the floor of the GPU's rungs, the CPU's left for the governor",
    (["medium", "high"] as const).every((q) => {
      const ids = ladderFor(q, 1, weak).map((r) => r.id);
      const at = weakGpuStartLevel(q, 1, weak);
      const start = planAt(q, 1, at, weak);
      return at > 0 && ids.slice(at).join() === CPU_RUNGS.join() && !start.halfMirrors && !start.farCars && !start.shortScenery && !start.reflections && start.shadows === "half";
    })
  );
  check("Low and any other GPU start at level 0", weakGpuStartLevel("low", 1, weak) === 0 && weakGpuStartLevel("medium", 1) === 0);
}

// --- The player's Lowest resolution (PlanOptions.minScale) ---
{
  const QUALITIES = ["low", "medium", "high"] as const;
  const SCALES = Array.from({ length: 21 }, (_, i) => 0.5 + i * 0.05);
  const FLOORS = [0.6, 0.7, 0.8, 0.9, 1];
  const BASES: PlanOptions[] = [{}, { touch: true }, { sharpLow: true }, { touch: true, sharpLow: true }, { sharpen: true }];
  type Case = { q: GraphicsQuality; s: number; opts: PlanOptions };
  const cases = (floors: readonly (number | undefined)[]): Case[] =>
    QUALITIES.flatMap((q) => SCALES.flatMap((s) => BASES.flatMap((b) => floors.map((minScale) => ({ q, s, opts: minScale === undefined ? b : { ...b, minScale } })))));
  const idsOf = (c: Case) => ladderFor(c.q, c.s, c.opts).map((r) => r.id).join(",");
  /** The image's resolution in Render resolution units: the render scale times the change of the pixel-ratio cap */
  const shown = (c: Case, level: number) => {
    const p = planAt(c.q, c.s, level, c.opts);
    return (p.renderScale * pixelRatioCap(p)) / pixelRatioCap(presetPlan(c.q, c.s, c.opts));
  };

  check("The default Lowest resolution is the old fixed floor (60%)", RENDER_SCALE_FLOOR === 0.6);
  const defaults = cases([undefined]);
  check(
    "Default unchanged: no Lowest resolution given = 60%, every preset, scale, touch and Sharp Low (ladders, plans, summaries)",
    defaults.every((c) => {
      const explicit: Case = { ...c, opts: { ...c.opts, minScale: 0.6 } };
      return (
        idsOf(c) === idsOf(explicit) &&
        [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].every(
          (l) =>
            JSON.stringify(planAt(c.q, c.s, l, c.opts)) === JSON.stringify(planAt(c.q, c.s, l, explicit.opts)) &&
            loweredSummary(c.q, c.s, l, c.opts) === loweredSummary(c.q, c.s, l, explicit.opts)
        )
      );
    }),
    `${defaults.length} cases`
  );
  const all = cases(FLOORS);
  check(
    "Floor respected: no level takes the render scale under the Lowest resolution (or the player's own, when lower)",
    all.every((c) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 99].every((l) => planAt(c.q, c.s, l, c.opts).renderScale >= Math.min(c.s, c.opts.minScale!) - 1e-9)),
    `${all.length} cases`
  );
  check(
    "From 70% up the floor holds for the image too (Sharp Low off, a two-thirds drop, is not taken under it)",
    all
      .filter((c) => c.opts.minScale! >= 0.7)
      .every((c) => [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 99].every((l) => shown(c, l) >= Math.min(c.s, c.opts.minScale!) - 1e-9))
  );
  const atFull = all.filter((c) => c.opts.minScale === 1 && c.s <= 1 + 1e-9);
  check(
    "100% never lowers the resolution: no resolution or Sharp Low rung, the image as chosen at every level",
    atFull.every((c) => !/res85|res70|sharp/.test(idsOf(c)) && [1, 2, 3, 4, 5, 6, 7, 8, 9, 99].every((l) => Math.abs(shown(c, l) - c.s) < 1e-9)),
    `${atFull.length} cases`
  );
  check(
    "The manual Render resolution is the start of every ladder (level 0 is the preset as chosen, whatever the floor)",
    all.every((c) => JSON.stringify(planAt(c.q, c.s, 0, c.opts)) === JSON.stringify(presetPlan(c.q, c.s, c.opts)))
  );
  {
    const g = new QualityGovernor(0);
    const events = drive(g, 200, () => 2 * HZ60 + 5);
    check(
      "Empty ladder (floor 0): slow frames say \"floor\" once, with no step",
      g.floor === 0 && events.filter((e) => e.event.kind === "step").length === 0 && events.filter((e) => e.event.kind === "floor").length === 1
    );
    const l = new QualityGovernor(ladderFor("low", 1, { minScale: 1 }).length);
    const lEvents = drive(l, 200, () => 2 * HZ60 + 5);
    check(
      "Low at 100%: three CPU steps (mirrors, distant cars, scenery), then \"floor\" once",
      lEvents.filter((e) => e.event.kind === "step").length === 3 && lEvents.filter((e) => e.event.kind === "floor").length === 1 && l.level === 3
    );
    const m = new QualityGovernor(ladderFor("medium", 1, { minScale: 1 }).length);
    const mEvents = drive(m, 200, () => 2 * HZ60 + 5);
    check(
      "Medium at 100%: five effect steps, then \"floor\" once",
      mEvents.filter((e) => e.event.kind === "step").length === 5 && mEvents.filter((e) => e.event.kind === "floor").length === 1 && m.level === 5
    );
  }
}

// --- The display rate ---
{
  const rate = new DisplayRate();
  for (let i = 0; i < 600; i++) rate.add(HZ60 + (i % 3) * 0.3);
  check("A 60 Hz screen reads 16.7 ms", Math.abs(rate.intervalMs - HZ60) < 0.5, rate.intervalMs.toFixed(2));
  const lpm = new DisplayRate();
  for (let i = 0; i < 600; i++) lpm.add(1000 / 30 + (i % 3) * 0.3);
  check("Low Power Mode (every frame 33.3 ms) reads 33.3 ms", Math.abs(lpm.intervalMs - 1000 / 30) < 0.6, lpm.intervalMs.toFixed(2));
  const struggling = new DisplayRate();
  for (let i = 0; i < 600; i++) struggling.add(mixed(45)(i));
  check("A phone dropping 3 of 4 frames still hits the screen's rate on the rest: 16.7 ms", Math.abs(struggling.intervalMs - HZ60) < 0.5, struggling.intervalMs.toFixed(2));
  const stalls = new DisplayRate();
  for (let i = 0; i < 600; i++) stalls.add(i % 10 === 0 ? 2000 : HZ60);
  check("Stalls over 250 ms are not taken for the screen's rate", Math.abs(stalls.intervalMs - HZ60) < 0.5);
  const heat = new DisplayRate();
  for (let i = 0; i < 600; i++) heat.add(HZ60);
  for (let i = 0; i < 5000; i++) heat.add(1000 / 30);
  check("At 60, then a steady 30 for minutes (a hot phone): still reads 16.7, so the 30 is stepped down", Math.abs(heat.intervalMs - HZ60) < 0.5, heat.intervalMs.toFixed(2));
  check("Before two seconds of frames: 16.7", new DisplayRate().intervalMs === HZ60);
}
{
  // The whole chain on a phone that heats up: 60 for a minute, then every frame misses its vsync (a steady 30)
  const rate = new DisplayRate();
  const g = new QualityGovernor(5);
  let t = 0;
  let firstStepS = -1;
  for (let i = 0; t < 120_000; i++) {
    const dt = t < 60_000 ? HZ60 : 2 * HZ60;
    t += dt;
    rate.add(dt);
    const e = g.frame(t, dt, frameBudgetMs(0, rate.intervalMs));
    if (e && firstStepS < 0) firstStepS = t / 1000;
  }
  check("A phone at 60 that drops to a steady 30 from the heat: steps down within 5 s", firstStepS >= 60 && firstStepS < 65, `${firstStepS.toFixed(1)} s`);
}

// --- When it steps ---
{
  const g = new QualityGovernor(5);
  const events = drive(g, 300, () => HZ60);
  check("Steady 60 fps for 5 minutes: no step", events.length === 0 && g.level === 0);
}
{
  const g = new QualityGovernor(5);
  const events = drive(g, 300, (i) => (i % 60 === 0 ? 100 : HZ60));
  check("One 100 ms hitch a second (a garbage collection): no step", events.length === 0);
}
{
  const g = new QualityGovernor(5);
  const events = drive(g, 120, (i) => (i % 12 === 0 ? 2 * HZ60 : HZ60));
  check("One frame in twelve missing its vsync (under one in ten): no step", events.length === 0);
}
{
  const g = new QualityGovernor(5);
  const events = drive(g, 60, (i) => (i % 8 === 0 ? 2 * HZ60 : HZ60));
  const first = events[0];
  check("One in eight missing it (over one in ten): steps down", first?.event.kind === "step");
  check(
    "...but not before the 20 s start grace and three slow seconds after it",
    first !== undefined && first.atS >= STEP_DOWN.startGraceMs / 1000 + STEP_DOWN.slowWindows && first.atS < STEP_DOWN.startGraceMs / 1000 + STEP_DOWN.slowWindows + 2,
    first ? `${first.atS.toFixed(1)} s` : "none"
  );
  const gaps = events.slice(1).map((e, i) => e.atS - events[i].atS);
  check(
    "Steps are at least the 5 s step grace plus three slow seconds apart",
    gaps.every((s) => s >= (STEP_DOWN.stepGraceMs / 1000 + STEP_DOWN.slowWindows) - 0.05),
    gaps.map((s) => s.toFixed(1)).join(", ")
  );
}
{
  const g = new QualityGovernor(5);
  const events = drive(g, 19.5, () => 50);
  check("Even 20 fps in the first 20 s on track (warm-up): no step", events.length === 0);
}
{
  // A slow second, then two good ones, over and over: at most two judged seconds touch each slow one
  const g = new QualityGovernor(5);
  const events = drive(g, 120, (_i, t) => (Math.floor(t / 1000) % 3 === 0 ? 2 * HZ60 : HZ60));
  check("A slow second every third second: no step (three slow seconds in a row needed)", events.length === 0);
}
{
  const g = new QualityGovernor(3);
  const events = drive(g, 200, () => 2 * HZ60 + 5);
  const steps = events.filter((e) => e.event.kind === "step");
  const floors = events.filter((e) => e.event.kind === "floor");
  check("Slow for good: it steps to the floor and no further", steps.length === 3 && g.level === 3, `${steps.length} steps, level ${g.level}`);
  check("At the floor, still slow: said once (for the 30 fps hint), not every 3 s", floors.length === 1);
}
{
  // Slow until the first step, then smooth: it stays there (no step back up within the session)
  const g = new QualityGovernor(5);
  let stepped = false;
  const events = drive(g, 300, (_i, t) => (stepped || t < 25_000 ? (stepped ? HZ60 : 2 * HZ60) : HZ60));
  stepped = events.length > 0;
  const after = drive(g, 600, () => HZ60, HZ60, 400_000);
  check("Smooth again after a step: one step, and it stays down for the rest of the session", events.length === 1 && after.length === 0 && g.level === 1);
}
{
  // Paused (interrupt) in the middle of slow frames: the 3 s resume grace before judging again
  const g = new QualityGovernor(5);
  drive(g, 21.5, () => 2 * HZ60);
  g.interrupt();
  const events = drive(g, 5.5, () => 2 * HZ60, HZ60, 100_000);
  check("Back from a pause: no step inside the 3 s resume grace plus three slow seconds", events.length === 0 && g.level === 0);
  const later = drive(g, 3, () => 2 * HZ60, HZ60, 105_600);
  check("...then it judges again", later.length === 1, later.map((e) => e.atS.toFixed(1)).join(","));
}
{
  // The start's resolution grace: the other rungs first, the ones already taken in place
  const order = ["res85", "res70", "reflections", "msaa", "shadows", "sharp"] as const;
  check("Resolution grace: anti-aliasing, reflections and shadows before the resolution steps", resolutionLast(order, 0).join() === "reflections,msaa,shadows,sharp,res85,res70");
  check("Resolution grace: rungs taken stay first and in place", resolutionLast(order, 1).join() === "res85,reflections,msaa,shadows,sharp,res70");
}
{
  // Under 5 fps for good (a weak GPU at 3 fps): the frame rate, judged like any slow second
  const g = new QualityGovernor(5);
  const events = drive(g, 60, () => 300);
  const steps = events.filter((e) => e.event.kind === "step");
  check("3 fps for good: it steps down (2-4 frames a second are the frame rate, not a stall)", steps.length >= 3, `${steps.length} steps, first at ${steps[0]?.atS.toFixed(1)} s`);
  // A second with one frame or none (a stall: a hidden tab, a debugger; intervals over a second are dropped): not judged
  const g2 = new QualityGovernor(5);
  const stalls = drive(g2, 60, () => 1100);
  check("Stalls of a second and more (no frame a second): not judged", stalls.length === 0);
}
{
  // The 30 fps cap: drawn every other vsync is on budget; dropping under 30 is not
  const g = new QualityGovernor(5);
  const fine = drive(g, 120, () => 2 * HZ60, 1000 / 30);
  check("Under the 30 fps cap, 33.3 ms frames are on budget: no step", fine.length === 0);
  const g2 = new QualityGovernor(5);
  const slow = drive(g2, 40, (i) => (i % 30 < 6 ? 3 * HZ60 : 2 * HZ60), 1000 / 30);
  check("Under the cap, 6 of 30 frames at 50 ms (under 30 fps): steps", slow.length >= 1);
  // A 120 Hz screen under the cap: a frame one of its vsyncs late is 41.7 ms (1.25 x 33.3), a slip too small to see
  const g3 = new QualityGovernor(5);
  const slip = drive(g3, 120, (i) => (i % 30 < 6 ? 5 * (1000 / 120) + 0.4 : 1000 / 30), 1000 / 30);
  check("Under the cap on 120 Hz, 6 of 30 frames one 120 Hz vsync late (41.7 ms): no step", slip.length === 0);
}
{
  // iOS Low Power Mode: the system holds rAF at 30 Hz, every frame 33.3 ms; the budget follows it
  const rate = new DisplayRate();
  const g = new QualityGovernor(5);
  let t = 0;
  let steps = 0;
  for (let i = 0; i < 300 * 30; i++) {
    const dt = 1000 / 30 + ((i * 7) % 5) * 0.1;
    t += dt;
    rate.add(dt);
    if (g.frame(t, dt, frameBudgetMs(0, rate.intervalMs))) steps++;
  }
  check("iOS Low Power Mode's steady 30 fps for 5 minutes: no step (not taken for a hot phone)", steps === 0);
}
{
  // A 120 Hz screen running between 60 and 120 fps
  const g = new QualityGovernor(5);
  const events = drive(g, 120, (i) => (i % 2 ? 1000 / 120 : 12));
  check("A 120 Hz screen at 70-120 fps: no step (the budget is 60 fps)", events.length === 0);
}
{
  const g = new QualityGovernor(5);
  drive(g, 40, () => 2 * HZ60);
  const before = g.level;
  g.reset(2);
  check("The player picks other graphics: back to their settings, on the new ladder", before > 0 && g.level === 0 && g.floor === 2);
}

// --- The next session ---
{
  rememberLevel("medium", 1, 3, 1000);
  check("A session starting a minute after the last stepped to 3 starts at 2", carriedLevel("medium", 1, 61_000) === 2);
  check("...after 10 minutes, on the player's own settings", carriedLevel("medium", 1, 1000 + STEP_DOWN.carryMs + 1) === 0);
  check("...with other graphics chosen since, on those as they are", carriedLevel("high", 1, 61_000) === 0 && carriedLevel("medium", 0.9, 61_000) === 0);
  rememberLevel("medium", 1, 1, 2000);
  check("One rung down last time: the next starts at the top", carriedLevel("medium", 1, 3000) === 0);
  rememberLevel("medium", 1, 0, 3000);
  check("Graphics changed by hand (level 0): nothing carried", carriedLevel("medium", 1, 4000) === 0);
  rememberLevel("medium", 1, 3, 5000, { minScale: 0.8 });
  check(
    "A level is carried only to the same Lowest resolution (another floor is another ladder)",
    carriedLevel("medium", 1, 6000, { minScale: 0.8 }) === 2 && carriedLevel("medium", 1, 6000, { minScale: 1 }) === 0 && carriedLevel("medium", 1, 6000) === 0
  );
  rememberLevel("medium", 1, 3, 7000);
  check("No Lowest resolution given and an explicit 60% are the same choice", carriedLevel("medium", 1, 8000, { minScale: 0.6 }) === 2);
  const g = new QualityGovernor(5, 7);
  check("A carried level is clamped to the ladder", g.level === 5);
}

// --- The CPU's pressure (Compute Pressure, cpu-pressure.ts) ---
{
  const firstStep = (pressure: CpuPressureState | null, interval: (i: number) => number = (i) => (i % 8 === 0 ? 2 * HZ60 : HZ60)) =>
    drive(new QualityGovernor(5), 60, interval, HZ60, 0, pressure)[0]?.atS ?? -1;
  const base = firstStep(null);
  check("No observer, or nominal or fair: the step comes when it always did", base > 0 && firstStep("nominal") === base && firstStep("fair") === base, `${base.toFixed(1)} s`);
  const serious = firstStep("serious");
  const critical = firstStep("critical");
  check("Serious: a second sooner (two slow seconds); critical: two sooner (one)", serious > 0 && critical > 0 && Math.abs(base - serious - 1) < 0.1 && Math.abs(base - critical - 2) < 0.1, `${base.toFixed(1)} / ${serious.toFixed(1)} / ${critical.toFixed(1)} s`);
  check("Critical pressure with smooth frames: never a step on its own", drive(new QualityGovernor(5), 300, () => HZ60, HZ60, 0, "critical").length === 0);
  check("Critical with one hitch a second (a garbage collection): no step", drive(new QualityGovernor(5), 300, (i) => (i % 60 === 0 ? 100 : HZ60), HZ60, 0, "critical").length === 0);
  check("The run under pressure: 3 / 2 / 1 slow seconds", slowWindowsFor(null) === 3 && slowWindowsFor("fair") === 3 && slowWindowsFor("serious") === 2 && slowWindowsFor("critical") === 1);
  {
    const g = new QualityGovernor(5);
    drive(g, 120, () => HZ60, HZ60, 0, "nominal");
    check("Nominal for minutes: never a step back up within the session", (drive(g, 60, () => 2 * HZ60, HZ60, 120_000, "nominal"), g.level > 0) && (drive(g, 600, () => HZ60, HZ60, 180_000, "nominal"), g.level > 0));
  }

  rememberLevel("medium", 1, 3, 100_000);
  check("Hot lately: the next session starts where the last ended, no better", carriedLevel("medium", 1, 110_000, undefined, true) === 3);
  check("...cooled (or no observer): one rung better, as ever", carriedLevel("medium", 1, 110_000, undefined, false) === 2 && carriedLevel("medium", 1, 110_000) === 2);
  check("...and pressure never carries a level past the 10 minutes", carriedLevel("medium", 1, 100_000 + STEP_DOWN.carryMs + 1, undefined, true) === 0);
  rememberLevel("medium", 1, 0, 120_000);

  resetPressure();
  check("No observer: no state, never hot", cpuPressure() === null && msSinceHotPressure(1e9) === Infinity);
  notePressure("serious", 5000);
  notePressure("bogus", 6000);
  check("A serious reading is kept, an unknown one ignored", cpuPressure() === "serious" && hotPressure(cpuPressure()) && msSinceHotPressure(5000 + STEP_DOWN.pressureCoolMs - 1) < STEP_DOWN.pressureCoolMs);
  notePressure("nominal", 7000);
  check("Back to nominal: hot until the cool time has passed", !hotPressure(cpuPressure()) && msSinceHotPressure(5000 + STEP_DOWN.pressureCoolMs + 1) > STEP_DOWN.pressureCoolMs);
  resetPressure();
}

// --- GPU-bound or CPU-bound (the GPU timer) ---
{
  const ids = (q: GraphicsQuality, scale: number, opts?: PlanOptions) => ladderFor(q, scale, opts).map((r) => r.id).join(",");
  check("No GPU timer: no reading", frameBound(null, HZ60) === null);
  check("GPU at the budget: GPU-bound", frameBound(HZ60 * GPU_BOUND_SHARE, HZ60) === "gpu" && frameBound(30, HZ60) === "gpu");
  check("GPU idle half the frame: CPU-bound", frameBound(HZ60 * CPU_BOUND_SHARE, HZ60) === "cpu" && frameBound(3, HZ60) === "cpu");
  check("In between: unclear", frameBound(HZ60 * 0.7, HZ60) === null);
  check(
    "GPU ms well over the frame interval: a timer counting waiting, unclear",
    frameBound(33, HZ60, 25) === null && frameBound(30, HZ60, 25) === "gpu" && frameBound(3, HZ60, 25) === "cpu",
    `ratio ${GPU_TIME_TRUSTED_RATIO}`
  );
  check("A zero or broken reading: unclear", frameBound(0, HZ60) === null && frameBound(Number.NaN, HZ60) === null && frameBound(5, 0) === null);
  check("Under the 30 fps cap the budget is 33.3 ms: 20 ms of GPU is not GPU-bound", frameBound(20, frameBudgetMs(30, HZ60)) === null);
  check(
    "Caps at or above 60 fps keep the 60 fps budget (never stricter than No limit)",
    Math.abs(frameBudgetMs(60, 1000 / 120) - HZ60) < 0.01 &&
      Math.abs(frameBudgetMs(90, 1000 / 120) - HZ60) < 0.01 &&
      Math.abs(frameBudgetMs(120, 1000 / 120) - HZ60) < 0.01
  );

  for (const q of ["low", "medium", "high"] as GraphicsQuality[]) {
    const base = ids(q, 1);
    const same = orderForBound(q, 1, 0, null);
    check(`${q}: no reading keeps today's order`, ids(q, 1, { order: same }) === base, base);
    for (const touch of [false, true]) {
      const len = ladderFor(q, 1, { touch }).length;
      for (const bound of ["gpu", "cpu"] as const) {
        for (let taken = 0; taken < len; taken++) {
          // The order after `taken` steps in today's order, then a reading
          const order = orderForBound(q, 1, taken, bound, { touch });
          const after = ladderFor(q, 1, { touch, order });
          const before = ladderFor(q, 1, { touch });
          const prefixKept = after.slice(0, taken).every((r, i) => r.id === before[i].id);
          const samePlans = Array.from({ length: taken + 1 }, (_, l) => l).every(
            (l) => JSON.stringify(planAt(q, 1, l, { touch, order })) === JSON.stringify(planAt(q, 1, l, { touch })) || l === taken
          );
          if (!(after.length === len && prefixKept && samePlans)) {
            check(`${q}${touch ? " touch" : ""} ${bound}-bound after ${taken}: rungs taken kept, same length`, false, after.map((r) => r.id).join(","));
          }
        }
      }
    }
  }
  check("Every preset and step: a reading keeps the rungs taken and the ladder's length", true);

  const touchBase = ids("high", 1, { touch: true });
  check("Touch: a reading never moves the order", ["gpu", "cpu"].every((b) => ids("high", 1, { touch: true, order: orderForBound("high", 1, 0, b as "gpu", { touch: true }) }) === touchBase));
  const gpuFirst = ids("high", 1, { order: orderForBound("high", 1, 2, "gpu") });
  check("High, GPU-bound after the two resolution rungs: MSAA and bloom next", gpuFirst.startsWith("res85,res70,msaa"), gpuFirst);
  const cpuFirst = ids("high", 1, { order: orderForBound("high", 1, 0, "cpu") });
  check("High, CPU-bound from the top: mirrors, reflections, distant cars, shadows, scenery before resolution", cpuFirst.startsWith("mirrors,reflections,farCars,shadows,scenery,res85,res70"), cpuFirst);
  const cpuLater = ids("high", 1, { order: orderForBound("high", 1, 1, "cpu") });
  check("High, CPU-bound after 85%: 85% stays first, then CPU rungs before 70%", cpuLater.startsWith("res85,mirrors,reflections,farCars,shadows,scenery,res70"), cpuLater);
  const cpuLow = ids("low", 1, { order: orderForBound("low", 1, 0, "cpu", undefined, true) });
  check("Low, CPU-bound with a timer: mirrors, distant cars, scenery before resolution rungs", cpuLow === "mirrors,farCars,scenery,res85,res70", cpuLow);
  check("Medium GPU-bound from the top: the order is today's for the first rungs", ids("medium", 1, { order: orderForBound("medium", 1, 0, "gpu") }).startsWith("res85,res70,mirrors,reflections"));

  const order = orderForBound("high", 1, 0, "cpu");
  rememberLevel("high", 1, 3, 10_000, { order });
  check("The next session carries the order with the level", carriedLevel("high", 1, 20_000) === 2 && carriedOrder("high", 1, 20_000)?.join(",") === order.join(","));
  rememberLevel("high", 1, 0, 30_000);
  check("Nothing carried: no order either", carriedOrder("high", 1, 31_000) === undefined);
}

console.log("\nResolution rungs are not taken on a CPU-bound reading (desktop with a timer)");
{
  const up = { upscale: "quality" as const };
  const cpuUltra = orderForBound("ultra", 1, 0, "cpu", up, true);
  const firstRes = cpuUltra.findIndex(isResolutionRung);
  check("Ultra, CPU-bound with a timer: every resolution rung after every other rung", firstRes > 0 && cpuUltra.slice(firstRes).every(isResolutionRung));
  const unclear = orderForBound("high", 1, 0, null, undefined, true);
  check("High, unclear reading with a timer (a mid-range or over-reading timer): today's order", unclear.slice(0, 2).join(",") === "res85,res70");
  const cpuHigh = orderForBound("high", 1, 0, "cpu", undefined, true);
  check("High, CPU-bound with a timer: res85/res70 last", cpuHigh.slice(-2).join(",") === "res85,res70");
  check("High without a timer: today's order (resolution first)", orderForBound("high", 1, 0, null).slice(0, 2).join(",") === "res85,res70");
  check("GPU-bound: Ultra's upscaling still leads", orderForBound("ultra", 1, 0, "gpu", up, true)[0] === "upQuality");
  check("A resolution step is refused on a CPU-bound reading", resolutionStepRefused("upQuality", "cpu", true, false));
  check("...but not on an unclear one (Mac WebGL's timer reads more than the frame)", !resolutionStepRefused("res85", null, true, false));
  check("...but taken on a GPU-bound one", !resolutionStepRefused("res85", "gpu", true, false));
  check("...and as before without a timer or on touch", !resolutionStepRefused("res85", null, false, false) && !resolutionStepRefused("res85", "cpu", true, true));
  check("Other rungs are never refused", !resolutionStepRefused("reflections", "cpu", true, false));
  // A level carried with a resolution rung: the rung is left out, the others kept in place
  const gpuOrder = orderForBound("ultra", 1, 0, "gpu", up, true);
  const carriedOpts = { ...up, order: gpuOrder };
  const taken = ladderFor("ultra", 1, carriedOpts).slice(0, 3).map((r) => r.id);
  const carried = carriedWithoutResolution("ultra", 1, 3, carriedOpts);
  const keptIds = ladderFor("ultra", 1, { ...up, order: carried.order }).slice(0, carried.level).map((r) => r.id);
  check(`A carried level loses its resolution rungs (${taken.join(",")} -> ${keptIds.join(",")})`, taken.some(isResolutionRung) && !keptIds.some(isResolutionRung) && keptIds.join(",") === taken.filter((id) => !isResolutionRung(id)).join(","));
  check("...and is left alone without one", carriedWithoutResolution("high", 1, 2, { order: ["reflections", "msaa", "res85", "res70", "shadows", "sharp"] }).level === 2);
  const gov = new QualityGovernor(10, 0);
  gov.capAt(3);
  check("The governor capped short of a resolution rung reports that floor", gov.floor === 3);
  gov.uncap();
  check("...and gets its full ladder back", gov.floor === 10);
  // The session's handling (drive-session onQualityEvent) through frame(): rung 3 is a resolution rung. CPU-bound slow
  // seconds for a minute: the ladder stops at 2 and keeps asking; then GPU-bound ones: the resolution rung is taken
  const isRes = (level: number) => level === 3;
  const g2 = new QualityGovernor(6, 0);
  let bound: "cpu" | "gpu" = "cpu";
  let floors = 0;
  const handle = (e: GovernorEvent) => {
    if (e.kind === "floor") {
      floors++;
      if (g2.capped) {
        if (bound !== "cpu") g2.uncap();
        else g2.rearm();
      }
      return;
    }
    if (resolutionStepRefused(isRes(e.level) ? "res85" : "reflections", bound, true, false)) g2.capAt(e.level - 1);
  };
  let t = 0;
  const slow = 2.2 * HZ60;
  for (; t < 90_000; t += slow) {
    const e = g2.frame(t, slow, HZ60);
    if (e) handle(e);
  }
  check("CPU-bound for 90 s: stops short of the resolution rung (level 2) and keeps asking", g2.level === 2 && floors >= 3, `level ${g2.level}, floor events ${floors}`);
  bound = "gpu";
  for (const end = t + 30_000; t < end; t += slow) {
    const e = g2.frame(t, slow, HZ60);
    if (e) handle(e);
  }
  check("...then GPU-bound: the resolution rung is taken", g2.level >= 3, `level ${g2.level}`);
}

// --- Going back up (desktop: recover) ---
{
  // Slow for a minute (two steps), then smooth with room to spare: one rung back per hold, to the player's own
  const g = new QualityGovernor(5, 0, { recover: true });
  drive(g, 40, () => 2 * HZ60);
  const down = g.level;
  const ups = drive(g, 200, () => HZ60, HZ60, 40_000).filter((e) => e.event.kind === "up");
  check("Desktop: slow, then fine with headroom: back up one rung at a time to the player's own", down >= 2 && g.level === 0 && ups.length === down, `down to ${down}, ${ups.length} ups`);
  const gaps = ups.slice(1).map((e, i) => e.atS - ups[i].atS);
  check("...each after the hold (30 s of fine seconds) plus the step grace", gaps.every((s) => s >= STEP_UP.holdMs / 1000), gaps.map((s) => s.toFixed(1)).join(", "));
  check("...never past the player's own settings (no level under 0)", drive(g, 120, () => HZ60, HZ60, 240_000).length === 0 && g.level === 0);
}
{
  // Fine frames but no headroom on the readings (the GPU or the page near the budget): stays down
  const g = new QualityGovernor(5, 0, { recover: true });
  drive(g, 40, () => 2 * HZ60);
  const level = g.level;
  drive(g, 300, () => HZ60, HZ60, 40_000, null, false);
  check("Fine frames without headroom on the readings: no step up", level > 0 && g.level === level);
  check("hasHeadroom: under 60% of the budget on each reading, none counts as room", hasHeadroom(8, null, HZ60) && !hasHeadroom(12, null, HZ60) && !hasHeadroom(null, 11, HZ60) && hasHeadroom(null, null, HZ60));
}
{
  // The rung was needed: up, slow again at once, down, and the wait doubles; after STEP_UP.maxFlaps, it stays down
  const g = new QualityGovernor(5, 0, { recover: true });
  let t = 0;
  /** Frames of `dt` until an event of `kind` (or `maxS` seconds): its time (ms), or -1 */
  const until = (dt: number, kind: GovernorEvent["kind"], maxS: number) => {
    for (const end = t + maxS * 1000; t < end; ) {
      t += dt;
      if (g.frame(t, dt, HZ60)?.kind === kind) return t;
    }
    return -1;
  };
  until(2 * HZ60, "step", 60);
  const holds: number[] = [];
  for (let round = 0; round < STEP_UP.maxFlaps + 1; round++) {
    const downAt = t;
    if (until(HZ60, "up", 900) < 0) break;
    holds.push((t - downAt) / 1000);
    until(2 * HZ60, "step", 60);
  }
  check(`A rung that has to go again: the wait doubles each time, and after ${STEP_UP.maxFlaps} flips no more tries`, holds.length === STEP_UP.maxFlaps && holds.every((h, i) => i === 0 || h > holds[i - 1] * 1.7) && !g.recovering, holds.map((h) => h.toFixed(0)).join(" / ") + " s");
}
{
  // A slow stretch once a lap (fine 45 s, slow 10 s) for 20 minutes: the ups are bounded (each down after an up within
  // STEP_UP.flapMs counts as a flip), not one up and one down per lap
  const g = new QualityGovernor(5, 0, { recover: true });
  const events = drive(g, 1200, (_i, t) => ((t / 1000) % 55 >= 45 ? 2.2 * HZ60 : HZ60));
  const ups = events.filter((e) => e.event.kind === "up").length;
  const laps = Math.floor(1200 / 55);
  check(`A slow stretch once a lap for 20 minutes: at most ${STEP_UP.maxFlaps + 1} steps up, not one a lap`, ups >= 1 && ups <= STEP_UP.maxFlaps + 1, `${ups} ups over ${laps} laps`);
}
{
  // Touch (no recover): fine for ten minutes after a step, never back up
  const g = new QualityGovernor(5, 0, { recover: false });
  drive(g, 40, () => 2 * HZ60);
  const level = g.level;
  check("Touch screens: never back up within a session", level > 0 && drive(g, 600, () => HZ60, HZ60, 40_000).length === 0 && g.level === level);
  const r = new QualityGovernor(5, 0, { recover: true });
  drive(r, 40, () => 2 * HZ60);
  r.reset(5);
  check("A change of graphics by hand starts over (level 0, the flips forgotten)", r.level === 0 && r.recovering);
}
// --- The page's own work as the CPU reading (desktop WebGL, no GPU timer) ---
{
  check("workBound: page work at 75% of the budget or more is CPU-bound", workBound(13, HZ60) === "cpu" && workBound(12, HZ60) === null && workBound(null, HZ60) === null);
  check("stepBound: the GPU timer's reading wins; unclear, the page's work can say CPU", stepBound(16, 14, HZ60).bound === "gpu" && stepBound(10, 14, HZ60).bound === "cpu" && stepBound(null, 14, HZ60).bound === "cpu" && stepBound(null, 4, HZ60).bound === null);
  check("stepBound: a reading of either counts as measured", stepBound(null, 4, HZ60).measured && !stepBound(null, null, HZ60).measured);
  check("A resolution step on a CPU-bound page reading (no timer) is refused", resolutionStepRefused("res85", stepBound(null, 14, HZ60).bound, stepBound(null, 14, HZ60).measured, false));
  const w = new FrameWorkWindow(8);
  for (let i = 0; i < 20; i++) w.add(i * 16, i < 12 ? 2 : 14);
  check("FrameWorkWindow: the median over the recent frames (ring of 8: the last 8 at 14 ms)", w.median(20 * 16, 3000, 5) === 14);
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll automatic quality checks passed.");
