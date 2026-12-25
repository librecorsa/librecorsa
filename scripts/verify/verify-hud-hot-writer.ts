/**
 * The Zero-React hot-value HUD, headlessly: the writer that keeps the driving numbers (hot-hud-writer.ts), the layer
 * gate that decides when the shared HUD renders at all (hud-struct.ts), and the two layouts it drives (Blade and the
 * Phone HUD) drawn for real through react-dom/server.
 *
 * What it holds to:
 *  - a field's target is a leaf's own text, class, style property or attribute. A CSS custom property is refused: one
 *    set on a shared HUD ancestor made the browser re-resolve every rule under it (21.3 ms against 2.46 ms at a sixth
 *    of this machine's speed), which is the whole reason the writer exists;
 *  - every field is dirty-checked on its own, so a tick that moved one reading writes one property and reads the rest;
 *  - what React draws from a field and what the writer writes into the same node are the same thing, for every kind of
 *    target and for a cleared value;
 *  - a commit that only moved the driving numbers hands the shared layer the telemetry it is already holding, so
 *    `useSyncExternalStore` has nothing to render — while a lap, a sector, a phase, a flag, a penalty, a pit stop, a
 *    hit or a drive-mode change hands it the new one;
 *  - the layouts read their numbers from the live context and everything else from the held telemetry: Blade and the
 *    Phone HUD, held at the last structural commit with the writer at the newest telemetry, draw exactly what a full
 *    render of the newest telemetry draws, character for character;
 *  - every other layout stays off the hot path.
 *
 *   npx tsx scripts/verify/verify-hud-hot-writer.ts
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join } from "node:path";

// The layouts reach a CSS module that only a bundler loads; under tsx it only has to resolve to something
const req = createRequire(join(import.meta.dirname, "verify-hud-hot-writer.ts"));
(req as unknown as { extensions: Record<string, (m: { exports: unknown }) => void> }).extensions[".css"] = (m) => {
  m.exports = { default: "" };
};

import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LapDeltaTracker } from "../../src/lib/sim/lap-delta";
import { HUD_PRESETS } from "../../src/lib/settings/hud-layouts";
import {
  HotHudWriter,
  HudLiveDerived,
  applyHotField,
  assertHotTarget,
  hotPlanOf,
  hotText,
  type HotCtx,
  type HotField,
  type HotNode,
  type HotTelemetrySource,
  type HotValue,
} from "../../src/components/hud/hot-hud-writer";
import { HudShellStructWatch, createHudStructGate, hotHudLayout } from "../../src/components/hud/hud-struct";
import { HotEl, HotHudProvider, LIVE_KEYS, keysMoved, type HotLayer } from "../../src/components/hud/hot-hud";
import type { HudMap } from "../../src/components/hud/styles/hud-style-parts";
import type { CarTelemetry } from "../../src/types/f1";

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push(name);
    const text = error instanceof Error ? (error.message.split("\n").slice(0, 8).join("\n      ") ?? "") : String(error);
    console.log(`FAIL  ${name}\n      ${text}`);
  }
}
const section = (title: string) => console.log(`\n${title}`);

/* ------------------------------------------------------------------------------------------------- stand-ins */

/** A leaf node as the writer sees one, counting every property it actually writes */
class FakeNode implements HotNode {
  private text: string | null = null;
  readonly attrs = new Map<string, string>();
  readonly css = new Map<string, string>();
  writes = 0;
  get textContent(): string | null {
    return this.text;
  }
  set textContent(value: string | null) {
    this.text = value;
    this.writes++;
  }
  readonly style = {
    setProperty: (property: string, value: string) => {
      this.css.set(property, value);
      this.writes++;
    },
    removeProperty: (property: string) => {
      this.css.delete(property);
      this.writes++;
    },
  };
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    this.writes++;
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name);
    this.writes++;
  }
}

/** The telemetry store, as the drive hands it to the HUD */
function store(first: CarTelemetry) {
  let current = first;
  const listeners = new Set<() => void>();
  const source: HotTelemetrySource = {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => current,
  };
  return {
    source,
    push(t: CarTelemetry) {
      current = t;
      for (const listener of listeners) listener();
    },
  };
}

const fields = (...list: HotField[]): { current: readonly HotField[] } => ({ current: list });

/* ----------------------------------------------------------------------------------- a car to read, lap after lap */

const MAP: HudMap = {
  w: 100,
  h: 100,
  points: [
    [10, 10],
    [80, 20],
    [90, 70],
    [20, 85],
  ],
  path: "M10 10 L80 20 L90 70 L20 85 Z",
  sectorPaths: ["M10 10 L80 20", "M80 20 L90 70", "M90 70 L20 85"],
  lengthM: 4000,
  unitsPerM: 0.02,
  originX: 0,
  originZ: 0,
};

