/**
 * The Discord Activity's origin where the Worker admits it (cloudflare/activity-origin.js), without a network:
 *
 *   npx tsx cloudflare/activity-origin-test.ts
 *
 *  1. One application id: the Worker's constant equals the page's (src/lib/discord/activity.ts)
 *  2. The API (cloudflare/api/index.ts): the Activity's POSTs and its /api/live and /api/rooms sockets pass; look-alikes
 *     (another application, http, a longer or shorter host, another port, `null`) get 403 as before; the account routes
 *     refuse the Activity (no accounts in it; activity-host-test.ts refuses them on its host from any Origin); the
 *     Activity host's own pages are its same origin
 *  3. The hosted files' guard (cloudflare/proxy-guard.js) and its WAF rule, which must agree on every request: the
 *     Activity's Referer or Origin and Discord's proxy for it pass; Discord's proxy Worker passes only with this
 *     Activity's Referer or Origin; look-alikes stay refused
 *
 * The WAF evaluator below is the Rules-language subset of scripts/verify/verify-proxy-guard.ts, which this can't import
 * (it runs its checks when loaded).
 */
import { handleApi } from "./api/index";
import type { Env } from "./api/types";
import { ACTIVITY_SITE_HOST, DISCORD_ACTIVITY_APP_ID, DISCORD_ACTIVITY_ORIGIN, DISCORD_ACTIVITY_PROXY_HOST, DISCORD_PROXY_ZONE } from "./activity-origin.js";
import { proxyRefusal, wafExpression } from "./proxy-guard.js";
import { DISCORD_ACTIVITY_HOST, DISCORD_APP_ID } from "../src/lib/discord/activity";

let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `  (${detail})`}`);
}

/** Origins that must never pass for the Activity's */
const LOOK_ALIKES = [
  "https://1574463884960600115.discordsays.com", // another application
  "https://999.discordsays.com",
  "http://1574463884960600114.discordsays.com", // http
  "https://1574463884960600114.discordsays.com.evil.example", // a longer host
  "https://x1574463884960600114.discordsays.com",
  "https://evil-1574463884960600114.discordsays.com",
  "https://discordsays.com", // the bare zone
  "https://1574463884960600114.discordsays.com:8443", // another port
  "https://1574463884960600114.discordsays.co",
  "null",
];

// ---- 1. One application id

check("the Worker's application id is the page's", DISCORD_ACTIVITY_APP_ID === DISCORD_APP_ID, `${DISCORD_ACTIVITY_APP_ID} vs ${DISCORD_APP_ID}`);
check("the Worker's Activity host is the page's", DISCORD_ACTIVITY_PROXY_HOST === DISCORD_ACTIVITY_HOST);
check("the Activity origin is https on that host", DISCORD_ACTIVITY_ORIGIN === `https://${DISCORD_ACTIVITY_HOST}`);

// ---- 2. The API

/** A Durable Object namespace whose objects answer 200 "reached": the request got past the API's checks */
function reachingNamespace(): unknown {
  return {
    idFromName: (name: string) => ({ name }),
    get: () => ({ fetch: async () => new Response("reached", { status: 200 }) }),
  };
}

const env = {
  ONLINE_ROOMS: "on",
  ONLINE_LIVE: "on",
  ONLINE_ACCOUNTS: "on",
  ROOMS: reachingNamespace(),
  PRESENCE: reachingNamespace(),
} as unknown as Env;

async function api(site: string, path: string, method: string, origin: string | null, socket = false): Promise<Response> {
  const url = new URL(path, site);
  const headers = new Headers();
  if (origin !== null) headers.set("Origin", origin);
  if (socket) headers.set("Upgrade", "websocket");
  const request = new Request(url, { method, headers });
  return handleApi(request, env, url);
}

const reached = async (res: Response) => res.status === 200 && (await res.clone().text()) === "reached";

