/**
 * Where a file the game makes for the player goes (a screenshot, a replay clip, a ghost lap, a setup, race results).
 * In the desktop app it is saved straight into the right folder of Documents/LibreCorsa, and a notice says where with
 * "Show in folder" (DesktopIntegrations.tsx listens). Everywhere else (the web, the older Go launcher), and whenever
 * the desktop app can't save it, the browser downloads it exactly as before.
 *
 * Kept free of React and the UI kit: the notice is drawn by whoever listens.
 */
import { desktopHasNow, saveToPlayerFolder, type PlayerFolder, type SavedFile } from "./desktop-api";

export type PlayerFileEvent = { kind: "saved"; file: SavedFile } | { kind: "failed"; folder: PlayerFolder; name: string; error: string };

const listeners = new Set<(e: PlayerFileEvent) => void>();

/** Hears each file saved, or downloaded instead because it couldn't be; returns the stop */
export function onPlayerFile(listener: (e: PlayerFileEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const tell = (e: PlayerFileEvent) => {
  for (const l of listeners) l(e);
};

/** Whether a file made now goes into the player's folders (the desktop app with "save-file") */
export const savesToPlayerFolders = (): boolean => desktopHasNow("save-file");

/**
 * Hands a file over: into `folder` in the desktop app, else `download(false)` (the page's own download, run at once so
 * the press that started it still counts). When the desktop app refuses it, it is downloaded after all:
 * `download(true)`, late, when an address the caller made for it may already be gone (make a new one from the blob).
 */
export function deliverFile(folder: PlayerFolder, name: string, blob: Blob, download: (late: boolean) => void): void {
  if (!savesToPlayerFolders()) {
    download(false);
    return;
  }
  void saveToPlayerFolder(folder, name, blob).then(
    (file) => tell({ kind: "saved", file }),
    (err: unknown) => {
      download(true);
      tell({ kind: "failed", folder, name, error: err instanceof Error ? err.message : String(err) });
    },
  );
}
