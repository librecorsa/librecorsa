/**
 * The Discord Activity's side of the page, loaded only inside the Activity (activity.ts decides; the panel in
 * src/components/discord imports this): Discord's Embedded App SDK, the address patches for the few servers the game
 * reaches by full address, and what the test panel shows.
 *
 * Inside the Activity every request goes through Discord's proxy on the page's own host, and the URL mappings in the
 * application's Developer Portal say where each path goes. The game asks for nearly everything by path on its own
 * site (/api, /cars, /tracks, ...), so those need a mapping in the portal and no patch here. A full address to
 * another server is blocked by the Activity's Content-Security-Policy unless it is rewritten onto a mapped path:
 * `ACTIVITY_PATCHED_MAPPINGS`, applied with the SDK's patchUrlMappings (the page's fetch, WebSocket and XMLHttpRequest;
 * never the workers, images or sounds, which all ask by path).
 *
 * Nothing here signs in to Discord: the SDK is started and asked to be ready, and that is all.
 */
import { DiscordSDK, patchUrlMappings } from "@discord/embedded-app-sdk";
import { DISCORD_APP_ID, type ActivityCheck } from "./activity";

/**
 * The servers the page reaches by full address, each on a path of the Activity's host. The same prefix and target
 * must be in the Developer Portal's URL mappings (the test kit's OWNER-STEPS lists them):
 *   - the public PeerJS broker, which pairs room players when the site's room server is off (multiplayer-sync.ts)
 *   - Sketchfab's model API, read by the menu's car request panel (RequestPanel.tsx)
 */
export const ACTIVITY_PATCHED_MAPPINGS = [
  { prefix: "/peerjs", target: "0.peerjs.com" },
  { prefix: "/sketchfab", target: "api.sketchfab.com" },
] as const;

/** How long the SDK may take to hear from Discord's client before the panel says it didn't */
const READY_TIMEOUT_MS = 15_000;
/** The most blocked requests kept (the newest) */
const MAX_BLOCKED = 40;

/** "off": not started, the page isn't Discord's frame */
export type SdkState = "off" | "starting" | "ready" | "timeout" | { failed: string };

/** A request the Activity refused or that came back with an error */
export interface BlockedRequest {
  /** "policy": refused by the Content-Security-Policy; "http": answered 400 or above; "failed": never answered; "socket": a WebSocket that closed before or without a clean end */
  kind: "policy" | "http" | "failed" | "socket";
  /** Origin and path (no query: it may carry a room code or a key); the page's own origin left off */
  url: string;
  /** The directive, the status, or the error */
  detail: string;
}

export interface ActivityState {
  sdk: SdkState;
  blocked: readonly BlockedRequest[];
}

let state: ActivityState = { sdk: "starting", blocked: [] };
const listeners = new Set<() => void>();
const seen = new Set<string>();

function set(next: Partial<ActivityState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export const activityState = (): ActivityState => state;

export function subscribeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** An address as the panel shows it: no query or fragment, and the page's own origin left off */
export function shortUrl(raw: string, pageOrigin: string): string {
  if (!raw) return "";
  try {
    const u = new URL(raw, pageOrigin);
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "ws:" && u.protocol !== "wss:") return raw.slice(0, 80);
    const own = u.host === new URL(pageOrigin).host;
    return (own ? "" : `${u.protocol}//${u.host}`) + u.pathname;
  } catch {
    return raw.slice(0, 80);
  }
}

function note(kind: BlockedRequest["kind"], url: string, detail: string): void {
  const entry: BlockedRequest = { kind, url: shortUrl(url, location.origin), detail };
  const key = `${entry.kind}|${entry.url}|${entry.detail}`;
  if (seen.has(key)) return;
  seen.add(key);
  set({ blocked: [...state.blocked, entry].slice(-MAX_BLOCKED) });
}

function notePolicy(blockedURI: string, directive: string): void {
  note("policy", blockedURI || "(inline)", directive);
}

