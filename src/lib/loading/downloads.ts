/**
 * Model files (10 to 90 MB) downloaded on a worker thread and handed over whole. On the main thread a body comes in a
 * chunk per turn of its loop: beside a session being built, on a busy machine, a 94 MB circuit already on the disk
 * took 3 to 35 s to read, and one downloaded in 4 s was in after 19 to 25 s. With no worker, or when it fails, the
 * caller loads the file the ordinary way (render/gltf-loader.ts).
 *
 * No three.js here: the page's start imports it (start-files.ts).
 */
import { freeBuffer } from "@/lib/loading/free-buffer";

export interface DownloadProgress {
  loaded: number;
  total: number;
  lengthComputable: boolean;
}

export interface Download {
  /** The whole file; rejects when the download failed */
  bytes: Promise<ArrayBuffer>;
  /** Reports the bytes in so far at once, then as more come in */
  onProgress(report: (progress: DownloadProgress) => void): void;
  abort(): void;
  /** Whoever asked for the file has read it: once all of them have, its memory is freed. Its bytes are gone then */
  letGo(bytes: ArrayBuffer): void;
}

interface Entry extends Download {
  /** Another load asks for the same file */
  join(): void;
  progress(loaded: number, total: number): void;
  settle(bytes: ArrayBuffer | null, why?: string): void;
}

/** What the worker says: that it runs, bytes in so far, a whole file, or a failure */
type Message = { up?: true; id: number; loaded: number; total: number; bytes?: ArrayBuffer; failed?: string };

/** The worker stops after this long with nothing to download (ms) */
const IDLE_MS = 15_000;
/**
 * The worker's seconds to say it runs (a blocked blob: URL says nothing, and the load would wait forever). Counted a
 * second at a time: a main thread busy for longer would else run the timer out with the answer still in its queue
 */
const START_CHECKS = 5;

/**
 * The size is read as three's FileLoader reads it (a compressed answer has no Content-Length of its own), and the body
 * goes into one buffer of that size: no second copy
 */
export const WORKER_SOURCE = `
const going = new Map();
postMessage({ up: true });
onmessage = async ({ data: { id, url, low } }) => {
  if (!url) { going.get(id)?.abort(); return; }
  const abort = new AbortController();
  going.set(id, abort);
  try {
    const init = { credentials: "same-origin", signal: abort.signal };
    if (low) init.priority = "low";
    const res = await fetch(url, init);
    if (res.status !== 200) throw new Error("HTTP " + res.status);
    const total = Number(res.headers.get("X-File-Size") || res.headers.get("Content-Length")) || 0;
    let out = new Uint8Array(total || 1 << 20);
    let loaded = 0;
    let told = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (loaded + value.length > out.length) {
        const grown = new Uint8Array(Math.max(loaded + value.length, out.length * 2));
        grown.set(out.subarray(0, loaded));
        out = grown;
      }
      out.set(value, loaded);
      loaded += value.length;
      // Freed now: a worker with nothing left to do collects no garbage, and held the whole file's pieces until it stopped
      if (value.length === value.buffer.byteLength) value.buffer.transfer?.(0);
      const now = performance.now();
      if (now - told >= 50) {
        told = now;
        postMessage({ id, loaded, total });
      }
    }
    const bytes = loaded === out.length ? out.buffer : out.slice(0, loaded).buffer;
    postMessage({ id, loaded, total, bytes }, [bytes]);
  } catch (err) {
    postMessage({ id, failed: String(err) });
  }
  going.delete(id);
};`;

const going = new Map<number, Entry>();
/** The files coming in, by URL: two loads of one file at once share its download, as three's do */
const byUrl = new Map<string, Entry>();
let worker: Worker | null = null;
/** It did not start once: this page downloads the ordinary way from then on */
let failed = false;
let ids = 0;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** (a function of its own: one made as a file settles would keep that file in memory until it runs) */
const stopIdle = () => {
  if (going.size === 0) stop("idle");
};

const available = () =>
  !failed && typeof window !== "undefined" && typeof Worker !== "undefined" && typeof Blob !== "undefined" && typeof URL?.createObjectURL === "function";

function stop(why: string): void {
  worker?.terminate();
  worker = null;
  for (const entry of [...going.values()]) entry.settle(null, why);
}

/** Stops the worker now if it has nothing to download, rather than after its quiet spell; the next file starts it again */
export function stopIdleDownloads(): void {
  clearTimeout(idleTimer);
  stopIdle();
}

function giveUp(why: string): void {
  if (failed) return;
  failed = true;
  console.warn("Models download on the main thread:", why);
  stop(why);
}

function start(): Worker {
  if (worker) return worker;
  const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
  const started = new Worker(url, { name: "librecorsa-downloads" });
  worker = started;
  let up = false;
  let checks = 0;
  const check = setInterval(() => {
    if (up || worker !== started) clearInterval(check);
    else if (++checks >= START_CHECKS) {
      clearInterval(check);
      giveUp("the worker did not answer");
    }
  }, 1000);
  started.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.up) {
      up = true;
      clearInterval(check);
      URL.revokeObjectURL(url);
      return;
    }
    const entry = going.get(data.id);
    if (!entry) return;
    if (data.failed !== undefined) entry.settle(null, data.failed);
    else {
      entry.progress(data.loaded, data.total);
      if (data.bytes) entry.settle(data.bytes);
    }
  };
  started.onerror = (event) => {
    event.preventDefault();
    if (worker === started) giveUp(event.message || "the worker could not start");
  };
  return started;
}

/** Starts a file's download, or joins the one under way; null where there is no worker for it */
export function startDownload(url: string, low = false): Download | null {
  if (!available()) return null;
  const same = byUrl.get(url);
  if (same) {
    same.join();
    return same;
  }
  clearTimeout(idleTimer);
  const id = ++ids;
  const reports: ((progress: DownloadProgress) => void)[] = [];
  let last: DownloadProgress | null = null;
  let readers = 1;
  let resolve!: (bytes: ArrayBuffer) => void;
  let reject!: (err: Error) => void;
  const bytes = new Promise<ArrayBuffer>((ok, no) => {
    resolve = ok;
    reject = no;
  });
  // (one dropped, or that failed before anyone asked, is no unhandled error)
  bytes.catch(() => {});
  const entry: Entry = {
    bytes,
    onProgress(report) {
      reports.push(report);
      if (last) report(last);
    },
    abort() {
      if (!going.has(id)) return;
      worker?.postMessage({ id });
      entry.settle(null, "stopped");
    },
    progress(loaded, total) {
      last = { loaded, total, lengthComputable: total > 0 };
      for (const report of reports) report(last);
    },
    join() {
      readers++;
    },
    letGo(whole) {
      if (--readers === 0) freeBuffer(whole);
    },
    settle(whole, why) {
      going.delete(id);
      byUrl.delete(url);
      if (whole) resolve(whole);
      else reject(new Error(`${url}: ${why}`));
      if (going.size > 0) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopIdle, IDLE_MS);
    },
  };
  try {
    const w = start();
    going.set(id, entry);
    byUrl.set(url, entry);
    w.postMessage({ id, url: new URL(url, window.location.href).href, low });
  } catch (err) {
    giveUp(String(err));
    return null;
  }
  return entry;
}
