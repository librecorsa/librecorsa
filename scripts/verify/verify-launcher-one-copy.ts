/**
 * The service worker (public/sw.js) in the desktop app, which keeps the site's files on disk itself: the worker keeps
 * none of them (even one the browser's own cache already holds), drops what it kept before and leaves the pages' shell
 * and the mods alone. A website visitor gets no change: nothing is asked about a launcher off this computer, and
 * without one (a clone's dev server, an older launcher) files are kept as before. verify-asset-cache.ts covers the
 * rest of the worker.
 *
 *   npx tsx scripts/verify/verify-launcher-one-copy.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

const WEBSITE = "https://librecorsa.test";
const LAUNCHER = "http://127.0.0.1:47826";
const SOURCE = readFileSync(path.join(__dirname, "..", "..", "public", "sw.js"), "utf8");

const FILES = "librecorsa-files-v1";
const USED = "librecorsa-files-v1-used";
const HOSTED = [
  "/cars/lc25/model/lc25.glb",
  "/cars/lc25/audio/manifest.json",
  "/tracks/vir/track_data.json",
  "/tracks/vir/vir.0123abcd.glb",
  "/lc26/textures/a.png",
  "/gt3/model/amg_gt3.glb",
  "/audio/ui/click.ogg",
  "/basis/basis_transcoder.wasm",
];

/** Marks a response the way a same-origin fetch does (a constructed one is "default") */
const basic = (res: Response): Response => Object.defineProperty(res, "type", { value: "basic" });

interface Asked {
  path: string;
  cache: string;
}

/** The server behind the worker: the site, or the launcher with what `GET /__launcher` says */
class Server {
  log: Asked[] = [];
  /** What `GET /__launcher` answers: a status, an identity, or no answer at all */
  identity: object | 404 | "no answer" = 404;
  /** The paths the browser's own HTTP cache holds: what a worker can copy without the network */
  httpCache = new Set<string>();

  fetch = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const p = new URL(req.url).pathname;
    this.log.push({ path: p, cache: req.cache });
    if (p === "/__launcher") {
      if (this.identity === "no answer") throw new TypeError("Failed to fetch");
      if (this.identity === 404) return basic(new Response("<h1>not here</h1>", { status: 404 }));
      return basic(new Response(JSON.stringify(this.identity), { headers: { "Content-Type": "application/json" } }));
    }
    if (req.cache === "only-if-cached" && !this.httpCache.has(p)) return basic(new Response(null, { status: 504 }));
    this.httpCache.add(p);
    return basic(new Response(`body of ${p}`, { headers: { ETag: `"${p}"`, "Cache-Control": "public, max-age=0, must-revalidate", "X-File-Size": String(`body of ${p}`.length) } }));
  };

  asked(p: string): number {
    return this.log.filter((a) => a.path === p).length;
  }
}

/** A stand-in Cache Storage: what is in each cache, by URL */
class Storage {
  caches = new Map<string, Map<string, { body: ArrayBuffer; headers: [string, string][]; status: number }>>();

