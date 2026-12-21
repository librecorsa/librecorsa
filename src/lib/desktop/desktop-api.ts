/**
 * The desktop app's own calls (crates/lc-desktop/src/api.rs): a file saved in the player's folders, those folders
 * opened, Discord presence, and the wheel's state. Only the desktop app (lc-desktop) answers them, in the window it
 * opened, and only those its identity lists as features (`launcherFeatures`): on the web and in the older Go launcher
 * nothing here is called.
 *
 * Every call carries the launcher's header and the session cookie, as the launcher's other calls do
 * (launcher-imports.ts).
 */
import { LauncherError, launcherFeatures, launcherFeaturesNow } from "@/lib/mods/launcher-imports";

const HEADER = { "X-LibreCorsa-Launcher": "1" } as const;

/** What the desktop app adds, each listed by its identity only when it has it */
export type DesktopFeature = "save-file" | "user-folders" | "wheel" | "drop-install" | "presence";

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
 * Opens one of the player's folders in Finder, Explorer or the file manager ("documents": Documents/LibreCorsa itself),
 * with `file` (a name in it) selected when it is there
 */
export async function openPlayerFolder(folder: PlayerFolder | "documents", file?: string): Promise<void> {
  await answer(await post("/__launcher/open-folder", file ? { folder, file } : { folder }));
}

/** What the player is doing, for their Discord profile: words already in their language, nothing personal */
export interface PresenceUpdate {
  activity: "off" | "menu" | "garage" | "practice" | "qualifying" | "race" | "online" | "career" | "replay";
  details?: string;
  state?: string;
  /** When the session started (ms since 1970) */
  startedAt?: number;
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
}

/** The wheel now, or (with `after`, a version) once it has changed, waiting at most `waitS` seconds */
export async function readWheel(after?: number, waitS = 0, signal?: AbortSignal): Promise<WheelView> {
  const q = after === undefined ? "" : `?after=${after}&wait=${waitS}`;
  const res = await fetch(`/__launcher/wheel${q}`, { headers: HEADER, cache: "no-store", credentials: "same-origin", signal });
  return answer<WheelView>(res);
}
