/**
 * The desktop app's window (lc-desktop, crates/lc-desktop/src/window.rs) as the page sees it: how it opens (mode,
 * screen, frame rate, Linux WebGPU), Restart window and Quit to desktop, what the app does natively, and where the
 * window was last, which the page reports since the launcher can't see it. All of it only under an lc-desktop that
 * names the "window" (or "quit") feature: in a browser, on librecorsa.org and under the old launcher nothing here is
 * shown or sent.
 */
import { launcherCall, launcherFeatures } from "@/lib/mods/launcher-imports";

export type WindowMode = "windowed" | "maximized" | "fullscreen";
/** Chromium has no exclusive full screen: its full screen is a borderless window over the whole screen */
export const WINDOW_MODES: readonly WindowMode[] = ["windowed", "maximized", "fullscreen"];

/** A place on the desktop in CSS pixels, as `screenX` / `outerWidth` and the Window Management API give it */
export interface WindowRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ScreenChoice extends WindowRect {
  /** The system's name for it ("Built-in Retina Display", "DELL U2720Q"); may be empty */
  label: string;
}

export interface WindowPrefs {
  mode: WindowMode;
  /** The screen it opens on; null: where the browser puts it */
  screen: ScreenChoice | null;
  /** Where the window last was while windowed */
  placement: WindowRect | null;
  uncappedFps: boolean;
  /** Linux only: Chrome with WebGPU switched on */
  webgpu: boolean;
}

export interface DesktopWheel {
  device?: string | null;
  ok?: boolean;
  /** The app drives the wheel's force feedback itself */
  nativeFfb?: boolean;
  /** Windows said another program holds the wheel */
  busy?: boolean;
  error?: string | null;
}

export interface DesktopStatus {
  version?: string;
  /** The app runs the physics natively for a page that asks (the sidecar) */
  sidecar?: boolean;
  /** Every car on the grid runs at 2 kHz, not only the player's */
  full2khz?: boolean;
  wheel?: DesktopWheel;
}

/** `GET /__launcher/window` */
export interface DesktopWindowInfo {
  prefs: WindowPrefs;
  modes: WindowMode[];
  os: string;
  /** The WebGPU switch is offered (Linux; Chrome has WebGPU on elsewhere) */
  webgpuSwitch: boolean;
  /** What the command line set for this run, which the saved choice doesn't change until it is gone */
  overrides: { fullscreen: boolean; uncappedFps: boolean | null; webgpu: boolean | null };
  /** The game runs in the app's own window, which it can open again; false in the player's default browser */
  window: boolean;
  status: DesktopStatus;
}

/** A change to the preferences (only what is named changes); `restart` opens the window again with them */
export interface WindowChange {
  mode?: WindowMode;
  screen?: ScreenChoice | null;
  placement?: WindowRect | null;
  uncappedFps?: boolean;
  webgpu?: boolean;
  restart?: boolean;
}

export type DesktopFeature = "window" | "quit";

/** Whether the game runs under an lc-desktop that does `feature` */
export const desktopHas = (feature: DesktopFeature): Promise<boolean> => launcherFeatures().then((f) => f.includes(feature));

export const readDesktopWindow = (): Promise<DesktopWindowInfo> => launcherCall("GET", "/__launcher/window");

/** Refused with "no-window" for a restart in the default browser, "body" for a value it doesn't take */
export const changeDesktopWindow = (change: WindowChange, keepalive = false): Promise<DesktopWindowInfo & { restarting: boolean }> =>
  launcherCall("POST", "/__launcher/window", change, keepalive);

/**
 * Asks the app to quit: the wheel goes to zero force, the window closes and the app exits. Refused with "busy" while a
 * conversion, a download or an update's install runs.
 */
export const quitToDesktop = async (): Promise<void> => {
  await launcherCall("POST", "/__launcher/quit");
};

// ---------------------------------------------------------------------------------------------
// Screens (the Window Management API)
// ---------------------------------------------------------------------------------------------

interface ScreenDetailedLike {
  label?: string;
  left: number;
  top: number;
  width: number;
  height: number;
  isPrimary?: boolean;
}

export interface ScreenDetailsLike {
  screens: readonly ScreenDetailedLike[];
  currentScreen: ScreenDetailedLike;
}

type WithScreenDetails = { getScreenDetails?: () => Promise<ScreenDetailsLike> };

/** lc-desktop caps a screen's name at this many characters */
const MAX_LABEL_CHARS = 120;

/** The page can ask for the list of screens (Chromium) */
export const canListScreens = (): boolean =>
  typeof window !== "undefined" && typeof (window as unknown as WithScreenDetails).getScreenDetails === "function";

/** Whether the browser lets the page see the screens: "prompt" until the player has answered its question once */
export async function screenPermission(): Promise<PermissionState | "unsupported"> {
  if (!canListScreens()) return "unsupported";
  try {
    return (await navigator.permissions.query({ name: "window-management" as PermissionName })).state;
  } catch {
    return "prompt";
  }
}

