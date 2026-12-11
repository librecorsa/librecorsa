import { withBasePath } from "@/lib/base-path";
import { ktx2HiresModelUrl, ktx2ModelUrl } from "@/lib/ktx2-models";
import { modelBuildUrl } from "@/lib/model-builds";
import { venueModelFiles } from "@/lib/venue-models";
import { isModContentId } from "@/lib/mods/mod-manifest";

/**
 * In-flight binary prefetch cache for primary startup GLBs (circuit model, shared foliage, and player car).
 *
 * `TrackGate` starts fetching the known GLB URLs for the target circuit and car in parallel with `track_data.json`
 * activation so primary 3D downloads begin immediately instead of waiting for `track_data.json` and simulator mount.
 * `SealedGltfLoader.load` (`src/lib/render/gltf-loader.ts`) consumes matching entries once, preserving streaming byte
 * progress (`X-File-Size` / `Content-Length`) and sealed content opening.
 */

export interface GlbPrefetchProgress {
  loaded: number;
  total: number;
  lengthComputable: boolean;
}

export type GlbProgressListener = (event: ProgressEvent) => void;

interface PrefetchEntry {
  url: string;
  controller: AbortController;
  promise: Promise<ArrayBuffer>;
  listeners: Set<GlbProgressListener>;
  loaded: number;
  total: number;
  lengthComputable: boolean;
  settled: boolean;
  consumed: boolean;
}

export interface PrefetchBatch {
  readonly urls: readonly string[];
  /** Aborts and evicts any entries in this batch that have not yet been handed off to a loader */
  cancel: (keepUrls?: ReadonlySet<string>) => void;
}

/** Circuits whose base model lives under another circuit's folder */
const SHARED_CIRCUIT_BASE_MODEL: Record<string, string> = {
  rwanda_official_short: "/tracks/rwanda_official/rwanda_official.glb",
};

/** Circuits that load the shared instanced foliage GLB alongside their track model */
const RISE_FOLIAGE_URL = "/tracks/rwanda_official/scenery/foliage.glb";
const CIRCUITS_WITH_RISE_FOLIAGE = new Set(["rwanda_official", "rwanda_official_short"]);

const entries = new Map<string, PrefetchEntry>();

function makeProgressEvent(loaded: number, total: number, lengthComputable: boolean): ProgressEvent {
  if (typeof ProgressEvent === "function") {
    return new ProgressEvent("progress", { loaded, total, lengthComputable });
  }
  return { loaded, total, lengthComputable } as ProgressEvent;
}

function emitProgress(entry: PrefetchEntry): void {
  if (entry.listeners.size === 0) return;
  const event = makeProgressEvent(entry.loaded, entry.total, entry.lengthComputable);
  for (const listener of entry.listeners) listener(event);
}

