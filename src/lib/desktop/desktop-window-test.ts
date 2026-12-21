/**
 * The desktop app's window on the page (desktop-window.ts, desktop-recovery.ts, desktop-status.ts, and the heartbeat
 * in launcher-imports.ts), headless:
 *
 *   npx tsx src/lib/desktop/desktop-window-test.ts
 *
 *  1. The window's place: kept while windowed, not while it fills the screen or for a size lc-desktop refuses; a window
 *     off every screen is moved onto the nearest; a window moved off the chosen screen forgets it (or takes the new one)
 *  2. The screens from the Window Management API as lc-desktop takes them (names trimmed and capped, current, main)
 *  3. `?recovered=`: only lc-desktop's two values, only on the loopback address, once a page; it records the safe start
 *     (gentle, Low once, WebGL for a while, the WebGPU notice told) and takes the flag off the address
 *  4. The status words: where the last drive's physics ran (nothing claimed before one), and the wheel
 *  5. Under an lc-desktop with "window": the heartbeat every 5 s saying whether the page is hidden, at once when that
 *     changes, keepalive as the page goes; the reporter sends the window's place once it keeps still, never while it
 *     fills the screen, and as the page goes; maximised on macOS, where Chrome's flag doesn't do it, the page fills its
 *     screen's work area
 */
