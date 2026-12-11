/**
 * The hosted files' guard against proxies and other sites' pages (cloudflare/proxy-guard.js): the Worker refuses
 * them and lets the site, the apps, `npm run dev` and plain visits through; its responses vary on the proxy headers;
 * and the WAF rule built from the same lists, run through a small evaluator of the Rules language it uses, decides
 * every request the same way.
 *
 *   npx tsx scripts/verify/verify-proxy-guard.ts
 */
import worker from "../../cloudflare/worker.js";
import { HOSTED_FOLDERS, isHostedKey, PROXY_VARY, proxyRefusal, wafExpression } from "../../cloudflare/proxy-guard.js";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failed++;
}

const ORIGIN = "https://librecorsa.org";
const CAR = "/cars/zonda-c12r/thumb.webp";
const TRACK = "/tracks/spa/spa.glb";
const IN_BUCKET = new Set(["cars/zonda-c12r/thumb.webp", "tracks/spa/spa.glb", "surface/noise.png"]);

const payload = new Uint8Array(256).map((_, i) => i & 255);
const etag = '"r2-test-etag"';
const makeObject = (opts: { body?: boolean; range?: { offset: number; length: number } }) => ({
  size: payload.byteLength,
  httpEtag: etag,
  ...(opts.range ? { range: opts.range } : {}),
  ...(opts.body ? { body: opts.range ? payload.slice(opts.range.offset, opts.range.offset + opts.range.length) : payload } : {}),
  writeHttpMetadata(h: Headers) {
    h.set("Content-Type", "application/octet-stream");
  },
});
const env = {
  LARGE_ASSETS: {
    async head(key: string) {
      return IN_BUCKET.has(key) ? makeObject({ body: false }) : null;
    },
    async get(key: string, opts?: { range?: Headers; onlyIf?: Headers }) {
      if (!IN_BUCKET.has(key)) return null;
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

// --- The Rules-language subset wafExpression() uses ---

type Value = string | number | boolean | undefined | Value[];
type Fields = { path: string; headers: Record<string, string>; workerZone: string };

function tokenize(src: string): string[] {
  const tokens: string[] = [];
  const re = /\s*("(?:[^"\\]|\\.)*"|\[\*\]|[(){}\[\],]|>=|<=|>|<|[A-Za-z_][A-Za-z0-9_.]*|\d+)/y;
  let at = 0;
  while (at < src.length) {
    if (/^\s*$/.test(src.slice(at))) break;
    re.lastIndex = at;
    const m = re.exec(src);
    if (!m) throw new Error(`can't read the expression at ${at}: ${src.slice(at, at + 30)}`);
    tokens.push(m[1]);
    at = re.lastIndex;
  }
  return tokens;
}

function evaluate(src: string, fields: Fields): boolean {
  const tokens = tokenize(src);
  let i = 0;
  const peek = () => tokens[i];
  const take = (want?: string) => {
    const t = tokens[i++];
    if (want !== undefined && t !== want) throw new Error(`expected ${want}, got ${t} at token ${i - 1}`);
    return t;
  };
  const headerMap = Object.fromEntries(Object.entries(fields.headers).map(([k, v]) => [k.toLowerCase(), [v]]));

  const field = (name: string): Value => {
    if (name === "http.request.uri.path") return fields.path;
    if (name === "http.referer") return fields.headers.referer ?? "";
    if (name === "cf.worker.upstream_zone") return fields.workerZone;
    if (name === "http.request.headers") return undefined; // indexed below
    throw new Error(`unknown field ${name}`);
  };
  // A comparison over an array ([*]) gives an array of results; over a missing value it is false
  const lift = (a: Value, f: (x: Value) => boolean): Value => (Array.isArray(a) ? a.map((x) => lift(x, f)) : a === undefined ? false : f(a));

  function primary(): Value {
    const t = take();
    if (t === "(") {
      const v = orExpr();
      take(")");
      return v;
    }
    if (t.startsWith('"')) return JSON.parse(t);
    if (/^\d+$/.test(t)) return Number(t);
    if (peek() === "(") {
      take("(");
      const args: Value[] = [];
      while (peek() !== ")") {
        args.push(orExpr());
        if (peek() === ",") take(",");
      }
      take(")");
      switch (t) {
        case "starts_with":
          return lift(args[0], (x) => typeof args[1] === "string" && String(x).startsWith(args[1]));
        case "len":
          return Array.isArray(args[0]) ? args[0].length : typeof args[0] === "string" ? args[0].length : 0;
        case "lower":
          return Array.isArray(args[0]) ? args[0].map((x) => String(x).toLowerCase()) : args[0] === undefined ? undefined : String(args[0]).toLowerCase();
        case "any":
          return Array.isArray(args[0]) && args[0].some((x) => x === true);
        default:
          throw new Error(`unknown function ${t}`);
      }
    }
    let value: Value;
    if (t === "http.request.headers") {
      take("[");
      const key = JSON.parse(take()) as string;
      take("]");
      value = headerMap[key] ?? [];
    } else value = field(t);
    while (peek() === "[" || peek() === "[*]") {
      if (take() === "[*]") continue; // the array itself, compared element by element
      const index = Number(take());
      take("]");
      value = Array.isArray(value) ? value[index] : undefined;
    }
    return value;
  }

  function comparison(): Value {
    const left = primary();
    const op = peek();
    if (op === "eq" || op === "ne" || op === ">") {
      take();
      const right = primary();
      if (op === ">") return typeof left === "number" && typeof right === "number" && left > right;
      return lift(left, (x) => (op === "eq" ? x === right : x !== right));
    }
    if (op === "in") {
      take();
      take("{");
      const set: Value[] = [];
      while (peek() !== "}") set.push(JSON.parse(take()));
      take("}");
      return lift(left, (x) => set.includes(x));
    }
    return left;
  }
  function notExpr(): Value {
    if (peek() === "not") {
      take();
      return !truthy(notExpr());
    }
    return comparison();
  }
  const truthy = (v: Value) => v === true;
  function andExpr(): Value {
    let v = notExpr();
    while (peek() === "and") {
      take();
      const r = notExpr();
      v = truthy(v) && truthy(r);
    }
    return v;
  }
  function orExpr(): Value {
    let v = andExpr();
    while (peek() === "or") {
      take();
      const r = andExpr();
      v = truthy(v) || truthy(r);
    }
    return v;
  }
  const result = orExpr();
  if (i !== tokens.length) throw new Error(`unread tokens from ${i}: ${tokens.slice(i, i + 5).join(" ")}`);
  return result === true;
}

/** The path as the WAF sees it: Cloudflare's URL normalisation decodes unreserved characters and merges slashes */
const normalisedPath = (raw: string) =>
  raw.replace(/%([0-9a-f]{2})/gi, (m, hex) => (/[A-Za-z0-9\-._~]/.test(String.fromCharCode(parseInt(hex, 16))) ? String.fromCharCode(parseInt(hex, 16)) : m)).replace(/\/{2,}/g, "/");

// --- Requests ---

// The headers a vercel.json rewrite of /cars/* to librecorsa.org sent (captured from the live Worker on 10 Dec 2026,
// addresses replaced); Cloudflare adds x-forwarded-for, x-forwarded-proto and the cf-* headers to every request
const CLOUDFLARE_ADDS = { "x-forwarded-for": "203.0.113.7", "x-forwarded-proto": "https", "cf-connecting-ip": "203.0.113.7", "cf-visitor": '{"scheme":"https"}' };
const VERCEL = {
  ...CLOUDFLARE_ADDS,
  accept: "*/*",
  forwarded: "for=203.0.113.7;host=librecorsa.org;proto=https",
  referer: "https://librecorsa-for-chromebooks.vercel.app/play",
  "x-forwarded-host": "librecorsa-for-chromebooks.vercel.app",
  "x-vercel-forwarded-for": "203.0.113.7",
  "x-vercel-id": "fra1::22mbs-1796852969675-c94c711f90eb",
  "x-vercel-ja4-digest": "t13d4907h2_0d8feac7bc37_7395dae3b2f3",
  "x-vercel-proxied-for": "203.0.113.7",
};
const PAGE = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };

type Case = { name: string; path?: string; method?: string; headers: Record<string, string>; refused: boolean; wafDiffers?: boolean };
const cases: Case[] = [
  // Allowed
  { name: "no Referer, no Origin (privacy settings, scripts)", headers: { ...CLOUDFLARE_ADDS }, refused: false },
  { name: "the game's page on librecorsa.org", headers: { ...CLOUDFLARE_ADDS, ...PAGE, referer: "https://librecorsa.org/play" }, refused: false },
  { name: "a circuit from the game's page", path: TRACK, headers: { ...PAGE, referer: "https://librecorsa.org/play?room=ABCD" }, refused: false },
  { name: "the sim worker's script on librecorsa.org", headers: { ...PAGE, referer: "https://librecorsa.org/_next/static/chunks/sim-worker.js" }, refused: false },
  { name: "the service worker", headers: { referer: "https://librecorsa.org/sw.js" }, refused: false },
  { name: "www.librecorsa.org", headers: { referer: "https://www.librecorsa.org/" }, refused: false },
  { name: "Origin librecorsa.org (a CORS-mode fetch)", headers: { ...PAGE, origin: "https://librecorsa.org", referer: "https://librecorsa.org/play" }, refused: false },
  { name: "Origin null", headers: { origin: "null" }, refused: false },
  { name: "the desktop app's mirror (launcher/mirror.go)", headers: { "user-agent": "librecorsa-launcher/0.4.0", accept: "*/*" }, refused: false },
  { name: "the App Store app (URLSession, If-None-Match only)", headers: { "if-none-match": '"x"', "user-agent": "LibreCorsa/1 CFNetwork" }, refused: false },
  {
    name: "npm run dev's rewrite (next.config.ts) from localhost",
    headers: { "x-forwarded-host": "localhost:3000", "x-forwarded-proto": "http", "x-forwarded-port": "3000", referer: "http://localhost:3000/play" },
    refused: false,
  },
  { name: "npm run dev on the LAN (NEXT_DEV_ORIGINS)", headers: { "x-forwarded-host": "192.168.1.196:3000", referer: "http://192.168.1.196:3000/play" }, refused: false },
  { name: "npm run dev on 10/8 over https", headers: { "x-forwarded-host": "10.0.0.5:3001", referer: "https://10.0.0.5:3001/play" }, refused: false },
  { name: "npm run dev on 127.0.0.1", headers: { "x-forwarded-host": "127.0.0.1:3000", referer: "http://127.0.0.1:3000/" }, refused: false },
  { name: "npm run dev on [::1]", headers: { "x-forwarded-host": "[::1]:3000", referer: "http://[::1]:3000/play", origin: "http://[::1]:3000" }, refused: false },
  { name: "an Android app's launch (android-app://)", headers: { referer: "android-app://org.librecorsa.twa/" }, refused: false },
  {
    name: "opening a file from a link on another site (a navigation)",
    headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "cross-site", referer: "https://www.reddit.com/" },
    refused: false,
  },
  { name: "librecorsa.org's own Worker", headers: { "cf-worker": "librecorsa.org" }, refused: false },
  { name: "a path outside the hosted folders, proxied", path: "/surface/noise.png", headers: { ...VERCEL }, refused: false },
  { name: "the /cars page itself, proxied", path: "/cars", headers: { ...VERCEL }, refused: false },

  // Refused
  { name: "the Vercel rewrite, exactly as captured", headers: { ...VERCEL }, refused: true },
  { name: "the Vercel rewrite of a circuit GLB", path: TRACK, headers: { ...VERCEL, ...PAGE }, refused: true },
  { name: "the Vercel rewrite, HEAD", method: "HEAD", headers: { ...VERCEL }, refused: true },
  { name: "the Vercel rewrite of the LC26's sound (/lc26/)", path: "/lc26/audio/on_high.ogg", headers: { ...VERCEL }, refused: true },
  { name: "the Vercel rewrite of the music (/music/)", path: "/music/menu.ogg", headers: { ...VERCEL }, refused: true },
  {
    name: "the Vercel rewrite with the Referer stripped",
    headers: Object.fromEntries(Object.entries(VERCEL).filter(([k]) => k !== "referer")),
    refused: true,
  },
  { name: "x-vercel-id alone", headers: { "x-vercel-id": "iad1::abc" }, refused: true },
  { name: "another proxy's x-forwarded-host (nginx, Netlify)", headers: { "x-forwarded-host": "copy.example" }, refused: true },
  { name: "x-forwarded-host on a lookalike of our host", headers: { "x-forwarded-host": "librecorsa.org.copy.example" }, refused: true },
  { name: "x-forwarded-host on a lookalike of localhost", headers: { "x-forwarded-host": "localhost.copy.example" }, refused: true },
  { name: "another zone's Worker (cf-worker)", headers: { "cf-worker": "copy.example" }, refused: true },
  { name: "a page on another site (hotlink)", headers: { ...PAGE, "sec-fetch-site": "cross-site", referer: "https://copy.example/play" }, refused: true },
  { name: "a Referer on a lookalike of our host", headers: { referer: "https://librecorsa.org.copy.example/play" }, refused: true },
  { name: "a Referer on a lookalike of localhost", headers: { referer: "http://localhost.copy.example/" }, refused: true },
  { name: "a Referer from our host over plain http", headers: { referer: "http://librecorsa.org/play" }, refused: true },
  { name: "an Origin from another site", headers: { origin: "https://librecorsa-for-chromebooks.vercel.app" }, refused: true },
  { name: "a navigation through the Vercel rewrite (proxy headers aren't excused)", headers: { ...VERCEL, "sec-fetch-mode": "navigate" }, refused: true },
  { name: "an encoded path (/%63ars/...) through the rewrite", path: "/%63ars/zonda-c12r/thumb.webp", headers: { ...VERCEL }, refused: true },
  { name: "a doubled slash (//cars/...) through the rewrite", path: "//cars/zonda-c12r/thumb.webp", headers: { ...VERCEL }, refused: true },
  // The Worker reads each host of a comma-separated x-forwarded-host; the WAF rule reads the header as one value
  { name: "a proxy chain ending at another host", headers: { "x-forwarded-host": "localhost:3000, copy.example" }, refused: true, wafDiffers: true },
];

