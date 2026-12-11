/**
 * Regression suite for scoped HUD telemetry subscriptions and folded MultiPageMfd gating.
 * Runs real React 19 (createRoot + flushSync) in pure Node with a lightweight DOM shim:
 *   npx tsx scripts/verify/verify-hud-scoping-and-mfd.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

// Stub .css imports under tsx
const req = createRequire(join(process.cwd(), "scripts/verify/verify-hud-scoping-and-mfd.ts"));
(req as unknown as { extensions: Record<string, (m: { exports: unknown }) => void> }).extensions[".css"] = (m) => {
  m.exports = { default: "" };
};

// ── Minimal DOM shim for React 19 react-dom/client in Node ──────────────────
class MiniEventTarget {
  private listeners = new Map<string, Set<EventListener>>();
  addEventListener(type: string, fn: EventListener) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: EventListener) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: { type: string }) {
    const set = this.listeners.get(ev.type);
    if (set) for (const fn of [...set]) (fn as (e: unknown) => void)(ev);
    return true;
  }
}

class MiniNode extends MiniEventTarget {
  nodeType: number;
  nodeName: string;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument | null = null;
  nodeValue: string | null = null;
  constructor(nodeType: number, nodeName: string, doc: MiniDocument | null) {
    super();
    this.nodeType = nodeType;
    this.nodeName = nodeName;
    this.ownerDocument = doc;
  }
  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null;
  }
  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null;
    const i = this.parentNode.childNodes.indexOf(this);
    return i >= 0 && i + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[i + 1] : null;
  }
  appendChild(child: MiniNode) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: MiniNode, ref: MiniNode | null) {
    if (!ref) return this.appendChild(child);
    if (child.parentNode) child.parentNode.removeChild(child);
    const i = this.childNodes.indexOf(ref);
    child.parentNode = this;
    if (i < 0) this.childNodes.push(child);
    else this.childNodes.splice(i, 0, child);
    return child;
  }
  removeChild(child: MiniNode) {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue ?? "";
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string | null) {
    if (this.nodeType === 3) {
      this.nodeValue = v ?? "";
      return;
    }
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    if (v) {
      const t = new MiniNode(3, "#text", this.ownerDocument);
      t.nodeValue = String(v);
      this.appendChild(t);
    }
  }
}

class MiniStyle {
  private map = new Map<string, string>();
  setProperty(k: string, v: string) {
    this.map.set(k, v);
  }
  removeProperty(k: string) {
    this.map.delete(k);
  }
  getPropertyValue(k: string) {
    return this.map.get(k) ?? "";
  }
}

const noopCtx2d = {
  clearRect() {},
  fillRect() {},
  beginPath() {},
  moveTo() {},
  lineTo() {},
  stroke() {},
  fill() {},
  save() {},
  restore() {},
  scale() {},
  translate() {},
  setTransform() {},
  setLineDash() {},
  measureText: () => ({ width: 0 }),
  fillText() {},
  strokeStyle: "",
  fillStyle: "",
  lineWidth: 1,
  globalAlpha: 1,
  font: "",
};

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, unknown>;
  className = "";
  width = 300;
  height = 150;
  constructor(tag: string, doc: MiniDocument, ns = "http://www.w3.org/1999/xhtml") {
    super(1, tag.toUpperCase(), doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    const st = new MiniStyle();
    this.style = new Proxy(st as unknown as Record<string, unknown>, {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        return st.getPropertyValue(String(prop));
      },
      set(_target, prop, value) {
        st.setProperty(String(prop), value == null ? "" : String(value));
        return true;
      },
    });
  }
  getContext() {
    return noopCtx2d;
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
    if (k === "class") this.className = String(v);
  }
  setAttributeNS(_ns: string | null, k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
    if (k === "class") this.className = "";
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080, x: 0, y: 0 };
  }
  focus() {}
  blur() {}
  querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): MiniElement[] {
    const results: MiniElement[] = [];
    const attrMatch = /^\[([a-zA-Z0-9_-]+)(?:="([^"]*)")?\]$/.exec(selector);
    const visit = (node: MiniNode) => {
      for (const child of node.childNodes) {
        if (child instanceof MiniElement) {
          if (attrMatch) {
            const [, attr, val] = attrMatch;
            const actual = child.getAttribute(attr);
            if (actual !== null && (val === undefined || actual === val)) results.push(child);
          } else if (child.tagName.toLowerCase() === selector.toLowerCase()) {
            results.push(child);
          }
        }
        visit(child);
      }
    };
    visit(this);
    return results;
  }
  contains(node: MiniNode | null): boolean {
    let cur = node;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }
}

class MiniDocument extends MiniNode {
  documentElement: MiniElement;
  head: MiniElement;
  body: MiniElement;
  activeElement: MiniElement | null = null;
  defaultView: unknown = null;
  constructor() {
    super(9, "#document", null);
    this.ownerDocument = this;
    this.documentElement = new MiniElement("html", this);
    this.head = new MiniElement("head", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag: string) {
    return new MiniElement(tag, this);
  }
  createElementNS(ns: string, tag: string) {
    return new MiniElement(tag, this, ns);
  }
  createTextNode(text: string) {
    const n = new MiniNode(3, "#text", this);
    n.nodeValue = String(text);
    return n;
  }
  createComment(text: string) {
    const n = new MiniNode(8, "#comment", this);
    n.nodeValue = String(text);
    return n;
  }
  querySelector(selector: string) {
    return this.documentElement.querySelector(selector);
  }
  querySelectorAll(selector: string) {
    return this.documentElement.querySelectorAll(selector);
  }
}

const doc = new MiniDocument();
const winTarget = new MiniEventTarget();
const storage = new Map<string, string>();
const win = Object.assign(winTarget, {
  document: doc,
  location: { search: "", pathname: "/", href: "http://localhost/", hash: "", origin: "http://localhost" },
  innerWidth: 1920,
  innerHeight: 1080,
  devicePixelRatio: 1,
  navigator: { userAgent: "node", maxTouchPoints: 0, getGamepads: () => [] },
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, String(v)),
    removeItem: (k: string) => storage.delete(k),
  },
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  requestAnimationFrame: (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  setInterval: globalThis.setInterval.bind(globalThis),
  clearInterval: globalThis.clearInterval.bind(globalThis),
  getComputedStyle: () => ({ getPropertyValue: () => "" }),
  HTMLElement: MiniElement,
  SVGElement: MiniElement,
  Element: MiniElement,
  Node: MiniNode,
  HTMLInputElement: class extends MiniElement {},
  HTMLTextAreaElement: class extends MiniElement {},
  HTMLCanvasElement: class extends MiniElement {},
  HTMLIFrameElement: class extends MiniElement {},
  CustomEvent: class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  },
  ResizeObserver: class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
  performance,
});
doc.defaultView = win;
Object.assign(globalThis, {
  window: win,
  document: doc,
  HTMLElement: win.HTMLElement,
  SVGElement: win.SVGElement,
  Element: win.Element,
  Node: win.Node,
  HTMLInputElement: win.HTMLInputElement,
  HTMLTextAreaElement: win.HTMLTextAreaElement,
  HTMLCanvasElement: win.HTMLCanvasElement,
  HTMLIFrameElement: win.HTMLIFrameElement,
  CustomEvent: win.CustomEvent,
  ResizeObserver: win.ResizeObserver,
  matchMedia: win.matchMedia,
  getComputedStyle: win.getComputedStyle,
  requestAnimationFrame: win.requestAnimationFrame,
  cancelAnimationFrame: win.cancelAnimationFrame,
  localStorage: win.localStorage,
});
Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });

// ── Test runner ─────────────────────────────────────────────────────────────
let passed = 0;
const failures: string[] = [];
const check = async (name: string, fn: () => void | Promise<void>) => {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${(err as Error).message}`);
  }
};

async function main() {
  const React = (await import("react")).default;
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { I18nProvider } = await import("../../src/i18n/I18nProvider");
  const { F1TelemetryHud } = await import("../../src/components/F1TelemetryHud");
  const { MultiPageMfd } = await import("../../src/components/hud/MultiPageMfd");
  const { HUD_TOGGLE_EVENT } = await import("../../src/lib/input/bindings");
  const { computeNearestRelatives, computeRelatives } = await import("../../src/components/hud/mfd-data");
  const { useGridOrder, useGapTrends } = await import("../../src/components/hud/mfd/InfoSheets");
  const { createHudTelemetryCommit } = await import("../../src/lib/hud-telemetry");
  const { LapDeltaTracker } = await import("../../src/lib/sim/lap-delta");

  type CarTelemetry = import("../../src/types/f1").CarTelemetry;
  type RaceStandingEntry = import("../../src/types/f1").RaceStandingEntry;
  type HotTelemetrySource = import("../../src/components/hud/hot-hud-writer").HotTelemetrySource;
  type RelativeRow = import("../../src/components/hud/mfd-data").RelativeRow;
  type BuiltTrackData = React.ComponentProps<typeof F1TelemetryHud>["track"];

  const makeStandings = (playerIdx = 4, trackSBase = 1200): RaceStandingEntry[] =>
    Array.from({ length: 20 }, (_, i) => ({
      driverCode: i === playerIdx ? "YOU" : `D${String(i + 1).padStart(2, "0")}`,
      teamColorHex: "#38bdf8",
      isPlayer: i === playerIdx,
      position: i + 1,
      lap: 3,
      gapToLeaderS: i * 1.1,
      intervalS: i === 0 ? 0 : 1.1,
      bestLapMs: 88_000 + i * 250,
      lastLapMs: 88_500 + i * 250,
      compound: "soft" as const,
      pitStops: 0,
      inPit: i === 12,
      trackS: (trackSBase + (playerIdx - i) * 65 + 5000) % 5000,
      raceDistM: 10000 + (playerIdx - i) * 65,
    }));

  const defaultStandings = makeStandings();
  const defaultQualifying = defaultStandings.map((s) => ({
    code: s.driverCode,
    isPlayer: s.isPlayer,
    lapMs: s.bestLapMs ?? 88_000,
  }));

  const makeTelemetry = (step: number, overrides: Partial<CarTelemetry> = {}): CarTelemetry =>
    ({
      speedKmh: 240 + (step % 40) * 0.6,
      speedMs: (240 + (step % 40) * 0.6) / 3.6,
      rpm: 11200 + (step % 30) * 20,
      gear: 6,
      throttle: 0.92,
      brake: 0,
      steering: 0.05 * Math.sin(step * 0.1),
      clutch: 1,
      gLat: 0.4,
      gLong: 0.1,
      drsAvailable: false,
      activeAeroMode: "Z_MODE",
      overtakingRules: "drs",
      ersBatteryPercent: 72 - step * 0.005,
      ersDeployRemainingMj: 2.1,
      ersHarvestRemainingMj: 1.8,
      mgukPowerKw: 45,
      tireTempsC: [88, 90, 86, 89],
      tireBandTempsC: [
        [86, 88, 90],
        [90, 89, 88],
        [84, 86, 88],
        [89, 88, 87],
      ],
      tireWearPct: [18, 20, 16, 17],
      tireOptimalTempC: [80, 100],
      tireCompound: "soft",
      tireGripFactor: [1, 1, 1, 1],
      brakeTempsC: [410, 415, 380, 385],
      wheelSlipRatios: [0, 0, 0, 0],
      wheelSlipAnglesDeg: [0, 0, 0, 0],
      wheelLoadsN: [3500, 3500, 4100, 4100],
      wheelRideHeightsMm: [28, 28, 42, 42],
      suspensionTravelMm: [12, 12, 15, 15],
      wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"],
      fuelKg: 40 - step * 0.002,
      lapCount: 3,
      currentLapTimeMs: 42_000 + step * 33,
      lastLapTimeMs: 88_420,
      bestLapTimeMs: 88_120,
      lastLapValid: true,
      lapValid: true,
      onTrack: true,
      offTrack: false,
      surface: "asphalt",
      currentSector: 2,
      sectorTimesMs: [28_400, 0, 0],
      bestSectorTimesMs: [28_200, 31_000, 28_920],
      optimalLapTimeMs: 88_120,
      trackDistanceM: (1200 + step * 2.2) % 5000,
      trackProgress: ((1200 + step * 2.2) % 5000) / 5000,
      runId: 1,
      liveTuner: {
        tcLevel: 5,
        tc2Level: 6,
        tcSlipAngleLevel: 0,
        hasTcSlipAngle: false,
        hasCockpitDiff: true,
        motorDeployKw: null,
        regenKw: null,
        motorDeployStepsKw: [],
        regenStepsKw: [],
        absAllowed: true,
        absLevel: 5,
        brakeBiasPct: 56.0,
        brakeMigrationPct: 2.5,
        diffEntry: 3,
        diffMid: 5,
        diffExit: 5,
        diffActivePhase: "MID",
        diffLockingTorqueNm: 0,
        engineMap: 2,
        ersMode: "RAC",
        hasErs: true,
        tcCutFraction: 0,
        absCutPerWheel: [0, 0, 0, 0],
        mgukGearClipFraction: 1,
        driveMode: 1,
        driveModes: ["eco", "race", "attack"],
      },
      peers: [],
      radar: [],
      race: {
        phase: "racing",
        lightsOn: 0,
        lap: 3,
        totalLaps: 15,
        position: 5,
        fieldSize: 20,
        standings: defaultStandings.map((s) => ({
          ...s,
          trackS: (s.trackS! + step * 2.2) % 5000,
          raceDistM: s.raceDistM! + step * 2.2,
        })),
        qualifying: defaultQualifying,
        splits: { aheadCode: "D04", aheadGapS: 1.1, behindCode: "D06", behindGapS: 1.1 },
      },
      ...overrides,
    }) as unknown as CarTelemetry;

  const makeSource = (initial: CarTelemetry): HotTelemetrySource & { push: (t: CarTelemetry) => void } => {
    const commit = createHudTelemetryCommit();
    let current = commit(initial, { steerInput: 0, steerLockDeg: 180 });
    const listeners = new Set<() => void>();
    return {
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      getSnapshot: () => current,
      push(t: CarTelemetry) {
        current = commit(t, { steerInput: 0, steerLockDeg: 180 });
        for (const fn of [...listeners]) fn();
      },
    };
  };

  const track = {
    totalLengthM: 5000,
    samples: [
      { position: { x: 0, z: 0 }, sector: 1 },
      { position: { x: 500, z: 0 }, sector: 1 },
      { position: { x: 500, z: 500 }, sector: 2 },
      { position: { x: 0, z: 500 }, sector: 3 },
    ],
  } as unknown as BuiltTrackData;

  const tracker = new LapDeltaTracker(5000);

  // ── 1. computeNearestRelatives parity ─────────────────────────────────────
  await check("computeNearestRelatives matches computeRelatives across standings, wrap-around, peers, and empty fields", () => {
    // Mid-pack
    const tMid = makeTelemetry(0);
    const fullMid = computeRelatives(tMid, tracker, 5000, "soft", "YOU");
    const piMid = fullMid.findIndex((r) => r.isPlayer);
    const nearMid = computeNearestRelatives(tMid, tracker, 5000);
    assert.equal(nearMid.ahead?.code, fullMid[piMid - 1].code);
    assert.equal(nearMid.behind?.code, fullMid[piMid + 1].code);
    assert.ok(Math.abs((nearMid.ahead?.gapS ?? 0) - fullMid[piMid - 1].gapS) < 1e-9);
    assert.ok(Math.abs((nearMid.behind?.gapS ?? 0) - fullMid[piMid + 1].gapS) < 1e-9);

    // Wrap-around across finish line (player at trackDistanceM=20, others near 4980 and 60)
    const wrapStandings = makeStandings(10, 20);
    const tWrap = makeTelemetry(0, {
      trackDistanceM: 20,
      race: { ...makeTelemetry(0).race!, standings: wrapStandings },
    });
    const fullWrap = computeRelatives(tWrap, tracker, 5000, "soft", "YOU");
    const piWrap = fullWrap.findIndex((r) => r.isPlayer);
    const nearWrap = computeNearestRelatives(tWrap, tracker, 5000);
    assert.equal(nearWrap.ahead?.code, fullWrap[piWrap - 1].code);
    assert.equal(nearWrap.behind?.code, fullWrap[piWrap + 1].code);

    // Peers mode (non-race)
    const tPeers = makeTelemetry(0, {
      race: undefined,
      trackDistanceM: 1000,
      peers: [
        { peerId: "p1", driverCode: "P01", teamColorHex: "#f00", trackDistanceM: 1080, speedKmh: 200 },
        { peerId: "p2", driverCode: "P02", teamColorHex: "#0f0", trackDistanceM: 940, speedKmh: 200 },
        { peerId: "p3", driverCode: "P03", teamColorHex: "#00f", trackDistanceM: 1400, speedKmh: 200 },
      ] as unknown as CarTelemetry["peers"],
    });
    const fullPeers = computeRelatives(tPeers, tracker, 5000, "soft", "YOU");
    const piPeers = fullPeers.findIndex((r) => r.isPlayer);
    const nearPeers = computeNearestRelatives(tPeers, tracker, 5000);
    assert.equal(nearPeers.ahead?.code, fullPeers[piPeers - 1].code);
    assert.equal(nearPeers.behind?.code, fullPeers[piPeers + 1].code);

    // Empty field
    const tEmpty = makeTelemetry(0, { race: undefined, peers: [] });
    const nearEmpty = computeNearestRelatives(tEmpty, tracker, 5000);
    assert.equal(nearEmpty.ahead, null);
    assert.equal(nearEmpty.behind, null);
  });

  // ── 2. useGridOrder memoization ───────────────────────────────────────────
  await check("useGridOrder returns a referentially stable Map when qualifying is unchanged", () => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const maps: Array<ReadonlyMap<string, number> | null> = [];

    const Probe: React.FC<{ telemetry: CarTelemetry }> = ({ telemetry }) => {
      maps.push(useGridOrder(telemetry));
      return null;
    };

    const t0 = makeTelemetry(0);
    flushSync(() => root.render(React.createElement(Probe, { telemetry: t0 })));
    for (let i = 1; i <= 20; i++) {
      const ti = makeTelemetry(i);
      flushSync(() => root.render(React.createElement(Probe, { telemetry: ti })));
    }
    assert.equal(maps.length, 21);
    assert.ok(maps[0] !== null, "useGridOrder should return a Map when qualifying is present");
    for (let i = 1; i < maps.length; i++) {
      assert.strictEqual(maps[i], maps[0], `useGridOrder allocated a new Map on tick ${i}`);
    }
    assert.equal(maps[0]!.get("YOU"), 5);

    // Change qualifying reference -> new Map computed
    const newQuali = [...defaultQualifying].reverse();
    const tChanged = makeTelemetry(21, { race: { ...t0.race!, qualifying: newQuali } });
    flushSync(() => root.render(React.createElement(Probe, { telemetry: tChanged })));
    assert.notStrictEqual(maps[maps.length - 1], maps[0]);
    assert.equal(maps[maps.length - 1]!.get("YOU"), 16);

    flushSync(() => root.unmount());
    doc.body.removeChild(container);
  });

  // ── 3. useGapTrends lazy lap-crossing evaluation ──────────────────────────
  await check("useGapTrends only invokes relative getter when lap changes", () => {
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    let getterCalls = 0;
    let lastTrends: ReadonlyMap<string, number> = new Map();

    const Probe: React.FC<{ lap: number; gapAhead: number }> = ({ lap, gapAhead }) => {
      const getRows = (): readonly RelativeRow[] => {
        getterCalls++;
        return [
          { key: "D04-3", code: "D04", color: "#fff", position: 4, dsM: 65, gapS: gapAhead, isPlayer: false, lapDiff: 0 },
          { key: "player", code: "YOU", color: "#fff", position: 5, dsM: 0, gapS: 0, isPlayer: true, lapDiff: 0 },
        ];
      };
      lastTrends = useGapTrends(getRows, lap, 1);
      return null;
    };

    // Initial mount on lap 1 triggers initial effect (1 call), then 24 more ticks on lap 1 -> still 1 call
    for (let i = 0; i < 25; i++) {
      flushSync(() => root.render(React.createElement(Probe, { lap: 1, gapAhead: 2.0 - i * 0.01 })));
    }
    assert.equal(getterCalls, 1, "getter should run only on initial lap effect, not on subsequent ticks within lap 1");

    // Cross to lap 2 -> 2 getter calls
    flushSync(() => root.render(React.createElement(Probe, { lap: 2, gapAhead: 1.5 })));
    assert.equal(getterCalls, 2, "getter should run once on lap 1 -> 2 crossing");

    // 25 more ticks on lap 2 -> still 2 getter calls
    for (let i = 0; i < 25; i++) {
      flushSync(() => root.render(React.createElement(Probe, { lap: 2, gapAhead: 1.4 - i * 0.01 })));
    }
    assert.equal(getterCalls, 2, "getter should not run during lap 2");

    // Cross to lap 3 -> 3 getter calls and trend computed (1.5 -> 1.0 = -0.5)
    flushSync(() => root.render(React.createElement(Probe, { lap: 3, gapAhead: 1.0 })));
    assert.equal(getterCalls, 3);
    assert.ok(Math.abs((lastTrends.get("D04") ?? 0) - -0.5) < 1e-9);

    flushSync(() => root.unmount());
    doc.body.removeChild(container);
  });

  // ── 4. Static architecture guards ─────────────────────────────────────────
  await check("F1TelemetryHud root does not subscribe via useSyncExternalStore and MultiPageMfd gates expanded derivations", () => {
    const hudSrc = readFileSync(join(process.cwd(), "src/components/F1TelemetryHud.tsx"), "utf8");
    assert.ok(!hudSrc.includes("useSyncExternalStore"), "F1TelemetryHud.tsx should not call useSyncExternalStore directly");

    const mfdSrc = readFileSync(join(process.cwd(), "src/components/hud/MultiPageMfd.tsx"), "utf8");
    const shellStart = mfdSrc.indexOf("export const MultiPageMfd:");
    const expandedStart = mfdSrc.indexOf("const MfdExpandedBody:");
    assert.ok(shellStart > 0 && expandedStart > shellStart, "MultiPageMfd should be split into shell and MfdExpandedBody");
    const shellBody = mfdSrc.slice(shellStart, expandedStart);
    assert.ok(!shellBody.includes("fuelStrategy("), "MultiPageMfd shell must not call fuelStrategy");
    assert.ok(!shellBody.includes("new Set("), "MultiPageMfd shell must not allocate inPit Set");
    assert.ok(mfdSrc.includes("computeNearestRelatives("), "MultiPageMfd should use computeNearestRelatives for folded pill");
  });

  // ── 5. Folded MultiPageMfd renders pill and unfolds cleanly ───────────────
  await check("Folded MultiPageMfd shows nearest pill without expanded body, and unfolds cleanly", () => {
    storage.clear();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const t0 = makeTelemetry(0);
    const src = makeSource(t0);

    flushSync(() =>
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(MultiPageMfd, {
            telemetry: t0,
            source: src,
            tracker,
            trackLengthM: 5000,
            compound: "soft",
            defaultFolded: true,
            autoFold: false,
            radarSheet: true,
          })
        )
      )
    );

    const foldedText = container.textContent;
    assert.ok(foldedText.includes("D04") && foldedText.includes("D06"), `Folded pill should show nearest ahead/behind (got: ${foldedText})`);
    for (let i = 1; i <= 50; i++) {
      flushSync(() => src.push(makeTelemetry(i)));
    }
    assert.ok(container.textContent.includes("D04"), "Folded pill should remain rendered after 50 commits");

    // Unfold via HUD_TOGGLE_EVENT.mfd
    flushSync(() => {
      win.dispatchEvent(new win.CustomEvent(HUD_TOGGLE_EVENT.mfd) as unknown as Event);
    });
    const unfoldedText = container.textContent;
    assert.ok(unfoldedText.includes("YOU"), `Unfolded Relative sheet should show player row (got: ${unfoldedText})`);

    flushSync(() => root.unmount());
    doc.body.removeChild(container);
  });

  const noop = () => {};
  const baseHudProps = (
    preset: "trackside" | "blade",
    telemetry: CarTelemetry,
    overrides: Partial<React.ComponentProps<typeof F1TelemetryHud>> = {}
  ): React.ComponentProps<typeof F1TelemetryHud> => ({
    track,
    telemetry,
    aeroPreset: "balanced",
    assistPreset: "pro",
    cameraMode: "tv_pod",
    tireCompound: "soft",
    tyreSetup: { pressuresPsi: [23, 23, 21, 21] } as never,
    defaultTyreSetup: { pressuresPsi: [23, 23, 21, 21] } as never,
    selectedLivery: { primary: "#fff", secondary: "#000", accent: "#f00" } as never,
    showRacingLine: false,
    isMuted: false,
    boostLatch: false,
    gamepadRumble: false,
    aiOpponents: true,
    carId: "lc26" as never,
    vehicleModel: "f1_2026" as never,
    onChangeCar: noop,
    onToggleGamepadRumble: noop,
    onChangeAeroPreset: noop,
    onChangeAssistPreset: noop,
    onCycleCamera: noop,
    onChangeTireCompound: noop,
    onChangeTyreSetup: noop,
    onChangeLivery: noop,
    onToggleRacingLine: noop,
    onToggleMute: noop,
    onToggleAiAutopilot: noop,
    onToggleXMode: noop,
    onToggleBoostLatch: noop,
    onResetCar: noop,
    onSelectTurn: noop,
    paused: false,
    onTogglePause: noop,
    hud: { preset, scale: 1, deltaBar: false, radar: true, splitGaps: true, inputTrace: true, mfdAutoCollapse: false } as never,
    qualityNotice: null,
    weather: { airTempC: 24, trackTempC: 34, waterMm: 0, gripLabel: "Dry" } as never,
    ...overrides,
  });

  // ── 6. F1TelemetryHud root shell 0 rerenders over 1,000 commits ───────────
  for (const preset of ["trackside", "blade"] as const) {
    await check(`F1TelemetryHud (${preset}) keeps root shell & static overlays at 0 re-renders over 1,000 commits`, async () => {
      storage.clear();
      const container = doc.createElement("div");
      doc.body.appendChild(container);
      const root = createRoot(container as unknown as Element);
      const t0 = makeTelemetry(0);
      const src = makeSource(t0);

      let rootShellRenders = 0;
      const TrackedHud: React.FC<React.ComponentProps<typeof F1TelemetryHud>> = (props) => {
        rootShellRenders++;
        return F1TelemetryHud(props) as React.ReactElement | null;
      };

      const offTrackCalls: boolean[] = [];

      flushSync(() =>
        root.render(
          React.createElement(
            I18nProvider,
            null,
            React.createElement(
              TrackedHud,
              baseHudProps(preset, t0, {
                telemetrySource: src,
                qualityNotice: { id: 1, kind: "lowered" },
                onOffTrackGlow: (on) => offTrackCalls.push(on),
              })
            )
          )
        )
      );

      // Flush mount passive effects before measuring 1,000 telemetry commits
      await new Promise((r) => setImmediate(r));
      const rendersAfterMount = rootShellRenders;
      const offTrackAfterMount = offTrackCalls.length;

      for (let i = 1; i <= 1000; i++) {
        flushSync(() => src.push(makeTelemetry(i)));
        if (i % 10 === 0) await new Promise((r) => setImmediate(r));
      }

      assert.equal(
        rootShellRenders,
        rendersAfterMount,
        `F1TelemetryHud root shell re-rendered ${rootShellRenders - rendersAfterMount} times over 1,000 commits`
      );
      assert.equal(
        offTrackCalls.length,
        offTrackAfterMount,
        `onOffTrackGlow fired ${offTrackCalls.length - offTrackAfterMount} extra times while offTrack stayed false`
      );

      // Verify narrow selector fires on actual offTrack transition
      flushSync(() => src.push(makeTelemetry(1001, { offTrack: true })));
      assert.equal(offTrackCalls[offTrackCalls.length - 1], true, "onOffTrackGlow should fire true when offTrack becomes true");
      flushSync(() => src.push(makeTelemetry(1002, { offTrack: false })));
      assert.equal(offTrackCalls[offTrackCalls.length - 1], false, "onOffTrackGlow should fire false when offTrack returns to false");

      flushSync(() => root.unmount());
      doc.body.removeChild(container);
    });
  }

  // ── 7. Narrow selectors: RaceResults & DriveModeToast ─────────────────────
  await check("Narrow selectors mount RaceResults only when finished transitions to true and DriveModeToast on mode change", async () => {
    storage.clear();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const t0 = makeTelemetry(0);
    const src = makeSource(t0);

    flushSync(() =>
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(
            F1TelemetryHud,
            baseHudProps("trackside", t0, {
              telemetrySource: src,
              onRestartRace: noop,
            })
          )
        )
      )
    );
    await new Promise((r) => setImmediate(r));

    // Change driveMode -> DriveModeToast appears
    const tAttack = makeTelemetry(1, {
      liveTuner: { ...t0.liveTuner!, driveMode: 2 },
    });
    flushSync(() => src.push(tAttack));
    await new Promise((r) => setImmediate(r));
    assert.ok(container.textContent.toLowerCase().includes("attack"), "DriveModeToast should render on driveMode transition");

    // Transition race.phase -> finished -> RaceResults mounts
    const tFinished = makeTelemetry(2, {
      race: {
        ...t0.race!,
        phase: "finished",
        results: [
          {
            position: 1,
            driverCode: "YOU",
            teamColorHex: "#38bdf8",
            isPlayer: true,
            bestLapMs: 87_900,
            gapToWinnerS: 0,
            dnf: false,
            lapsCompleted: 12,
          } as unknown as NonNullable<NonNullable<CarTelemetry["race"]>["results"]>[number],
        ],
      },
    });
    flushSync(() => src.push(tFinished));
    assert.ok(container.textContent.includes("YOU"), "RaceResults should mount when race finishes");

    flushSync(() => root.unmount());
    doc.body.removeChild(container);
  });

  // ── 8. Fallback mode without telemetrySource ──────────────────────────────
  await check("F1TelemetryHud updates normally in fallback mode when telemetrySource is omitted", () => {
    storage.clear();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const t0 = makeTelemetry(0, { speedKmh: 123, speedMs: 123 / 3.6, gear: 3 });

    flushSync(() =>
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(F1TelemetryHud, baseHudProps("trackside", t0))
        )
      )
    );
    assert.ok(container.textContent.includes("123"), "Initial fallback telemetry should render speed 123");

    const t1 = makeTelemetry(1, { speedKmh: 287, speedMs: 287 / 3.6, gear: 7 });
    flushSync(() =>
      root.render(
        React.createElement(
          I18nProvider,
          null,
          React.createElement(F1TelemetryHud, baseHudProps("trackside", t1))
        )
      )
    );
    assert.ok(container.textContent.includes("287"), "Updated fallback telemetry should render speed 287");

    flushSync(() => root.unmount());
    doc.body.removeChild(container);
  });

  console.log(`\n${passed} checks passed`);
  if (failures.length > 0) {
    console.error(`Failed: ${failures.join(", ")}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
