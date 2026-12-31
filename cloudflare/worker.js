/**
 * librecorsa.org Worker. Static files from ./out are served before this runs; it only sees POST /__migrate and
 * requests with no static file behind them.
 *
 * Cloudflare's asset store takes files up to 25 MiB. CI moves anything bigger (large circuit GLBs) into the
 * librecorsa-assets R2 bucket under the same path, and this serves it from there, so the game fetches it
 * from the usual same-origin URL. Anything not in the bucket either gets the site's 404 page.
 *
 * Workers caching is on (wrangler.jsonc): Cloudflare keeps those files at the edge, tiered, and answers repeat and
 * byte-range requests without running this or reading R2. Each deploy is a fresh cache (the Worker version is part of
 * the key): CI uploads to R2 before it deploys, and a file re-uploaded by hand (scripts/site/upload-hosted.mjs) reaches
 * players at the next deploy. Browsers and the game's service worker (public/sw.js) check the ETag before reusing
 * their copy, so after a deploy a file that didn't change costs a 304, not a download.
 *
 * The game used to live at https://khazp.github.io/librecorsa/, and browsers keep saved data per origin, so
 * settings, garage setups, ghost laps and the leaderboard driver key stayed behind there. The redirect page
 * that now sits at the old address (cloudflare/old-site-redirect.html) gathers that data and POSTs it here as a
 * top-level form submission. This answers with a page that writes it into librecorsa.org's storage, keeping
 * anything already saved here, then continues to the page the player asked for.
 *
 * Only POSTs from the old origin are accepted, and only the game's own keys are imported.
 *
 * The hosted cars and circuits are for this site's own pages: a copy elsewhere that proxies them or loads them from its
 * pages gets a 403 (cloudflare/proxy-guard.js, which a WAF rule on the zone repeats ahead of the cache).
 *
 * /api is the game's online side (cloudflare/api): room codes, connection servers and the lap boards.
 *
 * COEP_REPORT_ONLY (wrangler.jsonc vars, "off" by default) stages cross-origin isolation for every page before it is
 * enforced (docs/architecture/coi-audit.md): "on" adds `Cross-Origin-Embedder-Policy-Report-Only: require-corp` with a
 * reporting endpoint to what this Worker answers outside /api (the R2 files, /__migrate, the 404 page), and takes the
 * browsers' reports at POST /api/coep-report. Off, those paths answer as they always have.
 */
import { handleApi, handleScheduled } from "./api/index.ts";
import { isHostedKey, PROXY_VARY, proxyRefusal, refusedResponse } from "./proxy-guard.js";

// Durable Object classes (wrangler.jsonc binds them)
export { PresenceCounter, RaceServer, RoomServer } from "./api/index.ts";

const OLD_ORIGIN = "https://khazp.github.io";
// localStorage keys the game writes (bugesera.* settings/track/car/driver key, lc.* garage and MFD, librecorsa.* AI learning)
const KEY_PREFIXES = ["bugesera.", "lc.", "librecorsa."];
const MAX_PAYLOAD_CHARS = 60 * 1024 * 1024;
const MAX_LAPS = 2000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === "http:" && url.hostname === "librecorsa.org") {
      const httpsUrl = new URL(url.toString());
      httpsUrl.protocol = "https:";
      return Response.redirect(httpsUrl.toString(), 301);
    }
    if (url.pathname === COEP_REPORT_PATH) return coepReport(request, env);
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return handleApi(request, env, url);
    return withCoepReportOnly(await serveSite(request, env, url), env, url);
  },
  // The cron (wrangler.jsonc `triggers`): the anonymous usage reports added into the day's totals
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(handleScheduled(env));
  },
};

/** Everything outside /api: the old site's hand-over, the R2 files and the 404 page */
async function serveSite(request, env, url) {
  if (url.pathname === "/__migrate") return migrate(request);
  if (request.method === "GET" || request.method === "HEAD") {
    if (url.pathname.length > 1 && url.pathname.endsWith("/") && env.ASSETS) {
      const strippedUrl = new URL(url.toString());
      strippedUrl.pathname = url.pathname.replace(/\/+$/, "") || "/";
      const candidate = await env.ASSETS.fetch(new Request(strippedUrl, { method: "HEAD" }));
      if (candidate.status === 200) {
        return Response.redirect(strippedUrl.toString(), 301);
      }
    }
    const key = bucketKey(url);
    if (key && isHostedKey(key) && proxyRefusal(request.headers)) return refusedResponse();
    const large = key && (await fromBucket(request, env, key));
    if (large) return large;
  }
  return notFound(request, env, url);
}

