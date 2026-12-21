import { DISCORD_ACTIVITY_ORIGIN, DISCORD_ACTIVITY_PROXY_HOST, DISCORD_PROXY_ZONE } from "./activity-origin.js";

/**
 * The hosted cars and circuits are for librecorsa.org's own pages. A copy of the site elsewhere that loads them from
 * here, through a rewrite on its host (a vercel.json rewrite of /cars/* and /tracks/* to librecorsa.org, a Next.js or
 * nginx rewrite, another Cloudflare Worker) or straight from its own pages, gets a 403.
 *
 * Two places apply the same rule, both built from the lists below:
 *   - a WAF custom rule on the librecorsa.org zone (wafExpression(); scripts/site/proxy-guard-waf.mjs prints and applies
 *     it). It runs before the Worker and before the Worker's cache, so it covers every request, cached file or not;
 *   - the Worker (cloudflare/worker.js), on the requests that reach it. Workers caching answers a cached file without
 *     running the Worker, so the bucket's responses vary on the headers a proxy adds (PROXY_VARY): a player's request
 *     carries none of them, a proxied one never matches that cached copy, and so it always reaches this check.
 *
 * What gives a copy away:
 *   - a header its host adds when it proxies: x-vercel-id (Vercel, a new value on every request), x-forwarded-host
 *     naming a host that isn't ours (Vercel, Next.js, most reverse proxies; Cloudflare itself never adds it), or
 *     Cloudflare's cf-worker naming another zone (a request made by someone else's Worker);
 *   - a Referer or Origin from a page on another site.
 *
 * What still loads:
 *   - librecorsa.org's own pages, its service worker and the game's workers;
 *   - the Discord Activity (cloudflare/activity-origin.js): its page's Referer or Origin, exactly
 *     https://1574463884960600114.discordsays.com; Discord's proxy for it in x-forwarded-host; and Discord's proxy
 *     Worker (CF-Worker: discordsays.com) only together with that Referer or Origin, because every Discord
 *     application's Activity proxy is that same Worker;
 *   - anything with no Referer and no Origin: the desktop app and the App Store app, which fetch these from their own
 *     code with neither (launcher/mirror.go, apple/LibreCorsa/GameServer.swift); browsers set to strip the Referer;
 *     the scripts; link previews;
 *   - `npm run dev`, whose rewrite (next.config.ts) says localhost or a LAN address, and an Android app's launch
 *     (android-app://);
 *   - a browser opening one of these files from a link on another site: a navigation is someone visiting the file,
 *     not a copy loading it.
 *
 * It stops casual copies only: a proxy of someone's own that drops these headers looks like a player.
 */

/** The folders of the hosted content (the R2 bucket's top level, and the same paths on the site) */
export const HOSTED_FOLDERS = ["cars", "tracks", "lc26", "gt3", "music"];

/** The hosts whose pages load the hosted files (https only) */
export const OWN_HOSTS = ["librecorsa.org", "www.librecorsa.org"];

/**
 * A developer's own machines, for `npm run dev` and its LAN testing (http or https): loopback, and the LAN ranges
 * 10/8 and 192.168/16. An entry ending in a dot covers every IPv4 address that starts with it (here; the WAF rule,
 * which has no regular expressions, takes any host that starts with it)
 */
export const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "10.", "192.168."];

/** The headers a proxy adds that a player's own request never carries (see above) */
export const PROXY_VARY = "X-Forwarded-Host, X-Vercel-Id, CF-Worker";

/**
 * Whether a bucket key (the decoded path without its leading slashes, as the Worker reads R2 with it) is hosted
 * content: a file under one of HOSTED_FOLDERS
 */
export function isHostedKey(key) {
  const slash = key.indexOf("/");
  return slash > 0 && slash < key.length - 1 && HOSTED_FOLDERS.includes(key.slice(0, slash));
}

/** An IPv4 address in dotted digits (a name such as 10.example.com is a domain, not a LAN address) */
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

const localHost = (name) =>
  LOCAL_HOSTS.some((entry) => (entry.endsWith(".") ? IPV4.test(name) && name.startsWith(entry) : name === entry));

/** A host, with or without a port, as x-forwarded-host gives it */
function hostAllowed(value) {
  const host = value.trim().toLowerCase();
  const name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.split(":")[0];
  return OWN_HOSTS.includes(name) || name === DISCORD_ACTIVITY_PROXY_HOST || localHost(name);
}

/** A Referer or Origin */
function pageAllowed(value) {
  if (value.toLowerCase().startsWith("android-app://")) return true;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (OWN_HOSTS.includes(url.hostname)) return url.protocol === "https:";
  // The Discord Activity's page: its origin exactly (https, this application's host, no other port)
  if (url.origin === DISCORD_ACTIVITY_ORIGIN) return true;
  return (url.protocol === "https:" || url.protocol === "http:") && localHost(url.hostname);
}

/** The request names the Discord Activity's page as where it came from (its Referer or its Origin) */
function fromActivity(headers) {
  if (headers.get("origin") === DISCORD_ACTIVITY_ORIGIN) return true;
  const referer = headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === DISCORD_ACTIVITY_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Why a request for a hosted file is refused, or null when it isn't: proxied by another site's host, or loaded by
 * another site's page (headers: the request's Headers)
 */
