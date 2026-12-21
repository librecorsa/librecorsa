/**
 * discord.librecorsa.org, the host the Discord Activity's URL mapping points at (cloudflare/activity-origin.js). It
 * serves the same build and the same /api as librecorsa.org; only its frame headers differ, so that Discord's client
 * can show its pages: no X-Frame-Options, and a frame-ancestors that names Discord's client pages and the Activity's
 * own origin. The static files get them from public/_headers (its last rule, for this host only). These helpers give
 * the same headers to what the Worker answers itself on this host outside /api (the R2 files, the 404 page,
 * /__migrate). On every other host nothing here runs, so librecorsa.org's answers stay exactly as they were.
 */
import { ACTIVITY_SITE_HOST, DISCORD_ACTIVITY_ORIGIN } from "./activity-origin.js";
import { DISCORD_CLIENT_ORIGINS } from "../src/lib/discord/activity.ts";

/** The Activity host's Content-Security-Policy: frame-ancestors only, as librecorsa.org's own (public/_headers) */
export const ACTIVITY_FRAME_ANCESTORS = `frame-ancestors ${[...DISCORD_CLIENT_ORIGINS, DISCORD_ACTIVITY_ORIGIN].join(" ")}`;

/** The request is for the Activity's host */
export const isActivityHost = (url) => url.hostname === ACTIVITY_SITE_HOST;

/**
 * The response with the Activity host's frame headers: X-Frame-Options gone, Content-Security-Policy set to
 * ACTIVITY_FRAME_ANCESTORS, noindex. A new Response around the same body and status, every other header kept
 */
export function withActivityFrameHeaders(response) {
  const headers = new Headers(response.headers);
  headers.delete("X-Frame-Options");
  headers.set("Content-Security-Policy", ACTIVITY_FRAME_ANCESTORS);
  headers.set("X-Robots-Tag", "noindex");
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
