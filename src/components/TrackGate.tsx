"use client";

import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { t as tr } from "@/i18n/runtime";
import { RenderProfiler } from "@/components/dev/RenderProfiler";
import { HOSTED_ORIGIN } from "@/lib/hosted-content";
import { registerAssetCache } from "@/lib/service-worker";
import { watchForUpdates } from "@/lib/build-update";
import { useLiveHeartbeat } from "@/lib/net/live-heartbeat";
import { noteUsageRecovery } from "@/lib/net/usage-render";

let simulatorModule: Promise<{ default: typeof import("@/components/LibreCorsaSimulator").LibreCorsaSimulator }> | null = null;
/** Starts fetching the simulator chunk once; called in parallel with mod/track boot so it is ready when trackId lands */
const loadSimulator = () =>
  (simulatorModule ??= import("@/components/LibreCorsaSimulator").then((m) => ({ default: m.LibreCorsaSimulator })));
const LibreCorsaSimulator = lazy(loadSimulator);

let bootModules: Promise<{
  tracks: typeof import("@/lib/track-registry");
  cars: typeof import("@/lib/cars/car-registry");
  carChoice: typeof import("@/lib/settings/car-choice");
}> | null = null;
/** Loads the heavy track/car registries in parallel with the simulator so TrackGate's initial JS stays tiny */
const loadBootModules = () =>
  (bootModules ??= Promise.all([
    import("@/lib/track-registry"),
    import("@/lib/cars/car-registry"),
    import("@/lib/settings/car-choice"),
  ]).then(([tracks, cars, carChoice]) => ({ tracks, cars, carChoice })));
import { modsAvailableOn } from "@/lib/mods/mod-manifest";
import { prefetchGlbs, resolveStartupGlbUrls, type PrefetchBatch } from "@/lib/render/glb-prefetch";
import { Button, Toast } from "@/components/ui";
import {
  beginTrackLoad,
  browserStore,
  classifyRenderer,
  finishTrackLoad,
  pageStartRenderer,
  takeCrashedTrackLoad,
  takeSafeStart,
  takeWeakGpuStart,
  weakGpuStartOpen,
  weakGpuStartPreset,
  type GpuClass,
  type TrackLoadGuard,
} from "@/lib/render/gpu-health";
import { adviceOpen, markAdviceSaid, preferredBrowserNote } from "@/lib/render/browser-advice";
import { BrowserAdviceNotice, type PageStartAdvice } from "@/components/menu/BrowserAdviceNotice";
import { inDesktopApp } from "@/components/account/format";
import { isStoreBuild } from "@/lib/store-mode";
import { mobileClassGpu } from "@/lib/vr/headset";
import { loadPlayerSettings, savePlayerSettings } from "@/lib/settings/player-settings";
import { askForControllerInput, assessBrowser, readBrowserEnv, type BrowserFeature, type BrowserSupport } from "@/lib/browser-support";

/** How long the "couldn't load" notice stays up (ms) */
const ERROR_NOTICE_MS = 6000;
/** How long the safe-start line stays up (ms) */
const SAFE_START_NOTICE_MS = 9000;

type Store = ReturnType<typeof browserStore>;

/**
 * The GPU at the page's start, for what this start decides before the circuit loads (the weak start, the graphics
 * acceleration notice): read once, and only when one of them is still open on this device (a fresh probe is a second
 * WebGL context). "unknown" on touch screens, which decide neither
 */
function pageStartGpu(store: Store, touch: boolean): GpuClass {
  if (touch || (!weakGpuStartOpen(store) && !adviceOpen(store, "software"))) return "unknown";
  return classifyRenderer(pageStartRenderer(store));
}

/**
 * The first start after a WebGL context loss the player did not answer (they closed the page on the notice): the
 * saved preset goes to Low once, and the line says why. Null when there is nothing to say. `xbox`: an Xbox's Edge,
 * which gets the weak GPU's first start for its memory (browser-support.ts).
 */
function applySafeStart(store: Store, gpu: GpuClass, touch: boolean, xbox: boolean): string | null {
  if (!takeSafeStart(store, Date.now()).switchToLow) return applyWeakGpuStart(store, gpu, touch, xbox);
  const saved = loadPlayerSettings();
  if (saved.graphics.quality === "low") return tr("game.trackGate.safeStart");
  savePlayerSettings({ ...saved, graphics: { ...saved.graphics, quality: "low" } });
  return tr("game.trackGate.graphicsLow");
}