import { readLossMemory, readWebGPUFailure, takeSafeStart, takeWebGPUFailureNotice, type KeyValueStore } from "@/lib/render/gpu-health";
import { recoveredFlag, resetDesktopRecovery, takeDesktopRecovery, withoutRecoveredFlag } from "./desktop-recovery";
import { physicsState, wheelState } from "./desktop-status";
import {
  centreIn,
  fillsByHand,
  moveOnScreen,
  placementChange,
  placementOf,
  screenList,
  startDesktopWindowReporter,
  type WindowGeometry,
  type WindowPrefs,
} from "./desktop-window";
import { startLauncherHeartbeat } from "@/lib/mods/launcher-imports";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) {
    failures++;
    console.log(`FAIL  ${name}${detail ? `  ${detail}` : ""}`);
  }
}
async function run(section: string, fn: () => void | Promise<void>): Promise<void> {
  const before = failures;
  try {
    await fn();
  } catch (err) {
    failures++;
    console.log(`FAIL  ${section}: threw ${err instanceof Error ? err.stack : String(err)}`);
  }
  console.log(`${failures === before ? "PASS" : "FAIL"}  ${section}`);
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function memoryStore(): KeyValueStore & { writes: number } {
  const m = new Map<string, string>();
  return {
    writes: 0,
    getItem: (k) => m.get(k) ?? null,
    setItem(k, v) {
      this.writes++;
      m.set(k, v);
    },
    removeItem(k) {
      this.writes++;
      m.delete(k);
    },
  };
}

const geometry = (over: Partial<WindowGeometry> = {}): WindowGeometry => ({
  screenX: 100,
  screenY: 80,
  outerWidth: 1280,
  outerHeight: 720,
  availLeft: 0,
  availTop: 25,
  availWidth: 2560,
  availHeight: 1415,
  fullscreen: false,
  ...over,
});
const prefs = (over: Partial<WindowPrefs> = {}): WindowPrefs => ({ mode: "windowed", screen: null, placement: null, uncappedFps: false, webgpu: false, ...over });

// ---------------------------------------------------------------------------------------------
// A stand-in page under lc-desktop: window, document and fetch
// ---------------------------------------------------------------------------------------------

type Handler = (e?: unknown) => void;
interface Timer {
  id: number;
  fn: () => void;
  ms: number;
  interval: boolean;
}
interface Posted {
  path: string;
  body: Record<string, unknown>;
  keepalive: boolean;
}

const winListeners = new Map<string, Set<Handler>>();
const docListeners = new Map<string, Set<Handler>>();
const timers = new Map<number, Timer>();
let nextTimer = 1;
const posted: Posted[] = [];
const moved: [number, number][] = [];
const resized: [number, number][] = [];
let serverOs = "linux";
let serverPrefs = prefs();

const on = (m: Map<string, Set<Handler>>) => (type: string, fn: Handler) => void (m.get(type) ?? m.set(type, new Set()).get(type)!).add(fn);
const off = (m: Map<string, Set<Handler>>) => (type: string, fn: Handler) => void m.get(type)?.delete(fn);
const fire = (m: Map<string, Set<Handler>>, type: string, e?: unknown) => [...(m.get(type) ?? [])].forEach((fn) => fn(e));

const fakeWindow = {
  location: { hostname: "127.0.0.1", search: "", href: "http://127.0.0.1:47826/play" },
  screenX: 100,
  screenY: 80,
  outerWidth: 1280,
  outerHeight: 720,
  screen: { availLeft: 0, availTop: 25, availWidth: 2560, availHeight: 1415 },
  matchMedia: () => ({ matches: false }),
  addEventListener: on(winListeners),
  removeEventListener: off(winListeners),
  setTimeout: (fn: () => void, ms: number) => {
    const id = nextTimer++;
    timers.set(id, { id, fn, ms, interval: false });
    return id;
  },
  clearTimeout: (id?: number) => void (id !== undefined && timers.delete(id)),
  setInterval: (fn: () => void, ms: number) => {
    const id = nextTimer++;
    timers.set(id, { id, fn, ms, interval: true });
    return id;
  },
  clearInterval: (id?: number) => void (id !== undefined && timers.delete(id)),
  moveTo: (x: number, y: number) => void moved.push([x, y]),
  resizeTo: (w: number, h: number) => void resized.push([w, h]),
};
const fakeDocument = {
  visibilityState: "visible" as "visible" | "hidden",
  fullscreenElement: null,
  addEventListener: on(docListeners),
  removeEventListener: off(docListeners),
};
const info = () => ({
  prefs: serverPrefs,
  modes: ["windowed", "maximized", "fullscreen"],
  os: serverOs,
  webgpuSwitch: true,
  overrides: { fullscreen: false, uncappedFps: null, webgpu: null },
  window: true,
  status: { version: "0.6.0", sidecar: true, full2khz: true, wheel: { device: null, ok: false, nativeFfb: false, busy: false, error: null } },
});
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const fakeFetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
  const method = init.method ?? "GET";
  if (method === "GET" && path === "/__launcher") {
    return json({ app: "librecorsa-launcher", imports: true, session: true, ffb: true, features: ["items", "upload", "lines", "test", "window", "quit"] });
  }
  if (method === "GET" && path === "/__launcher/window") return json(info());
  if (method === "POST") {
    const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
    posted.push({ path, body, keepalive: init.keepalive === true });
    if (path === "/__launcher/alive") return new Response(null, { status: 204 });
    if (path === "/__launcher/window") {
      serverPrefs = { ...serverPrefs, ...(body as Partial<WindowPrefs>) };
      return json({ ...info(), restarting: false });
    }
  }
  return json({ code: "not-found", error: "not here" }, 404);
};

function installPage(): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.window = fakeWindow;
  g.document = fakeDocument;
  g.fetch = fakeFetch;
  (process.env as Record<string, string>).NODE_ENV = "production";
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
};
const timersOf = (ms: number, interval: boolean): Timer[] => [...timers.values()].filter((t) => t.ms === ms && t.interval === interval);

