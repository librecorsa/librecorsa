/**
 * discord.librecorsa.org, the Discord Activity's host (public/_headers' last rule, cloudflare/activity-host.js), and
 * librecorsa.org beside it unchanged:
 *
 *   npx tsx cloudflare/activity-host-test.ts
 *
 *  1. public/_headers: the Activity's rule is the file's last, for that host alone, detaches both frame headers and
 *     sets the frame-ancestors activity-host.js builds from DISCORD_CLIENT_ORIGINS and the Activity's origin
 *  2. Cloudflare's own asset server (Miniflare, which runs workerd and the asset worker Cloudflare deploys, and reads
 *     _headers as Cloudflare does): every librecorsa.org file answers exactly as with the Activity's rule taken out
 *     (status, every header, body); every discord.librecorsa.org file has one frame-ancestors, no X-Frame-Options,
 *     COOP and COEP, noindex
 *  3. The Worker's own answers outside /api (R2 files, the 404 page, /__migrate): on librecorsa.org exactly the headers
 *     they had; on discord.librecorsa.org the same plus the Activity's frame headers; with COEP_REPORT_ONLY off and on
 *     (on: both hosts get the report-only header, each naming its own origin). /api answers are left alone
 *  4. The API on discord.librecorsa.org, accounts switched on (both databases, Discord's and Google's secrets): every
 *     account and sign-in route is refused there (403, preflights too), whatever the request's Origin, while
 *     librecorsa.org still answers them; the lap boards' GETs, /api/config, the room and live sockets and the live
 *     heartbeat answer there as on librecorsa.org
 *
 * Not run by CI (the verify suites are discovered from scripts/verify).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import worker from "./worker.js";
import { ACTIVITY_FRAME_ANCESTORS, isActivityHost, withActivityFrameHeaders } from "./activity-host.js";
import { ACTIVITY_SITE_HOST, DISCORD_ACTIVITY_ORIGIN } from "./activity-origin.js";
import { DISCORD_ACTIVITY_SITE_HOST, DISCORD_CLIENT_ORIGINS } from "../src/lib/discord/activity";
import { handleApi } from "./api/index";
import type { Env } from "./api/types";
import { fakeD1, fakeR2 } from "../scripts/lib/fake-cloudflare";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

const ROOT = path.resolve(__dirname, "..");
const HEADERS_FILE = path.join(ROOT, "public", "_headers");
const ACTIVITY_RULE = `https://${ACTIVITY_SITE_HOST}/*`;

// ---- 1. public/_headers

/** _headers as blocks: a rule's pattern and its indented lines, comments and blank lines left out */
function blocks(text: string): { pattern: string; lines: string[]; start: number; end: number }[] {
  const out: { pattern: string; lines: string[]; start: number; end: number }[] = [];
  const rows = text.split("\n");
  rows.forEach((row, i) => {
    if (!row.trim() || row.trimStart().startsWith("#")) return;
    if (/^\s/.test(row)) out[out.length - 1]?.lines.push(row.trim());
    else out.push({ pattern: row.trim(), lines: [], start: i, end: i });
    if (out.length) out[out.length - 1].end = i;
  });
  return out;
}

/** _headers without the Activity's rule (and the comment lines just above it) */
function withoutActivityRule(text: string): string {
  const rows = text.split("\n");
  const rule = blocks(text).find((b) => b.pattern === ACTIVITY_RULE);
  if (!rule) return text;
  let from = rule.start;
  while (from > 0 && (rows[from - 1].startsWith("#") || !rows[from - 1].trim())) from--;
  return [...rows.slice(0, from), ...rows.slice(rule.end + 1)].join("\n") + "\n";
}

