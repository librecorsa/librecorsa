/**
 * The player's saved replays, in this browser only: nothing is sent anywhere, and no account syncs them. A database of
 * their own (never the laps' `bugesera-laps`), with what the list shows in one store and the files in another, so
 * listing reads no replay. Every call says so when storage is unavailable (a private window, blocked site data) or full,
 * and nothing is ever deleted but what the player asks to delete.
 */
import { deliverFile } from "@/lib/desktop/player-files";
import { REPLAY_FILE_EXT, type ReplayHeader } from "@/lib/sim/replay-file";

export const REPLAY_DATABASE = "librecorsa-replays";
const DATABASE_VERSION = 1;
const LIST = "list";
const FILES = "files";
/** The longest name a player can give a replay */
export const REPLAY_NAME_MAX = 60;

export interface SavedReplayEntry {
  id: string;
  /** The player's own name for it; "" shows the circuit and date */
  name: string;
  header: ReplayHeader;
  /** The file's size (bytes) */
  size: number;
  addedAtMs: number;
}

export type ReplayStoreError = "unavailable" | "full" | "failed";

function open(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(REPLAY_DATABASE, DATABASE_VERSION);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(LIST, { keyPath: "id" });
        req.result.createObjectStore(FILES);
      };
      req.onsuccess = () => {
        // "Clear saved data" deletes the database while it may be open here: let it
        req.result.onversionchange = () => req.result.close();
        resolve(req.result);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** One transaction over `stores`, resolved once it has committed; rejects with what made it fail */
async function transact<T>(stores: string[], mode: IDBTransactionMode, run: (tx: IDBTransaction) => () => T): Promise<T> {
  const db = await open();
  if (!db) throw Object.assign(new Error("replay storage unavailable"), { code: "unavailable" as const });
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result: () => T;
      tx.oncomplete = () => resolve(result());
      // (not `onerror`: a failed request's error reaches it before the transaction knows why it failed)
      tx.onabort = () => reject(tx.error ?? new Error("replay storage failed"));
      try {
        result = run(tx);
      } catch (err) {
        // Nothing of it is kept: a list entry without its file would be a replay that can't open
        reject(err);
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}

const storeError = (err: unknown): ReplayStoreError => {
  const e = err as { name?: string; code?: unknown } | null;
  if (e?.code === "unavailable") return "unavailable";
  return e?.name === "QuotaExceededError" ? "full" : "failed";
};

/** Every saved replay, newest first; null when the storage can't be read */
export async function listReplays(): Promise<SavedReplayEntry[] | null> {
  try {
    const all = await transact([LIST], "readonly", (tx) => {
      const req = tx.objectStore(LIST).getAll();
      return () => req.result as SavedReplayEntry[];
    });
    return all.sort((a, b) => b.addedAtMs - a.addedAtMs);
  } catch {
    return null;
  }
}

export async function addReplay(bytes: Uint8Array, header: ReplayHeader): Promise<{ entry: SavedReplayEntry } | { error: ReplayStoreError }> {
  const entry: SavedReplayEntry = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: "",
    header,
    size: bytes.length,
    addedAtMs: Date.now(),
  };
  try {
    await transact([LIST, FILES], "readwrite", (tx) => {
      tx.objectStore(LIST).add(entry);
      tx.objectStore(FILES).add(bytes, entry.id);
      return () => undefined;
    });
  } catch (err) {
    return { error: storeError(err) };
  }
  // Asked for once something worth keeping is there: without it the browser may drop site data when the disk fills
  void navigator.storage?.persist?.().catch(() => false);
  return { entry };
}

export async function replayFileBytes(id: string): Promise<Uint8Array | null> {
  try {
    const bytes = await transact([FILES], "readonly", (tx) => {
      const req = tx.objectStore(FILES).get(id);
      return () => req.result as Uint8Array | undefined;
    });
    return bytes ?? null;
  } catch {
    return null;
  }
}

export const cleanReplayName = (name: string): string => Array.from(name.replace(/[\u0000-\u001f\u007f]/g, " ").trim()).slice(0, REPLAY_NAME_MAX).join("");

/** False when it couldn't be, or the replay is gone (deleted in another tab) */
export async function renameReplay(id: string, name: string): Promise<boolean> {
  let found = false;
  try {
    await transact([LIST], "readwrite", (tx) => {
      const store = tx.objectStore(LIST);
      const req = store.get(id);
      req.onsuccess = () => {
        found = Boolean(req.result);
        if (req.result) store.put({ ...(req.result as SavedReplayEntry), name: cleanReplayName(name) });
      };
      return () => undefined;
    });
    return found;
  } catch {
    return false;
  }
}

export async function deleteReplay(id: string): Promise<boolean> {
  try {
    await transact([LIST, FILES], "readwrite", (tx) => {
      tx.objectStore(LIST).delete(id);
      tx.objectStore(FILES).delete(id);
      return () => undefined;
    });
    return true;
  } catch {
    return false;
  }
}

/** The room the browser says this site has left (bytes), null where it won't say */
export async function replayStorageFree(): Promise<number | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e?.quota !== undefined && e.usage !== undefined ? Math.max(0, e.quota - e.usage) : null;
  } catch {
    return null;
  }
}

/** A download's name: the player's own for it, else the circuit and the day it was saved */
export function replayFileName(header: ReplayHeader, name = ""): string {
  const day = new Date(header.savedAtMs || Date.now()).toISOString().slice(0, 10);
  const base = (name || `${header.track.name} ${day}`).replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim();
  return `${Array.from(base).slice(0, 60).join("").trim() || "replay"}.${REPLAY_FILE_EXT}`;
}

/** Hands the file to the player: the desktop app's Replays folder, else a download (call from a press) */
export function deliverReplayFile(bytes: Uint8Array, header: ReplayHeader, name = ""): void {
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" });
  const fileName = replayFileName(header, name);
  deliverFile("replays", fileName, blob, () => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // The download reads it after the click returns
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });
}