// --- 1. The Worker ---

async function checkWorker(): Promise<void> {
  for (const c of cases) {
    const res = await worker.fetch(new Request(`${ORIGIN}${c.path ?? CAR}`, { method: c.method ?? "GET", headers: c.headers }), env);
    if (c.refused) {
      check(
        `Worker refuses: ${c.name}`,
        res.status === 403 && res.headers.get("cache-control") === "no-store" && res.headers.get("vary") === PROXY_VARY,
        `status=${res.status} cache-control=${res.headers.get("cache-control")}`,
      );
    } else {
      const expected = IN_BUCKET.has(normalisedPath(c.path ?? CAR).replace(/^\/+/, "")) ? 200 : 404;
      check(`Worker serves: ${c.name}`, res.status === expected, `status=${res.status} (want ${expected})`);
    }
  }

  // The bucket's answers vary on the proxy headers, so a proxied request never matches a player's cached copy
  const variants: [string, RequestInit][] = [
    ["200", {}],
    ["206", { headers: { Range: "bytes=0-63" } }],
    ["304", { headers: { "If-None-Match": etag } }],
    ["HEAD", { method: "HEAD" }],
  ];
  for (const [label, init] of variants) {
    const res = await worker.fetch(new Request(`${ORIGIN}${TRACK}`, init), env);
    check(`R2 ${label} varies on ${PROXY_VARY}`, res.headers.get("vary") === PROXY_VARY, `status=${res.status} vary=${res.headers.get("vary")}`);
  }
  // Every header a browser never sends that gets a request refused on its own must be in Vary, or a cached copy would
  // answer the proxy without the Worker running; and Vary names nothing else, so players share one cached copy
  const varied = PROXY_VARY.split(",").map((h) => h.trim().toLowerCase());
  const browserSends = new Set(["referer", "origin", "sec-fetch-mode", "sec-fetch-site", "sec-fetch-dest", "accept", "user-agent", "range"]);
  const candidates = ["x-vercel-id", "x-forwarded-host", "cf-worker", "forwarded", "via", "x-nf-request-id", "x-real-ip", "x-forwarded-for", "referer", "origin"];
  const refusedAlone = candidates.filter((name) => proxyRefusal(new Headers({ [name]: "https://copy.example" })) !== null);
  for (const name of refusedAlone.filter((n) => !browserSends.has(n))) check(`Vary names ${name}, which alone gets a request refused`, varied.includes(name));
  for (const name of varied) check(`${name} in Vary gets a request refused on its own`, refusedAlone.includes(name));
}

