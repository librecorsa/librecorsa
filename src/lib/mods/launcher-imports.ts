/**
 * The offline launcher's import folder (launcher/api.go): circuits and cars a player copied there from another game,
 * converted into mod packages by the converter that comes with the launcher. Only the launcher answers these, on
 * 127.0.0.1; the game served anywhere else never asks.
 *
 * Every call carries the launcher's header, which a page of another site can't send without a preflight the launcher
 * never answers, and the session cookie the launcher gave the window it opened (launcher/session.go), which the
 * browser sends by itself: the launcher refuses a call without either.
 */

const HEADER = { "X-LibreCorsa-Launcher": "1" } as const;

/** The importers a folder can be recognised for (scripts/mods/importers/<kind>.ts), and what isn't one */
export type ImportKind = "ac-track" | "ac-car" | "sd-track" | "sd-car" | "blender-track" | "unknown" | "archive" | "file" | "link";

/** A circuit or a car the launcher found in an entry of the import folder, wherever it is in it */
export interface ImportItem {
  /**
   * Where it is in the entry: "" for the entry itself, else its folders (an archive inside being one of them, as in
   * "pack.rar/content/cars/my_car"). A conversion names it by this.
   */
  path: string;
  /** Its folder's name */
  name: string;
  kind: ImportKind;
  available: boolean;
  /** It is in an archive, so it is unpacked to be converted */
  inArchive?: boolean;
}

/**
 * An entry of the import folder: a folder or an archive. `kind`, `source` and `available` describe it as a whole (its
 * first item's), as the first launchers said; a launcher whose `features` list "items" lists each item it holds.
 */
export interface ImportFolder {
  name: string;
  kind: ImportKind;
  /** What the importer is given, relative to the import folder */
  source?: string;
  /** Whether the launcher's converter has the importer for the kind */
  available: boolean;
  /** The archive's format, when it is one */
  archive?: "zip" | "7z" | "rar";
  /** The circuits and cars in it */
  items?: ImportItem[];
  /** Why what it holds can't be read (a password, a damaged archive), in English: the launcher's words */
  problem?: string;
  /** An archive still being read: the list is asked for again shortly */
  scanning?: boolean;
}

export interface PinnedDownload {
  name: string;
  version: string;
  url: string;
  sha256: string;
  bytes: number;
}

export interface LauncherToolchain {
  state: "ready" | "missing" | "unsupported";
  /** Where the tools go, beside the browser profile */
  dir: string;
  /** What the first conversion downloads (the launcher pins each one's address and SHA-256) */
  downloads?: PinnedDownload[];
  /** What uv fetches after them, roughly: Python and the converters' packages */
  pythonApproxBytes?: number;
  python?: string;
}

export interface LauncherCredit {
  author?: string;
  license?: string;
  licenseUrl?: string;
  url?: string;
  note?: string;
}

export interface ConvertedPackage {
  id: string;
  name: string;
  version?: string;
  credit?: LauncherCredit;
  /** Its circuits (a circuit of several layouts is several, each with its layout) and its cars */
  content?: { type: "circuit" | "car"; id: string; name: string; layout?: string; credit?: LauncherCredit }[];
}

/**
 * A step of a conversion: the launcher's own ("copy", "unpack", "convert", "check", by `id`, on the item `name`) or
 * the converter's (its `==> <step>` lines, by `title`, in the converter's words)
 */
export interface JobStep {
  id?: string;
  title?: string;
  name?: string;
  state: "running" | "done" | "failed" | "cancelled";
}

/** One of the values an option takes, with its name (a car's or a class's, as the game writes it) */
export interface ImportChoice {
  id: string;
  title: string;
}

/** What the launcher's converter lets a player choose for a car's import (scripts/mods/lib/import-options.ts) */
export interface LauncherConverterOptions {
  car: { classes: ImportChoice[]; bases: ImportChoice[]; sounds: ImportChoice[]; fixes: string[] };
}

