/**
 * The V4 HUD's panels that React still renders (the start lights, the give-back and VSC counters, every `LiveSlot`)
 * against the store they read under ?sim=v4: `SabHudRuntime`, whose snapshot is ONE object updated in place.
 *
 * Build 11's play-test: the lights stopped at 2 of 5, the give-back counter stopped part way down and the VSC delta
 * never moved, while the race went on. The gates compared snapshots by object, so after the first frame every reading
 * counted as already seen. Each run below drives the real runtime through what the page's race status does and checks
 * that a gated panel reads every step: lights 1 → 5 → out, a give-back to its end, a VSC delta moving.
 *
 * And the layers React renders whole: after a race's first timed lap BEST had it and LAST stayed at -:--.---, as BEST is
 * written straight into the page and LAST rendered, from an object React had already. They render from `commit()`.
 *
 * Run: npx tsx src/components/hud/v4-hud-live-test.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CarTelemetry, RaceStatus } from "@/types/f1";
import { HudFrame, HudFrameView } from "@/lib/sim/transport/abi";
import { V4LapClock } from "@/lib/sim/v4-lap-clock";
import { REACT_READ_MS, SabHudRuntime } from "./sab-hud-source";
import { createGateReader, LIVE_KEYS, type HotKeys } from "./hot-hud";
import { createHudStructGate } from "./hud-struct";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
function run(section: string, fn: () => void): void {
  const before = failures;
  try {
    fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}

const F = HudFrame.f;

/** The page's car telemetry the runtime carries the session's fields from (`setSessionSource`): only what is read here */
function pageTelemetry(): CarTelemetry {
  return { speedKmh: 0, runId: 1 } as unknown as CarTelemetry;
}

function racing(extra: Partial<RaceStatus>): RaceStatus {
  return { phase: "racing", lightsOn: 0, standings: [], ...extra } as unknown as RaceStatus;
}

/** The runtime over one frame image, a clock the test moves, and the page's telemetry it carries the race from */
function rig() {
  const buf = new ArrayBuffer(HudFrame.size);
  const fv = new HudFrameView(buf, 0);
  let nowMs = 0;
  const rt = new SabHudRuntime(buf, pageTelemetry(), { scheduler: null, clock: () => nowMs });
  const page = pageTelemetry();
  rt.setSessionSource(() => page);
  let tick = 0;
  /** One display frame (16.7 ms at 60 Hz): V4 publishes a new frame and the runtime polls it */
  const frame = (ms = 1000 / 60) => {
    nowMs += ms;
    tick++;
    fv.set(F.tick_seq, tick);
    fv.set(F.sim_time_s, tick / 60);
    return rt.poll();
  };
  return { rt, page, frame, buf };
}

/** The start lights' own keys (F1TelemetryHud): live while the lights run, a key otherwise */
const LIGHTS_KEYS: HotKeys = (t) =>
  t.race && (t.race.phase === "lights" || t.race.rollingFormation) ? null : [Boolean(t.race), t.race?.phase, t.startReactionMs];

/** What a panel shows after React reads the gate once per notification: `render(t)` runs when the gate's count moved */
function panel<T>(rt: SabHudRuntime, keys: HotKeys, render: (t: CarTelemetry) => T) {
  const read = createGateReader(rt, () => keys);
  let last = read();
  let shown = render(rt.getSnapshot());
  let renders = 0;
  rt.subscribe(() => {
    const v = read();
    if (v === last) return;
    last = v;
    renders++;
    shown = render(rt.getSnapshot());
  });
  return { get shown() { return shown; }, get renders() { return renders; } };
}