function tele(over: Partial<CarTelemetry> = {}): CarTelemetry {
  return {
    speedKmh: 248,
    rpm: 11_200,
    gear: 6,
    throttle: 0.9,
    brake: 0,
    steering: 0.1,
    clutch: 1,
    gLat: 0.4,
    gLong: -0.2,
    drsAvailable: false,
    ersBatteryPercent: 68,
    ersDeployRemainingMj: 2,
    ersHarvestRemainingMj: 2,
    mgukPowerKw: 40,
    tireTempsC: [88, 91, 86, 89],
    tireBandTempsC: [
      [86, 88, 90],
      [92, 90, 88],
      [84, 86, 88],
      [90, 88, 86],
    ],
    tireWearPct: [22, 24, 19, 21],
    tireOptimalTempC: [70, 90],
    tireCompound: "soft",
    tireGripFactor: [1, 1, 1, 1],
    brakeTempsC: [420, 420, 390, 390],
    wheelSlipRatios: [0, 0, 0, 0],
    wheelSlipAnglesDeg: [0, 0, 0, 0],
    wheelLoadsN: [3500, 3500, 4200, 4200],
    fuelKg: 35,
    lapCount: 3,
    currentLapTimeMs: 84_321,
    lastLapTimeMs: 112_450,
    bestLapTimeMs: 111_800,
    lastLapValid: true,
    lapValid: true,
    onTrack: true,
    offTrack: false,
    surface: "asphalt",
    currentSector: 2,
    sectorTimesMs: [31_000, null, null],
    bestSectorTimesMs: [30_500, 38_000, 42_000],
    optimalLapTimeMs: 110_500,
    trackDistanceM: 1200,
    trackProgress: 0.3,
    runId: 1,
    liveTuner: { tcLevel: 5, tc2Level: 7, tcSlipAngleLevel: 10, absLevel: 6, brakeBiasPct: 56, engineMap: 1, ersMode: "RAC" },
    peers: [],
    radar: [],
    ...over,
  } as unknown as CarTelemetry;
}

/** The same car a few hundredths of a second later: only driving numbers moved */
function later(t: CarTelemetry, step = 1): CarTelemetry {
  return tele({
    ...t,
    speedKmh: 248 + step * 0.7,
    rpm: 11_200 + step * 23,
    throttle: Math.min(1, 0.9 + step * 0.002),
    brake: 0,
    steering: 0.1 + step * 0.001,
    currentLapTimeMs: 84_321 + step * 33,
    trackDistanceM: 1200 + step * 2.3,
    trackProgress: 0.3 + step * 0.000_575,
    fuelKg: 35 - step * 0.002,
    ersBatteryPercent: 68 - step * 0.01,
    tireTempsC: [88 + step * 0.01, 91, 86, 89],
    brakeTempsC: [420 + step * 0.5, 420, 390, 390],
    gLat: 0.4 + step * 0.01,
  } as Partial<CarTelemetry>);
}

/* ------------------------------------------------------------------------------------- 1. what a field may write */

section("A field's target");

check("a leaf's text, class, style property and attribute are the four targets", () => {
  assert.deepEqual(assertHotTarget("text"), { kind: 0, name: "" });
  assert.deepEqual(assertHotTarget("class"), { kind: 1, name: "" });
  assert.deepEqual(assertHotTarget("style:background-color"), { kind: 2, name: "background-color" });
  assert.deepEqual(assertHotTarget("attr:aria-label"), { kind: 3, name: "aria-label" });
});

check("a custom property is refused: it is what made the style recalc cost 21 ms", () => {
  assert.throws(() => assertHotTarget("style:--lc-speed"), /custom property/);
  assert.throws(() => assertHotTarget("style:--x"), /custom property/);
});