async function apiChecks(): Promise<void> {
  for (const site of ["https://librecorsa.org", `https://${ACTIVITY_SITE_HOST}`]) {
    const on = new URL(site).host;
    // The Activity's requests
    const live = await api(site, "/api/live", "GET", DISCORD_ACTIVITY_ORIGIN, true);
    check(`${on}: the Activity's /api/live socket passes`, await reached(live), `status ${live.status}`);
    const room = await api(site, "/api/rooms/2F9HXB", "GET", DISCORD_ACTIVITY_ORIGIN, true);
    check(`${on}: the Activity's /api/rooms socket passes`, await reached(room), `status ${room.status}`);
    const beat = await api(site, "/api/live", "POST", DISCORD_ACTIVITY_ORIGIN);
    check(`${on}: the Activity's POST passes`, beat.status !== 403, `status ${beat.status}`);
    check(`${on}: the answer names the Activity in CORS`, beat.headers.get("Access-Control-Allow-Origin") === DISCORD_ACTIVITY_ORIGIN);
    const config = await api(site, "/api/config", "GET", DISCORD_ACTIVITY_ORIGIN);
    check(`${on}: /api/config with the Activity's Origin`, config.status === 200, `status ${config.status}`);

    // Look-alikes: 403 on the sockets, the POSTs and the preflights, as any foreign origin always got
    for (const origin of LOOK_ALIKES) {
      const ws = await api(site, "/api/rooms/2F9HXB", "GET", origin, true);
      const post = await api(site, "/api/live", "POST", origin);
      const pre = await api(site, "/api/live", "OPTIONS", origin);
      check(`${on}: ${origin} is refused`, ws.status === 403 && post.status === 403 && pre.status === 403, `socket ${ws.status} post ${post.status} preflight ${pre.status}`);
    }
    // An Origin header is compared as sent: a browser sends it in lower case, anything else is not the Activity
    const upper = await api(site, "/api/rooms/2F9HXB", "GET", DISCORD_ACTIVITY_ORIGIN.toUpperCase(), true);
    check(`${on}: the Activity's origin in capitals is refused`, upper.status === 403, `status ${upper.status}`);

    // The account routes refuse the Activity (no accounts in it), preflight included
    for (const path of ["/api/account/save", "/api/auth/passkey/start", "/api/account"]) {
      const post = await api(site, path, "POST", DISCORD_ACTIVITY_ORIGIN);
      const pre = await api(site, path, "OPTIONS", DISCORD_ACTIVITY_ORIGIN);
      check(`${on}: ${path} refuses the Activity`, post.status === 403 && pre.status === 403 && !post.headers.has("Access-Control-Allow-Origin"), `post ${post.status} preflight ${pre.status}`);
    }
  }

  // Each host's own pages are its same origin; neither host takes the other's
  const own = await api(`https://${ACTIVITY_SITE_HOST}`, "/api/rooms/2F9HXB", "GET", `https://${ACTIVITY_SITE_HOST}`, true);
  check(`${ACTIVITY_SITE_HOST}'s own page passes on its host`, await reached(own), `status ${own.status}`);
  const cross = await api("https://librecorsa.org", "/api/rooms/2F9HXB", "GET", `https://${ACTIVITY_SITE_HOST}`, true);
  check(`${ACTIVITY_SITE_HOST}'s page is refused on librecorsa.org`, cross.status === 403, `status ${cross.status}`);
  const back = await api(`https://${ACTIVITY_SITE_HOST}`, "/api/rooms/2F9HXB", "GET", "https://librecorsa.org", true);
  check(`librecorsa.org's page is refused on ${ACTIVITY_SITE_HOST}`, back.status === 403, `status ${back.status}`);
}

// ---- 3. The hosted files' guard and its WAF rule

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
    throw new Error(`unknown field ${name}`);
  };
  const lift = (a: Value, f: (x: Value) => boolean): Value => (Array.isArray(a) ? a.map((x) => lift(x, f)) : a === undefined ? false : f(a));
  const truthy = (v: Value) => v === true;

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
      if (t === "starts_with") return lift(args[0], (x) => typeof args[1] === "string" && String(x).startsWith(args[1]));
      if (t === "len") return Array.isArray(args[0]) ? args[0].length : typeof args[0] === "string" ? args[0].length : 0;
      if (t === "any") return Array.isArray(args[0]) && args[0].some((x) => x === true);
      throw new Error(`unknown function ${t}`);
    }
    let value: Value;
    if (t === "http.request.headers") {
      take("[");
      const key = JSON.parse(take()) as string;
      take("]");
      value = headerMap[key] ?? [];
    } else value = field(t);
    while (peek() === "[" || peek() === "[*]") {
      if (take() === "[*]") continue;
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
  if (i !== tokens.length) throw new Error(`unread tokens from ${i}`);
  return result === true;
}

const PAGE = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
const ACTIVITY_PAGE = `${DISCORD_ACTIVITY_ORIGIN}/play?frame_id=f&instance_id=i&platform=desktop`;