// ---- COEP report-only staging (COEP_REPORT_ONLY "on")
const COEP_REPORT_PATH = "/api/coep-report";
/** The most a report POST may carry (bytes) */
const COEP_REPORT_MAX_BYTES = 16 * 1024;
/** Reports summarised per POST (a browser batches several) */
const COEP_REPORTS_LOGGED = 20;

const coepReportOnlyOn = (env) => env?.COEP_REPORT_ONLY === "on";

/**
 * The response with the report-only policy added when the switch is on; untouched when it is off. A new Response
 * around the same body and status (a 206's range, a 304's empty body and every header the response had are kept)
 */
export function withCoepReportOnly(response, env, url) {
  if (!coepReportOnlyOn(env)) return response;
  const headers = new Headers(response.headers);
  headers.set("Reporting-Endpoints", `coep="${url.origin}${COEP_REPORT_PATH}"`);
  headers.set("Cross-Origin-Embedder-Policy-Report-Only", 'require-corp; report-to="coep"');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/** Origin and path of a reported URL: no query or fragment (they may carry a room code or a sign-in state) */
function reportedUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const u = new URL(value);
    return (u.origin + u.pathname).slice(0, 300);
  } catch {
    return null;
  }
}

const shortField = (value) => (typeof value === "string" ? value.slice(0, 40) : null);

/** The body, or null when it is over `max` bytes (by its stated length, or as it streams in) */
async function readCapped(request, max) {
  const stated = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(stated) && stated > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

/**
 * POST /api/coep-report: the Reporting API's batch (application/reports+json, an array of reports). Logs one line per
 * POST with each report's kind, disposition, destination and the blocked and document URLs without their queries;
 * never the user agent, the address or any cookie. 204 on success; 404 while the switch is off
 */
async function coepReport(request, env) {
  if (!coepReportOnlyOn(env)) return new Response("Not found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const plain = (status, extra = {}) => new Response(null, { status, headers: { "Cache-Control": "no-store", ...extra } });
  if (request.method !== "POST") return plain(405, { Allow: "POST" });
  if (env.COEP_REPORT_LIMIT) {
    const { success } = await env.COEP_REPORT_LIMIT.limit({ key: request.headers.get("CF-Connecting-IP") || "unknown" });
    if (!success) return plain(429);
  }
  const text = await readCapped(request, COEP_REPORT_MAX_BYTES);
  if (text === null) return plain(413);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return plain(400);
  }
  const list = Array.isArray(data) ? data : [data];
  const reports = [];
  for (const r of list.slice(0, COEP_REPORTS_LOGGED)) {
    if (!r || typeof r !== "object") continue;
    const body = r.body && typeof r.body === "object" ? r.body : {};
    reports.push({
      type: shortField(r.type),
      kind: shortField(body.type),
      disposition: shortField(body.disposition),
      destination: shortField(body.destination),
      blocked: reportedUrl(body.blockedURL ?? body.blockedUrl),
      page: reportedUrl(r.url),
    });
  }
  if (!reports.length) return plain(400);
  console.log(JSON.stringify({ event: "coep-report", count: list.length, reports }));
  return plain(204);
}

/**
 * True when an Accept header explicitly requests text/markdown with q > 0 and weights it at least as high as
 * text/html (or matching wildcards when text/html is omitted). Respects q=0 exclusions per RFC 9110.
 */
function acceptsMarkdown(acceptHeader) {
  if (!acceptHeader) return false;
  let mdQ = null;
  let htmlExactQ = null;
  let textWildQ = null;
  let anyWildQ = null;
  for (const part of acceptHeader.split(",")) {
    const tokens = part.split(";").map((t) => t.trim());
    const type = tokens[0]?.toLowerCase();
    if (!type) continue;
    let q = 1;
    let valid = true;
    for (let i = 1; i < tokens.length; i++) {
      const m = /^q\s*=\s*([0-9]+(?:\.[0-9]*)?)$/i.exec(tokens[i]);
      if (!m) continue;
      const parsed = Number(m[1]);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) {
        valid = false;
        break;
      }
      q = parsed;
      break;
    }
    if (!valid) continue;
    if (type === "text/markdown") mdQ = mdQ === null ? q : Math.max(mdQ, q);
    else if (type === "text/html") htmlExactQ = htmlExactQ === null ? q : Math.max(htmlExactQ, q);
    else if (type === "text/*") textWildQ = textWildQ === null ? q : Math.max(textWildQ, q);
    else if (type === "*/*") anyWildQ = anyWildQ === null ? q : Math.max(anyWildQ, q);
  }
  if (mdQ === null || mdQ <= 0) return false;
  const htmlQ = htmlExactQ ?? textWildQ ?? anyWildQ ?? 0;
  return mdQ >= htmlQ;
}

