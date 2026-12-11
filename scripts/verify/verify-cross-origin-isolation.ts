/**
 * Cross-origin isolation (COOP/COEP/CORP) across Cloudflare static assets (public/_headers), the R2 asset Worker
 * (cloudflare/worker.js), the offline shell service worker (public/sw.js), `next dev` (next.config.ts), and the mod
 * catalogue preview image (src/components/menu/ModCatalogue.tsx).
 *
 *   npx tsx scripts/verify/verify-cross-origin-isolation.ts
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PHASE_DEVELOPMENT_SERVER, PHASE_PRODUCTION_BUILD } from "next/constants";
import nextConfig from "../../next.config";
import worker from "../../cloudflare/worker.js";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

const ROOT = path.join(__dirname, "..", "..");
const ORIGIN = "https://librecorsa.test";

// --- 1. public/_headers ---

type Rule = { path: string; lines: string[] };
function parseHeadersFile(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (/^\s/.test(line)) rules.at(-1)?.lines.push(line.trim());
    else rules.push({ path: line.trim(), lines: [] });
  }
  return rules;
}

const matchesPattern = (pattern: string, reqPath: string): boolean =>
  pattern.endsWith("*") ? reqPath.startsWith(pattern.slice(0, -1)) : pattern === reqPath;

function headersFor(rules: Rule[], reqPath: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules.filter((r) => matchesPattern(r.path, reqPath))) {
    for (const line of rule.lines) {
      if (line.startsWith("! ")) out.delete(line.slice(2).toLowerCase());
      else {
        const at = line.indexOf(":");
        const name = line.slice(0, at).trim().toLowerCase();
        const value = line.slice(at + 1).trim();
        out.set(name, out.has(name) ? `${out.get(name)}, ${value}` : value);
      }
    }
  }
  return out;
}

function checkPublicHeaders(): void {
  const raw = readFileSync(path.join(ROOT, "public/_headers"), "utf8");
  const rules = parseHeadersFile(raw);

  // Cloudflare Assets allows at most 100 rules; glb-size-headers.mjs appends per-GLB rules at deploy time
  check("public/_headers stays well under Cloudflare's 100-rule limit", rules.length <= 20, `${rules.length} rules`);

  const play = headersFor(rules, "/play");
  check(
    "/play sets COOP: same-origin and COEP: require-corp",
    play.get("cross-origin-opener-policy") === "same-origin" && play.get("cross-origin-embedder-policy") === "require-corp",
    JSON.stringify([...play]),
  );
  check(
    "/play omits CORP and keeps frame headers detached for OfficialSiteGate",
    !play.has("cross-origin-resource-policy") && !play.has("content-security-policy") && !play.has("x-frame-options"),
    JSON.stringify([...play]),
  );

  const staticChunk = headersFor(rules, "/_next/static/chunks/sim-worker.js");
  check(
    "/_next/static/* sets COEP: require-corp, CORP: same-origin, and immutable cache",
    staticChunk.get("cross-origin-embedder-policy") === "require-corp" &&
      staticChunk.get("cross-origin-resource-policy") === "same-origin" &&
      staticChunk.get("cache-control") === "public, max-age=31536000, immutable",
    JSON.stringify([...staticChunk]),
  );

  const wildcardRule = rules.find((r) => r.path === "/*");
  const wildcardSetsCoi = (wildcardRule?.lines ?? []).some((l) => /^cross-origin-(opener|embedder)-policy:/i.test(l));
  check("/* does not set COOP or COEP", !wildcardSetsCoi);

  for (const p of ["/", "/about", "/account", "/admin", "/download", "/press", "/privacy", "/support"]) {
    const h = headersFor(rules, p);
    check(
      `${p} does not set COOP or COEP`,
      !h.has("cross-origin-opener-policy") && !h.has("cross-origin-embedder-policy"),
      JSON.stringify([...h]),
    );
  }
}

// --- 2. cloudflare/worker.js (R2 assets) ---

async function checkCloudflareWorker(): Promise<void> {
  const payload = new Uint8Array(256).map((_, i) => i & 255);
  const etag = '"r2-test-etag"';

  const makeObject = (opts: { body?: boolean; range?: { offset: number; length: number } }) => ({
    size: payload.byteLength,
    httpEtag: etag,
    ...(opts.range ? { range: opts.range } : {}),
    ...(opts.body ? { body: opts.range ? payload.slice(opts.range.offset, opts.range.offset + opts.range.length) : payload } : {}),
    writeHttpMetadata(h: Headers) {
      h.set("Content-Type", "model/gltf-binary");
    },
  });

  const env = {
    LARGE_ASSETS: {
      async head(key: string) {
        return key === "tracks/spa/spa.glb" ? makeObject({ body: false }) : null;
      },
      async get(key: string, opts?: { range?: Headers; onlyIf?: Headers }) {
        if (key !== "tracks/spa/spa.glb") return null;
        if (opts?.onlyIf?.get("if-none-match") === etag) return makeObject({ body: false });
        if (opts?.range?.has("range")) return makeObject({ body: true, range: { offset: 0, length: 64 } });
        return makeObject({ body: true });
      },
    },
    ASSETS: {
      async fetch() {
        return new Response("not found", { status: 404 });
      },
    },
  };

  const get200 = await worker.fetch(new Request(`${ORIGIN}/tracks/spa/spa.glb`), env);
  check(
    "cloudflare/worker.js sets CORP: same-origin on R2 GET 200",
    get200.status === 200 && get200.headers.get("cross-origin-resource-policy") === "same-origin",
    `status=${get200.status} corp=${get200.headers.get("cross-origin-resource-policy")}`,
  );

  const get206 = await worker.fetch(new Request(`${ORIGIN}/tracks/spa/spa.glb`, { headers: { Range: "bytes=0-63" } }), env);
  check(
    "cloudflare/worker.js sets CORP: same-origin on R2 GET 206 range",
    get206.status === 206 && get206.headers.get("cross-origin-resource-policy") === "same-origin",
    `status=${get206.status} corp=${get206.headers.get("cross-origin-resource-policy")}`,
  );

  const get304 = await worker.fetch(new Request(`${ORIGIN}/tracks/spa/spa.glb`, { headers: { "If-None-Match": etag } }), env);
  check(
    "cloudflare/worker.js sets CORP: same-origin on R2 GET 304",
    get304.status === 304 && get304.headers.get("cross-origin-resource-policy") === "same-origin",
    `status=${get304.status} corp=${get304.headers.get("cross-origin-resource-policy")}`,
  );

  const head200 = await worker.fetch(new Request(`${ORIGIN}/tracks/spa/spa.glb`, { method: "HEAD" }), env);
  check(
    "cloudflare/worker.js sets CORP: same-origin on R2 HEAD 200",
    head200.status === 200 && head200.headers.get("cross-origin-resource-policy") === "same-origin",
    `status=${head200.status} corp=${head200.headers.get("cross-origin-resource-policy")}`,
  );
}

// --- 3. public/sw.js (safe shell upgrade & worker chunk COEP handling) ---

interface HostedEntry {
  body: Uint8Array;
  headers: Record<string, string>;
}

interface StoredEntry {
  status: number;
  headers: [string, string][];
  body: Uint8Array;
  url: string;
}

const enc = (s: string) => new TextEncoder().encode(s);
const basic = (res: Response): Response => Object.defineProperty(res, "type", { value: "basic" });
const withUrl = (res: Response, url: string): Response => (url ? Object.defineProperty(res, "url", { value: url.replace(/#.*$/, "") }) : res);
const keyOf = (r: Request | string) => (typeof r === "string" ? r : r.url).replace(/#.*$/, "");

class FakeCache {
  entries = new Map<string, StoredEntry>();
  async match(r: Request | string, opts?: { ignoreSearch?: boolean }): Promise<Response | undefined> {
    const url = keyOf(r);
    const s = this.entries.get(opts?.ignoreSearch ? url.replace(/\?.*$/, "") : url);
    return s ? withUrl(new Response(s.body.slice(), { status: s.status, headers: s.headers }), s.url) : undefined;
  }
  async put(r: Request | string, res: Response): Promise<void> {
    const body = new Uint8Array(await res.arrayBuffer());
    this.entries.set(keyOf(r), { status: res.status, headers: [...res.headers], body, url: res.url });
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
}

async function checkServiceWorkerUpgrade(): Promise<void> {
  const source = readFileSync(path.join(ROOT, "public/sw.js"), "utf8");
  const files = new Map<string, HostedEntry>();
  const fetched: { path: string; cache: RequestCache | undefined }[] = [];

  const host = (p: string, text: string, headers: Record<string, string> = {}) => {
    files.set(p, { body: enc(text), headers: { "Content-Type": p.endsWith(".js") ? "text/javascript" : "text/html", ...headers } });
  };
  const setManifest = (build: string, list: string[]) => {
    files.set("/offline-manifest.json", {
      body: enc(JSON.stringify({ build, files: list })),
      headers: { "Content-Type": "application/json" },
    });
  };

  const fakeFetch = async (input: Request | string, init?: RequestInit): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const p = new URL(req.url).pathname;
    fetched.push({ path: p, cache: init?.cache ?? req.cache });
    const entry = files.get(p);
    if (!entry) return withUrl(basic(new Response("not found", { status: 404 })), req.url);
    return withUrl(basic(new Response(entry.body.slice(), { status: 200, headers: entry.headers })), req.url);
  };

  const storage = new FakeStorage();
  const listeners = new Map<string, ((e: object) => void)[]>();
  const selfObj = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener: (type: string, fn: (e: object) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const navigatorObj = { storage: { estimate: async () => ({ quota: 100 * 1024 * 1024, usage: 0 }) } };
  new Function("self", "caches", "fetch", "navigator", "Date", "setTimeout", source)(
    selfObj,
    storage,
    fakeFetch,
    navigatorObj,
    Date,
    setTimeout,
  );
  const fire = (type: string, event: object) => (listeners.get(type) ?? []).forEach((fn) => fn(event));
  const syncShell = async () => {
    const work: Promise<unknown>[] = [];
    fire("message", { data: { type: "librecorsa:sync-shell" }, waitUntil: (w: Promise<unknown>) => work.push(w) });
    await Promise.all(work);
  };
  const get = async (p: string, destination?: string): Promise<Response> => {
    let answer: Promise<Response> | null = null;
    const req = new Request(ORIGIN + p);
    if (destination) Object.defineProperty(req, "destination", { value: destination });
    fire("fetch", {
      request: req,
      clientId: "p1",
      respondWith: (r: Promise<Response>) => (answer = Promise.resolve(r)),
      waitUntil: () => {},
    });
    return await answer!;
  };

  const WORKER_CHUNK = "/_next/static/chunks/sim-worker.js";
  const EXTRA_CHUNK = "/_next/static/chunks/extra.js";

  // Pre-COI release (b1): no COEP headers anywhere
  host("/", "<html>home v1</html>");
  host("/play", "<html>play v1</html>");
  host(WORKER_CHUNK, "console.log('sim')");
  setManifest("b1", ["/", "/play", WORKER_CHUNK]);
  await syncShell();
  const b1Worker = await (await storage.open("librecorsa-shell-b1")).match(ORIGIN + WORKER_CHUNK);
  check("Pre-COI shell b1 cached headerless worker chunk", !!b1Worker && !b1Worker.headers.get("cross-origin-embedder-policy"));

  // COI deploy goes live (b2): /play has COOP+COEP, /_next/static/* has COEP+CORP
  host("/play", "<html>play v2</html>", {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  host(WORKER_CHUNK, "console.log('sim')", {
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  setManifest("b2", ["/", "/play", WORKER_CHUNK]);

  // Before syncShell runs, an online worker load must bypass the stale headerless b1 chunk
  const preSyncMark = fetched.length;
  const firstWorkerRes = await get(`${WORKER_CHUNK}#params=%5B%5D`, "worker");
  check(
    "Online worker fetch bypasses pre-COI headerless shell chunk and preserves #params",
    firstWorkerRes.headers.get("cross-origin-embedder-policy") === "require-corp" &&
      firstWorkerRes.url === "" &&
      fetched.slice(preSyncMark).some((f) => f.path === WORKER_CHUNK),
    `coep=${firstWorkerRes.headers.get("cross-origin-embedder-policy")} url=${JSON.stringify(firstWorkerRes.url)}`,
  );

  // Shell upgrade b1 -> b2: must NOT copy headerless worker chunk from b1
  const b2Mark = fetched.length;
  await syncShell();
  const b2Fetched = fetched.slice(b2Mark);
  const b2WorkerFetch = b2Fetched.find((f) => f.path === WORKER_CHUNK);
  const b2Worker = await (await storage.open("librecorsa-shell-b2")).match(ORIGIN + WORKER_CHUNK);
  check(
    "Shell upgrade refuses to copy headerless /_next/static/* chunk and re-fetches it",
    !!b2WorkerFetch && b2WorkerFetch.cache === "reload" && b2Worker?.headers.get("cross-origin-embedder-policy") === "require-corp",
    `fetched=${JSON.stringify(b2WorkerFetch)} cachedCoep=${b2Worker?.headers.get("cross-origin-embedder-policy")}`,
  );

  // Subsequent COI upgrade b2 -> b3: chunk already carries COEP, so it IS reused without re-downloading
  host("/play", "<html>play v3</html>", {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  host(EXTRA_CHUNK, "console.log('extra')", {
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  setManifest("b3", ["/", "/play", WORKER_CHUNK, EXTRA_CHUNK]);
  const b3Mark = fetched.length;
  await syncShell();
  const b3Paths = fetched.slice(b3Mark).map((f) => f.path);
  const b3Worker = await (await storage.open("librecorsa-shell-b3")).match(ORIGIN + WORKER_CHUNK);
  check(
    "Next COI shell upgrade reuses COEP-carrying chunk without re-fetching it",
    !b3Paths.includes(WORKER_CHUNK) &&
      b3Paths.includes(EXTRA_CHUNK) &&
      b3Worker?.headers.get("cross-origin-embedder-policy") === "require-corp",
    `fetched=${b3Paths.join(", ")}`,
  );
}

// --- 4. next.config.ts (dev server headers) ---

async function checkNextConfig(): Promise<void> {
  const devCfg = nextConfig(PHASE_DEVELOPMENT_SERVER);
  const prodCfg = nextConfig(PHASE_PRODUCTION_BUILD);
  check("next.config.ts omits headers() in production static export", prodCfg.headers === undefined);
  const devHeaderRules = devCfg.headers ? await devCfg.headers() : [];
  const playRule = devHeaderRules.find((r) => r.source === "/play");
  const staticRule = devHeaderRules.find((r) => r.source === "/_next/static/:path*");
  const mapOf = (rule: typeof playRule) => new Map((rule?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));
  const playMap = mapOf(playRule);
  const staticMap = mapOf(staticRule);

  check(
    "next.config.ts dev headers emit COOP+COEP (without CORP) on /play",
    playMap.get("cross-origin-opener-policy") === "same-origin" &&
      playMap.get("cross-origin-embedder-policy") === "require-corp" &&
      !playMap.has("cross-origin-resource-policy"),
    JSON.stringify([...playMap]),
  );
  check(
    "next.config.ts dev headers emit COEP+CORP on /_next/static/:path*",
    staticMap.get("cross-origin-embedder-policy") === "require-corp" &&
      staticMap.get("cross-origin-resource-policy") === "same-origin",
    JSON.stringify([...staticMap]),
  );
}

// --- 5. ModCatalogue.tsx preview img ---

function checkModCatalogue(): void {
  const src = readFileSync(path.join(ROOT, "src/components/menu/ModCatalogue.tsx"), "utf8");
  check(
    'ModCatalogue preview <img> sets crossOrigin="anonymous" when crossOriginIsolated',
    /<img[\s\S]*?src=\{e\.preview\}[\s\S]*?crossOrigin=\{[^}]*crossOriginIsolated[^}]*"anonymous"/.test(src),
  );
}

async function main(): Promise<void> {
  checkPublicHeaders();
  await checkCloudflareWorker();
  await checkServiceWorkerUpgrade();
  await checkNextConfig();
  checkModCatalogue();

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll cross-origin isolation checks passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