export function proxyRefusal(headers) {
  if (headers.has("x-vercel-id")) return "proxied by Vercel";
  const forwardedHost = headers.get("x-forwarded-host");
  if (forwardedHost && forwardedHost.split(",").some((host) => !hostAllowed(host))) return "proxied for another host";
  const worker = headers.get("cf-worker");
  if (worker) {
    const zone = worker.trim().toLowerCase();
    if (!OWN_HOSTS.includes(zone) && !(zone === DISCORD_PROXY_ZONE && fromActivity(headers))) return "fetched by another zone's Worker";
  }
  // Someone opening the file from a link elsewhere: the page that linked it is in the Referer, and that's fine
  if (headers.get("sec-fetch-mode") === "navigate") return null;
  const referer = headers.get("referer");
  if (referer && !pageAllowed(referer)) return "loaded by another site's page";
  const origin = headers.get("origin");
  if (origin && origin !== "null" && !pageAllowed(origin)) return "loaded by another site's page";
  return null;
}

/** The answer to a refused request: never kept by a cache, so it can't stand in for the file for anyone else */
export function refusedResponse() {
  return new Response("LibreCorsa's cars and circuits load on https://librecorsa.org only.\n", {
    status: 403,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      Vary: PROXY_VARY,
      "X-Robots-Tag": "noindex",
    },
  });
}

/**
 * The same rule in Cloudflare's Rules language, for a WAF custom rule with the action Block. Only starts_with, in and
 * len: no regular expressions, which need a Business plan. Cloudflare normalises the path before rules see it
 * (Security > Settings > URL normalization, on by default: %63ars and //cars both read /cars), so encoding the path
 * doesn't get past it. Values are compared as sent (browsers send a Referer's and an Origin's scheme and host in lower
 * case), to stay under the rule's 4,096 characters. Where proxyRefusal() is more forgiving: it lowercases, accepts our
 * own host with a port in x-forwarded-host, and reads each host of a comma-separated x-forwarded-host (this reads the
 * header as one value). Where it is stricter: a LAN entry here takes any host that starts with it (10.example.com too),
 * as checking for digits after it would take a term per digit and run past the rule's length
 */
export function wafExpression() {
  const q = (s) => JSON.stringify(s);
  const either = (terms) => (terms.length === 1 ? terms[0] : `(${terms.join(" or ")})`);
  const schemes = ["http://", "https://"];

  // Local hosts in a field that starts with a scheme (Referer, Origin) or with the host (x-forwarded-host). After an
  // exact name comes a port, a path or nothing; a dotted prefix is followed by the rest of the address
  const localTerms = (field, prefixes, ends) =>
    LOCAL_HOSTS.flatMap((entry) =>
      prefixes.flatMap((prefix) =>
        entry.endsWith(".")
          ? [`starts_with(${field}, ${q(prefix + entry)})`]
          : ends.map((end) => (end === "" ? `${field} eq ${q(prefix + entry)}` : `starts_with(${field}, ${q(prefix + entry + end)})`)),
      ),
    );

  const path = either(HOSTED_FOLDERS.map((folder) => `starts_with(http.request.uri.path, ${q(`/${folder}/`)})`));

  const forwardedHost = `http.request.headers["x-forwarded-host"][0]`;
  const forwardedHostAllowed = either([
    `${forwardedHost} in {${[...OWN_HOSTS, DISCORD_ACTIVITY_PROXY_HOST].map(q).join(" ")}}`,
    ...localTerms(forwardedHost, [""], ["", ":"]),
  ]);
  const referer = "http.referer";
  const origin = `http.request.headers["origin"][0]`;
  // The Discord Activity's page (activity-origin.js): its Referer (with a path, so a longer host can't pass) or Origin
  const activityReferer = `starts_with(${referer}, ${q(`${DISCORD_ACTIVITY_ORIGIN}/`)})`;
  const fromActivity = `(${activityReferer} or ${origin} eq ${q(DISCORD_ACTIVITY_ORIGIN)})`;
  const proxied = either([
    `len(http.request.headers["x-vercel-id"]) > 0`,
    `(len(http.request.headers["x-forwarded-host"]) > 0 and not ${forwardedHostAllowed})`,
    `(cf.worker.upstream_zone ne "" and not cf.worker.upstream_zone in {${OWN_HOSTS.map(q).join(" ")}} and not (cf.worker.upstream_zone eq ${q(DISCORD_PROXY_ZONE)} and ${fromActivity}))`,
  ]);

  const refererAllowed = either([
    ...OWN_HOSTS.map((host) => `starts_with(${referer}, ${q(`https://${host}/`)})`),
    activityReferer,
    ...localTerms(referer, schemes, [":", "/"]),
    `starts_with(${referer}, "android-app://")`,
  ]);
  const originAllowed = either([
    `${origin} in {${["null", ...OWN_HOSTS.map((host) => `https://${host}`), DISCORD_ACTIVITY_ORIGIN].map(q).join(" ")}}`,
    ...localTerms(origin, schemes, ["", ":"]),
    `starts_with(${origin}, "android-app://")`,
  ]);
  const fromAnotherPage = either([
    `(http.referer ne "" and not ${refererAllowed})`,
    `(len(http.request.headers["origin"]) > 0 and not ${originAllowed})`,
  ]);
  const navigation = `any(http.request.headers["sec-fetch-mode"][*] eq "navigate")`;

  return `${path} and (${proxied} or (not ${navigation} and ${fromAnotherPage}))`;
}