/**
 * A player's choices for an Assetto Corsa car's import, each left out as the importer decides
 */
export interface CarImportOptions {
  class?: string;
  /** The game car whose model it drives on */
  base?: string;
  /** "keep": its own physics even when it spins or slides on the test drive; "base": its base car's */
  physics?: "keep" | "base";
  /** The changes not to make, by kind, or "all" */
  skipFixes?: string[];
  /** The livery folders to take */
  skins?: string[];
  /** The game car it sounds as */
  sound?: string;
}

/** A change the importer made to a car's data so that it drives */
export interface JobFix {
  /** The car, in a pack */
  name?: string;
  kind: string;
  from: string;
  to: string;
  /** Why, in English: the converter's words */
  why: string;
}

/** What a check found out of a car */
export interface CarFinding {
  name: string;
  base: ImportChoice;
  class: ImportChoice;
  /** Whose physics its import would drive with: its own, or its base car's */
  physics: "own" | "base";
  /** Its own were left out only for how it handles, and may be kept */
  keepable?: boolean;
  /** It has a sound of its own; else it sounds as the game car `sound` */
  ownSound: boolean;
  sound: string;
  liveries: string[];
}

/** An installed mod an older version of its importer made */
export interface OlderPackage {
  package: string;
  name: string;
  /** What it was converted from is in the import folder */
  found: boolean;
}

/** What to do about a car that can't drive as it was made: change its data, ask first, or leave it */
export type FixMode = "fix" | "ask" | "leave";
export const FIX_MODES: readonly FixMode[] = ["fix", "ask", "leave"];

export interface LauncherJob {
  id: number;
  /** "inspect": an item read and driven as its import would, with nothing converted */
  type: "toolchain" | "convert" | "test" | "inspect";
  state: "running" | "done" | "failed" | "cancelled";
  folder?: string;
  kind?: ImportKind;
  /** "uv", "node" (downloading), "python" (uv fetching Python and the packages), "convert", "check" */
  step?: string;
  done?: number;
  total?: number;
  startedAt: number;
  endedAt?: number;
  error?: string;
  /** The tail of the programs' output, and how many lines there have been */
  log: string[];
  logLines: number;
  packages?: ConvertedPackage[];
  /** The package check's problems */
  problems?: string[];
  /** What the importer said about the source's licence */
  notes?: string[];
  /** The item converted (its path in the folder), when one was named */
  item?: string;
  /** The racing-line mode a conversion with a circuit in it runs */
  lines?: LineMode;
  /** What the conversion did and does, in order */
  steps?: JobStep[];
  /** The running step's progress, as the converter says it */
  progress?: { percent: number; what?: string };
  /** What the converter warned of: done, but not all as it should be */
  warnings?: string[];
  /** The converter's last word: what it wrote, or (`reason`) why it failed, in plain words */
  summary?: string;
  reason?: string;
  /** A test's package (its id in the mods folder), and what the test found, a sentence each */
  package?: string;
  results?: string[];
  /** The player's choices it runs with */
  options?: CarImportOptions;
  /** What the importer changed so that the cars drive (each is among the warnings too) */
  fixes?: JobFix[];
  /** The cars whose own physics may be kept all the same */
  offers?: { folder: string; item: string; name: string }[];
  /** What a check found out of a car */
  car?: CarFinding;
  /** A conversion of mods an older importer made */
  update?: boolean;
}

export interface LauncherImports {
  /**
   * What this launcher's API does beyond the first one's: "items" (an item converted on its own), "upload", "lines"
   * (a circuit's racing-line mode), "test", "options" (a player's choices for a car), "inspect" (an item checked
   * before it is converted), "update" (mods an older importer made, converted again)
   */
  features?: string[];
  importDir: string;
  modsDir: string;
  converter: { available: boolean; version?: string; importers?: string[]; options?: LauncherConverterOptions };
  toolchain: LauncherToolchain;
  folders: ImportFolder[];
  job: LauncherJob | null;
  /** The installed mods an older version of their importer made */
  older?: OlderPackage[];
}