  private cache(name: string) {
    let c = this.caches.get(name);
    if (!c) this.caches.set(name, (c = new Map()));
    return c;
  }
  async open(name: string) {
    const c = this.cache(name);
    const key = (r: Request | string) => (typeof r === "string" ? r : r.url);
    return {
      match: async (r: Request | string) => {
        const s = c.get(key(r));
        return s ? new Response(s.body.slice(0), { status: s.status, headers: s.headers }) : undefined;
      },
      put: async (r: Request | string, res: Response) => void c.set(key(r), { body: await res.arrayBuffer(), headers: [...res.headers], status: res.status }),
      delete: async (r: Request | string) => c.delete(key(r)),
      keys: async () => [...c.keys()].map((u) => new Request(u)),
    };
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
  /** Seeds a cache with one entry */
  seed(name: string, url: string): void {
    this.cache(name).set(url, { body: new TextEncoder().encode("old").buffer as ArrayBuffer, headers: [], status: 200 });
  }
  /** The paths a cache holds */
  paths(name: string): string[] {
    return [...(this.caches.get(name)?.keys() ?? [])].map((u) => new URL(u).pathname).sort();
  }
}

function startWorker(origin: string, server: Server, storage: Storage) {
  const listeners = new Map<string, (e: object) => void>();
  const self = {
    location: new URL(`${origin}/sw.js`),
    addEventListener: (type: string, fn: (e: object) => void) => listeners.set(type, fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const navigator = { storage: { estimate: async () => ({ quota: 1e9, usage: 0 }) } };
  new Function("self", "caches", "fetch", "navigator", SOURCE)(self, storage, server.fetch, navigator);
  return {
    /** A page's GET; the answer's text, or null when the worker leaves it to the browser */
    async get(p: string): Promise<string | null> {
      let answer: Promise<Response> | undefined;
      const later: Promise<unknown>[] = [];
      listeners.get("fetch")?.({
        request: new Request(origin + p),
        clientId: "page",
        respondWith: (r: Promise<Response>) => (answer = r),
        waitUntil: (w: Promise<unknown>) => later.push(w),
      });
      if (!answer) return null;
      const text = await (await answer).text();
      await Promise.all(later);
      return text;
    },
  };
}

const keepsFiles = { app: "librecorsa-launcher", features: ["items", "upload", "keeps-files"] };

async function main(): Promise<void> {
  {
    const server = new Server();
    const storage = new Storage();
    const worker = startWorker(WEBSITE, server, storage);
    const bodies = [];
    for (const p of HOSTED) bodies.push(await worker.get(p));
    check("website: every hosted file is answered", bodies.every((b, i) => b === `body of ${HOSTED[i]}`));
    check("website: the files are kept, as before", storage.paths(FILES).join() === [...HOSTED].sort().join(), `${storage.paths(FILES).length} kept`);
    // The worker first looks in the browser's HTTP cache (`only-if-cached`), which never reaches the network
    const network = server.log.filter((a) => a.cache !== "only-if-cached");
    check("website: nothing is asked about a launcher", server.asked("/__launcher") === 0 && network.length === HOSTED.length, `${network.length} requests`);
    const cacheOnly = server.log.filter((a) => a.cache === "only-if-cached").map((a) => a.path);
    check("website: the browser's cache is asked for hosted files alone", cacheOnly.every((p) => HOSTED.includes(p)), cacheOnly.filter((p) => !HOSTED.includes(p)).join(", "));
  }

  {
    const server = new Server();
    server.identity = keepsFiles;
    const storage = new Storage();
    storage.seed(FILES, `${LAUNCHER}/cars/lc25/model/lc25.glb`);
    storage.seed(USED, `${LAUNCHER}/cars/lc25/model/lc25.glb`);
    storage.seed("librecorsa-assets-abc123", `${LAUNCHER}/tracks/vir/track_data.json`);
    storage.seed("librecorsa-shell-abc123", `${LAUNCHER}/play`);
    storage.seed("librecorsa-mods-v1", `${LAUNCHER}/mods/me.pack/mod.json`);
    const worker = startWorker(LAUNCHER, server, storage);
    const bodies = [];
    for (const p of HOSTED) bodies.push(await worker.get(p));
    check("desktop app: every hosted file is answered", bodies.every((b, i) => b === `body of ${HOSTED[i]}`));
    check("desktop app: none of them is kept in the worker's caches", storage.paths(FILES).length === 0 && storage.paths(USED).length === 0);
    const names = (await storage.keys()).filter((n) => n !== FILES && n !== USED).sort();
    check("desktop app: what was kept before is dropped", !names.some((n) => n.startsWith("librecorsa-assets-")), names.join(", "));
    check("desktop app: the pages' shell and the mods stay", names.join() === "librecorsa-mods-v1,librecorsa-shell-abc123" && storage.paths("librecorsa-mods-v1").length === 1);
    check("desktop app: asked once, without the browser's cache", server.asked("/__launcher") === 1 && server.log.find((a) => a.path === "/__launcher")?.cache === "no-store");
    check("desktop app: music passes the worker by", (await worker.get("/music/a.mp3")) === null);
  }

  {
    // The browser's HTTP cache holds every file and the worker's cache none: nothing may be copied from one to the other
    const server = new Server();
    server.identity = keepsFiles;
    server.httpCache = new Set(HOSTED);
    const storage = new Storage();
    const worker = startWorker(LAUNCHER, server, storage);
    for (const p of HOSTED) await worker.get(p);
    check("desktop app: a file only the browser's cache holds is not copied", storage.paths(FILES).length === 0);
    check("desktop app: the worker asks that cache for no copy", server.log.every((a) => a.cache !== "only-if-cached" && a.cache !== "force-cache"));
  }

  for (const [name, identity] of [
    ["a clone's dev server", 404],
    ["an older launcher", { app: "librecorsa-launcher", features: ["items", "upload"] }],
    ["something else on this computer", { app: "another", features: ["keeps-files"] }],
  ] as const) {
    const server = new Server();
    server.identity = identity;
    const storage = new Storage();
    const worker = startWorker(LAUNCHER, server, storage);
    for (const p of HOSTED) await worker.get(p);
    check(`${name}: files are kept, as before`, storage.paths(FILES).length === HOSTED.length && server.asked("/__launcher") === 1, `${storage.paths(FILES).length} kept`);
  }

  {
    const server = new Server();
    server.identity = "no answer";
    const storage = new Storage();
    const worker = startWorker(LAUNCHER, server, storage);
    await worker.get(HOSTED[0]);
    check("no answer about the launcher: the file is served and kept", storage.paths(FILES).length === 1);
    server.identity = keepsFiles;
    await worker.get(HOSTED[1]);
    check("no answer about the launcher: asked again at the next file", server.asked("/__launcher") === 2 && storage.paths(FILES).length === 0);
  }

  if (failed > 0) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll checks passed");
}

void main();
