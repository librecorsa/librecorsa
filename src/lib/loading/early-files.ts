/**
 * Model files asked for before the loader that reads them exists (start-files.ts picks them): the start's car and
 * circuit used to wait for the session to be built, seconds on a slow CPU with the network idle. The loader takes the
 * file over by its URL (render/gltf-loader.ts), with the bytes in so far; one nobody took is dropped. A download that
 * fails here is simply loaded again by its loader, the ordinary way.
 *
 * No three.js here: the page's start imports it.
 */
export interface EarlyProgress {
  loaded: number;
  total: number;
  lengthComputable: boolean;
}

export interface EarlyFile {
  /** The whole file; rejects when the download failed */
  bytes: Promise<ArrayBuffer>;
  /** Reports the bytes in so far at once, then every change */
  onProgress(report: (progress: EarlyProgress) => void): void;
}

interface Entry extends EarlyFile {
  abort: AbortController;
}

const files = new Map<string, Entry>();

/** The body's bytes, in one buffer of the size the server stated where it did (a model is 10-90 MB: no second copy) */
async function readBody(res: Response, total: number, note: (loaded: number) => void): Promise<ArrayBuffer> {
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  let out = new Uint8Array(total > 0 ? total : 1 << 20);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > out.length) {
      const grown = new Uint8Array(Math.max(at + value.length, out.length * 2));
      grown.set(out.subarray(0, at));
      out = grown;
    }
    out.set(value, at);
    at += value.length;
    note(at);
  }
  return at === out.length ? out.buffer : out.slice(0, at).buffer;
}

/** Starts a file's download, once (`url`: as its loader will ask for it, base path included) */
export function fetchEarly(url: string): void {
  if (files.has(url) || typeof fetch === "undefined") return;
  const abort = new AbortController();
  let last: EarlyProgress | null = null;
  let report: ((progress: EarlyProgress) => void) | null = null;
  // The request three's FileLoader makes (its credentials), so the answer is the same one
  const bytes = fetch(url, { credentials: "same-origin", signal: abort.signal }).then((res) => {
    if (res.status !== 200) throw new Error(`${url}: HTTP ${res.status}`);
    // The decoded size, as three reads it: a compressed answer has no Content-Length of its own
    const total = Number(res.headers.get("X-File-Size") || res.headers.get("Content-Length")) || 0;
    return readBody(res, total, (loaded) => {
      last = { loaded, total, lengthComputable: total > 0 };
      report?.(last);
    });
  });
  // (one dropped, or that failed before anyone asked, is no unhandled error)
  bytes.catch(() => {});
  files.set(url, {
    bytes,
    abort,
    onProgress(next) {
      report = next;
      if (last) next(last);
    },
  });
}

/** Hands a file over, once: null when it was never asked for early */
export function takeEarly(url: string): EarlyFile | null {
  const file = files.get(url);
  if (!file) return null;
  files.delete(url);
  return file;
}

/** The files nobody took: their downloads stop (the session loads another build of the model than the one guessed) */
export function dropEarly(): void {
  for (const [url, file] of files) {
    console.info(`[load] ${url} was asked for early and not used`);
    file.abort.abort();
  }
  files.clear();
}
