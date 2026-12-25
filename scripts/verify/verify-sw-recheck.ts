/**
 * The service worker's skipped recheck (public/sw.js): a kept file checked for a deploy's page is served to that
 * deploy's next pages without asking. The worker is run as it is against a stand-in server and Cache Storage: requests
 * on repeat page loads with and without the skip, a new deploy rechecks, a failed or partial answer never counts as a
 * check, opaque responses are never kept, and pages keep their isolation headers. verify-asset-cache.ts covers the rest
 * of the worker.
 *
 *   npx tsx scripts/verify/verify-sw-recheck.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}

const ORIGIN = "https://librecorsa.test";
const SOURCE = readFileSync(path.join(__dirname, "..", "..", "public", "sw.js"), "utf8");
const HOUR = 3600 * 1000;
const ISOLATION = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };

const typed = (res: Response, type: string): Response => Object.defineProperty(res, "type", { value: type });
const keyOf = (r: Request | string) => (typeof r === "string" ? r : r.url).replace(/#.*$/, "");

// --- A stand-in for the site: pages with an ETag per deploy, files with ETag/304 ---

type Mode = "up" | "offline" | "hang" | "error" | "partial" | "cut";

class Site {
  files = new Map<string, { body: string; etag: string }>();
  page = { html: "", etag: "" };
  /** How file requests are answered (pages are unaffected) */
  mode: Mode = "up";
  pagesDown = false;
  opaque = new Set<string>();
  /** File requests, in order */
  log: { path: string; status: number }[] = [];
  /** Requests left unanswered, held as a browser holds them: Node follows an abort only while the request is reachable */
  hung: Request[] = [];

  put(p: string, body: string): void {
    this.files.set(p, { body, etag: `"${p}:${body}"` });
  }

  /** A deploy: the same commit each time, a new ETag (Next's build id is in the page) */
  deploy(id: string, tagged = true): void {
    const tag = tagged ? '<meta name="lc-build" content="6cd057f"/>' : "";
    this.page = { html: `<html><head>${tag}</head><body>${id}</body></html>`, etag: `W/"page-${id}"` };
  }

  fetch = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    // Nothing in the browser's own cache
    if (req.cache === "only-if-cached") throw new TypeError("Failed to fetch");
    const p = new URL(req.url).pathname;
    if (p === "/play" || p === "/big.zip") {
      if (this.pagesDown) throw new TypeError("Failed to fetch");
      const type = p === "/play" ? "text/html; charset=utf-8" : "application/zip";
      return typed(new Response(this.page.html, { headers: { "Content-Type": type, ETag: this.page.etag, ...ISOLATION } }), "basic");
    }
    const entry = { path: p, status: 0 };
    this.log.push(entry);
    if (this.mode === "offline") throw new TypeError("Failed to fetch");
    if (this.mode === "hang") {
      this.hung.push(req);
      return new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    if (this.mode === "error") return typed(new Response("oops", { status: (entry.status = 503) }), "basic");
    const file = this.files.get(p);
    if (!file) return typed(new Response("not here", { status: (entry.status = 404) }), "basic");
    const headers = { "Cache-Control": "public, max-age=0, must-revalidate", ETag: file.etag };
    if (this.mode === "partial") return typed(new Response(file.body.slice(0, 2), { status: (entry.status = 206), headers }), "basic");
    if (req.headers.get("if-none-match") === file.etag) return typed(new Response(null, { status: (entry.status = 304), headers }), "basic");
    entry.status = 200;
    let body: BodyInit = file.body;
    if (this.mode === "cut") {
      let sent = false;
      body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (sent) return c.error(new TypeError("network error"));
          sent = true;
          c.enqueue(new TextEncoder().encode(file.body.slice(0, 2)));
        },
      });
    }
    return typed(new Response(body, { status: 200, headers }), this.opaque.has(p) ? "opaque" : "basic");
  };
}

// --- A stand-in Cache Storage ---

class FakeCache {
  entries = new Map<string, { status: number; headers: [string, string][]; body: ArrayBuffer }>();
  async match(r: Request | string): Promise<Response | undefined> {
    const s = this.entries.get(keyOf(r));
    return s ? new Response(s.body.slice(0), { status: s.status, headers: s.headers }) : undefined;
  }
  async put(r: Request | string, res: Response): Promise<void> {
    const body = await res.arrayBuffer();
    this.entries.set(keyOf(r), { status: res.status, headers: [...res.headers], body });
  }
  async delete(r: Request | string): Promise<boolean> {
    return this.entries.delete(keyOf(r));
  }
  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((u) => new Request(u));
  }
}