/**
 * The first start on an older Intel chip or a CPU rasteriser with the desktop default graphics (#278): Low (weakGpuStartPreset),
 * with automatic quality on, once per device, and the line says so. Null when nothing changes.
 */
function applyWeakGpuStart(store: Store, gpu: GpuClass, touch: boolean, xbox: boolean): string | null {
  if (touch || !weakGpuStartOpen(store)) return null;
  const saved = loadPlayerSettings();
  if (!takeWeakGpuStart(store, xbox ? "weak" : gpu, saved.graphics, touch)) return null;
  // An Xbox's GPU is no weak chip: Medium is for Edge's memory there
  savePlayerSettings({ ...saved, graphics: { ...saved.graphics, quality: xbox ? "medium" : weakGpuStartPreset(gpu), autoQuality: true } });
  if (xbox) return tr("game.browserSupport.xboxGraphics");
  // A CPU rasteriser gets its own notice at once (graphics acceleration off): one message, not two
  return gpu === "software" ? null : tr("game.trackGate.weakGpu");
}

/** The line for a feature the game starts without */
const DEGRADED_LINE: Record<Exclude<BrowserFeature, "webgl2" | "wasm">, () => string> = {
  worker: () => tr("game.browserSupport.worker"),
  audio: () => tr("game.browserSupport.audio"),
  storage: () => tr("game.browserSupport.storage"),
  gamepad: () => tr("game.browserSupport.gamepad"),
};

/** The lines a browser that starts the game gets: what it does without, and the Xbox controller hint */
function browserNotices(support: BrowserSupport): string[] {
  const lines = support.degraded.flatMap((f) => (f in DEGRADED_LINE ? [DEGRADED_LINE[f as keyof typeof DEGRADED_LINE]()] : []));
  if (support.xbox && !support.degraded.includes("gamepad")) lines.push(tr("game.browserSupport.xboxController"));
  return lines;
}

/** What shows instead of the game when this browser lacks what it can't start without (WebGL 2, WebAssembly) */
const Unsupported: React.FC<{ missing: readonly BrowserFeature[] }> = ({ missing }) => (
  <main className="lc-ui-zoom flex min-h-dvh flex-col items-center justify-center gap-4 bg-lc-void px-6 text-center">
    <h1 className="lc-h2 m-0 text-lc-chalk">{tr("game.browserSupport.title")}</h1>
    <p className="lc-body m-0 max-w-[52ch] text-balance text-lc-fog">{tr("game.browserSupport.missing")}</p>
    <ul className="lc-body m-0 flex max-w-[52ch] list-none flex-col gap-1 p-0 text-lc-chalk">
      {missing.map((f) => (
        <li key={f}>{f === "webgl2" ? tr("game.browserSupport.webgl2") : tr("game.browserSupport.wasm")}</li>
      ))}
    </ul>
    <p className="lc-body m-0 max-w-[52ch] text-balance text-lc-fog">
      {missing.includes("wasm") ? `${tr("game.browserSupport.edgeWasm")} ` : null}
      {tr("game.browserSupport.tryBrowser")}
    </p>
    <Button onClick={() => window.location.reload()} variant="primary">
      {tr("game.browserSupport.reload")}
    </Button>
  </main>
);

/**
 * What shows instead of the game when it has nothing to drive: no circuit or no car in this copy, or the first circuit
 * wouldn't load
 */
const NoCircuit: React.FC<{ title: string; children: React.ReactNode; action: React.ReactNode }> = ({ title, children, action }) => (
  <main className="lc-ui-zoom flex min-h-dvh flex-col items-center justify-center gap-4 bg-lc-void px-6 text-center">
    <h1 className="lc-h2 m-0 text-lc-chalk">{title}</h1>
    <p className="lc-body m-0 max-w-[52ch] text-balance text-lc-fog">{children}</p>
    {action}
  </main>
);

/**
 * What the page says at its start, before the circuit loads, once per device (browser-advice.ts): graphics
 * acceleration off (a CPU rasteriser), else Firefox or Safari on a desktop (Chrome or Edge run it best). Null when
 * nothing is due
 */
function pageStartAdvice(store: Store, gpu: GpuClass, touch: boolean): PageStartAdvice | null {
  if (gpu === "software" && adviceOpen(store, "software")) return { kind: "software" };
  if (!adviceOpen(store, "browser")) return null;
  const shell = inDesktopApp() || isStoreBuild() || !/^https?:$/.test(window.location.protocol);
  const hints = (navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] } }).userAgentData;
  const browser = preferredBrowserNote({ userAgent: navigator.userAgent, brands: hints?.brands, touch, shell });
  return browser ? { kind: "browser", browser } : null;
}