// --- 2. isHostedKey ---

function checkHostedKeys(): void {
  const hosted = ["cars/zonda-c12r/thumb.webp", "tracks/spa/spa.glb", "lc26/audio/a.ogg", "gt3/x.glb", "music/menu.ogg"];
  const not = ["cars", "cars/", "carsx/y", "surface/noise.png", "sky/x.ktx2", "_next/static/x.js", "/cars/x"];
  check("every hosted folder is covered", HOSTED_FOLDERS.every((f) => hosted.some((k) => k.startsWith(`${f}/`))));
  check("hosted keys are hosted", hosted.every(isHostedKey), hosted.filter((k) => !isHostedKey(k)).join(" "));
  check("other keys are not", !not.some(isHostedKey), not.filter(isHostedKey).join(" "));
}

// --- 3. The WAF rule ---

function checkWaf(): void {
  const expression = wafExpression();
  check("the WAF expression fits a custom rule (4,096 characters)", expression.length <= 4096, `${expression.length} characters`);
  check("the WAF expression needs no regular expressions (any plan)", !/\bmatches\b|~/.test(expression));
  let depth = 0;
  for (const ch of expression) {
    depth += ch === "(" ? 1 : ch === ")" ? -1 : 0;
    if (depth < 0) break;
  }
  check("the WAF expression's brackets balance", depth === 0);

  for (const c of cases) {
    const fields: Fields = { path: normalisedPath(c.path ?? CAR), headers: c.headers, workerZone: c.headers["cf-worker"] ?? "" };
    let blocked: boolean;
    try {
      blocked = evaluate(expression, fields);
    } catch (error) {
      check(`WAF rule reads: ${c.name}`, false, String(error));
      continue;
    }
    const want = c.wafDiffers ? !c.refused : c.refused;
    check(`WAF rule ${want ? "blocks" : "passes"}: ${c.name}`, blocked === want, `blocked=${blocked}`);
  }
}

(async () => {
  await checkWorker();
  checkHostedKeys();
  checkWaf();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll proxy guard checks passed");
  process.exit(failed ? 1 : 0);
})();