run("the start lights: each light, then out (keys live during the lights)", () => {
  const { rt, page, frame } = rig();
  const lights = panel(rt, LIGHTS_KEYS, (t) => (t.race?.phase === "lights" ? t.race.lightsOn : t.race?.phase ?? null));
  const seen: (number | string | null)[] = [];
  for (let lit = 1; lit <= 5; lit++) {
    // A second of each light, the race status a new object every frame as the page builds it
    for (let k = 0; k < 60; k++) {
      page.race = { phase: "lights", lightsOn: lit } as RaceStatus;
      frame();
    }
    seen.push(lights.shown);
  }
  for (let k = 0; k < 30; k++) {
    page.race = racing({});
    frame();
  }
  seen.push(lights.shown);
  check("lights 1, 2, 3, 4, 5 shown in turn, then the race", JSON.stringify(seen) === JSON.stringify([1, 2, 3, 4, 5, "racing"]), JSON.stringify(seen));
});

run("a give-back counts down to its end (a live panel)", () => {
  const { rt, page, frame } = rig();
  const gb = panel(rt, LIVE_KEYS, (t) => t.race?.giveBack?.progress ?? null);
  const shown: (number | null)[] = [];
  for (let k = 0; k <= 300; k++) {
    // 5 s from 1 to 0, then gone
    const progress = Math.max(0, 1 - k / 300);
    page.race = racing({ giveBack: k < 300 ? { code: "NYA", double: false, remainingS: 5 * progress, progress } : undefined });
    frame();
    if (k % 60 === 0) shown.push(gb.shown);
  }
  check("the counter reads past three quarters of its way down", shown.some((p) => p !== null && p < 0.25), JSON.stringify(shown));
  check("and goes once it is done", gb.shown === null);
});

run("a VSC delta moves (a live panel)", () => {
  const { rt, page, frame } = rig();
  const vsc = panel(rt, LIVE_KEYS, (t) => t.race?.vsc?.deltaS ?? null);
  const shown = new Set<number | null>();
  for (let k = 0; k < 180; k++) {
    page.race = racing({ vsc: { phase: "deployed", deltaS: Math.round((1.5 - k / 60) * 10) / 10, graceS: 0, speedKmh: 120 } });
    frame();
    shown.add(vsc.shown);
  }
  check("the delta shown moves over 3 s (at least 20 different readings)", shown.size >= 20, `${shown.size}`);
});

run("React reads the mirror at the page's 30 Hz commit rate, at any display rate", () => {
  for (const hz of [60, 120, 144]) {
    const { rt, page, frame } = rig();
    const p = panel(rt, LIVE_KEYS, (t) => t.race?.lightsOn ?? null);
    for (let k = 0; k < hz; k++) {
      page.race = { phase: "lights", lightsOn: 1 + (k % 5) } as RaceStatus;
      frame(1000 / hz);
    }
    check(`${hz} Hz: a live panel renders 28-31 times a second`, p.renders >= 28 && p.renders <= 31, `${p.renders}`);
  }
  check("REACT_READ_MS is 30", REACT_READ_MS === 30);
});

run("a keyed panel renders only when its keys move", () => {
  const { rt, page, frame } = rig();
  const p = panel(rt, LIGHTS_KEYS, (t) => t.race?.phase ?? null);
  page.race = racing({});
  for (let k = 0; k < 120; k++) frame();
  check("racing for 2 s with nothing it shows moving: at most one render", p.renders <= 1, `${p.renders}`);
});

run("the struct gate reads a snapshot updated in place again when its version moves", () => {
  const { rt, page, frame } = rig();
  page.race = { phase: "lights", lightsOn: 3, standings: [] } as unknown as RaceStatus;
  frame();
  const gate = createHudStructGate(rt.getSnapshot, rt.version);
  const first = gate();
  check("the first read is the mirror", first === rt.getSnapshot());
  for (let k = 0; k < 10; k++) {
    page.race = racing({});
    frame();
  }
  gate();
  check("the layer sees the race begin (its phase is structural)", gate().race?.phase === "racing");
});