export interface ScreenList {
  screens: ScreenChoice[];
  /** The one the window is on, -1 when unknown */
  current: number;
  /** The system's main screen, -1 when unknown */
  primary: number;
}

export const sameRect = (a: WindowRect | null | undefined, b: WindowRect | null | undefined): boolean =>
  !!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height;

/** Whether the middle of `r` lies on `s` */
export const centreIn = (r: WindowRect, s: WindowRect): boolean => {
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  return x >= s.left && x < s.left + s.width && y >= s.top && y < s.top + s.height;
};

/** The API's screens as lc-desktop takes them */
export function screenList(d: ScreenDetailsLike): ScreenList {
  const screens = d.screens.map((s) => ({
    label: (s.label ?? "").trim().slice(0, MAX_LABEL_CHARS),
    left: Math.round(s.left),
    top: Math.round(s.top),
    width: Math.round(s.width),
    height: Math.round(s.height),
  }));
  const cur = d.currentScreen;
  const current = cur ? screens.findIndex((s) => sameRect(s, { left: Math.round(cur.left), top: Math.round(cur.top), width: Math.round(cur.width), height: Math.round(cur.height) })) : -1;
  return { screens, current, primary: d.screens.findIndex((s) => s.isPrimary === true) };
}

/** The screens; the first time, the browser asks the player whether the page may see them (rejects when refused) */
export async function listScreens(): Promise<ScreenList | null> {
  if (!canListScreens()) return null;
  return screenList(await (window as unknown as Required<WithScreenDetails>).getScreenDetails());
}

// ---------------------------------------------------------------------------------------------
// The window's last place
// ---------------------------------------------------------------------------------------------

/** lc-desktop's limits for a window it places (window.rs Rect::valid) */
const MIN_SIDE = 200;
const MAX_SIDE = 20000;
const MAX_COORD = 100000;

export interface WindowGeometry {
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  /** The usable part of the screen the window is on */
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
  /** The browser's full screen, or an element's */
  fullscreen: boolean;
}

const rectOf = (g: WindowGeometry): WindowRect => ({ left: Math.round(g.screenX), top: Math.round(g.screenY), width: Math.round(g.outerWidth), height: Math.round(g.outerHeight) });
const availOf = (g: WindowGeometry): WindowRect => ({ left: g.availLeft, top: g.availTop, width: g.availWidth, height: g.availHeight });

/**
 * Where the window is, to open there next time: null while it fills the screen (maximised or full screen, which are
 * modes of their own), and for a place lc-desktop wouldn't take
 */
export function placementOf(g: WindowGeometry): WindowRect | null {
  if (g.fullscreen || (g.outerWidth >= g.availWidth && g.outerHeight >= g.availHeight)) return null;
  const r = rectOf(g);
  if (![r.left, r.top, r.width, r.height].every(Number.isFinite)) return null;
  if (Math.abs(r.left) > MAX_COORD || Math.abs(r.top) > MAX_COORD) return null;
  if (r.width < MIN_SIDE || r.width > MAX_SIDE || r.height < MIN_SIDE || r.height > MAX_SIDE) return null;
  return r;
}

/**
 * Where to move a window that opened off every screen (its screen was unplugged): the middle of the screen the browser
 * says it is nearest, or null when it is on one already
 */
export function moveOnScreen(g: WindowGeometry): { x: number; y: number } | null {
  const avail = availOf(g);
  if (avail.width <= 0 || avail.height <= 0 || centreIn(rectOf(g), avail)) return null;
  return {
    x: Math.round(avail.left + Math.max(0, (avail.width - g.outerWidth) / 2)),
    y: Math.round(avail.top + Math.max(0, (avail.height - g.outerHeight) / 2)),
  };
}

/** The change that keeps `placement`: a window moved off the chosen screen opens where it was, not on that screen */
export function placementChange(placement: WindowRect, prefs: WindowPrefs, current: ScreenChoice | null = null): WindowChange {
  if (!prefs.screen || centreIn(placement, prefs.screen)) return { placement };
  return { placement, screen: current && centreIn(placement, current) ? current : null };
}

/** How long the window keeps still before its place is sent */
const REPORT_DEBOUNCE_MS = 1500;
/** A move has no event: the place is looked at this often while the page can be seen */
const MOVE_POLL_MS = 2000;

/**
 * Chrome on macOS opens an app window at the size it was given even with `--start-maximized`, so there a window that
 * should open maximised fills its screen's work area from the page. Elsewhere the flag does it; the command line's
 * full screen wins over the saved mode.
 */
export function fillsByHand(info: Pick<DesktopWindowInfo, "os" | "window" | "prefs" | "overrides">): boolean {
  return info.window && info.os === "macos" && info.prefs.mode === "maximized" && !info.overrides.fullscreen;
}

