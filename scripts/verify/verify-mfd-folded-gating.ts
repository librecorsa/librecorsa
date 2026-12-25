/**
 * Regression suite for folded MultiPageMfd gating, computeNearestRelatives, memoized useGridOrder, and lazy useGapTrends.
 * Runs React 19 (createRoot + flushSync) in Node with a lightweight DOM shim:
 *   npx tsx scripts/verify/verify-mfd-folded-gating.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

// Stub .css imports under tsx
const req = createRequire(join(process.cwd(), "scripts/verify/verify-mfd-folded-gating.ts"));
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

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI: string;
  attrs = new Map<string, string>();
  dataset: Record<string, string> = {};
  style: Record<string, unknown>;
  className = "";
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
  focus() {}
  blur() {}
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

  const makeSource = (initial: CarTelemetry): HotTelemetrySource & { subscriptions: () => number; push: (t: CarTelemetry) => void } => {
    const commit = createHudTelemetryCommit();
    let current = commit(initial, { steerInput: 0, steerLockDeg: 180 });
    const listeners = new Set<() => void>();
    return {
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      subscriptions: () => listeners.size,
      getSnapshot: () => current,
      push(t: CarTelemetry) {
        current = commit(t, { steerInput: 0, steerLockDeg: 180 });
        for (const fn of [...listeners]) fn();
      },
    };
  };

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

  // ── 4. Static architecture guard ──────────────────────────────────────────
  await check("MultiPageMfd shell gates expanded derivations and uses computeNearestRelatives for folded pill", () => {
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

  await check("live folded MFD follows a changing field without React commits and releases its subscriptions", async () => {
    const { HotHudProvider } = await import("../../src/components/hud/hot-hud");
    const { HotHudWriter } = await import("../../src/components/hud/hot-hud-writer");
    storage.clear();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const initial = makeTelemetry(0);
    const src = makeSource(initial);
    const writer = new HotHudWriter(initial);
    writer.attach(src);
    let commits = 0;
    try {
      flushSync(() => root.render(React.createElement(I18nProvider, null,
        React.createElement(HotHudProvider, { value: { writer, ctx: writer.ctx } },
          React.createElement(React.Profiler, { id: "mfd", onRender: () => { commits++; } },
            React.createElement(MultiPageMfd, {
              telemetry: initial, source: src, tracker, trackLengthM: 5000, compound: "soft",
              defaultFolded: true, autoFold: false, radarSheet: true,
            }))))));
      const mounted = commits;
      assert.ok(mounted > 0 && container.textContent.includes("D04"));
      for (let i = 1; i <= 60; i++) {
        const sample = makeTelemetry(i, { gear: 4 + (i % 4), fuelKg: 40 });
        sample.race!.standings[3].driverCode = "A" + i;
        sample.race!.standings[5].driverCode = "B" + i;
        flushSync(() => src.push(sample));
      }
      assert.ok(container.textContent.includes("A60") && container.textContent.includes("B60"), container.textContent);
      assert.equal(commits, mounted);
      flushSync(() => win.dispatchEvent(new win.CustomEvent(HUD_TOGGLE_EVENT.mfd) as unknown as Event));
      assert.ok(commits > mounted && container.textContent.includes("YOU"));
    } finally {
      flushSync(() => root.unmount());
      writer.dispose();
      doc.body.removeChild(container);
    }
    assert.equal(src.subscriptions(), 0);
  });

  await check("live open MFD reads a few times a second, and a dial change shows at once", async () => {
    const { HotHudProvider } = await import("../../src/components/hud/hot-hud");
    const { HotHudWriter } = await import("../../src/components/hud/hot-hud-writer");
    storage.clear();
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const initial = makeTelemetry(0);
    const src = makeSource(initial);
    const writer = new HotHudWriter(initial);
    writer.attach(src);
    const realNow = performance.now;
    let clock = 10_000;
    performance.now = () => clock;
    let commits = 0;
    try {
      flushSync(() => root.render(React.createElement(I18nProvider, null,
        React.createElement(HotHudProvider, { value: { writer, ctx: writer.ctx } },
          React.createElement(React.Profiler, { id: "mfd-open", onRender: () => { commits++; } },
            React.createElement(MultiPageMfd, {
              telemetry: initial, source: src, tracker, trackLengthM: 5000, compound: "soft",
              defaultFolded: false, autoFold: false,
            }))))));
      assert.ok(container.textContent.includes("YOU"), container.textContent);
      const mounted = commits;
      // Three seconds of driving at 60 samples a second, the cars around the player changing in every one
      for (let i = 1; i <= 180; i++) {
        clock += 1000 / 60;
        const sample = makeTelemetry(i, { fuelKg: 40 });
        sample.race!.standings[3].driverCode = `A${i}Z`;
        flushSync(() => src.push(sample));
      }
      const driven = commits - mounted;
      assert.ok(driven >= 14 && driven <= 17, `3 s open should be about 15 readings (got ${driven})`);
      const last = /A(\d+)Z/.exec(container.textContent);
      assert.ok(last && Number(last[1]) >= 168, `the open sheet should be at most 0.2 s old (got ${container.textContent})`);
      const before = commits;
      const turned = makeTelemetry(180, { fuelKg: 40 });
      turned.liveTuner = { ...turned.liveTuner!, engineMap: (turned.liveTuner?.engineMap ?? 2) + 1 };
      flushSync(() => src.push(turned));
      assert.equal(commits, before + 1, "a dial change should render at once");
    } finally {
      performance.now = realNow;
      flushSync(() => root.unmount());
      writer.dispose();
      doc.body.removeChild(container);
    }
    assert.equal(src.subscriptions(), 0);
  });

  await check("moving radar, gaps and rim force stay live without commits until their shape changes", async () => {
    const { HotHudProvider, LiveSlot } = await import("../../src/components/hud/hot-hud");
    const { HotHudWriter } = await import("../../src/components/hud/hot-hud-writer");
    const { ProximityRadar } = await import("../../src/components/hud/ProximityRadar");
    const { SplitGaps, splitShape } = await import("../../src/components/hud/SplitGaps");
    const { FfbMeter } = await import("../../src/components/hud/FfbMeter");
    const { RaceBroadcast } = await import("../../src/components/hud/RaceBroadcast");
    const reading = (step: number) => {
      const t = makeTelemetry(step, { radar: [{ x: 2 + step / 100, z: -1, yaw: 0, color: "#f00" }] });
      t.race!.splits = { ahead: { driverCode: "D04", teamColorHex: "#f00", gapS: 1 + step / 100, changeS: 0.3 } };
      return t;
    };
    const initial = reading(0);
    const src = makeSource(initial);
    const writer = new HotHudWriter(initial);
    writer.attach(src);
    const container = doc.createElement("div");
    doc.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const meter = { force: 0, peak: 0, clipping: false };
    let commits = 0;
    const radarTransform = (node: MiniNode): string | undefined => {
      if (node instanceof MiniElement && node.tagName === "RECT" && node.hasAttribute("transform")) return node.getAttribute("transform")!;
      for (const child of node.childNodes) {
        const value = radarTransform(child);
        if (value) return value;
      }
    };
    try {
      flushSync(() => root.render(React.createElement(I18nProvider, null,
        React.createElement(HotHudProvider, { value: { writer, ctx: writer.ctx } },
          React.createElement(React.Profiler, { id: "shared", onRender: () => { commits++; } },
            React.createElement(ProximityRadar, { blips: initial.radar }),
            React.createElement(FfbMeter, { ...meter, readMeter: () => meter }),
            React.createElement(RaceBroadcast, { race: initial.race!, context: null, playerDriving: true, shown: true, scale: 1, layout: "blade" }),
            React.createElement(LiveSlot, { source: src, fallback: initial, keys: t => splitShape(t.race?.splits),
              children: t => React.createElement(SplitGaps, { splits: t.race?.splits }) }),
          )))));
      const mounted = commits;
      assert.ok(mounted && container.textContent.includes("1.000"));
      for (let i = 1; i <= 50; i++) {
        meter.force = -i / 100;
        meter.peak = i / 80;
        flushSync(() => src.push(reading(i)));
      }
      assert.equal(commits, mounted);
      assert.ok(container.textContent.includes("1.500") && container.textContent.includes("-50%") &&
        container.textContent.includes("63%"), container.textContent);
      assert.ok(radarTransform(container)?.includes("2.50"));
      const clear = reading(51);
      clear.radar = [];
      clear.race!.splits = {};
      meter.clipping = true;
      flushSync(() => src.push(clear));
      assert.ok(commits > mounted && !container.textContent.includes("D04"));
      assert.equal(radarTransform(container), undefined);
      assert.ok(container.textContent.toLowerCase().includes("clip"), container.textContent);
    } finally {
      flushSync(() => root.unmount());
      writer.dispose();
      doc.body.removeChild(container);
    }
    assert.equal(src.subscriptions(), 0);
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