/** What React shows from a store reading (`useSyncExternalStore`): it renders again only for an object it did not have */
function shell(rt: SabHudRuntime, read: () => CarTelemetry) {
  let shown = read();
  let renders = 0;
  rt.subscribe(() => {
    const next = read();
    if (Object.is(next, shown)) return;
    shown = next;
    renders++;
  });
  return { get shown() { return shown; }, get renders() { return renders; } };
}

run("a race's first timed lap: LAST shows it with BEST, and LAST alone when the lap doesn't count", () => {
  for (const cut of [false, true]) {
    const { rt, page, frame, buf } = rig();
    const lengthM = 2400;
    const clock = new V4LapClock({ lapLengthM: lengthM, sectorStartsM: [800, 1600] });
    rt.setLapLength(lengthM);
    rt.setLapClock(clock);
    page.race = racing({});
    // The Blade HUD's layer (the struct gate), and every layout that renders whole
    const blade = shell(rt, createHudStructGate(rt.getSnapshot, rt.version, rt.commit));
    const whole = shell(rt, rt.commit);
    const fv = new HudFrameView(buf, 0);
    fv.set(F.speed_kmh, 144);
    // From the grid, 60 m before the line, at 40 m/s: one lap and 2 s of the next
    let sM = lengthM - 60;
    let sectorSeen = 0;
    for (let k = 0; k < (60 / 40 + 60 + 2) * 60; k++) {
      sM = (sM + 40 / 60) % lengthM;
      page.race = racing({});
      frame();
      if (cut && k === 1200) clock.invalidate();
      rt.lapPlace[0] = sM;
      rt.lapPlace[1] = 0;
      rt.placeOnLap();
      if (blade.shown.currentSector === 2 && blade.shown.sectorTimesMs[0] > 0) sectorSeen++;
    }
    const what = cut ? "a lap that doesn't count" : "a lap that counts";
    check(`${what}: the clock timed it`, clock.lastLapTimeMs !== null && Math.abs(clock.lastLapTimeMs - 60_000) < 40, `${clock.lastLapTimeMs}`);
    for (const [name, on] of [["Blade", blade], ["the other layouts", whole]] as const) {
      check(`${what}, ${name}: LAST shows it`, on.shown.lastLapTimeMs === clock.lastLapTimeMs, `${on.shown.lastLapTimeMs}`);
      check(`${what}, ${name}: BEST`, on.shown.bestLapTimeMs === (cut ? null : clock.lastLapTimeMs), `${on.shown.bestLapTimeMs}`);
      check(`${what}, ${name}: marked`, on.shown.lastLapValid === !cut);
    }
    check(`${what}: the first sector's time was up while the second ran`, sectorSeen > 60, `${sectorSeen}`);
    check(`${what}: Blade's layer rendered for what it lays out only`, blade.renders > 3 && blade.renders < 20, `${blade.renders}`);
  }
});

run("every layout that renders whole gets each reading as an object of its own", () => {
  const { rt, frame, buf } = rig();
  const fv = new HudFrameView(buf, 0);
  const whole = shell(rt, rt.commit);
  const speeds = new Set<number>();
  let mixed = 0;
  let kept: CarTelemetry | null = null;
  let keptTemp = 0;
  for (let k = 1; k <= 120; k++) {
    fv.set(F.speed_kmh, k);
    frame();
    speeds.add(whole.shown.speedKmh);
    if (rt.commit() !== rt.commit()) mixed++;
    if (k === 60) {
      kept = whole.shown;
      keptTemp = kept.tireTempsC[0];
    }
  }
  check("two seconds: 56 to 62 renders (30 Hz), each with its own speed", whole.renders >= 56 && whole.renders <= 62 && speeds.size >= 56, `${whole.renders}, ${speeds.size}`);
  check("read twice between two readings: the same object (React asks for that)", mixed === 0, `${mixed}`);
  check("a reading React holds is not written into", kept !== null && kept.speedKmh === 59 && kept.tireTempsC[0] === keptTemp && kept.tireTempsC !== rt.getSnapshot().tireTempsC, `${kept?.speedKmh}`);
});