/** A call the launcher refused, with its reason's code ("busy", "not-ready", "bad-folder", "no-importer", "link", …) */
export class LauncherError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The launcher listens on 127.0.0.1 only (launcher/main.go), and serves a production build: anywhere else, and on a
 * clone's dev server, there is nothing to ask
 */
const onLoopback = (): boolean =>
  typeof window !== "undefined" && process.env.NODE_ENV === "production" && /^(127\.0\.0\.1|localhost)$/.test(window.location.hostname);

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, keepalive = false): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: method === "POST" ? { ...HEADER, "Content-Type": "application/json" } : HEADER,
    body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
    cache: "no-store",
    credentials: "same-origin",
    // A page that is going still gets its last word out
    keepalive,
  });
  const data = (await res.json().catch(() => null)) as (T & { code?: string; error?: string }) | null;
  if (!res.ok || !data) throw new LauncherError(data?.code ?? String(res.status), data?.error ?? res.statusText);
  return data;
}

/**
 * Whether the game runs under a launcher that has the import folder (`GET /__launcher`): "none" when it doesn't (or
 * isn't a launcher), "session" in the window the launcher opened, "no-session" in any other, which may not convert
 */
export type LauncherPresence = "none" | "session" | "no-session";

/** What `GET /__launcher` says about the launcher (launcher/server.go serveIdentity) */
interface LauncherIdentity {
  app?: string;
  imports?: boolean;
  session?: boolean;
  /** It runs the force feedback bridge itself (launcher/ffbrelay.go) and has the bridge's port */
  ffb?: boolean;
  /** What its API does beyond the first launchers' (`GET /__launcher/imports` and the identity list them; lc-desktop adds "window", "quit", "files", …; older launchers don't) */
  features?: string[];
}

/** Asked once per page: the answer can't change while it is open, and a dev server would log a 404 at each ask */
let identity: Promise<LauncherIdentity | null> | null = null;

/** Known once `GET /__launcher` has answered (the title menu asks at start-up, LauncherUpdate.tsx) */
let knownInApp = false;
let knownIdentity: LauncherIdentity | null = null;

function launcherIdentity(): Promise<LauncherIdentity | null> {
  identity ??= askLauncher().then((id) => {
    knownInApp = id !== null;
    knownIdentity = id;
    return id;
  });
  return identity;
}

/** The features the launcher's identity lists, in the window that holds its session only; none anywhere else */
const featuresOf = (id: LauncherIdentity | null): readonly string[] => (id?.session === true && Array.isArray(id.features) ? id.features : []);

/** The launcher's features in this window (`GET /__launcher`): none on the web, in another window, or a launcher that lists none */
export const launcherFeatures = (): Promise<readonly string[]> => launcherIdentity().then(featuresOf);

/** launcherFeatures() for code that can't wait: none until the launcher has answered (the first call asks it) */
export const launcherFeaturesNow = (): readonly string[] => {
  void launcherIdentity();
  return featuresOf(knownIdentity);
};

/** Whether the game runs in the desktop app (any release of it), whose storage is its own and starts empty */
export const desktopApp = (): Promise<boolean> => launcherIdentity().then((id) => id !== null);

/** desktopApp() for code that can't wait: false until the launcher has answered (the first call asks it) */
export const inDesktopApp = (): boolean => {
  void launcherIdentity();
  return knownInApp;
};

export function launcherPresence(): Promise<LauncherPresence> {
  return launcherIdentity().then((id) => (id?.imports !== true ? "none" : id.session === true ? "session" : "no-session"));
}

/**
 * Whether the game runs in a desktop app that drives the wheel's force feedback itself, so a player never starts the
 * bridge by hand: false in a browser, and in an app released before it did, or whose bridge port another program has
 */
export const launcherRunsFfb = (): Promise<boolean> => launcherIdentity().then((id) => id?.ffb === true);

