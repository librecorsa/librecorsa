import { startDownload, type Download } from "@/lib/loading/downloads";

/**
 * Model files asked for before the loader that reads them exists (start-files.ts picks them): the start's car and
 * circuit used to wait for the session to be built, seconds on a slow CPU with the network idle. The loader takes the
 * file over by its URL (render/gltf-loader.ts), with the bytes in so far; one nobody took is dropped. A download that
 * fails here is simply loaded again by its loader, the ordinary way.
 */
const files = new Map<string, Download>();

/** Starts a file's download, once (`url`: as its loader will ask for it, base path included) */
export function fetchEarly(url: string): void {
  if (files.has(url)) return;
  const file = startDownload(url);
  if (file) files.set(url, file);
}

/** Hands a file over, once: null when it was never asked for early */
export function takeEarly(url: string): Download | null {
  const file = files.get(url);
  if (!file) return null;
  files.delete(url);
  return file;
}

/** The files nobody took: their downloads stop (the session loads another build of the model than the one guessed) */
export function dropEarly(): void {
  for (const [url, file] of files) {
    console.info(`[load] ${url} was asked for early and not used`);
    file.abort();
  }
  files.clear();
}