function parseTotalBytes(headers: Headers): number {
  const raw = headers.get("X-File-Size") ?? headers.get("Content-Length");
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

async function fetchStreamingBuffer(entry: PrefetchEntry): Promise<ArrayBuffer> {
  const response = await fetch(entry.url, { signal: entry.controller.signal });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} (${response.statusText || "error"}) loading ${entry.url}`);
  }
  const total = parseTotalBytes(response.headers);
  entry.total = total;
  entry.lengthComputable = total > 0;

  if (!response.body || typeof response.body.getReader !== "function") {
    const buffer = await response.arrayBuffer();
    entry.loaded = buffer.byteLength;
    if (!entry.lengthComputable && buffer.byteLength > 0) {
      entry.total = buffer.byteLength;
      entry.lengthComputable = true;
    }
    emitProgress(entry);
    return buffer;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        loaded += value.byteLength;
        entry.loaded = loaded;
        emitProgress(entry);
      }
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    throw err;
  }

  if (chunks.length === 1 && chunks[0].byteOffset === 0 && chunks[0].byteLength === chunks[0].buffer.byteLength) {
    return chunks[0].buffer as ArrayBuffer;
  }
  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

/**
 * Starts prefetching a GLB binary URL if it is not already in flight.
 * Safe to call repeatedly for the same URL: existing live entries are reused.
 */
export function prefetchGlb(rawUrl: string): string {
  const url = withBasePath(rawUrl);
  if (typeof fetch !== "function" || entries.has(url)) return url;

  const controller = new AbortController();
  const entry: PrefetchEntry = {
    url,
    controller,
    promise: null as unknown as Promise<ArrayBuffer>,
    listeners: new Set(),
    loaded: 0,
    total: 0,
    lengthComputable: false,
    settled: false,
    consumed: false,
  };
  entry.promise = fetchStreamingBuffer(entry).then(
    (buffer) => {
      entry.settled = true;
      return buffer;
    },
    (err) => {
      entry.settled = true;
      if (entries.get(url) === entry) entries.delete(url);
      throw err;
    }
  );
  // Prevent unhandled rejection if a prefetch fails or is cancelled before any loader consumes it
  entry.promise.catch(() => {});
  entries.set(url, entry);
  return url;
}

/**
 * Starts prefetching a list of GLB URLs and returns a batch handle that can cancel any unconsumed entries
 * (optionally keeping URLs shared with a replacement batch).
 */
export function prefetchGlbs(rawUrls: readonly string[]): PrefetchBatch {
  const urls = [...new Set(rawUrls.filter(Boolean).map((u) => prefetchGlb(u)))];
  return {
    urls,
    cancel(keepUrls?: ReadonlySet<string>) {
      for (const url of urls) {
        if (keepUrls?.has(url)) continue;
        cancelPrefetchedGlb(url);
      }
    },
  };
}

/** Cancels and removes a single unconsumed prefetch entry */
export function cancelPrefetchedGlb(url: string): void {
  const entry = entries.get(url);
  if (!entry || entry.consumed) return;
  entries.delete(url);
  if (!entry.settled) entry.controller.abort();
}

/** Cancels and removes all unconsumed prefetch entries */
export function clearPrefetchedGlbs(): void {
  for (const url of [...entries.keys()]) {
    cancelPrefetchedGlb(url);
  }
}

/**
 * One-shot handoff for `SealedGltfLoader.load`: returns the in-flight or completed `ArrayBuffer` promise if the URL
 * was prefetched, attaching `onProgress` immediately so `assetProgress` receives bytes already downloaded and all
 * subsequent chunks. Returns null on cache miss.
 */
export function takePrefetchedGlb(url: string, onProgress?: GlbProgressListener): Promise<ArrayBuffer> | null {
  const entry = entries.get(url);
  if (!entry) return null;
  entries.delete(url);
  entry.consumed = true;
  if (onProgress) {
    entry.listeners.add(onProgress);
    if (entry.loaded > 0 || entry.total > 0) {
      onProgress(makeProgressEvent(entry.loaded, entry.total, entry.lengthComputable));
    }
  }
  return entry.promise;
}

/** Number of currently cached (unconsumed) prefetch entries, for diagnostics and tests */
export function prefetchedGlbCount(): number {
  return entries.size;
}

export interface StartupGlbOptions {
  trackId: string;
  /** Player's chosen car model URL (only prefetched on initial load before car models are cached) */
  carModelUrl?: string;
  /** Whether KTX2 models are expected on this device/query */
  wantsKtx2: boolean;
  /** Whether 4K desktop KTX2 models are expected on this device/preset */
  wantsHires: boolean;
}

/**
 * Resolves the exact primary GLB URLs to prefetch for the active circuit (and optionally initial car)
 * without speculative prefetching of non-selected circuits or cars.
 */
export function resolveStartupGlbUrls(opts: StartupGlbOptions): string[] {
  const urls: string[] = [];

  if (opts.trackId && !isModContentId(opts.trackId)) {
    const split = venueModelFiles(opts.trackId);
    if (split) {
      const pair = opts.wantsKtx2 && split.ktx2 ? split.ktx2 : split;
      urls.push(pair.sharedUrl, pair.layoutUrl);
    } else {
      const baseModel = SHARED_CIRCUIT_BASE_MODEL[opts.trackId] ?? `/tracks/${opts.trackId}/${opts.trackId}.glb`;
      const hires = opts.wantsKtx2 && opts.wantsHires ? ktx2HiresModelUrl(baseModel) : undefined;
      const ktx2 = opts.wantsKtx2 ? ktx2ModelUrl(baseModel) : undefined;
      const rebuilt = modelBuildUrl(baseModel);
      urls.push(hires ?? ktx2 ?? rebuilt ?? baseModel);
    }

    if (CIRCUITS_WITH_RISE_FOLIAGE.has(opts.trackId)) {
      urls.push(RISE_FOLIAGE_URL);
    }
  }

  if (opts.carModelUrl) {
    urls.push(opts.carModelUrl);
  }

  return [...new Set(urls)];
}