check("a target with nothing to write, and class or style smuggled through attr:, are refused", () => {
  assert.throws(() => assertHotTarget("style:"), /no style property/);
  assert.throws(() => assertHotTarget("attr:"), /no attribute name/);
  assert.throws(() => assertHotTarget("attr:style"), /use "style/);
  assert.throws(() => assertHotTarget("attr:class"), /use "class"/);
  assert.throws(() => assertHotTarget("colour" as never), /unknown target/);
});

check("a target is split once and kept", () => {
  assert.equal(hotPlanOf("style:color"), hotPlanOf("style:color"));
  assert.notEqual(hotPlanOf("style:color"), hotPlanOf("style:background-color"));
});

check("a cleared value writes nothing, as React renders null", () => {
  assert.equal(hotText(null), "");
  assert.equal(hotText(undefined), "");
  assert.equal(hotText(0), "0");
  assert.equal(hotText(""), "");
  assert.equal(hotText("P3"), "P3");
});

/* --------------------------------------------------------------------------------- 2. one field at a time, dirty */

section("Per-field dirty checking");

check("a tick that moved one reading writes one property and leaves the rest alone", () => {
  const first = tele();
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const node = new FakeNode();
  writer.bind(
    node,
    fields(
      { to: "text", read: (c) => Math.round(c.t.speedKmh) },
      { to: "class", read: (c) => (c.t.gear < 0 ? "rev" : "fwd") },
      { to: "style:transform", read: (c) => `scaleX(${c.t.throttle.toFixed(2)})` },
      { to: "attr:aria-label", read: (c) => `gear ${c.t.gear}` },
    ),
  );
  writer.attach(feed.source);
  const afterFirst = { writes: writer.stats.writes, node: node.writes };
  assert.equal(node.textContent, "248");
  assert.equal(node.attrs.get("class"), "fwd");
  assert.equal(node.css.get("transform"), "scaleX(0.90)");
  assert.equal(node.attrs.get("aria-label"), "gear 6");

  // The very same commit again: nothing moved, nothing is written
  feed.push(first);
  assert.equal(writer.stats.writes, afterFirst.writes, "a repeated commit wrote something");
  assert.equal(node.writes, afterFirst.node);

  // A new commit that only moved the speed: one write, four reads
  const reads = writer.stats.reads;
  feed.push(tele({ speedKmh: 251.4 }));
  assert.equal(writer.stats.writes - afterFirst.writes, 1, "a moved speed wrote more than the speed");
  assert.equal(writer.stats.reads - reads, 4, "every field is read, only the moved one written");
  assert.equal(node.textContent, "251");
  assert.equal(node.css.get("transform"), "scaleX(0.90)");
});

check("a reading that rounds to the same value is not a change", () => {
  const first = tele({ speedKmh: 248.1 });
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const node = new FakeNode();
  writer.bind(node, fields({ to: "text", read: (c) => Math.round(c.t.speedKmh) }));
  writer.attach(feed.source);
  const was = writer.stats.writes;
  for (let i = 0; i < 12; i++) feed.push(tele({ speedKmh: 248.1 + i * 0.01 }));
  assert.equal(writer.stats.writes, was, "a speed that still reads 248 was written again");
  assert.equal(node.textContent, "248");
});

check("a cleared value removes the style property or the attribute, and once only", () => {
  const first = tele({ offTrack: true });
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const node = new FakeNode();
  writer.bind(
    node,
    fields(
      { to: "style:background-color", read: (c) => (c.t.offTrack ? "#0f0" : null) },
      { to: "attr:title", read: (c) => (c.t.offTrack ? "Off track" : null) },
    ),
  );
  writer.attach(feed.source);
  assert.equal(node.css.get("background-color"), "#0f0");
  assert.equal(node.attrs.get("title"), "Off track");
  feed.push(tele({ offTrack: false }));
  assert.equal(node.css.has("background-color"), false);
  assert.equal(node.attrs.has("title"), false);
  const was = node.writes;
  feed.push(tele({ offTrack: false }));
  assert.equal(node.writes, was, "a value that is still cleared was cleared again");
});

check("a whole lap at 30 Hz writes only what moved", () => {
  const first = tele();
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const speed = new FakeNode();
  const gear = new FakeNode();
  const flag = new FakeNode();
  writer.bind(speed, fields({ to: "text", read: (c) => Math.round(c.t.speedKmh) }));
  writer.bind(gear, fields({ to: "text", read: (c) => String(c.t.gear) }));
  writer.bind(flag, fields({ to: "class", read: (c) => (c.t.race?.yellow ? "yellow" : "green") }));
  writer.attach(feed.source);
  for (let i = 1; i <= 900; i++) feed.push(later(first, i));
  assert.equal(writer.stats.ticks, 901);
  assert.equal(gear.writes, 1, "the gear never moved and was written again");
  assert.equal(flag.writes, 1, "the flag never moved and was written again");
  assert.ok(speed.writes > 100 && speed.writes <= 901, `the speed was written ${speed.writes} times`);
  assert.ok(writer.stats.writes < writer.stats.reads / 2, `${writer.stats.writes} writes for ${writer.stats.reads} reads`);
});

check("a leaf that goes lets go of the writer", () => {
  const first = tele();
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const a = new FakeNode();
  const b = new FakeNode();
  const c = new FakeNode();
  const offA = writer.bind(a, fields({ to: "text", read: (x) => Math.round(x.t.speedKmh) }));
  writer.bind(b, fields({ to: "text", read: (x) => Math.round(x.t.speedKmh) }));
  const offC = writer.bind(c, fields({ to: "text", read: (x) => Math.round(x.t.speedKmh) }));
  writer.attach(feed.source);
  offA();
  offC();
  feed.push(tele({ speedKmh: 300 }));
  assert.equal(a.textContent, "248", "a leaf that went on being written");
  assert.equal(c.textContent, "248");
  assert.equal(b.textContent, "300", "the leaf between two that went stopped being written");
});

check("something that keeps a buffer of its own is handed every commit, and never asks for a render", () => {
  const first = tele();
  const feed = store(first);
  const writer = new HotHudWriter(first);
  const seen: number[] = [];
  const off = writer.onTick((c) => seen.push(c.t.throttle));
  writer.attach(feed.source);
  for (let i = 1; i <= 50; i++) feed.push(later(first, i));
  assert.equal(seen.length, 51, "the input trace missed a commit");
  assert.equal(writer.stats.renders, 0, "feeding a buffer asked React for a render");
  off();
  feed.push(tele({ throttle: 0 }));
  assert.equal(seen.length, 51, "it went on being fed after it was taken off");
});

check("a watched part is told only when its own readings move", () => {
  const first = tele();
  const feed = store(first);
  const writer = new HotHudWriter(first);
  let told = 0;
  writer.watch({ current: (c) => [c.t.gear < 0] }, () => told++);
  writer.attach(feed.source);
  for (let i = 1; i <= 100; i++) feed.push(later(first, i));
  assert.equal(told, 0, "a part was rendered on a tick that left its readings alone");
  feed.push(tele({ gear: -1 }));
  assert.equal(told, 1);
  feed.push(tele({ gear: -1, speedKmh: 12 }));
  assert.equal(told, 1);
  assert.equal(writer.stats.renders, 1);
});

/* --------------------------------------------------------------- 3. React draws what the writer writes */

section("What React draws and what the writer writes");

/** The one element React rendered, as its tag, text and attributes (style parsed out) */
function drawn(markup: string): { tag: string; text: string; attrs: Map<string, string>; css: Map<string, string> } {
  const shape = /^<([a-z]+)((?:\s[^>]*)?)>([\s\S]*)<\/\1>$/.exec(markup);
  assert.ok(shape, `not one element: ${markup}`);
  const attrs = new Map<string, string>();
  const css = new Map<string, string>();
  for (const [, name, value] of shape[2].matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) {
    if (name === "style") {
      for (const rule of value.split(";")) {
        if (!rule) continue;
        const at = rule.indexOf(":");
        css.set(rule.slice(0, at).trim(), rule.slice(at + 1).trim());
      }
    } else attrs.set(name, value);
  }
  return { tag: shape[1], text: shape[3], attrs, css };
}

/** The same fields through both paths: React's render of the leaf, and the writer's writes into one */
function bothWays(list: readonly HotField[], ctx: HotCtx): { react: ReturnType<typeof drawn>; node: FakeNode } {
  const layer: HotLayer = { writer: null, ctx };
  const react = drawn(renderToStaticMarkup(React.createElement(HotHudProvider, { value: layer }, React.createElement(HotEl, { fields: list }))));
  const node = new FakeNode();
  for (const field of list) applyHotField(node, hotPlanOf(field.to), field.read(ctx));
  return { react, node };
}

const CTX = (t: CarTelemetry, over: Partial<HotCtx> = {}): HotCtx => ({ t, deltaS: -0.42, lapInvalid: false, ersState: "deploy", ...over });

check("every kind of target reads the same through React and through the writer", () => {
  const list: readonly HotField[] = [
    { to: "text", read: (c) => Math.round(c.t.speedKmh) },
    { to: "class", read: (c) => `lc-disp ${c.lapInvalid ? "text-lc-loss" : "text-lc-chalk"}` },
    { to: "style:background-color", read: () => "#ff8800" },
    { to: "style:transform", read: (c) => `scaleX(${c.t.throttle.toFixed(3)})` },
    { to: "style:width", read: (c) => `${c.t.ersBatteryPercent}%` },
    { to: "attr:aria-label", read: (c) => `gear ${c.t.gear}` },
    { to: "attr:aria-valuenow", read: (c) => Math.round(c.t.brake * 100) },
    { to: "attr:cx", read: (c) => c.t.trackProgress * 100 },
  ];
  const { react, node } = bothWays(list, CTX(tele()));
  assert.equal(react.text, node.textContent);
  assert.equal(react.attrs.get("class"), node.attrs.get("class"));
  for (const [name, value] of node.css) assert.equal(react.css.get(name), value, `style ${name}`);
  assert.equal(react.css.size, node.css.size);
  for (const [name, value] of node.attrs) if (name !== "class") assert.equal(react.attrs.get(name), value, `attribute ${name}`);
});

check("a cleared value leaves nothing behind on either path", () => {
  const list: readonly HotField[] = [
    { to: "text", read: () => null },
    { to: "style:display", read: () => null },
    { to: "style:color", read: () => undefined },
    { to: "attr:title", read: () => null },
  ];
  const { react, node } = bothWays(list, CTX(tele()));
  assert.equal(react.text, "");
  assert.equal(node.textContent, "");
  assert.equal(node.css.size, 0);
  assert.equal(react.css.size, 0);
  assert.equal(react.attrs.has("title"), false);
  assert.equal(node.attrs.has("title"), false);
});

check("a number writes the same text on either path", () => {
  for (const value of [0, -1, 248, 0.5, 1e-7] as const) {
    const { react, node } = bothWays([{ to: "text", read: () => value }], CTX(tele()));
    assert.equal(node.textContent, String(value));
    assert.equal(react.text, String(value));
  }
});

/* ------------------------------------------------------------------- 4. the readings that are not plain fields */

section("The live readings a layout derives");

check("the delta comes from the HUD's own tracker, and an out-lap has none", () => {
  const derived = new HudLiveDerived();
  const tracker = new LapDeltaTracker(4000);
  derived.useTracker(tracker);
  derived.update(tele(), 0);
  assert.equal(derived.deltaS, null, "a lap with no best lap behind it has no delta");
  derived.update(tele({ outLap: true } as Partial<CarTelemetry>), 0);
  assert.equal(derived.deltaS, null);
});

check("a cut lap stays red until the lap after it, exactly as the hook kept it", () => {
  const derived = new HudLiveDerived();
  // No physics verdict: the HUD's own cut
  const raw = (over: Partial<CarTelemetry>) => tele({ lapInvalid: undefined, trackLimits: undefined, ...over } as Partial<CarTelemetry>);
  derived.update(raw({ offTrack: false }), 0);
  assert.equal(derived.lapInvalid, false);
  derived.update(raw({ offTrack: true, currentLapTimeMs: 20_000 }), 0);
  assert.equal(derived.lapInvalid, true, "a car off the track reads cut at once");
  derived.update(raw({ offTrack: false, currentLapTimeMs: 21_000 }), 0);
  assert.equal(derived.lapInvalid, true, "the cut stands for the rest of the lap");
  derived.update(raw({ offTrack: false, lapCount: 4, currentLapTimeMs: 400 }), 0);
  assert.equal(derived.lapInvalid, false, "the next lap starts clean");
});

check("a physics that judges its own track limits is the verdict", () => {
  const derived = new HudLiveDerived();
  const judged = (invalid: boolean) =>
    tele({ lapInvalid: invalid, trackLimits: { totalStrikes: 1, warnings: 0, strikesPerPenalty: 3, penaltyS: 5 } } as unknown as Partial<CarTelemetry>);
  derived.update(judged(true), 0);
  assert.equal(derived.lapInvalid, true);
  derived.update(judged(false), 0);
  assert.equal(derived.lapInvalid, false, "the physics cleared the lap and the HUD held on to a cut");
});

check("the energy word shows at once and then holds, so one frame never flickers it", () => {
  const derived = new HudLiveDerived();
  const deploy = tele({ mgukPowerKw: 120 });
  const harvest = tele({ mgukPowerKw: -60 });
  derived.update(deploy, 0);
  const first = derived.ersState;
  assert.notEqual(first, "neutral", "the first reading waited");
  derived.update(harvest, 10);
  assert.equal(derived.ersState, first, "the word turned over on one frame");
  derived.update(harvest, 300);
  assert.notEqual(derived.ersState, first, "the word never turned over");
  derived.reset();
  assert.equal(derived.ersState, "neutral");
});

/* ------------------------------------------------------- 5. when the shared layer renders, and when it does not */

section("The shared layer's gate");

check("a lap's worth of pure driving commits hands the layer the telemetry it is holding", () => {
  const first = tele();
  let current = first;
  const gate = createHudStructGate(() => current);
  const held = gate();
  assert.equal(held, first);
  const seen = new Set([held]);
  for (let i = 1; i <= 900; i++) {
    current = later(first, i);
    // React reads the snapshot more than once a render: the same commit must always give the same answer
    seen.add(gate());
    seen.add(gate());
  }
  assert.equal(seen.size, 1, `the layer was handed ${seen.size} different commits in 900 driving ticks`);
});

/** Every structural reading, each moved on its own from the same car */
const BASE = tele({
  race: {
    phase: "racing",
    lightsOn: 0,
    lap: 3,
    totalLaps: 12,
    position: 4,
    fieldSize: 20,
    standings: [],
    timeLeftS: 600,
    damage: { overall: 0.1, front: 0, rear: 0, left: 0, right: 0, suspension: [0, 0, 0, 0], punctured: [false, false, false, false], terminal: false, steerPull: 0 },
  },
  trackLimits: { totalStrikes: 1, warnings: 0, strikesPerPenalty: 3, penaltyS: 5 },
  lapInvalid: false,
} as unknown as Partial<CarTelemetry>);

type Mut = Record<string, unknown>;
const MOVES: ReadonlyArray<readonly [string, (t: Mut) => void]> = [
  ["a lap completing", (t) => ((t.lapCount as number) = 4)],
  ["a sector completing", (t) => ((t.currentSector as number) = 3)],
  ["the last lap's time", (t) => ((t.lastLapTimeMs as number) = 110_900)],
  ["the last lap's verdict", (t) => ((t.lastLapValid as boolean) = false)],
  ["a new run", (t) => ((t.runId as number) = 2)],
  ["the out-lap ending", (t) => ((t.outLap as boolean) = true)],
  ["a wheel off the track", (t) => ((t.offTrack as boolean) = true)],
  ["the lap being deleted", (t) => ((t.lapInvalid as boolean) = true)],
  ["the autopilot taking over", (t) => ((t.aiAutopilot as boolean) = true)],
  ["the car coming to a stop (the touch pads offer reverse)", (t) => ((t.speedKmh as number) = 2)],
  ["reverse", (t) => ((t.gear as number) = -1)],
  ["a strike for track limits", (t) => ((t.trackLimits as Mut).totalStrikes = 2)],
  ["a penalty's length", (t) => ((t.trackLimits as Mut).penaltyS = 10)],
  ["a drive mode", (t) => ((t.liveTuner as Mut).driveMode = "sport")],
  ["ABS being taken away", (t) => ((t.liveTuner as Mut).absAllowed = false)],
  ["a pit stop starting", (t) => (t.pit = { phase: "entry" })],
  ["the start gantry", (t) => (t.start = { phase: "lights" })],
  ["the start notice", (t) => (t.startNotice = { leftS: 9 })],
  ["a car coming within radar range", (t) => ((t.radar as unknown[]).push({ x: 1, z: 2, yaw: 0, color: "#fff" }))],
  ["a hit", (t) => (((t.race as Mut).damage as Mut).front = 0.4)],
  ["a puncture", (t) => ((((t.race as Mut).damage as Mut).punctured as boolean[])[0] = true)],
  ["the race's phase", (t) => ((t.race as Mut).phase = "finished")],
  ["a place changing", (t) => ((t.race as Mut).position = 3)],
  ["a yellow flag", (t) => ((t.race as Mut).yellow = true)],
  ["a blue flag", (t) => ((t.race as Mut).blueFlag = true)],
  ["the virtual safety car", (t) => ((t.race as Mut).vsc = { phase: "running", deltaS: 0.2 })],
  ["a race-control message", (t) => ((t.race as Mut).raceControl = [{ id: 3, kind: "warning", text: "Track limits" }])],
  ["a second of a timed race", (t) => ((t.race as Mut).timeLeftS = 598.9)],
  ["the standings arriving", (t) => ((t.race as Mut).standings = [{ position: 1 }])],
  ["the results", (t) => ((t.race as Mut).results = [{ isPlayer: true, position: 4, finishTimeS: 1811 }])],
];

check("every structural reading, moved on its own, hands the layer the new commit", () => {
  const missed: string[] = [];
  for (const [name, move] of MOVES) {
    const watch = new HudShellStructWatch();
    assert.equal(watch.changed(BASE), true, "the first commit must render");
    assert.equal(watch.changed(BASE), false, `${name}: the same commit rendered again`);
    const next = structuredClone(BASE) as unknown as Mut;
    move(next);
    if (!watch.changed(next as unknown as CarTelemetry)) missed.push(name);
  }
  assert.equal(missed.length, 0, `the layer would not have rendered for: ${missed.join(", ")}`);
});

check("a commit that moved only the driving numbers is silent, deep in a race", () => {
  const watch = new HudShellStructWatch();
  watch.changed(BASE);
  for (let i = 1; i <= 300; i++) {
    const next = structuredClone(BASE) as unknown as Mut;
    const moved = later(BASE, i) as unknown as Mut;
    for (const key of ["speedKmh", "rpm", "throttle", "steering", "currentLapTimeMs", "trackDistanceM", "trackProgress", "fuelKg", "ersBatteryPercent", "tireTempsC", "brakeTempsC", "gLat"]) {
      next[key] = moved[key];
    }
    assert.equal(watch.changed(next as unknown as CarTelemetry), false, `tick ${i} rendered the whole layer`);
  }
});

/**
 * The race's status is built again on every commit: a new race object, a new race-control feed of new messages, a new
 * classification, a new damage reading, a new drive-mode list (`raceControlFeed`, `classify`, `electricDriveModes`).
 * A layer that compared any of those by identity would render thirty times a second for the whole race.
 */
function freshRace(over: { message?: number; finished?: number; mode?: number } = {}): CarTelemetry {
  const message = over.message ?? 7;
  const finished = over.finished ?? 2;
  const mode = over.mode ?? 1;
  return tele({
    liveTuner: { tcLevel: 5, absLevel: 6, brakeBiasPct: 56, engineMap: 1, ersMode: "RAC", driveMode: mode, driveModes: ["Road", "Sport", "Race"] },
    race: {
      phase: "racing",
      lightsOn: 0,
      lap: 3,
      totalLaps: 12,
      position: 4,
      fieldSize: 20,
      standings: [{ position: 1, driverCode: "KEA", isPlayer: false }, { position: 4, driverCode: "YOU", isPlayer: true }],
      raceControl: [
        { id: message - 1, kind: "yellow", text: "Yellow flag" },
        { id: message, kind: "investigation", text: "Car 4 under investigation" },
      ],
      results: Array.from({ length: finished }, (_, i) => ({ position: i + 1, driverCode: `C${i}`, isPlayer: false, finishTimeS: 1800 + i * 3 })),
      vsc: { phase: "deployed", deltaS: 0.4, graceS: 2, speedKmh: 120 },
      damage: { overall: 0.1, front: 0.05, rear: 0, left: 0, right: 0, suspension: [0, 0, 0, 0], punctured: [false, false, false, false], terminal: false, steerPull: 0 },
    },
  } as unknown as Partial<CarTelemetry>);
}

check("the race status being built again every commit never renders the layer by itself", () => {
  const watch = new HudShellStructWatch();
  watch.changed(freshRace());
  for (let i = 1; i <= 300; i++) {
    assert.equal(watch.changed(freshRace()), false, `tick ${i}: a race the sim rebuilt rendered the whole layer`);
  }
  // …and what the rebuilt objects actually say still reaches it
  assert.equal(watch.changed(freshRace({ message: 8 })), true, "a new race-control message");
  assert.equal(watch.changed(freshRace({ message: 8, finished: 3 })), true, "a car reaching the flag");
  assert.equal(watch.changed(freshRace({ message: 8, finished: 3, mode: 2 })), true, "the drive mode the player picked");
});

check("a second of a timed race moves the layer once a second, not thirty times", () => {
  const watch = new HudShellStructWatch();
  const at = (seconds: number) => {
    const next = structuredClone(BASE) as unknown as Mut;
    ((next.race as Mut).timeLeftS as number) = seconds;
    return next as unknown as CarTelemetry;
  };
  watch.changed(at(600));
  let rendered = 0;
  for (let tick = 1; tick <= 90; tick++) if (watch.changed(at(600 - tick / 30))) rendered++;
  assert.equal(rendered, 3, `${rendered} renders over three seconds of a timed race`);
});

/** A rolling start's formation lap, `tick` commits in: its reading built again each time, the line coming closer */
const formation = (tick: number, stage: "formation" | "ready" | "countdown", countdown?: 3 | 2 | 1): CarTelemetry => {
  const next = structuredClone(BASE) as unknown as Mut;
  (next.race as Mut).rollingFormation = { paceMs: 22.2, stage, ...(countdown ? { countdown } : {}), limiterActive: tick % 2 === 0, distanceToLineM: 900 - tick * 0.7 };
  return next as unknown as CarTelemetry;
};

check("a formation lap moves the layer for its stages and its countdown, not on every commit", () => {
  const watch = new HudShellStructWatch();
  watch.changed(BASE);
  const rendered: string[] = [];
  let tick = 0;
  const stages: ["formation" | "ready" | "countdown", (3 | 2 | 1)?][] = [["formation"], ["ready"], ["countdown", 3], ["countdown", 2], ["countdown", 1]];
  for (const [stage, count] of stages) {
    let renders = 0;
    for (let i = 0; i < 90; i++) if (watch.changed(formation(tick++, stage, count))) renders++;
    rendered.push(`${stage}${count ?? ""}:${renders}`);
  }
  assert.equal(rendered.join(" "), "formation:1 ready:1 countdown3:1 countdown2:1 countdown1:1");
  assert.equal(watch.changed(BASE), true, "the green");
});

check("only Blade and the Phone HUD are on the hot path", () => {
  assert.equal(hotHudLayout("blade", false), true);
  for (const preset of HUD_PRESETS) {
    if (preset === "blade") continue;
    assert.equal(hotHudLayout(preset, false), false, `${preset} was put on the hot path`);
    assert.equal(hotHudLayout(preset, true), true, `${preset} on a phone must draw the Phone HUD`);
  }
});

/* ------------------------------------------------------------- 6. the panels that render, watching what they show */

section("The panels that watch themselves");

check("a panel renders when its own readings move, and on every commit when it says so", () => {
  assert.equal(keysMoved(null, [1]), true, "a panel's first reading must render it");
  assert.equal(keysMoved([1, "a"], [1, "a"]), false);
  assert.equal(keysMoved([1], [1, 2]), true);
  assert.equal(keysMoved([Number.NaN], [Number.NaN]), false, "a reading that is not a number moved by itself");
  assert.equal(keysMoved([1], null), true, "a panel whose whole readout moves must render");
  assert.equal(keysMoved(null, null), true);
  assert.equal(LIVE_KEYS(tele()), null);
});

check("the radar renders on every commit with a car beside it, and never on an empty track", () => {
  const radarKeys = (t: CarTelemetry) => (t.radar && t.radar.length > 0 ? null : [0]);
  assert.deepEqual(radarKeys(tele()), [0], "an empty track must give the radar a reading that never moves");
  assert.equal(keysMoved([0], radarKeys(tele())), false, "an empty radar rendered on a driving tick");
  assert.equal(radarKeys(tele({ radar: [{ x: 1, z: 2, yaw: 0, color: "#fff" }] } as unknown as Partial<CarTelemetry>)), null, "a car beside the player must render the radar every commit");
});

/* --------------------------------------------------------------- 7. the two layouts, drawn for real */

section("Blade and the Phone HUD, drawn");

async function drawnLayouts(): Promise<void> {
  const { I18nProvider } = await import("../../src/i18n/I18nProvider");
  const { BladeHud } = await import("../../src/components/hud/styles/BladeHud");
  const { PhoneHud } = await import("../../src/components/hud/styles/PhoneHud");

  const draw = (Hud: React.FC<never>, props: Record<string, unknown>, layer: HotLayer | null): string => {
    const hud = React.createElement(Hud as React.FC<Record<string, unknown>>, props);
    const inner = layer ? React.createElement(HotHudProvider, { value: layer }, hud) : hud;
    return renderToStaticMarkup(React.createElement(I18nProvider, null, inner));
  };

  const A = tele();
  const B = later(A, 40);
  const settled = { map: MAP, revRange: [10_500, 11_800] as [number, number], compound: "soft" as const };

  for (const [name, Hud] of [
    ["Blade", BladeHud],
    ["the Phone HUD", PhoneHud],
  ] as const) {
    check(`${name}: a commit that only moved the driving numbers never renders the layout`, () => {
      const watch = new HudShellStructWatch();
      watch.changed(A);
      assert.equal(watch.changed(B), false, "the two commits used below are not a pure driving tick");
    });

    check(`${name}: held at the last structural commit, it draws what a full render of the newest telemetry draws`, () => {
      const feed = store(A);
      const writer = new HotHudWriter(A);
      writer.attach(feed.source);
      feed.push(B);
      const live = { deltaS: writer.ctx.deltaS, lapInvalid: writer.ctx.lapInvalid };
      // The layout holding the telemetry of the last structural commit, with the writer on the newest
      const held = draw(Hud as never, { ...settled, ...live, t: A }, { writer, ctx: writer.ctx });
      // The same layout rendering the newest telemetry outright, as it did before the hot layer
      const full = draw(Hud as never, { ...settled, ...live, t: B }, null);
      if (held !== full) {
        let at = 0;
        while (at < held.length && held[at] === full[at]) at++;
        assert.fail(`the two drawings part at ${at}:\n      held: …${held.slice(Math.max(0, at - 70), at + 70)}\n      full: …${full.slice(Math.max(0, at - 70), at + 70)}`);
      }
      writer.dispose();
    });

    check(`${name}: on a formation lap too, held at its stage's first commit`, () => {
      const first = formation(0, "formation");
      const newest = { ...later(first, 40), race: formation(40, "formation").race } as CarTelemetry;
      const feed = store(first);
      const writer = new HotHudWriter(first);
      writer.attach(feed.source);
      feed.push(newest);
      const live = { deltaS: writer.ctx.deltaS, lapInvalid: writer.ctx.lapInvalid };
      const held = draw(Hud as never, { ...settled, ...live, t: first }, { writer, ctx: writer.ctx });
      assert.equal(held, draw(Hud as never, { ...settled, ...live, t: newest }, null));
      writer.dispose();
    });

    check(`${name}: the driving numbers really are in the drawing (the check above is not an empty one)`, () => {
      const live = { deltaS: null, lapInvalid: false };
      const one = draw(Hud as never, { ...settled, ...live, t: A }, null);
      const two = draw(Hud as never, { ...settled, ...live, t: B }, null);
      assert.notEqual(one, two, "the two commits draw the same HUD: the check above proves nothing");
      assert.ok(one.includes(String(Math.round(A.speedKmh))), "the speed is not in the drawing");
      assert.ok(two.includes(String(Math.round(B.speedKmh))), "the newest speed is not in the drawing");
    });

    check(`${name}: with no writer at all it draws exactly the same HUD`, () => {
      const live = { deltaS: -0.42, lapInvalid: false };
      const cold = draw(Hud as never, { ...settled, ...live, t: B }, null);
      const feed = store(B);
      const writer = new HotHudWriter(B);
      writer.attach(feed.source);
      const hot = draw(Hud as never, { ...settled, ...live, t: B }, { writer, ctx: { ...writer.ctx, deltaS: live.deltaS, lapInvalid: live.lapInvalid } });
      assert.equal(hot, cold);
      writer.dispose();
    });
  }
}

drawnLayouts()
  .catch((error) => {
    failures.push("the layouts could not be drawn");
    console.log(`FAIL  the layouts could not be drawn\n      ${String(error instanceof Error ? error.stack : error)}`);
  })
  .finally(() => {
    console.log(`\n${passed} checks passed${failures.length ? `, ${failures.length} failed:\n  ${failures.join("\n  ")}` : ""}`);
    if (failures.length) process.exit(1);
  });