async function askLauncher(): Promise<LauncherIdentity | null> {
  if (!onLoopback()) return null;
  try {
    const res = await fetch("/__launcher", { cache: "no-store" });
    if (!res.ok) return null;
    const id = (await res.json()) as LauncherIdentity;
    return id.app === "librecorsa-launcher" ? id : null;
  } catch {
    return null;
  }
}

/** A call to the launcher's API (the guard's header, the session's cookie); refused calls throw a LauncherError */
export const launcherCall = call;

export const readImports = (): Promise<LauncherImports> => call("GET", "/__launcher/imports");

export const readJob = (): Promise<{ job: LauncherJob | null; toolchain: LauncherToolchain }> => call("GET", "/__launcher/convert");

/** Whether the launcher does what a feature names (a launcher released before it was named refuses what it needs) */
export const launcherHas = (state: Pick<LauncherImports, "features"> | null | undefined, feature: "items" | "upload" | "lines" | "test" | "options" | "inspect" | "update"): boolean =>
  Array.isArray(state?.features) && state.features.includes(feature);

/**
 * How long a circuit's conversion searches for the AI's racing lines: "quick" none (the minimum-curvature line, about
 * a minute a circuit), "good" the light search (a few minutes a layout), "best" the full one the game's own circuits
 * get. A launcher without "lines" runs "good".
 */
export type LineMode = "quick" | "good" | "best";
export const LINE_MODES: readonly LineMode[] = ["quick", "good", "best"];

/**
 * Converts an entry of the import folder: the item at `item` (its path in it), or every item in it when none is
 * named; its circuits with the racing-line mode `lines`. Name an item only to a launcher that has "items", and a mode
 * only to one that has "lines", and a car's choices only to one that has "options": an older one refuses a body it
 * doesn't know.
 */
export const startConvert = async (folder: string, item?: string, lines?: LineMode, options?: CarImportOptions): Promise<LauncherJob> =>
  (
    await call<{ job: LauncherJob }>("POST", "/__launcher/convert", {
      folder,
      ...(item === undefined ? {} : { item }),
      ...(lines === undefined ? {} : { lines }),
      ...(options === undefined ? {} : { options }),
    })
  ).job;

/**
 * Reads an Assetto Corsa car or circuit of the import folder as its import would, and drives the car, without
 * converting anything (a launcher with "inspect"): what would come of it, as a job
 */
export const startInspect = async (folder: string, item: string, options?: CarImportOptions): Promise<LauncherJob> =>
  (await call<{ job: LauncherJob }>("POST", "/__launcher/inspect", { folder, item, ...(options === undefined ? {} : { options }) })).job;

/** Converts the installed mods an older importer made again, as they were chosen (a launcher with "update") */
export const startUpdate = async (): Promise<LauncherJob> => (await call<{ job: LauncherJob }>("POST", "/__launcher/convert/update", {})).job;

/**
 * Puts an archive the player picked in the import folder (a launcher with "upload"), where it is listed and converted
 * as one copied there. Sent as it is, read from the file as it goes. Returns its name there, "<name> (2).zip" when
 * the name was taken.
 */
export async function putInImportFolder(file: File): Promise<string> {
  const res = await fetch("/__launcher/import-file", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/octet-stream", "X-LibreCorsa-File": encodeURIComponent(file.name) },
    body: file,
    cache: "no-store",
    credentials: "same-origin",
  });
  const data = (await res.json().catch(() => null)) as { name?: string; code?: string; error?: string } | null;
  if (!res.ok || typeof data?.name !== "string") throw new LauncherError(data?.code ?? String(res.status), data?.error ?? res.statusText);
  return data.name;
}

/**
 * Tests a package in the launcher's mods folder (a launcher with "test"): the mod tool's checks (`npm run mod -- test`:
 * its cars driven, their sound's level, an AI lap of each circuit), run as a job like a conversion, the result in
 * plain words. It changes nothing in the package
 */