function headersFile(): void {
  const text = fs.readFileSync(HEADERS_FILE, "utf8");
  const all = blocks(text);
  const last = all[all.length - 1];
  check("the Activity's rule is the last in _headers", last?.pattern === ACTIVITY_RULE, last?.pattern);
  check("no other rule names a host", all.filter((b) => b.pattern.startsWith("https://")).length === 1);
  check("no other rule mentions Discord", !all.slice(0, -1).some((b) => /discord/i.test(b.pattern + b.lines.join(" "))));
  const lines = last?.lines ?? [];
  check("it detaches Content-Security-Policy first", lines[0] === "! Content-Security-Policy", lines[0]);
  check("it detaches X-Frame-Options", lines.includes("! X-Frame-Options"));
  const csp = lines.find((l) => l.startsWith("Content-Security-Policy:"))?.slice("Content-Security-Policy:".length).trim();
  check("its frame-ancestors is activity-host.js's", csp === ACTIVITY_FRAME_ANCESTORS, csp);
  check("which is Discord's client pages plus the Activity", ACTIVITY_FRAME_ANCESTORS === `frame-ancestors ${[...DISCORD_CLIENT_ORIGINS, DISCORD_ACTIVITY_ORIGIN].join(" ")}`);
  check("no wildcard or 'self' in it", !/\*|'self'|http:\/\//.test(ACTIVITY_FRAME_ANCESTORS));
  check("it sets noindex", lines.includes("X-Robots-Tag: noindex"));
  check("it sets nothing else", lines.length === 4, lines.join(" | "));
  check("the page's site host is the Worker's", DISCORD_ACTIVITY_SITE_HOST === ACTIVITY_SITE_HOST);
  // Taken out again, the file is what it was before the Activity: only comments and the rule were added
  check("without the rule, _headers has no Activity text", !/discord/i.test(withoutActivityRule(text)));
}

// ---- 2. Cloudflare's asset server

const FILES = [
  "index.html",
  "play.html",
  "about.html",
  "404.html",
  "sw.js",
  "_next/static/chunks/app.js",
  "wasm/st/lc_sim.wasm",
  "basis/basis_transcoder.js",
  "cars/zonda-c12r/model.glb",
  "tracks/spa/spa.glb",
  "music/menu.ogg",
  ".well-known/security.txt",
  ".well-known/assetlinks.json",
];
const PATHS = ["/", "/play", "/about", "/sw.js", "/_next/static/chunks/app.js", "/wasm/st/lc_sim.wasm", "/basis/basis_transcoder.js", "/cars/zonda-c12r/model.glb", "/tracks/spa/spa.glb", "/music/menu.ogg", "/.well-known/security.txt", "/.well-known/assetlinks.json"];

/** A Miniflare serving FILES with `headers` as their _headers */
async function assetServer(headers: string): Promise<{ mf: Miniflare; dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lc-activity-host-"));
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), `file ${f}`);
  }
  fs.writeFileSync(path.join(dir, "_headers"), headers);
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: "export default { fetch() { return new Response('worker', { status: 599 }) } }",
      compatibilityDate: "2026-10-01",
      assets: { directory: dir, binding: "ASSETS", assetConfig: { not_found_handling: "none" } },
    }),
  );
  return { mf, dir };
}

/**
 * Status, headers (sorted) and body. Left out: the date, Miniflare's own log header, and the ETag, which each local
 * server hashes from its own temporary folder (Cloudflare's comes from the file's contents; _headers never sets it)
 */
async function answer(mf: Miniflare, url: string): Promise<{ status: number; headers: [string, string][]; body: string }> {
  const res = await mf.dispatchFetch(url);
  const skip = new Set(["date", "cf-cache-status", "x-mf-additional-response-log", "etag"]);
  const headers = [...res.headers].filter(([k]) => !skip.has(k)).sort(([a], [b]) => a.localeCompare(b)) as [string, string][];
  return { status: res.status, headers, body: await res.text() };
}