/** Filled by hand once this page: shown again later (the game's page mounted again), the window stays as the player left it */
let filledThisPage = false;

function liveGeometry(): WindowGeometry {
  const s = window.screen as Screen & { availLeft?: number; availTop?: number };
  return {
    screenX: window.screenX,
    screenY: window.screenY,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    availLeft: s.availLeft ?? 0,
    availTop: s.availTop ?? 0,
    availWidth: s.availWidth,
    availHeight: s.availHeight,
    fullscreen: document.fullscreenElement !== null || window.matchMedia("(display-mode: fullscreen)").matches,
  };
}

/**
 * In the app's own window, windowed: tells lc-desktop where the window is, once it has kept still for a moment and
 * as the page goes, so the next start opens it there. At the start, a window that opened off every screen is moved
 * onto one, one that should open maximised on macOS fills the screen (once a page), and a chosen screen that is gone is
 * forgotten. Returns the stop.
 */
export function startDesktopWindowReporter(): () => void {
  if (typeof window === "undefined") return () => {};
  let stopped = false;
  let prefs: WindowPrefs | null = null;
  let sent: string | null = null;
  let seen = "";
  let debounce: number | undefined;
  let poll: number | undefined;

  const send = (change: WindowChange, closing: boolean, key: string): void => {
    sent = key;
    void changeDesktopWindow(change, closing)
      .then((info) => {
        prefs = info.prefs;
      })
      .catch(() => {
        if (sent === key) sent = null;
      });
  };
  const placementNow = (): WindowRect | null => (prefs?.mode === "windowed" ? placementOf(liveGeometry()) : null);
  // As the page goes there is no time to ask the browser which screen it is on
  const reportNow = (): void => {
    window.clearTimeout(debounce);
    const placement = placementNow();
    const key = JSON.stringify(placement);
    if (prefs && placement && key !== sent) send(placementChange(placement, prefs), true, key);
  };
  const reportSettled = async (): Promise<void> => {
    const placement = placementNow();
    const key = JSON.stringify(placement);
    if (!prefs || !placement || key === sent) return;
    let current: ScreenChoice | null = null;
    // Moved to another screen: that one is the choice from now on, when the browser already lets the page see them
    if (prefs.screen && !centreIn(placement, prefs.screen) && (await screenPermission()) === "granted") {
      const list = await listScreens().catch(() => null);
      current = list && list.current >= 0 ? list.screens[list.current] : null;
    }
    if (!stopped && prefs) send(placementChange(placement, prefs, current), false, key);
  };
  const schedule = (): void => {
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => void reportSettled(), REPORT_DEBOUNCE_MS);
  };
  // Once the window has a size (none until the browser shows it, and a window of no size is nowhere): a window off every
  // screen is moved onto one, and one that should open maximised on macOS fills its screen's work area
  let toPlace: DesktopWindowInfo | null = null;
  const place = (): void => {
    const g = liveGeometry();
    const info = toPlace;
    if (!info || g.outerWidth <= 0 || g.outerHeight <= 0) return;
    toPlace = null;
    if (info.prefs.mode === "windowed") {
      const to = moveOnScreen(g);
      if (to) window.moveTo(to.x, to.y);
    }
    if (fillsByHand(info) && !filledThisPage) {
      filledThisPage = true;
      const area = availOf(g);
      window.moveTo(area.left, area.top);
      window.resizeTo(area.width, area.height);
    }
  };
  const look = (): void => {
    if (document.visibilityState !== "visible") return;
    place();
    const now = `${window.screenX},${window.screenY},${window.outerWidth},${window.outerHeight}`;
    if (now !== seen) {
      seen = now;
      schedule();
    }
  };

  void (async () => {
    if (!(await desktopHas("window"))) return;
    const info = await readDesktopWindow().catch(() => null);
    // In the player's default browser the window is theirs, not the app's
    if (stopped || !info || !info.window) return;
    prefs = info.prefs;
    sent = JSON.stringify(info.prefs.placement);
    seen = `${window.screenX},${window.screenY},${window.outerWidth},${window.outerHeight}`;
    toPlace = info;
    place();
    // The chosen screen is no longer there: the window opens where the browser puts it until another is chosen
    if (prefs.screen && (await screenPermission()) === "granted") {
      const list = await listScreens().catch(() => null);
      const chosen = prefs.screen;
      if (!stopped && list && !list.screens.some((s) => sameRect(s, chosen))) {
        void changeDesktopWindow({ screen: null })
          .then((next) => {
            prefs = next.prefs;
          })
          .catch(() => {});
      }
    }
    if (stopped) return;
    window.addEventListener("resize", schedule);
    window.addEventListener("pagehide", reportNow);
    poll = window.setInterval(look, MOVE_POLL_MS);
  })();

  return () => {
    stopped = true;
    window.clearTimeout(debounce);
    window.clearInterval(poll);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("pagehide", reportNow);
  };
}