export const startTest = async (packageId: string): Promise<LauncherJob> =>
  (await call<{ job: LauncherJob }>("POST", "/__launcher/test", { package: packageId })).job;

export const startToolchain = async (options?: { repair?: boolean }): Promise<LauncherJob> =>
  (await call<{ job: LauncherJob }>("POST", "/__launcher/toolchain", options?.repair ? { repair: true } : {})).job;

export const cancelJob = async (): Promise<void> => {
  await call("POST", "/__launcher/convert/cancel");
};

/** The player's folders the launcher opens in Finder, Explorer or the file manager (launcher/appapi.go) */
export type LauncherFolder = "mods" | "import" | "data";

export const openLauncherFolder = async (folder: LauncherFolder): Promise<void> => {
  await call("POST", "/__launcher/open-folder", { folder });
};

/** The launcher's own update (launcher/update.go), as GET /__launcher/update answers */
export interface LauncherUpdate {
  /** The running launcher's version; `run` changes with each start, so a page waiting through a restart sees it */
  version: string;
  run: string;
  /**
   * "ready": a newer release is downloaded, to install with a restart; "available": one is out that this launcher
   * can't install itself (downloaded by hand from `releaseUrl`); "failed": the newer one couldn't be installed
   */
  state: "none" | "downloading" | "ready" | "available" | "failed";
  latest?: string;
  selfUpdate: boolean;
  reason?: string;
  error?: string;
  releaseUrl: string;
}

export const readLauncherUpdate = (): Promise<LauncherUpdate> => call("GET", "/__launcher/update");

/** Installs the downloaded update: the launcher stops, a new one takes the game's window over (`run` changes) */
export const restartLauncherForUpdate = async (): Promise<void> => {
  await call("POST", "/__launcher/update/restart");
};

/** LibreCorsa in the player's Steam library (launcher/steam.go), as GET /__launcher/steam answers */
export interface LauncherSteam {
  /** This launcher can add itself; `reason` says why not: "dev" (a clone), "translocated" (a macOS app run from Downloads) */
  available: boolean;
  reason?: string;
  /** Steam is installed, with this many accounts (each gets the game) */
  found: boolean;
  accounts: number;
  /** Accounts whose entry runs this launcher, and accounts whose LibreCorsa entry runs another copy */
  added: number;
  other: number;
  /** Steam runs: nothing can be written until it quits */
  running: boolean;
  /** An account's shortcuts file can't be read (it is left as it is) */
  problem?: string;
}

/** Whether LibreCorsa is in Steam; a launcher released before this answers 404 (a LauncherError) */
export const readLauncherSteam = (): Promise<LauncherSteam> => call("GET", "/__launcher/steam");

/**
 * Adds LibreCorsa to Steam as a non-Steam game, with its art, or brings its entry and art up to date. Refused with
 * "steam-running" while Steam runs (it writes its shortcuts from memory when it quits), "no-steam", "unavailable"
 * or "steam-failed" (with the launcher's words).
 */
export const addLauncherToSteam = (): Promise<{ result: "added" | "updated"; accounts: number }> => call("POST", "/__launcher/steam");

/** Where the launcher keeps its data (launcher/datafolder.go), as GET /__launcher/data-folder answers */
export interface LauncherDataFolder {
  dir: string;
  defaultDir: string;
  /** "flag": the launcher was started with --data, which sets it (fixed) */
  source: "default" | "saved" | "flag";
  fixed: boolean;
  /** Bytes a move copies: the browser profile and the site's files */
  size: number;
  /** The browser profile the game runs in ("" in the system's browser), and whether it is in the data folder */
  profile: string;
  profileHere: boolean;
  pending?: { dir: string; move: boolean };
  /** Why the last change didn't go through, in the launcher's words */
  lastError?: string;
  /** The system's folder dialog can be shown; else the folder's path is typed in */
  dialog: boolean;
}

