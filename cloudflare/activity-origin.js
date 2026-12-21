/**
 * The Discord Activity's addresses, in one place for every check that admits it: the API's Origin check
 * (cloudflare/api/index.ts, which also guards the /api/live and /api/rooms sockets), the hosted files' guard and its WAF
 * rule (cloudflare/proxy-guard.js), and the Activity host's frame headers (cloudflare/activity-host.js).
 *
 * Inside Discord the game runs in a frame on `https://<application id>.discordsays.com`, Discord's proxy for that one
 * application, which serves only what the application's URL mappings name (all of it from discord.librecorsa.org).
 * So that origin is the game's own page, and the API and the hosted files admit it exactly: never a wildcard, never
 * another application's discordsays.com host (any Discord app can have one, and map it to anything), never http.
 *
 * Plain JavaScript with no imports: scripts/site/proxy-guard-waf.mjs reads proxy-guard.js under plain node.
 * DISCORD_ACTIVITY_APP_ID must equal DISCORD_APP_ID in src/lib/discord/activity.ts (cloudflare/activity-origin-test.ts
 * checks it).
 */

/** The LibreCorsa application on Discord (public: it is in the Activity's own address) */
export const DISCORD_ACTIVITY_APP_ID = "1574463884960600114";

/** The host Discord serves the Activity on: its proxy for this application */
export const DISCORD_ACTIVITY_PROXY_HOST = `${DISCORD_ACTIVITY_APP_ID}.discordsays.com`;

/** The Activity page's origin, as a browser sends it in Origin and Referer */
export const DISCORD_ACTIVITY_ORIGIN = `https://${DISCORD_ACTIVITY_PROXY_HOST}`;

/**
 * The zone whose Worker Discord's proxy is: Cloudflare names it in CF-Worker on the requests that proxy makes to this
 * zone. Every application's Activity proxy shares it, so it is admitted only together with this Activity's own
 * Referer or Origin (proxy-guard.js)
 */
export const DISCORD_PROXY_ZONE = "discordsays.com";

/**
 * The host the Activity's URL mapping points at: the same build and the same /api as librecorsa.org, with frame
 * headers that let Discord's client show it (public/_headers, cloudflare/activity-host.js)
 */
export const ACTIVITY_SITE_HOST = "discord.librecorsa.org";