async function main(): Promise<void> {
  await run("the window's place", () => {
    check("windowed: kept", same(placementOf(geometry()), { left: 100, top: 80, width: 1280, height: 720 }));
    check("fractional CSS pixels rounded", same(placementOf(geometry({ screenX: 100.4, outerWidth: 1279.6 })), { left: 100, top: 80, width: 1280, height: 720 }));
    check("filling the screen (maximised): not kept", placementOf(geometry({ outerWidth: 2560, outerHeight: 1415 })) === null);
    check("full screen: not kept", placementOf(geometry({ fullscreen: true })) === null);
    check("smaller than lc-desktop takes: not kept", placementOf(geometry({ outerWidth: 150 })) === null);
    check("far off any desktop: not kept", placementOf(geometry({ screenX: 200_000 })) === null);
    check("on the screen: not moved", moveOnScreen(geometry()) === null);
    check(
      "off every screen: moved to the middle of the nearest",
      same(moveOnScreen(geometry({ screenX: 6000, screenY: 3000 })), { x: 640, y: 373 }),
      JSON.stringify(moveOnScreen(geometry({ screenX: 6000, screenY: 3000 }))),
    );
    const left = { label: "Left", left: -1920, top: 0, width: 1920, height: 1080 };
    const right = { label: "Right", left: 0, top: 0, width: 2560, height: 1440 };
    const onRight = { left: 200, top: 100, width: 1280, height: 720 };
    check("centreIn", centreIn(onRight, right) && !centreIn(onRight, left));
    check("no screen chosen: the place alone", same(placementChange(onRight, prefs()), { placement: onRight }));
    check("on the chosen screen: the place alone", same(placementChange(onRight, prefs({ screen: right })), { placement: onRight }));
    check("moved off the chosen screen: forgets it", same(placementChange(onRight, prefs({ screen: left })), { placement: onRight, screen: null }));
    check("moved onto another known screen: takes it", same(placementChange(onRight, prefs({ screen: left }), right), { placement: onRight, screen: right }));
  });

  await run("the screens as lc-desktop takes them", () => {
    const a = { label: "  Built-in Retina Display ", left: 0, top: 0, width: 1512, height: 982, isPrimary: true };
    const b = { label: "x".repeat(300), left: 1512, top: -200, width: 2560.4, height: 1440, isPrimary: false };
    const list = screenList({ screens: [a, b], currentScreen: { ...b } });
    check("names trimmed", list.screens[0].label === "Built-in Retina Display");
    check("names capped at 120", list.screens[1].label.length === 120);
    check("sides rounded", list.screens[1].width === 2560);
    check("the current one found by its place", list.current === 1);
    check("the main one", list.primary === 0);
  });

  await run("?recovered=", () => {
    check("crash and hang", recoveredFlag("?recovered=crash") === "crash" && recoveredFlag("?a=1&recovered=hang") === "hang");
    check("anything else is nothing", recoveredFlag("?recovered=other") === null && recoveredFlag("") === null);
    check("the flag off the address, the rest kept", withoutRecoveredFlag("http://127.0.0.1:47826/play?sim=v4&recovered=crash#x") === "/play?sim=v4#x");

    const store = memoryStore();
    const replaced: string[] = [];
    const hist = { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => void replaced.push(String(url)) };
    const loc = (search: string, hostname = "127.0.0.1") => ({ search, hostname, href: `http://${hostname}:47826/play${search}` });

    resetDesktopRecovery();
    const now = Date.UTC(2026, 11, 21, 12);
    check("lc-desktop's crash flag is taken", takeDesktopRecovery(store, now, loc("?recovered=crash"), hist) === "crash");
    check("the address loses the flag", same(replaced, ["/play"]));
    const loss = readLossMemory(store, now);
    check("the next start is the gentle one, with Low once", loss !== null && !loss.settled);
    const webgpu = readWebGPUFailure(store, now);
    check("WebGPU kept off for a while, its notice told", webgpu !== null && webgpu.told);
    check("so the WebGPU notice isn't shown as well", !takeWebGPUFailureNotice(store, now));
    const writes = store.writes;
    check("once a page: the same answer later", takeDesktopRecovery(store, now + 1000, loc("?recovered=hang"), hist) === "crash");
    check("and nothing recorded again", store.writes === writes && replaced.length === 1);
    check("TrackGate's start switches to Low once", takeSafeStart(store, now).switchToLow && !takeSafeStart(store, now).switchToLow);

    resetDesktopRecovery();
    const web = memoryStore();
    check("not on the loopback address: nothing", takeDesktopRecovery(web, now, loc("?recovered=crash", "librecorsa.org"), hist) === null);
    check("and nothing recorded", web.writes === 0 && replaced.length === 1);
    resetDesktopRecovery();
    check("no flag: nothing", takeDesktopRecovery(memoryStore(), now, loc("?sim=v4"), hist) === null);
    resetDesktopRecovery();
  });

  await run("the status words", () => {
    check("V4 native, every car at 2 kHz", physicsState({ sidecar: true, full2khz: true }, "native-sidecar") === "native2k");
    check("V4 native", physicsState({ sidecar: true, full2khz: false }, "native-sidecar") === "native");
    check("V4 fell back to WebAssembly", physicsState({ sidecar: true, full2khz: true }, "wasm-mt") === "wasm");
    check("the game's own physics", physicsState({ sidecar: true, full2khz: true }, "page") === "page");
    check("no drive yet: not claimed native, even with the sidecar on offer", physicsState({ sidecar: true, full2khz: true }, null) === "notYet");
    check("no wheel", wheelState({ device: null, ok: false }).kind === "none" && wheelState(undefined).kind === "none");
    check("native force feedback", same(wheelState({ device: " CSL DD ", nativeFfb: true }), { kind: "native", device: "CSL DD" }));
    check("held by another program", wheelState({ device: "G29", nativeFfb: false, busy: true }).kind === "busy");
    check("found, not driven natively", wheelState({ device: "G29", nativeFfb: false }).kind === "notNative");
  });

  installPage();

  await run("the heartbeat under lc-desktop", async () => {
    const stop = startLauncherHeartbeat();
    await settle();
    const beats = () => posted.filter((p) => p.path === "/__launcher/alive");
    check("a beat at once, saying the page can be seen", beats().length === 1 && beats()[0].body.hidden === false && beats()[0].body.closing === false, JSON.stringify(beats()));
    check("then every 5 s", timersOf(5000, true).length === 1);
    fakeDocument.visibilityState = "hidden";
    fire(docListeners, "visibilitychange");
    check("hidden: said at once", beats().length === 2 && beats()[1].body.hidden === true);
    fakeDocument.visibilityState = "visible";
    fire(winListeners, "pagehide");
    const last = beats()[beats().length - 1];
    check("going: closing, sent with keepalive", last.body.closing === true && last.keepalive);
    stop();
    check("stopped: no timer, no listener", timersOf(5000, true).length === 0 && (docListeners.get("visibilitychange")?.size ?? 0) === 0);
  });

  await run("the window's place reported under lc-desktop", async () => {
    posted.length = 0;
    timers.clear();
    const stop = startDesktopWindowReporter();
    await settle();
    const sent = () => posted.filter((p) => p.path === "/__launcher/window");
    check("on the screen at start: not moved", moved.length === 0);
    const poll = timersOf(2000, true);
    check("the place looked at every 2 s", poll.length === 1);
    fakeWindow.screenX = 300;
    poll[0].fn();
    const debounce = timersOf(1500, false);
    check("a move waits for the window to keep still", debounce.length === 1 && sent().length === 0);
    debounce[0].fn();
    await settle();
    check(
      "then sends its place",
      sent().length === 1 && same(sent()[0].body, { placement: { left: 300, top: 80, width: 1280, height: 720 } }) && !sent()[0].keepalive,
      JSON.stringify(sent()),
    );
    // Maximised by hand: not a place to keep
    fakeWindow.outerWidth = 2560;
    fakeWindow.outerHeight = 1415;
    fire(winListeners, "resize");
    timersOf(1500, false).forEach((t) => t.fn());
    await settle();
    check("filling the screen: nothing sent", sent().length === 1);
    fakeWindow.outerWidth = 1280;
    fakeWindow.outerHeight = 720;
    fakeWindow.screenX = 400;
    fire(winListeners, "pagehide");
    await settle();
    const last = sent()[sent().length - 1];
    check("going: its place, sent with keepalive", sent().length === 2 && same(last.body, { placement: { left: 400, top: 80, width: 1280, height: 720 } }) && last.keepalive);
    fire(winListeners, "pagehide");
    await settle();
    check("the same place isn't sent twice", sent().length === 2);
    stop();
    check("stopped: no timer, no listener", timersOf(2000, true).length === 0 && (winListeners.get("resize")?.size ?? 0) === 0);
  });

  await run("a window not shown yet (no size) is placed once it has one", async () => {
    posted.length = 0;
    moved.length = 0;
    timers.clear();
    Object.assign(fakeWindow, { screenX: 0, screenY: 0, outerWidth: 0, outerHeight: 0 });
    const stop = startDesktopWindowReporter();
    await settle();
    check("no size at the start: not moved", moved.length === 0);
    // Shown, on the screen: nothing to do, and nothing done again later
    Object.assign(fakeWindow, { screenX: 100, screenY: 80, outerWidth: 1280, outerHeight: 720 });
    timersOf(2000, true).forEach((t) => t.fn());
    fakeWindow.screenX = 9000;
    timersOf(2000, true).forEach((t) => t.fn());
    check("placed once, when it has a size", moved.length === 0, JSON.stringify(moved));
    stop();
    // Shown off every screen: moved onto one then
    Object.assign(fakeWindow, { screenX: 0, screenY: 0, outerWidth: 0, outerHeight: 0 });
    const again = startDesktopWindowReporter();
    await settle();
    Object.assign(fakeWindow, { screenX: 9000, screenY: 80, outerWidth: 1280, outerHeight: 720 });
    timersOf(2000, true).forEach((t) => t.fn());
    check("shown off every screen: moved onto it", same(moved, [[640, 373]]), JSON.stringify(moved));
    again();
    Object.assign(fakeWindow, { screenX: 100, screenY: 80, outerWidth: 1280, outerHeight: 720 });
    timers.clear();
  });

  await run("maximised on macOS: the page fills the work area", async () => {
    const base = { os: "macos", window: true, prefs: { ...prefs(), mode: "maximized" as const }, overrides: { fullscreen: false, uncappedFps: null, webgpu: null } };
    check("macOS, maximised: by hand", fillsByHand(base));
    check("elsewhere the flag does it", !fillsByHand({ ...base, os: "windows" }) && !fillsByHand({ ...base, os: "linux" }));
    check("windowed or full screen: no", !fillsByHand({ ...base, prefs: prefs() }) && !fillsByHand({ ...base, prefs: { ...prefs(), mode: "fullscreen" } }));
    check("--fullscreen wins over the saved mode", !fillsByHand({ ...base, overrides: { ...base.overrides, fullscreen: true } }));
    check("in the player's default browser: no", !fillsByHand({ ...base, window: false }));
    posted.length = 0;
    moved.length = 0;
    timers.clear();
    serverOs = "macos";
    serverPrefs = { ...prefs(), mode: "maximized" };
    const stop = startDesktopWindowReporter();
    await settle();
    check("moved to the work area's corner and sized to it", same(moved, [[0, 25]]) && same(resized, [[2560, 1415]]), JSON.stringify({ moved, resized }));
    fakeWindow.screenX = 0;
    fakeWindow.screenY = 25;
    fakeWindow.outerWidth = 2560;
    fakeWindow.outerHeight = 1415;
    timersOf(2000, true).forEach((t) => t.fn());
    timersOf(1500, false).forEach((t) => t.fn());
    fire(winListeners, "pagehide");
    await settle();
    check("its place isn't kept", posted.filter((p) => p.path === "/__launcher/window").length === 0);
    stop();
    // The game's page shown again (mounted again) after the player made the window smaller: left as it is
    Object.assign(fakeWindow, { screenX: 100, screenY: 80, outerWidth: 1280, outerHeight: 720 });
    const again = startDesktopWindowReporter();
    await settle();
    check("filled once a page only", resized.length === 1 && moved.length === 1, JSON.stringify({ moved, resized }));
    again();
    serverOs = "linux";
    serverPrefs = prefs();
    Object.assign(fakeWindow, { screenX: 100, screenY: 80, outerWidth: 1280, outerHeight: 720 });
  });

  console.log(failures ? `\n${failures} of ${checks} checks failed.` : `\nAll ${checks} desktop window checks passed.`);
  process.exit(failures ? 1 : 0);
}

void main();