/** Checked once per page load so React StrictMode's doubled mount effect sees the same crash-guard result */
let crashedLoadChecked = false;
let crashedLoadResult: TrackLoadGuard | null = null;

function readCrashedTrackLoadOnce(store: Store): TrackLoadGuard | null {
  if (!crashedLoadChecked) {
    crashedLoadChecked = true;
    crashedLoadResult = takeCrashedTrackLoad(store, Date.now());
    if (crashedLoadResult) noteUsageRecovery("oom");
  }
  return crashedLoadResult;
}

/**
 * Activates the chosen circuit before the simulator mounts, and remounts it (fresh scene, physics and
 * menus) when the player picks another one from the title menu.
 */
export const TrackGate: React.FC = () => {
  // The live count on the title screen: a heartbeat a minute while this page is in view, across circuit reloads
  useLiveHeartbeat();
  const [trackId, setTrackId] = useState<string | null>(null);
  /** The circuit the simulator is mounted on (null before the first load lands) */
  const trackIdRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /**
   * Nothing to drive: "none" when this copy lists no circuit, "noCars" when it lists no car, "failed" when the first
   * circuit to open didn't load
   */
  const [noCircuit, setNoCircuit] = useState<"none" | "noCars" | "failed" | null>(null);
  /** The start-up lines: a safe or weak-GPU start, and what this browser does without */
  const [startNotices, setStartNotices] = useState<readonly string[]>([]);
  /** What this browser lacks that the game can't start without; the game is never mounted then */
  const [unsupported, setUnsupported] = useState<readonly BrowserFeature[] | null>(null);
  /** Said at the page's start, over the title and loading screens, until the player closes it */
  const [startAdvice, setStartAdvice] = useState<PageStartAdvice | null>(null);
  const closeStartAdvice = useCallback(() => setStartAdvice(null), []);
  /** Bumped to mount the circuit again from scratch (a new canvas and WebGL context, after the old one was lost) */
  const [mount, setMount] = useState(0);
  const restart = useCallback(() => setMount((m) => m + 1), []);

  // Only the latest pick counts: a slower load of a circuit picked earlier must not land after it
  const requestRef = useRef(0);
  const prefetchRef = useRef<PrefetchBatch | null>(null);
  const startPrefetchFor = useCallback(
    (
      id: string,
      cars: typeof import("@/lib/cars/car-registry"),
      carChoice: typeof import("@/lib/settings/car-choice"),
      includeCar: boolean
    ): PrefetchBatch => {
      const search = new URLSearchParams(window.location.search);
      const ktx2Param = search.get("ktx2");
      const wantsKtx2 = ktx2Param !== "off";
      const desktopKtx2 =
        ktx2Param === "bc" ||
        ktx2Param === "bc7" ||
        ktx2Param === "bc-only" ||
        ((ktx2Param === null || !["on", "etc", "astc"].includes(ktx2Param)) && !mobileClassGpu());
      const resParam = search.get("ktx2res");
      const quality = loadPlayerSettings().graphics.quality;
      const wantsHires =
        wantsKtx2 &&
        desktopKtx2 &&
        (resParam === "4k" || (resParam !== "2k" && (quality === "high" || quality === "ultra")));
      let carModelUrl: string | undefined;
      if (includeCar && cars.CARS.length > 0) {
        const chosen = cars.carById(carChoice.loadCarChoice());
        carModelUrl = chosen.modelUrl ?? (chosen.physics === "lc25" ? "/cars/lc25/model/lc25.glb" : "/cars/f12026/model/f12026.glb");
      }
      const urls = resolveStartupGlbUrls({ trackId: id, carModelUrl, wantsKtx2, wantsHires });
      const batch = prefetchGlbs(urls);
      // Cancel any unconsumed prefetches from an earlier selection that are not reused by this one
      prefetchRef.current?.cancel(new Set(batch.urls));
      prefetchRef.current = batch;
      return batch;
    },
    []
  );
  const select = useCallback(
    async (id: string, opts?: { remember?: boolean }) => {
      const req = ++requestRef.current;
      // A new pick replaces the last one's notice
      setError(null);
      const { tracks, cars, carChoice } = await loadBootModules();
      if (req !== requestRef.current) return;
      const includeCar = trackIdRef.current === null;
      const batch = startPrefetchFor(id, cars, carChoice, includeCar);
      try {
        const info = await tracks.activateTrack(id, opts);
        if (req !== requestRef.current) {
          batch.cancel(new Set(prefetchRef.current?.urls ?? []));
          return;
        }
        if (info.id !== trackIdRef.current) beginTrackLoad(browserStore(), info.id, Date.now());
        trackIdRef.current = info.id;
        setTrackId(info.id);
      } catch (err) {
        if (req !== requestRef.current) {
          batch.cancel(new Set(prefetchRef.current?.urls ?? []));
          return;
        }
        const current = trackIdRef.current;
        if (current !== null) {
          batch.cancel();
          if (prefetchRef.current === batch) prefetchRef.current = null;
          // A failed load never replaces the active circuit: the one in use stays, as it is
          console.warn(`Track switch failed, staying on ${current}:`, err);
          setError(tr("game.trackGate.loadFailedStaying", { circuit: tracks.getTrackInfo(current).name }));
          return;
        }
        // The first load has nothing to stay on: the default circuit, fetched as every circuit is
        const fallback = tracks.startTrackId();
        console.warn(`Track load failed, opening ${fallback ?? "no circuit"}:`, err);
        let fallbackBatch: PrefetchBatch | null = null;
        try {
          if (!fallback || fallback === id) {
            batch.cancel();
            if (prefetchRef.current === batch) prefetchRef.current = null;
            throw err;
          }
          fallbackBatch = startPrefetchFor(fallback, cars, carChoice, true);
          await tracks.activateTrack(fallback);
        } catch (fallbackErr) {
          if (req !== requestRef.current) {
            fallbackBatch?.cancel(new Set(prefetchRef.current?.urls ?? []));
            return;
          }
          fallbackBatch?.cancel();
          if (fallbackBatch && prefetchRef.current === fallbackBatch) prefetchRef.current = null;
          // Offline, or the circuits' host is down: nothing to mount until one loads
          console.error("Default circuit fallback failed:", fallbackErr);
          setNoCircuit("failed");
          return;
        }
        if (req !== requestRef.current) {
          fallbackBatch?.cancel(new Set(prefetchRef.current?.urls ?? []));
          return;
        }
        trackIdRef.current = fallback;
        setTrackId(fallback);
        setError(tr("game.trackGate.loadFailedDefault", { circuit: tracks.getTrackInfo(fallback).name }));
      }
    },
    [startPrefetchFor]
  );

  /** The first circuit again, after it failed to load */
  const retryFirst = useCallback(() => {
    setNoCircuit(null);
    void loadBootModules().then(({ tracks }) => select(tracks.loadStoredTrackId()));
  }, [select]);

  useEffect(() => {
    // Before anything loads: a browser without WebGL 2 or WebAssembly is told what's missing (#12)
    const support = assessBrowser(readBrowserEnv());
    if (support.xbox) askForControllerInput();
    if (support.degraded.length || support.blocking.length) console.warn("[browser] missing:", [...support.blocking, ...support.degraded].join(", "));
    if (support.blocking.length) {
      setUnsupported(support.blocking);
      return;
    }
    void loadSimulator();
    registerAssetCache();
    // Before the simulator reads the settings
    const store = browserStore();
    const touch = mobileClassGpu();
    const gpu = pageStartGpu(store, touch);
    const notice = applySafeStart(store, gpu, touch, support.xbox);
    const notices = [...(notice ? [notice] : []), ...browserNotices(support)];
    // Added to, not replaced: a second run of this effect (React's dev double run) finds the one-time start already taken
    if (notices.length) setStartNotices((prev) => [...new Set([...prev, ...notices])]);
    const advice = pageStartAdvice(store, gpu, touch);
    if (advice) {
      // Said now: the session's own look at the renderer (drive-session.ts) then finds it said
      markAdviceSaid(store, advice.kind, Date.now());
      setStartAdvice(advice);
    }
    // On local/launcher hosts, installed mod packages join the lists first so a stored mod choice resolves.
    // On web hosts (`modsAvailableOn === false`), skip mod-loader completely and activate the target circuit at once.
    const wantMods = modsAvailableOn(window.location.hostname);
    void loadBootModules().then(async ({ tracks, cars }) => {
      if (wantMods) {
        try {
          const mods = await import("@/lib/mods/mod-loader");
          await mods.loadMods();
        } catch (err) {
          console.error("Mod loading failed:", err);
        }
      }
      // A copy of the repository without the hosted circuits and cars, and no mod package with one of its own
      if (tracks.TRACKS.length === 0) {
        setNoCircuit("none");
        return;
      }
      if (cars.CARS.length === 0) {
        setNoCircuit("noCars");
        return;
      }
      const stored = tracks.loadStoredTrackId();
      const crashed = readCrashedTrackLoadOnce(store);
      const fallback = tracks.startTrackId();
      if (crashed && crashed.id === stored) {
        if (fallback && fallback !== crashed.id) {
          console.warn(`[track] previous load of ${crashed.id} did not finish; falling back to ${fallback}`);
          setStartNotices((prev) => [
            ...new Set([
              ...prev,
              tr("game.trackGate.loadCrashedDefault", {
                failed: tracks.getTrackInfo(crashed.id).name,
                circuit: tracks.getTrackInfo(fallback).name,
              }),
            ]),
          ]);
          return select(fallback);
        }
        const saved = loadPlayerSettings();
        if (saved.graphics.quality !== "low") {
          savePlayerSettings({ ...saved, graphics: { ...saved.graphics, quality: "low" } });
          setStartNotices((prev) => [...new Set([...prev, tr("game.trackGate.loadCrashedLow")])]);
        }
      }
      return select(stored);
    });
  }, [select]);

  // Clear the in-flight load marker on clean reload / tab close so only unexpected OS kills trigger crash recovery
  useEffect(() => {
    const clear = () => finishTrackLoad(browserStore());
    window.addEventListener("pagehide", clear);
    window.addEventListener("beforeunload", clear);
    return () => {
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("beforeunload", clear);
    };
  }, []);

  useEffect(() => {
    if (!startNotices.length) return;
    const id = window.setTimeout(() => setStartNotices([]), SAFE_START_NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [startNotices]);

  // A newer build deployed while the game is open: the menus offer the reload (build-update.ts)
  useEffect(() => watchForUpdates(), []);

  useEffect(() => {
    if (!error) return;
    const id = window.setTimeout(() => setError(null), ERROR_NOTICE_MS);
    return () => window.clearTimeout(id);
  }, [error]);

  if (unsupported) return <Unsupported missing={unsupported} />;
  if (noCircuit === "none") {
    return (
      <NoCircuit
        title={tr("game.trackGate.noCircuitsTitle")}
        action={
          <Button href={`${HOSTED_ORIGIN}/play`} variant="primary">
            {tr("game.trackGate.playOnSite")}
          </Button>
        }
      >
        {tr("game.trackGate.noCircuits")}
      </NoCircuit>
    );
  }
  if (noCircuit === "noCars") {
    return (
      <NoCircuit
        title={tr("game.trackGate.noCarsTitle")}
        action={
          <Button href={`${HOSTED_ORIGIN}/play`} variant="primary">
            {tr("game.trackGate.playOnSite")}
          </Button>
        }
      >
        {tr("game.trackGate.noCars")}
      </NoCircuit>
    );
  }
  if (noCircuit === "failed") {
    return (
      <NoCircuit
        title={tr("game.trackGate.firstLoadFailedTitle")}
        action={
          <Button onClick={retryFirst} variant="primary">
            {tr("game.trackGate.retry")}
          </Button>
        }
      >
        {tr("game.trackGate.firstLoadFailed")}
      </NoCircuit>
    );
  }
  if (!trackId) return null;
  return (
    <>
      <RenderProfiler id="sim">
        <Suspense fallback={null}>
          <LibreCorsaSimulator key={`${trackId}:${mount}`} trackId={trackId} onSelectTrack={select} onRestart={restart} />
        </Suspense>
      </RenderProfiler>
      {/* Over the menus: a failed circuit load is said wherever the player is */}
      <div
        role="alert"
        className="lc-ui-zoom pointer-events-none fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[calc(env(safe-area-inset-bottom,0px)+1rem)] left-[max(1rem,env(safe-area-inset-left))] z-(--z-lc-notice) mx-auto flex w-fit max-w-[calc(100%-2rem)] justify-center"
      >
        {error ? <Toast tone="bad">{error}</Toast> : null}
      </div>
      {/* At the top: the loading screen's own prompt sits along the bottom */}
      <div
        role="status"
        className="lc-ui-zoom pointer-events-none fixed top-[calc(env(safe-area-inset-top,0px)+1rem)] right-[max(1rem,env(safe-area-inset-right))] left-[max(1rem,env(safe-area-inset-left))] z-(--z-lc-notice) mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-col items-center gap-2"
      >
        {startNotices.map((line) => (
          <Toast key={line} tone="info">
            {line}
          </Toast>
        ))}
      </div>
      {startAdvice ? <BrowserAdviceNotice advice={startAdvice} onDismiss={closeStartAdvice} placement={startNotices.length ? "topBelowToast" : "top"} /> : null}
    </>
  );
};