async function assetChecks(): Promise<void> {
  const text = fs.readFileSync(HEADERS_FILE, "utf8");
  let withRule: { mf: Miniflare; dir: string } | null = null;
  let without: { mf: Miniflare; dir: string } | null = null;
  try {
    withRule = await assetServer(text);
    without = await assetServer(withoutActivityRule(text));
    for (const p of PATHS) {
      const a = await answer(withRule.mf, `https://librecorsa.org${p}`);
      const b = await answer(without.mf, `https://librecorsa.org${p}`);
      check(`librecorsa.org${p} is unchanged by the Activity's rule`, JSON.stringify(a) === JSON.stringify(b), JSON.stringify({ with: a, without: b }));
      const www = await answer(withRule.mf, `https://www.librecorsa.org${p}`);
      const wwwBefore = await answer(without.mf, `https://www.librecorsa.org${p}`);
      check(`www.librecorsa.org${p} is unchanged too`, JSON.stringify(www) === JSON.stringify(wwwBefore));

      const d = await answer(withRule.mf, `https://${ACTIVITY_SITE_HOST}${p}`);
      const h = new Map(d.headers);
      const ok =
        d.status === 200 &&
        d.body === a.body &&
        h.get("content-security-policy") === ACTIVITY_FRAME_ANCESTORS &&
        !h.has("x-frame-options") &&
        h.get("cross-origin-opener-policy") === "same-origin" &&
        h.get("cross-origin-embedder-policy") === "require-corp" &&
        h.get("x-robots-tag") === "noindex";
      check(`${ACTIVITY_SITE_HOST}${p} has the Activity's frame headers`, ok, JSON.stringify(d.headers));
      // Everything else as on librecorsa.org (caching, Cross-Origin-Resource-Policy, the type)
      const rest = (hs: [string, string][]) => JSON.stringify(hs.filter(([k]) => !["content-security-policy", "x-frame-options", "x-robots-tag"].includes(k)));
      check(`${ACTIVITY_SITE_HOST}${p} keeps librecorsa.org's other headers`, rest(d.headers) === rest(a.headers), `${rest(d.headers)} vs ${rest(a.headers)}`);
    }
    // A look-alike host gets librecorsa.org's headers, not the Activity's
    for (const host of [`x${ACTIVITY_SITE_HOST}`, `${ACTIVITY_SITE_HOST}.evil.example`, "discord.librecorsa.com"]) {
      const res = await answer(withRule.mf, `https://${host}/about`);
      check(`${host} doesn't get the Activity's frame headers`, new Map(res.headers).get("content-security-policy") === "frame-ancestors 'self'");
    }
  } catch (err) {
    check("Miniflare runs Cloudflare's asset server here", false, String(err));
  } finally {
    for (const s of [withRule, without]) {
      if (!s) continue;
      await s.mf.dispose().catch(() => {});
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  }
}

// ---- 3. The Worker's own answers

const payload = new Uint8Array(64).map((_, i) => i);
const r2Object = (body: boolean) => ({
  size: payload.byteLength,
  httpEtag: '"r2-etag"',
  ...(body ? { body: payload } : {}),
  writeHttpMetadata(h: Headers) {
    h.set("Content-Type", "model/gltf-binary");
  },
});

/** The bindings serveSite reads; ASSETS answers the 404 page as the asset server does for that host */
function envFor(coep: "on" | "off") {
  return {
    COEP_REPORT_ONLY: coep,
    LARGE_ASSETS: {
      head: async (key: string) => (key === "tracks/spa/big.glb" ? r2Object(false) : null),
      get: async (key: string) => (key === "tracks/spa/big.glb" ? r2Object(true) : null),
    },
    ASSETS: {
      async fetch(url: URL) {
        const headers = new Headers({
          "Content-Type": "text/html; charset=utf-8",
          ETag: '"404"',
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        });
        if (isActivityHost(url)) {
          headers.set("Content-Security-Policy", ACTIVITY_FRAME_ANCESTORS);
          headers.set("X-Robots-Tag", "noindex");
        } else {
          headers.set("Content-Security-Policy", "frame-ancestors 'self'");
          headers.set("X-Frame-Options", "SAMEORIGIN");
        }
        return new Response("<!doctype html>404", { status: 200, headers });
      },
    },
  };
}

const sorted = (h: Headers) => [...h].sort(([a], [b]) => a.localeCompare(b));

/** What librecorsa.org answered before discord.librecorsa.org existed (worker.js at 78cdbafae), COEP_REPORT_ONLY off */
const BEFORE: Record<string, { status: number; headers: [string, string][] }> = {
  "/tracks/spa/big.glb": {
    status: 200,
    headers: [
      ["accept-ranges", "bytes"],
      ["cache-control", "public, max-age=0, must-revalidate"],
      ["cloudflare-cdn-cache-control", "public, max-age=31536000"],
      ["content-length", "64"],
      ["content-type", "model/gltf-binary"],
      ["cross-origin-resource-policy", "same-origin"],
      ["etag", '"r2-etag"'],
      ["vary", "X-Forwarded-Host, X-Vercel-Id, CF-Worker"],
      ["x-file-size", "64"],
    ],
  },
  "/no/such/file": {
    status: 404,
    headers: [
      ["cache-control", "no-store"],
      ["content-security-policy", "frame-ancestors 'self'"],
      ["content-type", "text/html; charset=utf-8"],
      ["cross-origin-embedder-policy", "require-corp"],
      ["cross-origin-opener-policy", "same-origin"],
      ["x-frame-options", "SAMEORIGIN"],
    ],
  },
  "/__migrate": { status: 303, headers: [["cache-control", "no-store"], ["location", "/"]] },
};

async function workerChecks(): Promise<void> {
  const fetchWorker = (worker as unknown as { fetch(r: Request, env: unknown): Promise<Response> }).fetch;
  for (const coep of ["off", "on"] as const) {
    const env = envFor(coep);
    for (const p of Object.keys(BEFORE)) {
      const main = await fetchWorker(new Request(`https://librecorsa.org${p}`), env);
      const mainBody = new Uint8Array(await main.arrayBuffer());
      const act = await fetchWorker(new Request(`https://${ACTIVITY_SITE_HOST}${p}`), env);
      const actBody = new Uint8Array(await act.arrayBuffer());
      const want = BEFORE[p];
      const mainHeaders = sorted(main.headers);
      if (coep === "off") {
        check(`librecorsa.org${p}: the Worker answers as before`, main.status === want.status && JSON.stringify(mainHeaders) === JSON.stringify(want.headers), JSON.stringify(mainHeaders));
      } else {
        const report = main.headers.get("cross-origin-embedder-policy-report-only") === 'require-corp; report-to="coep"' && main.headers.get("reporting-endpoints") === 'coep="https://librecorsa.org/api/coep-report"';
        const rest = mainHeaders.filter(([k]) => k !== "cross-origin-embedder-policy-report-only" && k !== "reporting-endpoints");
        check(`librecorsa.org${p}: report-only on, otherwise as before`, report && main.status === want.status && JSON.stringify(rest) === JSON.stringify(want.headers), JSON.stringify(mainHeaders));
        const actReport =
          act.headers.get("cross-origin-embedder-policy-report-only") === 'require-corp; report-to="coep"' &&
          act.headers.get("reporting-endpoints") === `coep="https://${ACTIVITY_SITE_HOST}/api/coep-report"`;
        check(`${ACTIVITY_SITE_HOST}${p}: report-only on, naming its own origin`, actReport, JSON.stringify(sorted(act.headers)));
      }
      check(`${ACTIVITY_SITE_HOST}${p}: same status and body`, act.status === main.status && Buffer.from(actBody).equals(Buffer.from(mainBody)));
      const frame =
        act.headers.get("content-security-policy") === ACTIVITY_FRAME_ANCESTORS && !act.headers.has("x-frame-options") && act.headers.get("x-robots-tag") === "noindex";
      check(`${ACTIVITY_SITE_HOST}${p}: the Activity's frame headers (COEP report-only ${coep})`, frame, JSON.stringify(sorted(act.headers)));
      const others = (h: Headers) => JSON.stringify(sorted(h).filter(([k]) => !["content-security-policy", "x-frame-options", "x-robots-tag", "reporting-endpoints"].includes(k)));
      check(`${ACTIVITY_SITE_HOST}${p}: every other header as on librecorsa.org`, others(act.headers) === others(main.headers), `${others(act.headers)} vs ${others(main.headers)}`);
    }
    // /api isn't wrapped: the API's answers are the same on both hosts
    const apiMain = await fetchWorker(new Request("https://librecorsa.org/api/nothing-here"), env);
    const apiAct = await fetchWorker(new Request(`https://${ACTIVITY_SITE_HOST}/api/nothing-here`), env);
    check(`/api answers alike on both hosts (COEP report-only ${coep})`, apiMain.status === apiAct.status && JSON.stringify(sorted(apiMain.headers)) === JSON.stringify(sorted(apiAct.headers)) && !apiAct.headers.has("content-security-policy"));
  }
  // The helpers alone
  check("isActivityHost: the Activity's host", isActivityHost(new URL(`https://${ACTIVITY_SITE_HOST}/play`)));
  check("isActivityHost: not librecorsa.org or look-alikes", ![`https://librecorsa.org/`, `https://x${ACTIVITY_SITE_HOST}/`, `https://${ACTIVITY_SITE_HOST}.evil.example/`].some((u) => isActivityHost(new URL(u))));
  const wrapped = withActivityFrameHeaders(new Response("b", { status: 206, headers: { "X-Frame-Options": "DENY", "Content-Range": "bytes 0-0/1", "Content-Security-Policy": "frame-ancestors 'self'" } }));
  check("withActivityFrameHeaders keeps the status and other headers", wrapped.status === 206 && wrapped.headers.get("content-range") === "bytes 0-0/1" && (await wrapped.text()) === "b");
  check("withActivityFrameHeaders sets one frame-ancestors", wrapped.headers.get("content-security-policy") === ACTIVITY_FRAME_ANCESTORS && !wrapped.headers.has("x-frame-options"));
}

// ---- 4. The API on the Activity's host

/** A Durable Object namespace whose objects answer 200 "reached": the request got past the API's checks */
const reachingNamespace = () => ({
  idFromName: (name: string) => ({ name }),
  get: () => ({ fetch: async () => new Response("reached", { status: 200 }) }),
});

const LAP_ID = "0b6f3c2e-8d4a-4f1b-9c7e-2a5d8e1f4b3c";

function apiEnv(): Env {
  const migrations = path.join(ROOT, "cloudflare", "migrations");
  const boardSchema = fs
    .readdirSync(migrations)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => fs.readFileSync(path.join(migrations, f), "utf8"))
    .join("\n");
  const ghosts = fakeR2();
  ghosts.objects.set(`laps/${LAP_ID}.json`, '{"samples":[]}');
  return {
    ONLINE_ACCOUNTS: "on",
    ONLINE_BOARD: "on",
    ONLINE_ROOMS: "on",
    ONLINE_LIVE: "on",
    BOARD_DB: fakeD1(boardSchema),
    ACCOUNTS_DB: fakeD1(fs.readFileSync(path.join(ROOT, "cloudflare", "migrations-accounts", "0001_accounts.sql"), "utf8")),
    GHOSTS: ghosts,
    ROOMS: reachingNamespace(),
    PRESENCE: reachingNamespace(),
    DISCORD_CLIENT_ID: "disc-id",
    DISCORD_CLIENT_SECRET: "disc-secret",
    GOOGLE_CLIENT_ID: "goog-id.apps",
    GOOGLE_CLIENT_SECRET: "goog-secret",
  } as unknown as Env;
}