run("before the fix: the layer handed the mirror itself never renders again (LAST stayed at -:--.---)", () => {
  const { rt, page, frame } = rig();
  page.race = racing({});
  frame();
  const was = shell(rt, createHudStructGate(rt.getSnapshot, rt.version));
  const whole = shell(rt, rt.getSnapshot);
  for (let k = 0; k < 60; k++) {
    page.race = racing({ lap: 2 });
    frame();
  }
  check("without `commit` React sees one object and renders nothing: why the store must have one", was.renders === 0 && whole.renders === 0, `${was.renders}, ${whole.renders}`);
});

run("before the fix: a gate by object alone never reads the mirror again (the build 11 behaviour)", () => {
  const { rt, page, frame } = rig();
  const byObject = { subscribe: rt.subscribe, getSnapshot: rt.getSnapshot };
  const read = createGateReader(byObject, () => LIVE_KEYS);
  page.race = { phase: "lights", lightsOn: 1 } as RaceStatus;
  frame();
  const v0 = read();
  for (let k = 0; k < 60; k++) {
    page.race = { phase: "lights", lightsOn: 2 } as RaceStatus;
    frame();
  }
  check("without `version` the count is stuck: why the store must carry one", read() === v0);
});

run("the HUD hands React the commits, for its shared layer and for a panel of its own", () => {
  const hud = readFileSync(new URL("../F1TelemetryHud.tsx", import.meta.url), "utf8");
  check("a layout that renders whole reads `commit`", hud.includes("telemetrySource?.commit ?? telemetrySource?.getSnapshot"));
  check("the struct gate is given it", /createHudStructGate\([^;]*telemetrySource\?\.commit\)/.test(hud));
  const panels = readFileSync(new URL("./hot-hud.tsx", import.meta.url), "utf8");
  check("a gated panel draws from it", panels.includes("(source.commit ?? source.getSnapshot)()"));
});

run("no HUD hook is keyed on the telemetry object itself (it is one object, updated in place, under V4)", () => {
  // Build 11's MFD: the Relative sheet memoised on `t` kept its first reading all race ("No cars on track", or frozen
  // gaps) and the lap history's effect on `t` never recorded a lap. A hook's dependency list that starts with the bare
  // telemetry object is the same mistake; key on the fields read (or run each render) instead
  const root = new URL("./", import.meta.url).pathname;
  const files: string[] = [new URL("../F1TelemetryHud.tsx", import.meta.url).pathname];
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const f = join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.tsx?$/.test(e.name) && !/-test\.tsx?$/.test(e.name)) files.push(f);
    }
  };
  walk(root);
  const bad: string[] = [];
  const deps = /\[\s*(t|telemetry|snapshot|liveSnapshot)\s*(,[^\]]*)?\]\s*\)/g;
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(deps)) {
      // Only a hook's dependency list: the nearest call opened before it is a React hook's
      const before = src.slice(Math.max(0, m.index - 4000), m.index);
      const lastHook = Math.max(before.lastIndexOf("useMemo("), before.lastIndexOf("useEffect("), before.lastIndexOf("useCallback("), before.lastIndexOf("useLayoutEffect("));
      const lastFn = Math.max(before.lastIndexOf("\nexport function "), before.lastIndexOf("\nfunction "), before.lastIndexOf("\nconst "));
      if (lastHook > -1 && lastHook > lastFn) bad.push(`${f.slice(root.length)}:${src.slice(0, m.index).split("\n").length}`);
    }
  }
  check(`${files.length} HUD files: none`, bad.length === 0, bad.join(" "));
});

console.log(`\n${failures === 0 ? `All ${checks} checks passed.` : `${failures} of ${checks} checks failed.`}`);
process.exit(failures === 0 ? 0 : 1);
