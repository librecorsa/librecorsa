/**
 * The desktop app's own calls (crates/lc-desktop/src/api.rs): a file saved in the player's folders, those folders
 * opened, Discord presence, the wheel's state, its force-feedback choices and the car's rotation, the telemetry export,
 * the rooms `librecorsa://` links ask to join, and the files kept for offline play. Only the desktop app (lc-desktop) answers them, in the window it
 * opened, and only those its identity lists as features (`launcherFeatures`): on the web and in the older Go launcher
 * nothing here is called.
 *
 * Every call carries the launcher's header and the session cookie, as the launcher's other calls do
 * (launcher-imports.ts).
 */
import { LauncherError, launcherFeatures, launcherFeaturesNow } from "@/lib/mods/launcher-imports";

const HEADER = { "X-LibreCorsa-Launcher": "1" } as const;

/** What the desktop app adds, each listed by its identity only when it has it */
export type DesktopFeature =
  | "save-file"
  | "user-folders"
  | "wheel"
  | "drop-install"
  | "presence"
  /** The Join button on the player's Discord profile: `joinRoom` in a presence update */
  | "presence-join"
  | "ffb-playout"
  | "wheel-range"
  | "telemetry"
  /** `librecorsa://join/<code>` links the app was opened with while it ran: the room to join, as an invite */
  | "links"
  /** The site's hosted files kept on disk by the app, and "Download all" */
  | "keeps-files";

/** Whether the desktop app does `feature` in this window */
export const desktopHas = async (feature: DesktopFeature): Promise<boolean> => (await launcherFeatures()).includes(feature);

/** desktopHas() for code that can't wait: false until the launcher has answered */
export const desktopHasNow = (feature: DesktopFeature): boolean => launcherFeaturesNow().includes(feature);

/** The player's folders in Documents/LibreCorsa a file the game makes goes in */
export type PlayerFolder = "screenshots" | "replays" | "setups" | "results";

export interface SavedFile {
  folder: PlayerFolder;
  /** Its name in the folder: the one asked for, or "<name> (2).<ext>" when that was taken */
  name: string;
  /** Its full path, and the folder's */
  path: string;
  dir: string;
}

async function answer<T>(res: Response): Promise<T> {
  const data = (await res.json().catch(() => null)) as (T & { code?: string; error?: string }) | null;
  if (!res.ok || !data) throw new LauncherError(data?.code ?? String(res.status), data?.error ?? res.statusText);
  return data;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
    credentials: "same-origin",
  });
}

/** Saves `blob` as a new file in one of the player's folders (never over another file); refused with a LauncherError */
export async function saveToPlayerFolder(folder: PlayerFolder, name: string, blob: Blob): Promise<SavedFile> {
  const res = await fetch("/__launcher/save-file", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/octet-stream", "X-LibreCorsa-Folder": folder, "X-LibreCorsa-File": encodeURIComponent(name) },
    body: blob,
    cache: "no-store",
    credentials: "same-origin",
  });
  return answer<SavedFile>(res);
}

/**
 * Opens one of the player's folders in Finder, Explorer or the file manager ("documents": Documents/LibreCorsa itself;
 * "telemetry": the logs the app writes itself), with `file` (a name in it) selected when it is there
 */
export async function openPlayerFolder(folder: PlayerFolder | "telemetry" | "documents", file?: string): Promise<void> {
  await answer(await post("/__launcher/open-folder", file ? { folder, file } : { folder }));
}

/** What the player is doing, for their Discord profile: words already in their language, nothing personal */
export interface PresenceUpdate {
  activity: "off" | "menu" | "garage" | "practice" | "qualifying" | "race" | "online" | "career" | "replay";
  details?: string;
  state?: string;
  /** When the session started (ms since 1970) */
  startedAt?: number;
  /**
   * The online room a friend who sees the profile may join (presence.ts joinableRoom): its code only, never a link.
   * The desktop app builds the link to the site it was made for, and a build without one shows no button. Sent only
   * where the app lists "presence-join"
   */
  joinRoom?: string;
}

export async function sendPresence(update: PresenceUpdate, keepalive = false): Promise<void> {
  const res = await fetch("/__launcher/presence", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(update),
    cache: "no-store",
    credentials: "same-origin",
    keepalive,
  });
  if (!res.ok) await answer(res);
}

/** What the desktop app was handed by a `librecorsa://` link while it ran (links.rs): a room to join, given once */
export interface LinkTaken {
  /** The room's code, as a `?room=` invite gives it */
  join: string | null;
  /** The app is quitting */
  closing: boolean;
}