async function apiChecks(): Promise<void> {
  const env = apiEnv();
  const call = async (host: string, route: string, method: string, origin: string | null, socket = false) => {
    const url = new URL(route, `https://${host}`);
    const headers = new Headers({ "CF-Connecting-IP": "10.0.0.1" });
    if (origin !== null) headers.set("Origin", origin);
    if (socket) headers.set("Upgrade", "websocket");
    const body = method === "POST" ? "{}" : undefined;
    if (body) headers.set("Content-Type", "application/json");
    const res = await handleApi(new Request(url, { method, headers, body }), env, url);
    return { status: res.status, headers: res.headers, text: await res.text() };
  };

  // Every account and sign-in route: on the Activity's host refused, from no Origin (a page opened in the frame), its
  // own pages' Origin and the Activity's
  const ACCOUNT_ROUTES: [string, string][] = [
    ["GET", "/api/auth/start/discord"],
    ["GET", "/api/auth/start/google"],
    ["GET", "/api/auth/start/steam"],
    ["GET", "/api/auth/callback/discord?code=c&state=s"],
    ["POST", "/api/auth/passkey/options"],
    ["POST", "/api/auth/passkey/verify"],
    ["POST", "/api/auth/link-code/preview"],
    ["POST", "/api/auth/link-code/redeem"],
    ["POST", "/api/auth/signout"],
    ["GET", "/api/account"],
    ["POST", "/api/account/save"],
    ["GET", "/api/account/ghosts/missing"],
    ["GET", "/api/auth"],
  ];
  const origins = [null, `https://${ACTIVITY_SITE_HOST}`, DISCORD_ACTIVITY_ORIGIN];
  for (const [method, route] of ACCOUNT_ROUTES) {
    const answers = [];
    for (const origin of origins) {
      answers.push(await call(ACTIVITY_SITE_HOST, route, method, origin));
      answers.push(await call(ACTIVITY_SITE_HOST, route, "OPTIONS", origin));
    }
    const refused = answers.every((a) => a.status === 403 && !a.headers.has("access-control-allow-origin") && !a.headers.has("set-cookie") && !a.headers.has("location"));
    check(`${ACTIVITY_SITE_HOST}: ${method} ${route} refused, preflight too, from any Origin`, refused, answers.map((a) => a.status).join(" "));
  }
  // librecorsa.org still answers them: the sign-in starts there, and the account routes get their own answers
  const start = await call("librecorsa.org", "/api/auth/start/discord", "GET", null);
  check("librecorsa.org: GET /api/auth/start/discord still goes to Discord", start.status === 302 && /discord\.com/.test(start.headers.get("location") ?? ""), `${start.status} ${start.headers.get("location")}`);
  const account = await call("librecorsa.org", "/api/account", "GET", "https://librecorsa.org");
  check("librecorsa.org: GET /api/account answers as before (not signed in)", account.status === 200 && JSON.parse(account.text).signedOut === true, `${account.status} ${account.text}`);
  const config = await call("librecorsa.org", "/api/config", "GET", null);
  check("librecorsa.org: accounts are on in this check", JSON.parse(config.text).accounts === true, config.text);

  // What the Activity uses: the same answers on its host as on librecorsa.org
  // /api/config: the same, except that the Activity's host offers no accounts
  const mainConfig = JSON.parse(config.text) as Record<string, unknown>;
  for (const origin of [null, DISCORD_ACTIVITY_ORIGIN]) {
    const act = await call(ACTIVITY_SITE_HOST, "/api/config", "GET", origin);
    const seen = JSON.parse(act.text) as Record<string, unknown>;
    const same = JSON.stringify({ ...mainConfig, accounts: false, accountProviders: [] }) === JSON.stringify(seen);
    check(`${ACTIVITY_SITE_HOST}: GET /api/config (Origin ${origin ?? "none"}) is librecorsa.org's with accounts off`, act.status === 200 && same, act.text);
  }
  const mainFromActivity = await call("librecorsa.org", "/api/config", "GET", DISCORD_ACTIVITY_ORIGIN);
  check("librecorsa.org: GET /api/config is the same whatever the Origin (one answer to cache)", mainFromActivity.text === config.text, mainFromActivity.text);
  const ALIKE: [string, string, string | null, boolean][] = [
    ["GET", "/api/laps?track=test_pad&vehicle=lc26&physics=1", null, false],
    ["GET", "/api/laps?track=test_pad&vehicle=lc26&physics=1&name=Ana", DISCORD_ACTIVITY_ORIGIN, false],
    ["GET", `/api/laps/${LAP_ID}`, null, false],
    ["GET", "/api/rooms/2F9HXB", DISCORD_ACTIVITY_ORIGIN, true],
    ["GET", "/api/live", DISCORD_ACTIVITY_ORIGIN, true],
    ["POST", "/api/live", DISCORD_ACTIVITY_ORIGIN, false],
  ];
  for (const [method, route, origin, socket] of ALIKE) {
    const main = await call("librecorsa.org", route, method, origin, socket);
    const act = await call(ACTIVITY_SITE_HOST, route, method, origin, socket);
    const works = main.status === 200 || main.status === 204;
    check(`${ACTIVITY_SITE_HOST}: ${method} ${route} answers as on librecorsa.org`, works && act.status === main.status && act.text === main.text, `${act.status} ${act.text.slice(0, 80)} vs ${main.status} ${main.text.slice(0, 80)}`);
  }
  // A lap posted from the Activity reaches the board's own checks there, as on librecorsa.org (an empty one is refused
  // by them, not by the host or the Origin): board laps go up under the device's driver key, with no account
  const lapMain = await call("librecorsa.org", "/api/laps", "POST", DISCORD_ACTIVITY_ORIGIN);
  const lapAct = await call(ACTIVITY_SITE_HOST, "/api/laps", "POST", DISCORD_ACTIVITY_ORIGIN);
  check(
    `${ACTIVITY_SITE_HOST}: POST /api/laps from the Activity reaches the board, as on librecorsa.org`,
    lapAct.status !== 403 && lapAct.status === lapMain.status && lapAct.text === lapMain.text && lapAct.headers.get("access-control-allow-origin") === DISCORD_ACTIVITY_ORIGIN,
    `${lapAct.status} ${lapAct.text.slice(0, 80)} vs ${lapMain.status} ${lapMain.text.slice(0, 80)}`,
  );
  // Through the Worker's own entry (worker.js), as Cloudflare calls it
  const fetchWorker = (worker as unknown as { fetch(r: Request, env: unknown): Promise<Response> }).fetch;
  const viaMain = await fetchWorker(new Request("https://librecorsa.org/api/auth/start/discord"), env);
  const viaAct = await fetchWorker(new Request(`https://${ACTIVITY_SITE_HOST}/api/auth/start/discord`), env);
  check("through worker.js: the sign-in starts on librecorsa.org and is refused on the Activity's host", viaMain.status === 302 && viaAct.status === 403, `${viaMain.status} / ${viaAct.status}`);
}

void (async () => {
  headersFile();
  await assetChecks();
  await workerChecks();
  await apiChecks();
  console.log(`\n${checks - failures}/${checks} passed`);
  process.exit(failures ? 1 : 0);
})();