class FakeStorage {
  caches = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    if (!this.caches.has(name)) this.caches.set(name, new FakeCache());
    return this.caches.get(name)!;
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
  kept(p: string, origin = ORIGIN): boolean {
    return !!this.caches.get("librecorsa-files-v1")?.entries.has(origin + p);
  }
}

// --- The worker ---

const clock = { now: Date.UTC(2026, 11, 25) };

function startWorker(site: Site, storage: FakeStorage, origin = ORIGIN) {
  const listeners = new Map<string, (e: object) => void>();
  const self = {
    location: new URL(`${origin}/sw.js`),
    addEventListener: (type: string, fn: (e: object) => void) => listeners.set(type, fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const navigator = { storage: { estimate: async () => ({ quota: 1e9, usage: 0 }) } };
  const fastTimeout = (fn: () => void, ms: number) => setTimeout(fn, Math.min(ms, 30));
  new Function("self", "caches", "fetch", "navigator", "Date", "setTimeout", SOURCE)(self, storage, site.fetch, navigator, { now: () => clock.now }, fastTimeout);

  async function dispatch(request: Request, ids: { clientId: string; resultingClientId?: string }) {
    let answer: Promise<Response> | null = null;
    const later: Promise<unknown>[] = [];
    listeners.get("fetch")!({ request, ...ids, respondWith: (r: Promise<Response>) => (answer = Promise.resolve(r)), waitUntil: (w: Promise<unknown>) => later.push(w) });
    const res = await (answer as unknown as Promise<Response>);
    const body = await res.text().catch(() => undefined);
    await Promise.all(later).catch(() => {});
    return { res, body };
  }

  return {
    /** A page load: the navigation that opens client `id` */
    load(id: string, p = "/play") {
      const request = new Request(origin + p);
      // Node won't construct a navigate-mode request
      Object.defineProperty(request, "mode", { value: "navigate" });
      return dispatch(request, { clientId: "", resultingClientId: id });
    },
    get(p: string, client: string) {
      return dispatch(new Request(origin + p), { clientId: client });
    },
  };
}

const FILES = ["/tracks/spa/track_data.json", "/cars/x/engine.ogg", "/cars/x/model.glb"];
let visits = 0;

/** A page load and its files: how many file requests reached the server, and what the page got */
async function visit(site: Site, sw: ReturnType<typeof startWorker>) {
  const id = `page${++visits}`;
  const mark = site.log.length;
  await sw.load(id);
  const got: (string | undefined)[] = [];
  for (const f of FILES) got.push((await sw.get(f, id)).body);
  const asked = site.log.slice(mark);
  return { id, requests: asked.length, statuses: asked.map((a) => a.status).join(), got };
}

function newSite(): Site {
  const site = new Site();
  for (const f of FILES) site.put(f, `${f} v1`);
  site.deploy("d1");
  return site;
}

const current = (site: Site, got: (string | undefined)[]) => FILES.every((f, i) => got[i] === site.files.get(f)!.body);

async function main() {
  // --- Requests on repeat page loads, without and with the skip ---
  const counts = async (tagged: boolean, origin = ORIGIN) => {
    const site = newSite();
    site.deploy("d1", tagged);
    const sw = startWorker(site, new FakeStorage(), origin);
    const out: number[] = [];
    for (let i = 0; i < 5; i++) out.push((await visit(site, sw)).requests);
    return out.join();
  };
  const before = await counts(false);
  const after = await counts(true);
  check("A page with no build tag asks for every file on every load, as before", before === "3,3,3,3,3", `requests per load ${before}`);
  check("A deployed build's next pages of the same deploy ask for nothing", after === "3,0,0,0,0", `requests per load ${after}`);
  const local = await counts(true, "http://localhost:3000");
  check("A copy on this computer asks on every load", local === "3,3,3,3,3", `requests per load ${local}`);

  const site = newSite();
  const storage = new FakeStorage();
  let sw = startWorker(site, storage);
  await visit(site, sw);
  let v = await visit(site, sw);
  check("The skipped files are served whole", v.requests === 0 && current(site, v.got));

  // --- The browser stops the worker ---
  sw = startWorker(site, storage);
  let mark = site.log.length;
  await sw.get(FILES[0], v.id);
  check("A restarted worker still knows an open page's deploy", site.log.length === mark);
  mark = site.log.length;
  await sw.get(FILES[0], "a-dedicated-worker");
  check("A client no page load named asks as before", site.log.length === mark + 1);
  await sw.load("zip-client", "/big.zip");
  mark = site.log.length;
  await sw.get(FILES[0], "zip-client");
  check("A navigation that is not a page records no deploy", site.log.length === mark + 1);

  // --- A new deploy ---
  site.deploy("d2");
  v = await visit(site, sw);
  check("The same commit deployed again: every file is asked for", v.statuses === "304,304,304", v.statuses);
  v = await visit(site, sw);
  check("Then skipped again", v.requests === 0);

  // --- A file replaced on R2 (upload-hosted), then the deploy that empties the edge ---
  site.put(FILES[1], "engine v2");
  site.deploy("d3");
  v = await visit(site, sw);
  check("A replaced file is downloaded on the first page of the next deploy", v.statuses === "304,200,304" && current(site, v.got), v.statuses);

  // --- Replaced with no deploy at all ---
  site.put(FILES[1], "engine v3");
  v = await visit(site, sw);
  check("Replaced with no deploy: not asked for yet (the edge holds the old file too)", v.requests === 0 && v.got[1] === "engine v2");
  clock.now += 12 * HOUR + 1;
  v = await visit(site, sw);
  check("After 12 hours it is asked for and downloaded", v.statuses === "304,200,304" && current(site, v.got), v.statuses);

  // --- Answers that are not a check ---
  let n = 3;
  for (const mode of ["offline", "hang", "error", "partial"] as Mode[]) {
    site.deploy(`d${++n}`);
    site.mode = mode;
    v = await visit(site, sw);
    const served = current(site, v.got);
    site.mode = "up";
    v = await visit(site, sw);
    check(`${mode}: the kept copy is served and the next page asks again`, served && v.statuses === "304,304,304", v.statuses);
  }

  // --- A download cut off, or partial ---
  site.put(FILES[1], "engine v4");
  site.deploy("cut");
  site.mode = "cut";
  await visit(site, sw);
  site.mode = "up";
  check("A download cut off is not kept", !storage.kept(FILES[1]));
  v = await visit(site, sw);
  check("The next page downloads it again, whole", v.requests === 1 && v.statuses === "200" && current(site, v.got), v.statuses);

  site.put("/cars/x/part.ogg", "a whole sound");
  site.mode = "partial";
  await sw.get("/cars/x/part.ogg", v.id);
  site.mode = "up";
  check("A 206 answer is not kept", !storage.kept("/cars/x/part.ogg"));

  // --- Opaque ---
  site.put("/cars/x/opaque.ogg", "opaque sound");
  site.opaque.add("/cars/x/opaque.ogg");
  await sw.get("/cars/x/opaque.ogg", v.id);
  mark = site.log.length;
  await sw.get("/cars/x/opaque.ogg", v.id);
  check("An opaque response is never kept, and is asked for each time", !storage.kept("/cars/x/opaque.ogg") && site.log.length === mark + 1);

  // --- Only so many pages are remembered ---
  for (let i = 0; i < 40; i++) await sw.load(`many${i}`);
  const remembered = storage.caches.get("librecorsa-page-deploys")?.entries.size ?? 0;
  check("At most 30 pages' deploys are remembered", remembered === 30, `${remembered}`);

  // --- Isolation headers on pages ---
  const headersOf = (res: Response) => `${res.headers.get("cross-origin-opener-policy")} ${res.headers.get("cross-origin-embedder-policy")}`;
  const served = await sw.load("iso1");
  check("The server's page keeps COOP and COEP", headersOf(served.res) === "same-origin require-corp" && served.body === site.page.html, headersOf(served.res));
  const shell = await storage.open("librecorsa-shell-abc");
  await shell.put(`${ORIGIN}/play`, new Response(site.page.html, { headers: { "Content-Type": "text/html", ETag: site.page.etag, ...ISOLATION } }));
  await shell.put(`${ORIGIN}/__librecorsa-shell-complete`, new Response(JSON.stringify({ at: 1, isolated: true })));
  site.pagesDown = true;
  const offline = await startWorker(site, storage).load("iso2");
  check("The offline shell's page keeps COOP and COEP", headersOf(offline.res) === "same-origin require-corp" && offline.body === site.page.html, headersOf(offline.res));

  console.log(failed ? `\n${failed} skipped-recheck check(s) failed` : "\nAll skipped-recheck checks passed");
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