/** A room a link asked to join, taken once; waits at most `waitS` seconds for one */
export async function takeLink(waitS: number, signal?: AbortSignal): Promise<LinkTaken> {
  const res = await fetch("/__launcher/links", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/json" },
    body: JSON.stringify({ wait: waitS }),
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  return answer<LinkTaken>(res);
}

/** The wheel as the desktop app sees it (wheelwatch.rs) */
export interface WheelView {
  version: number;
  /** The force feedback wheel plugged in, by name */
  device: string | null;
  /** Native force feedback drives it now */
  active: boolean;
  /** Another program has its force feedback */
  busy: boolean;
  code: string;
  /** The app is quitting */
  closing: boolean;
  /** The rotation the app set on the wheel for the car driven (deg, lock to lock); null or absent when none */
  rangeDeg?: number | null;
}

/** The wheel now, or (with `after`, a version) once it has changed, waiting at most `waitS` seconds */
export async function readWheel(after?: number, waitS = 0, signal?: AbortSignal): Promise<WheelView> {
  const q = after === undefined ? "" : `?after=${after}&wait=${waitS}`;
  const res = await fetch(`/__launcher/wheel${q}`, { headers: HEADER, cache: "no-store", credentials: "same-origin", signal });
  return answer<WheelView>(res);
}

/** The desktop app's force-feedback choices (ffbprefs.rs), kept in its config folder */
export interface FfbPrefs {
  /** Every physics step's force played on the wheel at 500 Hz, not the newest of each frame */
  playout: boolean;
  /** The wheel turned down to the car's steering lock while driving (desktop/wheel-range.ts) */
  matchCarRotation: boolean;
}

export interface FfbInfo {
  prefs: FfbPrefs;
  /** What the command line sets for this run (`--ffb-playout`), null when it doesn't */
  overrides: { playout: boolean | null };
  /** Whether the playout runs now */
  playout: boolean;
  /** Whether this app can set a wheel's rotation at all (macOS and Linux) */
  rangeSupported: boolean;
  /** The rotation set on the wheel now (deg), null when none */
  rangeDeg: number | null;
}

export async function readFfb(): Promise<FfbInfo> {
  const res = await fetch("/__launcher/ffb", { headers: HEADER, cache: "no-store", credentials: "same-origin" });
  return answer<FfbInfo>(res);
}

/** Changes and saves one choice or both */
export async function changeFfb(change: Partial<FfbPrefs>): Promise<FfbInfo> {
  return answer<FfbInfo>(await post("/__launcher/ffb", change));
}

/** The car's rotation as a drive starts (or changes), null as it ends; `keepalive` as the page goes */
export async function sendWheelRange(range: { carDeg: number; playerDeg: number } | null, keepalive = false): Promise<FfbInfo> {
  const res = await fetch("/__launcher/wheel-range", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(range ?? { carDeg: null }),
    cache: "no-store",
    credentials: "same-origin",
    keepalive,
  });
  return answer<FfbInfo>(res);
}

/** The telemetry export's choice (telemetry.rs), kept in the app's config folder */
export interface TelemetryPrefs {
  /** Every stint driven saved as a MoTeC i2 log (.ld and .ldx) in Documents/LibreCorsa/Telemetry */
  enabled: boolean;
}

export interface TelemetryInfo {
  prefs: TelemetryPrefs;
  /** The Telemetry folder */
  dir: string;
  /** A stint is being logged now */
  recording: boolean;
  /** The last file saved this run, null when none */
  last: string | null;
}

export async function readTelemetry(): Promise<TelemetryInfo> {
  const res = await fetch("/__launcher/telemetry", { headers: HEADER, cache: "no-store", credentials: "same-origin" });
  return answer<TelemetryInfo>(res);
}

export async function changeTelemetry(change: Partial<TelemetryPrefs>): Promise<TelemetryInfo> {
  return answer<TelemetryInfo>(await post("/__launcher/telemetry", change));
}

/**
 * The drive the telemetry export logs: what the file's head says (the car's and circuit's names, the session, the name
 * the player chose, the computer's time zone). Only while `driving`: the app logs nothing otherwise.
 */
export interface TelemetryDrive {
  driving: boolean;
  car?: string;
  circuit?: string;
  session?: string;
  /** Only a name the player chose (the one the leaderboards show), never an account's id */
  driver?: string | null;
  /** Minutes east of UTC */
  utcOffsetMin?: number;
}

/** Says a drive starts, changes or ends; `keepalive` as the page goes */
export async function sendTelemetryDrive(drive: TelemetryDrive, keepalive = false): Promise<void> {
  const res = await fetch("/__launcher/telemetry/drive", {
    method: "POST",
    headers: { ...HEADER, "Content-Type": "application/json" },
    body: JSON.stringify(drive),
    cache: "no-store",
    credentials: "same-origin",
    keepalive,
  });
  if (!res.ok) await answer(res);
}

/** What a check or a download of the site's files is doing (crates/lc-desktop/src/offline.rs) */
export type OfflinePhase = "idle" | "checking" | "ready" | "downloading" | "done" | "cancelled" | "failed";

export interface OfflineStatus {
  phase: OfflinePhase;
  /** Files checked or downloaded so far, of `files` */
  done: number;
  /** Checking: the files named. Ready and downloading: the files to download */
  files: number;
  bytes: number;
  bytesDone: number;
  /** Files whose size the site didn't state */
  unsizedFiles: number;
  /** Named files the site doesn't have */
  missing: number;
  failed: number;
  reason: "offline" | "space" | "files" | "disk" | null;
  /** A cancelled or stopped download can go on where it was */
  resumable: boolean;
  /** The disk's free room, and what a download leaves of it */
  free: number | null;
  keepFree: number;
  kept: { files: number; bytes: number };
  /** False when the app was started with --offline */
  canDownload: boolean;
}

export async function readOffline(): Promise<OfflineStatus> {
  return answer<OfflineStatus>(await fetch("/__launcher/offline", { headers: HEADER, cache: "no-store", credentials: "same-origin" }));
}

/** Checks which of `files` have to be downloaded, and how much that is */
export async function planOffline(files: readonly string[]): Promise<OfflineStatus> {
  return answer<OfflineStatus>(await post("/__launcher/offline", { action: "plan", files }));
}

/** Starts (or goes on with) the planned download, cancels what runs, or removes the kept files */
export async function changeOffline(action: "start" | "cancel" | "remove"): Promise<OfflineStatus> {
  return answer<OfflineStatus>(await post("/__launcher/offline", { action }));
}