async function notFound(request, env, url) {
  if (acceptsMarkdown(request.headers.get("Accept"))) {
    const body = `# 404 Not Found

The requested path \`${url.pathname}\` does not exist on librecorsa.org.

## Useful resources

- [LibreCorsa LLM Guide (llms.txt)](https://librecorsa.org/llms.txt)
- [Sitemap](https://librecorsa.org/sitemap.xml)
- [OpenAPI 3.1 Specification](https://librecorsa.org/openapi.json)
- [LibreCorsa Documentation](https://docs.librecorsa.org/)
`;
    return new Response(request.method === "HEAD" ? null : body, {
      status: 404,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Cache-Control": "no-store",
        Vary: "Accept",
      },
    });
  }
  const page = await env.ASSETS.fetch(new URL("/404.html", url));
  const headers = new Headers(page.headers);
  // Not kept at the edge: a path that 404s now may be a file the next upload adds
  headers.set("Cache-Control", "no-store");
  headers.set("Vary", "Accept");
  headers.delete("ETag");
  return new Response(page.body, { status: 404, headers });
}

/** The R2 key a path names (the decoded path without its leading slashes), or null for none */
function bucketKey(url) {
  let key;
  try {
    key = decodeURIComponent(url.pathname).replace(/^\/+/, "");
  } catch {
    return null;
  }
  return !key || key.endsWith("/") ? null : key;
}

/** A file CI moved to R2, with ETag revalidation and byte ranges; null when the bucket has no such file */
async function fromBucket(request, env, key) {
  const object =
    request.method === "HEAD"
      ? await env.LARGE_ASSETS.head(key)
      : await env.LARGE_ASSETS.get(key, { range: request.headers, onlyIf: request.headers });
  if (!object) return null;

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  // Browsers: same policy as the static files, cache but check the ETag before reuse. The edge keeps it until the next
  // deploy (a new Worker version starts an empty cache); Cloudflare reads this header and strips it
  headers.set("Cache-Control", "public, max-age=0, must-revalidate");
  headers.set("Cloudflare-CDN-Cache-Control", "public, max-age=31536000");
  // The file's full size for the loading screen's progress (three's FileLoader reads this before Content-Length).
  // A compression rule sends the GLBs brotli-encoded with no Content-Length, and the bytes the game counts are the
  // decoded ones, which add up to this
  headers.set("X-File-Size", String(object.size));
  // Matches launcher/server.go: R2 assets are same-origin only and safe under /play's COEP: require-corp
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  // The headers a proxy adds (cloudflare/proxy-guard.js). A player's request has none of them, so every player shares
  // one cached copy, while a proxied request never matches it and reaches the check above instead of the edge cache
  headers.set("Vary", PROXY_VARY);

  if (request.method === "HEAD") {
    headers.set("Content-Length", String(object.size));
    return new Response(null, { headers });
  }
  // A failed precondition (If-None-Match matched) comes back without a body
  if (!("body" in object) || !object.body) return new Response(null, { status: 304, headers });

  if (object.range && request.headers.has("Range")) {
    const offset = object.range.offset ?? (object.range.suffix != null ? object.size - object.range.suffix : 0);
    const length = object.range.length ?? object.size - offset;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}

function home(to = "/") {
  return new Response(null, { status: 303, headers: { Location: to, "Cache-Control": "no-store" } });
}

/** A same-site path to continue to; anything else (absolute or protocol-relative URLs) falls back to the home page */
function safePath(value) {
  if (typeof value !== "string" || value.length > 4096) return "/";
  // Resolve it the way a browser would (the URL parser drops tabs and newlines, and reads "\\" as "/"), and keep it
  // only if it stays on this origin: "/\t/evil.example" would otherwise pass a prefix check and land off-site
  const base = "https://same-origin.invalid";
  let url;
  try {
    url = new URL(value, base);
  } catch {
    return "/";
  }
  if (url.origin !== base || !value.startsWith("/")) return "/";
  return url.pathname + url.search + url.hash;
}

/** The parts of the posted payload worth importing: string values under the game's keys and keyed lap records */
function cleanPayload(raw) {
  const out = { local: {}, laps: [] };
  if (typeof raw !== "string" || raw.length > MAX_PAYLOAD_CHARS) return out;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return out;
  }
  if (data && typeof data.local === "object" && data.local) {
    for (const [key, value] of Object.entries(data.local)) {
      if (typeof value === "string" && KEY_PREFIXES.some((p) => key.startsWith(p))) out.local[key] = value;
    }
  }
  if (Array.isArray(data?.laps)) {
    for (const entry of data.laps.slice(0, MAX_LAPS)) {
      if (Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object") {
        out.laps.push(entry);
      }
    }
  }
  return out;
}