type Case = { name: string; headers: Record<string, string>; refused: boolean };
const guardCases: Case[] = [
  { name: "the Activity's page (Referer)", headers: { ...PAGE, referer: ACTIVITY_PAGE }, refused: false },
  { name: "the Activity's page (Origin and Referer)", headers: { ...PAGE, origin: DISCORD_ACTIVITY_ORIGIN, referer: ACTIVITY_PAGE }, refused: false },
  { name: "the Activity's page, its origin alone", headers: { origin: DISCORD_ACTIVITY_ORIGIN }, refused: false },
  { name: "Discord's proxy for the Activity (x-forwarded-host)", headers: { "x-forwarded-host": DISCORD_ACTIVITY_PROXY_HOST, referer: ACTIVITY_PAGE }, refused: false },
  { name: "Discord's proxy Worker with the Activity's Referer", headers: { "cf-worker": DISCORD_PROXY_ZONE, referer: ACTIVITY_PAGE }, refused: false },
  { name: "Discord's proxy Worker with the Activity's Origin", headers: { "cf-worker": DISCORD_PROXY_ZONE, origin: DISCORD_ACTIVITY_ORIGIN }, refused: false },
  {
    name: "Discord's proxy Worker, x-forwarded-host and the Activity's Referer",
    headers: { "cf-worker": DISCORD_PROXY_ZONE, "x-forwarded-host": DISCORD_ACTIVITY_PROXY_HOST, referer: ACTIVITY_PAGE },
    refused: false,
  },
  // Refused
  { name: "Discord's proxy Worker with no Referer or Origin", headers: { "cf-worker": DISCORD_PROXY_ZONE }, refused: true },
  { name: "Discord's proxy Worker for another application", headers: { "cf-worker": DISCORD_PROXY_ZONE, referer: "https://1574463884960600115.discordsays.com/play" }, refused: true },
  { name: "Discord's proxy Worker, another application's Origin", headers: { "cf-worker": DISCORD_PROXY_ZONE, origin: "https://999.discordsays.com" }, refused: true },
  { name: "another zone's Worker with the Activity's Referer", headers: { "cf-worker": "copy.example", referer: ACTIVITY_PAGE }, refused: true },
  { name: "another application's proxy (x-forwarded-host)", headers: { "x-forwarded-host": "1574463884960600115.discordsays.com" }, refused: true },
  { name: "a longer host in x-forwarded-host", headers: { "x-forwarded-host": `${DISCORD_ACTIVITY_PROXY_HOST}.evil.example` }, refused: true },
  { name: "the Activity's Referer through Vercel", headers: { "x-vercel-id": "fra1::x", referer: ACTIVITY_PAGE }, refused: true },
  ...LOOK_ALIKES.filter((o) => o !== "null").flatMap((o) => [
    { name: `Referer ${o}`, headers: { ...PAGE, referer: `${o}/play` }, refused: true },
    { name: `Origin ${o}`, headers: { ...PAGE, origin: o }, refused: true },
  ]),
];

function guardChecks(): void {
  const expression = wafExpression();
  check("the WAF expression fits a custom rule (4,096 characters)", expression.length <= 4096, `${expression.length} characters`);
  for (const c of guardCases) {
    const why = proxyRefusal(new Headers(c.headers));
    check(`Worker ${c.refused ? "refuses" : "passes"}: ${c.name}`, (why !== null) === c.refused, String(why));
    let blocked: boolean;
    try {
      blocked = evaluate(expression, { path: "/cars/zonda-c12r/model.glb", headers: c.headers, workerZone: c.headers["cf-worker"] ?? "" });
    } catch (error) {
      check(`WAF reads: ${c.name}`, false, String(error));
      continue;
    }
    check(`WAF ${c.refused ? "blocks" : "passes"}: ${c.name}`, blocked === c.refused, `blocked=${blocked}`);
  }
  // Outside the hosted folders the rule doesn't apply at all
  check("WAF leaves other paths alone", !evaluate(expression, { path: "/_next/static/x.js", headers: { "cf-worker": DISCORD_PROXY_ZONE }, workerZone: DISCORD_PROXY_ZONE }));
}

void (async () => {
  await apiChecks();
  guardChecks();
  console.log(`\n${checks - failures}/${checks} passed`);
  if (failures) process.exit(1);
})();
