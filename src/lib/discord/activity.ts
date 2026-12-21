/**
 * The game as a Discord Activity: run inside a voice channel, in the frame Discord's client opens on
 * `https://<application id>.discordsays.com`, a proxy that serves the address the application's URL mappings name.
 *
 * Only this file is in every page's bundle. It decides, from the address alone, whether the page is that Activity; the
 * Embedded App SDK and the test panel load only when it is (src/components/discord/DiscordActivity.tsx). On
 * librecorsa.org, in the desktop app and in the Android app the host is never discordsays.com, so nothing changes there.
 *
 * Three things together make a page the Activity, because each alone can be faked:
 *   - the page's own host is this application's proxy host. Discord serves it, and only with the content this
 *     application's mappings name, so another site can't put the game on it;
 *   - Discord's launch parameters are in the address (`frame_id`, `instance_id`, `platform`; the SDK refuses to start
 *     without them). Any site could add these, which is why they are never enough alone;
 *   - when the page is in a frame, every page around it is Discord's client or this same host, as the browser lists
 *     them (location.ancestorOrigins), or, where the browser has no such list (Firefox), the referrer is.
 *
 * No DOM: the address, the frames and the referrer come in through `ActivityContext`.
 */

/**
 * The LibreCorsa application on Discord (the LibreBot app). Public: Discord shows it in every invite and in the
 * Activity's own address
 */
export const DISCORD_APP_ID = "1574463884960600114";

/** The Activity's host: Discord's proxy for this application */
export const DISCORD_ACTIVITY_HOST = `${DISCORD_APP_ID}.discordsays.com`;

/**
 * The host the Activity's URL mapping points at: the same build and /api as librecorsa.org, with frame headers that let
 * Discord's client show it (public/_headers, cloudflare/activity-host.js). Its own pages are never the Activity
 */
export const DISCORD_ACTIVITY_SITE_HOST = "discord.librecorsa.org";

/**
 * The pages Discord's client runs an Activity's frame in. Discord's documentation lists none; this is the list the
 * Embedded App SDK (@discord/embedded-app-sdk 2.5.0, its ALLOWED_ORIGINS) accepts messages from, without its own
 * staging and localhost entries
 */
export const DISCORD_CLIENT_ORIGINS: readonly string[] = [
  "https://discord.com",
  "https://ptb.discord.com",
  "https://canary.discord.com",
  "https://discordapp.com",
  "https://ptb.discordapp.com",
  "https://canary.discordapp.com",
  "https://pax.discord.com",
];

/** What decides whether this page is the Activity, as the browser reports it */
export interface ActivityContext {
  /** The page's own origin and host name */
  origin: string;
  hostname: string;
  /** The address's query (`location.search`) */
  search: string;
  /** In a frame */
  framed: boolean;
  /** Every page around this one, nearest first (location.ancestorOrigins); null where the browser has no list */
  ancestorOrigins: readonly string[] | null;
  /** document.referrer ("" for none) */
  referrer: string;
}

/** The launch parameters Discord adds to the Activity's address */
export interface DiscordLaunch {
  frameId: string;
  /** Shared by everyone who opened the Activity in the same voice channel, until the last of them leaves it */
  instanceId: string;
  platform: "desktop" | "mobile";
  /** The whole query they came in (the SDK reads its own parameters from it) */
  query: string;
}

export type ActivityCheck =
  /** Not Discord's host for this application, or no launch parameters: an ordinary page */
  | { kind: "none" }
  /**
   * The Activity. `parent`: the origin of the page around it, where the SDK's messages go: the browser's list names it,
   * or a Discord referrer does; null when neither can (Firefox once the root page has forwarded to /play)
   */
  | { kind: "activity"; launch: DiscordLaunch; parent: string | null }
  /** Discord's host and launch parameters, in a frame of a page that isn't Discord's: the game stays behind the gate */
  | { kind: "refused"; launch: DiscordLaunch; seen: readonly string[] };

/** The launch parameters in a query, or null when one is missing (or `platform` isn't one Discord uses) */
export function parseDiscordLaunch(search: string): DiscordLaunch | null {
  const q = new URLSearchParams(search);
  const frameId = q.get("frame_id")?.trim() ?? "";
  const instanceId = q.get("instance_id")?.trim() ?? "";
  const platform = q.get("platform");
  if (!frameId || !instanceId || (platform !== "desktop" && platform !== "mobile")) return null;
  return { frameId, instanceId, platform, query: search };
}

/** An address's origin, or null when it doesn't read as one */
function originOf(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/** Whether the page is this application's Activity (see the file's comment for the rule) */
export function checkDiscordActivity(ctx: ActivityContext): ActivityCheck {
  if (ctx.hostname.toLowerCase() !== DISCORD_ACTIVITY_HOST) return { kind: "none" };
  const launch = parseDiscordLaunch(ctx.search);
  if (!launch) return { kind: "none" };
  // Opened as a page of its own (a phone client can): nobody frames it, and the host is Discord's
  if (!ctx.framed) return { kind: "activity", launch, parent: null };
  const discord = (origin: string | null) => origin !== null && (origin === ctx.origin || DISCORD_CLIENT_ORIGINS.includes(origin));
  if (ctx.ancestorOrigins && ctx.ancestorOrigins.length > 0) {
    return ctx.ancestorOrigins.every(discord)
      ? { kind: "activity", launch, parent: ctx.ancestorOrigins[0] }
      : { kind: "refused", launch, seen: ctx.ancestorOrigins };
  }
  // No list of frames (Firefox): the referrer, which a framing page can hide but not forge. It is weak here: once the
  // root page has forwarded to /play the referrer is this host itself, whoever framed it. What keeps other sites out
  // there is the frame-ancestors the Activity's pages are served with
  const from = originOf(ctx.referrer);
  if (!discord(from)) return { kind: "refused", launch, seen: [from ?? "(no referrer)"] };
  return { kind: "activity", launch, parent: from !== null && DISCORD_CLIENT_ORIGINS.includes(from) ? from : null };
}

/** The browser's answer for this page */
export function activityContext(): ActivityContext | null {
  if (typeof window === "undefined") return null;
  let framed: boolean;
  try {
    framed = window.self !== window.top;
  } catch {
    framed = true;
  }
  const ancestors = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins;
  return {
    origin: location.origin,
    hostname: location.hostname,
    search: location.search,
    framed,
    ancestorOrigins: ancestors ? Array.from(ancestors) : null,
    referrer: document.referrer,
  };
}

let checked: ActivityCheck | null = null;

/**
 * checkDiscordActivity for this page, decided once: the game rewrites its address later (an invite's `?room=` comes
 * off it), and what the page is never changes while it is open
 */
export function discordActivity(): ActivityCheck {
  if (checked) return checked;
  const ctx = activityContext();
  if (!ctx) return { kind: "none" };
  checked = checkDiscordActivity(ctx);
  return checked;
}

/** The room codes' letters: the generated codes' own (multiplayer-sync.ts), without 0/O and 1/I */
const ROOM_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * The room everyone in one voice channel's Activity joins: six letters from its instance id (FNV-1a, 30 of its 32
 * bits), so every player's page names the same room without asking anyone
 */
export function discordRoomCode(instanceId: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < instanceId.length; i++) {
    h ^= instanceId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += ROOM_LETTERS[h & 31];
    h >>>= 5;
  }
  return code;
}

/** This page's Activity room, or null outside the Activity */
export function discordActivityRoom(): string | null {
  const check = discordActivity();
  return check.kind === "activity" ? discordRoomCode(check.launch.instanceId) : null;
}