/** JSON that is safe inside a <script> element */
const scriptJson = (value) =>
  JSON.stringify(value).replace(/[<\u2028\u2029]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));

async function migrate(request) {
  if (request.method !== "POST") return home();
  let form;
  try {
    form = await request.formData();
  } catch {
    return home();
  }
  // Only the old site may hand over a destination; anything else goes home
  if (request.headers.get("Origin") !== OLD_ORIGIN) return home();
  const to = safePath(form.get("to"));
  const payload = cleanPayload(form.get("payload"));

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark"><meta name="theme-color" content="#08090D"><meta name="darkreader-lock" content="true">
<meta name="robots" content="noindex"><title>LibreCorsa</title>
<style>:root{color-scheme:dark}@supports (color-scheme:only dark){:root{color-scheme:only dark}}html,body{margin:0;height:100%;background:#08090d;color:#c9c9d4;font:14px system-ui,sans-serif;display:grid;place-items:center}@media (prefers-color-scheme:dark){:root{color-scheme:dark}html,body{background:#08090d;color:#c9c9d4}}</style>
</head><body><p>Bringing your settings and laps over…</p>
<script id="lc-data" type="application/json">${scriptJson({ ...payload, to })}</script>
<script>
(function () {
  var d = JSON.parse(document.getElementById("lc-data").textContent);
  var done = false;
  function go() { if (!done) { done = true; location.replace(d.to); } }
  setTimeout(go, 8000);
  try {
    Object.keys(d.local).forEach(function (k) { if (localStorage.getItem(k) === null) localStorage.setItem(k, d.local[k]); });
  } catch (e) {}
  if (!d.laps.length || typeof indexedDB === "undefined") return go();
  try {
    // Same database the game opens (src/lib/sim/ghost-store.ts); a lap already saved here is kept
    var req = indexedDB.open("bugesera-laps", 1);
    req.onupgradeneeded = function () {
      if (!req.result.objectStoreNames.contains("bestLaps")) req.result.createObjectStore("bestLaps");
    };
    req.onerror = go;
    req.onblocked = go;
    req.onsuccess = function () {
      var db = req.result;
      try {
        var tx = db.transaction("bestLaps", "readwrite");
        var store = tx.objectStore("bestLaps");
        d.laps.forEach(function (entry) {
          var c = store.count(entry[0]);
          c.onsuccess = function () { if (c.result === 0) store.put(entry[1], entry[0]); };
        });
        tx.oncomplete = function () { db.close(); go(); };
        tx.onerror = tx.onabort = function () { db.close(); go(); };
      } catch (e) { go(); }
    };
  } catch (e) { go(); }
})();
</script></body></html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