/** A request URL from what fetch was given */
function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Records the refusals and failed requests from here on (and the refusals the browser kept from before) */
function watchRequests(early: readonly SecurityPolicyViolationEvent[]): void {
  for (const e of early) notePolicy(e.blockedURI, e.effectiveDirective);
  document.addEventListener("securitypolicyviolation", (e) => notePolicy(e.blockedURI, e.effectiveDirective));

  // Refusals before this ran: the Reporting API keeps them (Chromium), with the policy's directive in the body
  const Observer = (globalThis as { ReportingObserver?: new (cb: (reports: { body?: unknown }[]) => void, options?: { buffered?: boolean }) => { observe(): void } }).ReportingObserver;
  if (Observer) {
    try {
      new Observer(
        (reports) => {
          for (const r of reports) {
            const body = r.body as { blockedURL?: string; effectiveDirective?: string } | undefined;
            if (body?.effectiveDirective) notePolicy(body.blockedURL ?? "", body.effectiveDirective);
          }
        },
        { buffered: true }
      ).observe();
    } catch {
      // Not in this browser
    }
  }

  // Files that came back with an error status, before and after this ran (responseStatus: Chromium)
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceResourceTiming & { responseStatus?: number })[]) {
        if (typeof e.responseStatus === "number" && e.responseStatus >= 400) note("http", e.name, String(e.responseStatus));
      }
    }).observe({ type: "resource", buffered: true });
  } catch {
    // Not in this browser
  }

  const fetchImpl = window.fetch;
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    try {
      const res = await fetchImpl(input, init);
      if (res.status >= 400) note("http", requestUrl(input), String(res.status));
      return res;
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) note("failed", requestUrl(input), err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const SocketImpl = window.WebSocket;
  class WatchedSocket extends SocketImpl {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      let opened = false;
      this.addEventListener("open", () => {
        opened = true;
      });
      this.addEventListener("close", (e) => {
        if (!opened || (e.code !== 1000 && e.code !== 1001)) note("socket", String(url), opened ? `closed ${e.code}` : `never opened (${e.code})`);
      });
    }
  }
  window.WebSocket = WatchedSocket;
}

/** The launch query the SDK reads its parameters from, as it was when the page opened */
let launchQuery = "";

class ActivitySdk extends DiscordSDK {
  _getSearch(): string {
    return launchQuery;
  }
}

/** The SDK's own fields for where its messages go (Discord.mjs: getRPCServerSource, handshake) */
interface SdkWiring {
  sourceOrigin: string;
  handshake(): void;
}

/**
 * Sends the SDK's handshake to the page around the Activity. The SDK addresses it to document.referrer's origin,
 * which is Discord's only on the page Discord opened: the game opens at "/" and the root page forwards to /play
 * (forward-to-game.ts), so on /play the referrer is the Activity's own host and the browser drops the message.
 * `parent`: the origin the browser lists around the page, or "*" when it lists none and the referrer can't tell
 * (Firefox after the forward): the handshake carries only the application and frame ids, both in the address already
 */
function aimHandshake(instance: DiscordSDK, parent: string | null): void {
  const wiring = instance as unknown as Partial<SdkWiring>;
  if (typeof wiring.sourceOrigin !== "string" || typeof wiring.handshake !== "function") return;
  const target = parent ?? "*";
  let sent: string;
  try {
    sent = wiring.sourceOrigin === "*" ? "*" : new URL(wiring.sourceOrigin).origin;
  } catch {
    sent = wiring.sourceOrigin;
  }
  if (sent === target) return;
  wiring.sourceOrigin = target;
  wiring.handshake.call(instance);
}

/** Kept so the SDK's message listener stays with the page */
let sdk: DiscordSDK | null = null;
let started = false;