/** What a folder would do as the data folder (launcher/datafolder.go dataCheck) */
export interface LauncherDataCheck {
  /** The folder the data goes in: a LibreCorsa folder inside the one picked */
  dir: string;
  default: boolean;
  exists: boolean;
  hasData: boolean;
  need: number;
  /** Free bytes on its drive, -1 unknown */
  free: number;
  canSwitch: boolean;
  canMove: boolean;
  problem?: string;
  message?: string;
  moveProblem?: string;
  moveMessage?: string;
}

/** A launcher released before this answers 404 (a LauncherError) */
export const readLauncherDataFolder = (): Promise<LauncherDataFolder> => call("GET", "/__launcher/data-folder");

/** Shows the system's folder dialog; refused with "no-dialog" where there is none (type the path instead) */
export const pickLauncherDataFolder = (): Promise<{ cancelled?: boolean; check?: LauncherDataCheck }> => call("POST", "/__launcher/data-folder/pick");

export const checkLauncherDataFolder = async (dir: string): Promise<LauncherDataCheck> =>
  (await call<{ check: LauncherDataCheck }>("POST", "/__launcher/data-folder/check", { dir })).check;

/**
 * Uses dir (a check's) as the data folder from now on, moving the data there or starting on what it holds. The launcher
 * then closes the game's window, puts the change in place and opens the game again.
 */
export const changeLauncherDataFolder = async (dir: string, mode: "move" | "switch"): Promise<void> => {
  await call("POST", "/__launcher/data-folder", { dir, mode });
};

/** How often an open page of the game tells the launcher so (it quits 2 minutes after the last; launcher/lifetime.go) */
const HEARTBEAT_MS = 30_000;
/**
 * How often under lc-desktop, which opens its window again when a page that can be seen stops calling for 45 s (a
 * GPU hang; crates/lc-desktop/src/lifetime.rs)
 */
const WATCHED_HEARTBEAT_MS = 5_000;

const pageId = (): string => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `page-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
};

/**
 * Tells the launcher, while the game runs under it, that this page is open: at once and every 30 s, and that it
 * goes when it closes or reloads (pagehide). The launcher quits once no page of the game is left, when it has no
 * browser window of its own to watch. Under lc-desktop (the "window" feature) every 5 s instead, saying whether the
 * page is hidden, and at once when that changes: a hidden page's timers are slowed, so only a page that can be seen
 * is taken as hung when it goes quiet. Returns the stop.
 */
export function startLauncherHeartbeat(): () => void {
  if (!onLoopback()) return () => {};
  const page = pageId();
  let timer: number | undefined;
  let stopped = false;
  let watched = false;
  const beat = (closing: boolean): void => {
    void fetch("/__launcher/alive", {
      method: "POST",
      headers: { ...HEADER, "Content-Type": "application/json" },
      // An older launcher refuses a field it doesn't know
      body: JSON.stringify(watched ? { page, closing, hidden: document.visibilityState === "hidden" } : { page, closing }),
      cache: "no-store",
      credentials: "same-origin",
      // A page that is going still gets its last word out
      keepalive: closing,
    }).catch(() => {});
  };
  const onHide = (): void => beat(true);
  const onShow = (e: PageTransitionEvent): void => {
    // Back from the browser's page cache: open again
    if (e.persisted) beat(false);
  };
  const onVisibility = (): void => beat(false);
  void Promise.all([launcherPresence(), launcherFeatures()]).then(([p, features]) => {
    if (stopped || p === "none") return;
    watched = features.includes("window");
    beat(false);
    timer = window.setInterval(() => beat(false), watched ? WATCHED_HEARTBEAT_MS : HEARTBEAT_MS);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    if (watched) document.addEventListener("visibilitychange", onVisibility);
  });
  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener("pagehide", onHide);
    window.removeEventListener("pageshow", onShow);
    document.removeEventListener("visibilitychange", onVisibility);
  };
}