/**
 * Starts the Activity's side once per page: refusals recorded first (`early`: those seen before this loaded), then
 * the address patches, then the SDK. A page that isn't the Activity (`check.kind` "refused") gets the records only
 */
export function startDiscordActivity(check: ActivityCheck, early: readonly SecurityPolicyViolationEvent[]): void {
  if (started || typeof window === "undefined") return;
  started = true;
  if (check.kind !== "activity") {
    watchRequests(early);
    set({ sdk: "off" });
    return;
  }
  patchUrlMappings(
    ACTIVITY_PATCHED_MAPPINGS.map((m) => ({ ...m })),
    { patchFetch: true, patchWebSocket: true, patchXhr: true, patchSrcAttributes: false }
  );
  // After the patches, so the records see what the game asked for and wrap the patched versions
  watchRequests(early);
  launchQuery = check.launch.query;
  try {
    // The SDK passes console output on to Discord's client unless told not to; the game logs a lot
    sdk = new ActivitySdk(DISCORD_APP_ID, { disableConsoleLogOverride: true });
  } catch (err) {
    set({ sdk: { failed: err instanceof Error ? err.message : String(err) } });
    return;
  }
  aimHandshake(sdk, check.parent);
  let timer: ReturnType<typeof setTimeout> | undefined;
  void Promise.race([
    sdk.ready().then(() => "ready" as const),
    new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), READY_TIMEOUT_MS);
    }),
  ])
    .then((answer) => set({ sdk: answer }))
    .catch((err) => set({ sdk: { failed: err instanceof Error ? err.message : String(err) } }))
    .finally(() => clearTimeout(timer));
}

/** What the browser offers the game here, checked once for the panel */
export interface ActivityProbes {
  /** "yes", "no adapter" or "none" */
  webgpu: string;
  /** The WebGL2 context's GPU ("" where the browser hides it), or null without WebGL2 */
  webgl2: string | null;
  /** The ICE candidate types a test connection gathered ("host, srflx"), "none" without RTCPeerConnection, or its error */
  webrtc: string;
  /** /api/config through the plain path and through Discord's older /.proxy/ prefix: a status, or the error */
  apiPlain: string;
  apiProxy: string;
}

async function probeWebGpu(): Promise<string> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  if (!gpu) return "none";
  try {
    return (await gpu.requestAdapter()) ? "yes" : "no adapter";
  } catch (err) {
    return err instanceof Error ? err.message : "no adapter";
  }
}

function probeWebGl2(): string | null {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) ?? "") : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

/** A test connection to Google's public STUN server (the rooms' own), closed after it has gathered or after 4 s */
async function probeWebRtc(): Promise<string> {
  if (typeof RTCPeerConnection === "undefined") return "none";
  let pc: RTCPeerConnection | null = null;
  try {
    pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    const types = new Set<string>();
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 4000);
      pc!.onicecandidate = (e) => {
        if (e.candidate?.type) types.add(e.candidate.type);
        if (!e.candidate) {
          clearTimeout(timer);
          resolve();
        }
      };
    });
    pc.createDataChannel("probe");
    await pc.setLocalDescription(await pc.createOffer());
    await done;
    return types.size ? [...types].join(", ") : "no candidates";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  } finally {
    pc?.close();
  }
}

async function probeApi(path: string): Promise<string> {
  try {
    const res = await fetch(path, { cache: "no-store" });
    return String(res.status);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

let probes: Promise<ActivityProbes> | null = null;

export function activityProbes(): Promise<ActivityProbes> {
  probes ??= (async () => {
    const [webgpu, webrtc, apiPlain, apiProxy] = await Promise.all([probeWebGpu(), probeWebRtc(), probeApi("/api/config"), probeApi("/.proxy/api/config")]);
    let webgl2: string | null = null;
    try {
      webgl2 = probeWebGl2();
    } catch {
      webgl2 = null;
    }
    return { webgpu, webgl2, webrtc, apiPlain, apiProxy };
  })();
  return probes;
}
