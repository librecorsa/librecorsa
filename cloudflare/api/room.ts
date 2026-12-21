/**
 * The room server: one Durable Object per room code. It introduces the players of a private room to each other and
 * coordinates room-level settings and private-room qualifying (server-enforced private only), while the race itself
 * runs directly between their browsers (src/lib/sim/multiplayer-sync.ts).
 *
 * Sockets (GET /api/rooms/<CODE>?role=host&token=<secret>[&kind=private|public] or ?role=guest), JSON text messages. Either
 * may add `&key=<64 hex>`, a room password's key (src/lib/net/room-key.ts): the host's sets the room's password (none
 * without), and a guest gets in only with the same key.
 *   server -> host   { t: "welcome", iceServers }            the room is open under this code
 *                                                             (`locked: true` when it took the host's password key)
 *                    { t: "taken" }                           another device already hosts this code (then closed)
 *                    { t: "signal", from: <guest>, data }     a guest's offer or candidate
 *                    { t: "left", id: <guest> }               a guest's socket closed
 *   server -> guest  { t: "welcome", id, iceServers }         the host is here: send the offer
 *                    { t: "nohost" } | { t: "full" }          nobody hosts this code / the room is full (then closed)
 *                    { t: "password", wrong }                 the room has a password: none given, or `wrong` (then closed)
 *                    { t: "kicked", reason }                  the host took this guest out of the room (then closed); a
 *                                                             guest whose token was kicked is told so if it comes back
 *                    { t: "signal", data }                    the host's answer or candidate
 *   host -> server   { t: "signal", to: <guest>, data }
 *                    { t: "settings", settings }              update room LobbySettings (qualifying forced 0 on public rooms)
 *                    { t: "kick", peerId }                    take a guest out of the room, its token barred while the room lasts
 *                    { t: "start_session", peers? }           start qualifying (private + qualifyingMinutes > 0) or race
 *                    { t: "start_qualifying", peers? }        start qualifying explicitly (private rooms only)
 *                    { t: "start_race", peers? }              start race immediately (sorts grid by qualifying laps if active)
 *                    { t: "abort" }                           return room to lobby phase
 *   guest -> server  { t: "signal", data }
 *   either -> server { t: "join", peerId }                    bind game peerId to this socket
 *                    { t: "progress", race } | { t: "lap", bestLapMs, sessionId? }  report valid qualifying best lap
 * A browser without WebRTC (the Discord Activity: Discord's frame has none) adds `&rtc=0`. A host's makes the room one
 * this object relays alone (`serverOnly`): every car and every control message goes through it, nobody offers WebRTC,
 * and spectators are refused ({ t: "no_watch" }). A guest without WebRTC gets into such a room only ({ t: "needs_rtc" }
 * otherwise). When such a room's host socket closes, its guests are told ({ t: "host_left" }): no WebRTC link tells them.
 *   server -> all    { t: "relay", mode }                     how the cars go: "direct" (WebRTC, the host passing them on) or
 *                                                             "server" (past DIRECT_MAX_CARS cars: through this object); also
 *                                                             in every welcome as `relay`
 *                    the other cars' states (binary bundles, state-relay.ts) every SERVER_RELAY_INTERVAL_MS, and
 *                    the players' clock pings and pongs ({ ctl: ping | pong, from, to? }) in a server-relayed room
 *   either -> server car states (binary, state-codec.ts; the host's AI cars' too), { ctl: ping | pong, from, to? }
 *   server -> all    { t: "room_state", state }               room settings & phase snapshot
 *                    { t: "phase", phase, sessionId, ... }    phase transition (qualifying / racing / lobby)
 *                    { t: "qualifying_update", sessionId, qualifyingEndsAt, times }
 *                    { t: "error", code, message }            validation error (e.g. qualifying_private_only)
 * A literal "ping" is answered "pong" without waking the object, which sleeps between messages.
 *
 * The host's token is a secret its browser made up: the same host coming back (a network change, the page woken up)
 * takes its room over again, while another device asking for a code in use is told it is taken.
 */
import {
  buildRaceGrid,
  decodeState,
  FALLBACK_TRACK_ID,
  isBundle,
  isRoomAiId,
  isVehicleAllowed,
  MAX_ROOM_AI,
  MAX_STATE_PACKETS_PER_S,
  MIN_QUALIFYING_LAP_MS,
  PEER_ID_RE,
  PROTOCOL_VERSION,
  sanitizeControl,
  sanitizeLobbySettings,
  sanitizePacket,
  StateInfoMemory,
  sanitizeRace,
  GUEST_RELAYED_CONTROL,
  sortQualifyingTimes,
  withLobbyDefaults,
  type LobbySettings,
  type QualifyingTime,
  type RoomKind,
  type RoomPhase,
} from "../../src/lib/net/wire";
import { foldVehicleModelId, isVehicleModelId, type VehicleModelId } from "../../src/types/f1";
import { MAX_CARS, roomSeatsOn } from "../../src/lib/net/grid-slots";
import { SERVER_RELAY_INTERVAL_MS, StateRelay } from "../../src/lib/net/state-relay";
import { generateIceServers, type IceServer } from "./turn";
import { workers, type DurableObjectState, type Env, type ServerSocket } from "./types";

export const ROOM_CODE_RE = /^[A-Z0-9]{3,6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/;
/** Guests a room takes at most besides its host (fewer on a circuit whose grid seats fewer) */
export const MAX_GUESTS = MAX_CARS - 1;
/**
 * Up to this many cars (players and AI) a room's cars go directly between the browsers, the host passing them on (the
 * lowest delay); past it they go through this object, at 20 Hz in one bundle a tick each, as a scheduled race's do. It
 * goes back to direct at DIRECT_BACK_CARS, not at once, so a player coming and going doesn't flip it to and fro
 */
export const DIRECT_MAX_CARS = 8;
/**
 * Spectators a room takes besides its cars (`watch=1`). They take no grid seat and never go through this object's
 * relay: the room's host passes the cars on to them over WebRTC, from its own upload, so it is kept to a few
 */
export const MAX_WATCHERS = 4;
export const DIRECT_BACK_CARS = 6;
/** Pings and pongs one socket may send per second in a server-relayed room (each car pings every 2 s, all answer) */
const MAX_CLOCK_PER_S = 40;
/**
 * Other control messages one socket may send per second in a room this object relays alone: a guest as many as a host
 * takes from a guest over WebRTC (multiplayer-sync.ts MAX_CONTROL_MESSAGES_PER_S); the host more (the lobby goes out
 * again on every change, the results to everyone)
 */
const MAX_CONTROL_PER_S = 20;
const MAX_HOST_CONTROL_PER_S = 60;
/** Set while the room's host has no WebRTC: this object relays the room alone */
const SERVER_ONLY_KEY = "serverOnly";
const AI_ID_RE = /^bot_[A-Za-z0-9]{1,8}$/;
type RelayMode = "direct" | "server";
const RELAY_KEY = "relay";
/** An offer with its candidates is a few kB */
const MAX_MESSAGE_CHARS = 32 * 1024;
/** Messages one socket may send per ten seconds (an offer or answer plus its candidates is a few dozen) */
const MAX_MESSAGES_PER_10S = 200;
/** Valid qualifying lap bounds (ms): shared 10 s floor, under ~2.7 h */
const MIN_LAP_MS = MIN_QUALIFYING_LAP_MS;
const MAX_LAP_MS = 10_000_000;

/** `proto`: the game's PROTOCOL_VERSION, from the socket's address (an older game says none) */
type Attachment =
  | { role: "host"; peerId?: string; vehicle?: VehicleModelId; proto?: number }
  | { role: "guest"; id: string; peerId?: string; token?: string; vehicle?: VehicleModelId; proto?: number; watch?: true }
  | { role: "refused" };

function asRoomVehicle(raw: unknown): VehicleModelId | undefined {
  const v = foldVehicleModelId(raw);
  return isVehicleModelId(v) ? v : undefined;
}

function classMismatchPayload(settings: LobbySettings, received: VehicleModelId) {
  return {
    t: "error",
    code: "car_class_mismatch",
    carClass: settings.carClass,
    ...(settings.vehicle ? { vehicle: settings.vehicle } : {}),
    received,
    message: `Vehicle "${received}" is not allowed in this room (${settings.vehicle ?? settings.carClass})`,
  };
}

export interface RoomSessionState {
  kind: RoomKind;
  phase: RoomPhase;
  settings: LobbySettings;
  sessionId: string | null;
  qualifyingEndsAt: number | null;
  qualifyingLaps: Record<string, number>;
  qualifying: QualifyingTime[];
  grid: string[];
  participants: string[];
}

const HOST_TAG = "host";
/** The tokens of guests the host kicked, kept while the room lasts */
const BARRED_KEY = "barred";
const MAX_BARRED = 64;
/** Each guest's token by its id and peer id, so a kick bars a guest whose socket has already dropped */
const GUEST_TOKENS_KEY = "guestTokens";
const MAX_GUEST_TOKENS = 128;
const guestTag = (id: string) => `g:${id}`;
const STATE_KEY = "roomState";
/** The room password's key as its host sent it (absent: no password) */
const ROOM_KEY = "roomKey";
const ROOM_KEY_RE = /^[0-9a-f]{64}$/;
/** Cache generated TURN credentials in RoomServer memory for 1 hour (credentials themselves are valid for 6 hours) */
export const ICE_CACHE_TTL_MS = 3_600_000;

function defaultRoomState(kind: RoomKind): RoomSessionState {
  return {
    kind,
    phase: "lobby",
    settings: sanitizeLobbySettings(
      withLobbyDefaults({
        trackId: FALLBACK_TRACK_ID,
        laps: 5,
        // The opening lap is ghosted (the first-corner pile-up), contact on after it; the host may change it
        collisions: "ghost_lap1",
        carClass: "any",
      }),
      kind,
    ),
    sessionId: null,
    qualifyingEndsAt: null,
    qualifyingLaps: {},
    qualifying: [],
    grid: [],
    participants: [],
  };
}

/** A spectator's mark, kept when a guest's attachment is written again */
const watchOf = (who: Exclude<Attachment, { role: "refused" }>): { watch?: true } => (who.role === "guest" && who.watch ? { watch: true } : {});

function attachmentOf(ws: ServerSocket): Attachment | null {
  const a = ws.deserializeAttachment() as Attachment | null;
  return a && typeof a === "object" && typeof a.role === "string" ? a : null;
}

/** The game version a socket said, kept when its attachment is written again */
const protoOf = (a: Exclude<Attachment, { role: "refused" }>): { proto?: number } => (a.proto !== undefined ? { proto: a.proto } : {});

function senderPeerId(who: Exclude<Attachment, { role: "refused" }>): string {
  if (who.peerId) return who.peerId;
  return who.role === "host" ? "host" : who.id;
}

function send(ws: ServerSocket, message: unknown): void {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The socket closed meanwhile
  }
}

function close(ws: ServerSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed
  }
}

function cleanPeerList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 32)) {
    if (typeof item !== "string" || !PEER_ID_RE.test(item) || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out.length > 0 ? out : null;
}

export class RoomServer {
  /** Per socket: messages in the current ten-second window (in memory: starts again when the object wakes) */
  private rates = new WeakMap<ServerSocket, { windowStartMs: number; count: number }>();
  /** Per socket: car states, clock and other control messages in the current second (in memory) */
  private stateRates = new WeakMap<ServerSocket, { windowStartMs: number; state: number; clock: number; control: number }>();
  /** Per socket: the slow fields its binary states carried (name, car), which come only every so often */
  private stateInfo = new WeakMap<ServerSocket, StateInfoMemory>();
  /** The cars' states of this tick, sent to every player in one bundle each every SERVER_RELAY_INTERVAL_MS */
  private relayed = new StateRelay<ServerSocket>();
  private flushDue = false;
  private lastFlushMs = -Infinity;
  /** How the cars go now (also in storage, so a woken object says the same) */
  private relayMode: RelayMode | undefined;
  /** The room is relayed by this object alone, its host having no WebRTC (also in storage) */
  private serverOnlyCache: boolean | undefined;
  /** The room's car rule, for the states it passes on (kept with the room state) */
  private carRule: LobbySettings | undefined;
  /** Write-through caches of DO SQLite storage fields to avoid repeated storage.get() reads per message/join */
  private roomStateCache: RoomSessionState | null | undefined;
  private hostTokenCache: string | null | undefined;
  private roomKeyCache: string | null | undefined;
  private barredCache: string[] | undefined;
  private guestTokensCache: Record<string, string> | undefined;
  /** Cached TURN ICE servers (valid 6 h; reused for 1 h across host and guest joins to cut API latency & DO duration) */
  private cachedIce: { servers: IceServer[]; atMs: number } | null = null;

  constructor(
    private readonly state: DurableObjectState,
    private readonly env: Env,
    /** Replaced in tests */
    private readonly iceServers: (env: Env) => Promise<IceServer[]> = generateIceServers,
    /** Replaced in tests for deterministic qualifying timers */
    private readonly now: () => number = Date.now,
    /** Replaced in tests for deterministic random grids */
    private readonly rng: () => number = Math.random,
    /**
     * Runs the next relay tick after `ms`. "inline": every car state is passed on as it comes, in a bundle of its own
     * (the headless checks)
     */
    private readonly schedule: ((run: () => void, ms: number) => void) | "inline" = (run, ms) => void setTimeout(run, ms),
  ) {
    state.setWebSocketAutoResponse(new workers.WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const url = new URL(request.url);
    const role = url.searchParams.get("role");
    const token = url.searchParams.get("token") ?? "";
    const kindParam = url.searchParams.get("kind");
    const kind: RoomKind = kindParam === "public" || url.searchParams.get("public") === "1" ? "public" : "private";
    if (role !== "host" && role !== "guest") return new Response("Bad role", { status: 400 });
    if (role === "host" && !TOKEN_RE.test(token)) return new Response("Bad token", { status: 400 });
    const v = Number(url.searchParams.get("v"));
    const key = url.searchParams.get("key") ?? "";
    const watch = role === "guest" && kind === "private" && url.searchParams.get("watch") === "1";
    const noRtc = url.searchParams.get("rtc") === "0";
    const pair = new workers.WebSocketPair();
    await this.connect(role, token, pair[1], kind, Number.isInteger(v) && v > 0 && v < 256 ? v : undefined, ROOM_KEY_RE.test(key) ? key : undefined, watch, noRtc);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  private async getHostToken(): Promise<string | undefined> {
    if (this.hostTokenCache === undefined) {
      this.hostTokenCache = (await this.state.storage.get<string>("hostToken")) ?? null;
    }
    return this.hostTokenCache ?? undefined;
  }

  private async getRoomKey(): Promise<string | undefined> {
    if (this.roomKeyCache === undefined) {
      this.roomKeyCache = (await this.state.storage.get<string>(ROOM_KEY)) ?? null;
    }
    return this.roomKeyCache ?? undefined;
  }

  private async getBarred(): Promise<string[]> {
    if (this.barredCache === undefined) {
      this.barredCache = (await this.state.storage.get<string[]>(BARRED_KEY)) ?? [];
    }
    return this.barredCache;
  }

  private async getGuestTokens(): Promise<Record<string, string>> {
    if (this.guestTokensCache === undefined) {
      this.guestTokensCache = (await this.state.storage.get<Record<string, string>>(GUEST_TOKENS_KEY)) ?? {};
    }
    return this.guestTokensCache;
  }

  private async getIceServers(): Promise<IceServer[]> {
    const nowMs = this.now();
    if (this.cachedIce && nowMs >= this.cachedIce.atMs && nowMs - this.cachedIce.atMs < ICE_CACHE_TTL_MS) {
      return this.cachedIce.servers;
    }
    const servers = await this.iceServers(this.env);
    if (servers.length > 0) this.cachedIce = { servers, atMs: nowMs };
    return servers;
  }

  /** Keeps a guest's token under its id and peer id (the oldest dropped past MAX_GUEST_TOKENS) */
  private async rememberGuestToken(keys: readonly string[], token: string): Promise<void> {
    const tokens = { ...(await this.getGuestTokens()) };
    if (keys.every((k) => tokens[k] === token)) return;
    for (const k of keys) {
      delete tokens[k];
      tokens[k] = token;
    }
    const entries = Object.entries(tokens);
    const trimmed = Object.fromEntries(entries.slice(-MAX_GUEST_TOKENS));
    this.guestTokensCache = trimmed;
    await this.state.storage.put(GUEST_TOKENS_KEY, trimmed);
  }

  private async loadRoomState(defaultKind: RoomKind = "private"): Promise<RoomSessionState> {
    if (this.roomStateCache === undefined) {
      const saved = await this.state.storage.get<RoomSessionState>(STATE_KEY);
      if (saved && typeof saved === "object" && (saved.kind === "private" || saved.kind === "public")) {
        this.carRule = sanitizeLobbySettings(saved.settings, saved.kind);
        this.roomStateCache = {
          ...saved,
          settings: this.carRule,
          qualifyingLaps: saved.qualifyingLaps ? { ...saved.qualifyingLaps } : {},
          qualifying: Array.isArray(saved.qualifying) ? [...saved.qualifying] : [],
          grid: Array.isArray(saved.grid) ? [...saved.grid] : [],
          participants: Array.isArray(saved.participants) ? [...saved.participants] : [],
        };
      } else {
        this.roomStateCache = null;
      }
    }
    const cached = this.roomStateCache;
    if (cached) {
      return {
        ...cached,
        settings: { ...cached.settings },
        qualifyingLaps: { ...cached.qualifyingLaps },
        qualifying: [...cached.qualifying],
        grid: [...cached.grid],
        participants: [...cached.participants],
      };
    }
    return defaultRoomState(defaultKind);
  }

  private async saveRoomState(roomState: RoomSessionState): Promise<void> {
    this.carRule = roomState.settings;
    this.roomStateCache = {
      ...roomState,
      settings: { ...roomState.settings },
      qualifyingLaps: { ...roomState.qualifyingLaps },
      qualifying: [...roomState.qualifying],
      grid: [...roomState.grid],
      participants: [...roomState.participants],
    };
    await this.state.storage.put(STATE_KEY, roomState);
  }

  private broadcast(message: unknown): void {
    for (const ws of this.state.getWebSockets()) {
      const a = attachmentOf(ws);
      if (!a || a.role === "refused") continue;
      send(ws, message);
    }
  }

  private activeParticipants(roomState: RoomSessionState, explicitPeers: string[] | null = null): string[] {
    const fromSockets: string[] = [];
    const connected = new Set<string>();
    for (const ws of this.state.getWebSockets(HOST_TAG)) {
      const a = attachmentOf(ws);
      if (a && a.role === "host" && isVehicleAllowed(a.vehicle, roomState.settings, { allowUnspecified: true })) {
        const pid = senderPeerId(a);
        if (!connected.has(pid)) {
          connected.add(pid);
          fromSockets.push(pid);
        }
      }
    }
    for (const ws of this.state.getWebSockets()) {
      const a = attachmentOf(ws);
      if (a && a.role === "guest" && isVehicleAllowed(a.vehicle, roomState.settings, { allowUnspecified: true })) {
        const pid = senderPeerId(a);
        if (!connected.has(pid)) {
          connected.add(pid);
          fromSockets.push(pid);
        }
      }
    }
    const preferred = explicitPeers && explicitPeers.length > 0 ? explicitPeers : roomState.participants;
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const p of preferred) {
      if (connected.has(p) && !seen.has(p)) {
        seen.add(p);
        merged.push(p);
      }
    }
    if (!explicitPeers || merged.length === 0) {
      for (const p of fromSockets) {
        if (!seen.has(p)) {
          seen.add(p);
          merged.push(p);
        }
      }
    }
    roomState.participants = merged;
    return merged;
  }

  /**
   * Takes a new socket into the room as its host or a guest, or tells it why not and closes it. `noRtc`: the browser
   * has no WebRTC (`&rtc=0`): a host's room is then relayed by this object alone, and a guest gets into such a room only
   */
  async connect(
    role: "host" | "guest",
    token: string,
    server: ServerSocket,
    kind: RoomKind = "private",
    proto?: number,
    key?: string,
    watch = false,
    noRtc = false,
  ): Promise<void> {
    const refuse = (message: unknown) => {
      this.state.acceptWebSocket(server, ["refused"]);
      server.serializeAttachment({ role: "refused" } satisfies Attachment);
      send(server, message);
      close(server, 4000, "refused");
    };

    if (role === "host") {
      const current = this.state.getWebSockets(HOST_TAG).filter((ws) => attachmentOf(ws)?.role === "host");
      const owner = await this.getHostToken();
      if (current.length > 0 && owner !== token) return refuse({ t: "taken" });
      // The same host back on a new socket: demote before closing so a still-listed closing socket never triggers peer_id_taken
      for (const old of current) {
        old.serializeAttachment({ role: "refused" } satisfies Attachment);
        close(old, 4001, "replaced");
      }
      if (this.roomStateCache === undefined) await this.loadRoomState(kind);
      const freshHost = owner !== token || this.roomStateCache === null;
      this.hostTokenCache = token;
      await this.state.storage.put("hostToken", token);
      if (freshHost) {
        // Evict lingering guests from any prior host's room before resetting room state
        for (const ws of this.state.getWebSockets()) {
          if (attachmentOf(ws)?.role === "guest") {
            ws.serializeAttachment({ role: "refused" } satisfies Attachment);
            close(ws, 4001, "room_reset");
          }
        }
        this.barredCache = [];
        this.guestTokensCache = {};
        const fresh = defaultRoomState(kind);
        fresh.participants = ["host"];
        await Promise.all([
          this.state.storage.deleteAlarm(),
          this.state.storage.delete(BARRED_KEY),
          this.state.storage.delete(GUEST_TOKENS_KEY),
          this.saveRoomState(fresh),
        ]);
      }
      // The host's password for the room, as it opens it (again): none without a key
      if (key) {
        this.roomKeyCache = key;
        await this.state.storage.put(ROOM_KEY, key);
      } else {
        this.roomKeyCache = null;
        await this.state.storage.delete(ROOM_KEY);
      }
      this.state.acceptWebSocket(server, [HOST_TAG]);
      server.serializeAttachment({ role: "host", ...(proto !== undefined ? { proto } : {}) } satisfies Attachment);
      // A host without WebRTC: this object relays the room alone, from now until a host with WebRTC opens it again
      await this.setServerOnly(noRtc);
      if (freshHost) await this.setRelayMode("direct", false);
      // (no connection servers for a room nobody links to over WebRTC: none are fetched)
      const [relay, servers] = await Promise.all([this.updateRelayMode(), noRtc ? [] : this.getIceServers()]);
      send(server, { t: "welcome", iceServers: servers, relay, ...(noRtc ? { serverOnly: true } : {}), ...(key ? { locked: true } : {}) });
      return;
    }

    const activeHostCount = this.state.getWebSockets(HOST_TAG).filter((ws) => attachmentOf(ws)?.role === "host").length;
    if (activeHostCount === 0) return refuse({ t: "nohost" });
    const roomKey = await this.getRoomKey();
    if (roomKey && key !== roomKey) return refuse({ t: "password", wrong: key !== undefined });
    const guestToken = TOKEN_RE.test(token) ? token : undefined;
    // A guest the host kicked stays out while the room lasts
    if (guestToken && (await this.getBarred()).includes(guestToken)) return refuse({ t: "kicked", reason: "host_kicked" });
    // Without WebRTC a guest can only be in a room relayed here alone; in one, nobody can watch (spectators get the
    // cars from the host over WebRTC)
    const serverOnly = await this.getServerOnly();
    if (noRtc && !serverOnly) return refuse({ t: "needs_rtc" });
    if (serverOnly && watch) return refuse({ t: "no_watch" });
    // A spectator counts against the spectators, a driver against the grid's seats
    const activeGuests = this.state.getWebSockets().filter((ws) => {
      const a = attachmentOf(ws);
      return a?.role === "guest" && (a.watch === true) === watch;
    });
    const replacedGuests = guestToken
      ? activeGuests.filter((ws) => {
          const oa = attachmentOf(ws);
          return oa?.role === "guest" && oa.token === guestToken;
        })
      : [];
    // The host and its guests: as many as the circuit's grid seats, MAX_CARS at most
    const seats = roomSeatsOn((await this.loadRoomState()).settings.trackId);
    const room = watch ? MAX_WATCHERS : Math.min(MAX_GUESTS, seats - 1);
    if (activeGuests.length - replacedGuests.length >= room) return refuse({ t: "full" });
    const replacedIds: string[] = [];
    const replacedKeys = new Set<string>();
    // The same guest back on a new socket: demote before closing so a half-open socket never triggers full or
    // peer_id_taken, and run leave cleanup below because webSocketClose skips refused sockets
    for (const old of replacedGuests) {
      const oa = attachmentOf(old);
      if (oa?.role !== "guest") continue;
      replacedIds.push(oa.id);
      replacedKeys.add(senderPeerId(oa));
      replacedKeys.add(oa.id);
      old.serializeAttachment({ role: "refused" } satisfies Attachment);
      close(old, 4001, "replaced");
    }
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    this.state.acceptWebSocket(server, [guestTag(id)]);
    server.serializeAttachment({
      role: "guest",
      id,
      ...(guestToken ? { token: guestToken } : {}),
      ...(proto !== undefined ? { proto } : {}),
      ...(watch ? { watch: true as const } : {}),
    } satisfies Attachment);
    if (guestToken) await this.rememberGuestToken([id], guestToken);
    const roomState = await this.loadRoomState();
    let participantsChanged = false;
    for (const staleKey of replacedKeys) {
      const stillOwned = this.state.getWebSockets().some((other) => {
        const a = attachmentOf(other);
        return a !== null && a.role !== "refused" && (senderPeerId(a) === staleKey || (a.role === "guest" && a.id === staleKey));
      });
      if (!stillOwned) {
        const idx = roomState.participants.indexOf(staleKey);
        if (idx >= 0) {
          roomState.participants.splice(idx, 1);
          participantsChanged = true;
        }
      }
    }
    if (!roomState.participants.includes(id)) {
      roomState.participants.push(id);
      participantsChanged = true;
    }
    if (participantsChanged) await this.saveRoomState(roomState);
    if (replacedIds.length > 0) {
      for (const host of this.state.getWebSockets(HOST_TAG)) {
        if (attachmentOf(host)?.role !== "host") continue;
        for (const oldId of replacedIds) send(host, { t: "left", id: oldId });
      }
    }
    if (serverOnly) {
      const relay = await this.updateRelayMode();
      send(server, { t: "welcome", id, iceServers: [], settings: roomState.settings, relay, serverOnly: true });
      return;
    }
    const [relay, servers] = await Promise.all([this.updateRelayMode(), this.getIceServers()]);
    send(server, { t: "welcome", id, iceServers: servers, settings: roomState.settings, relay });
  }

  /**
   * The players in the room now (its host and guests), leaving out a socket being closed. Its spectators only with
   * `watchers` (the clock messages): they have no car, and the relay never sends them the cars
   */
  private playerSockets(gone?: ServerSocket, watchers = false): ServerSocket[] {
    return this.state.getWebSockets().filter((ws) => {
      if (ws === gone) return false;
      const a = attachmentOf(ws);
      if (a?.role === "guest" && a.watch && !watchers) return false;
      return a?.role === "host" || a?.role === "guest";
    });
  }

  private async getRelayMode(): Promise<RelayMode> {
    this.relayMode ??= (await this.state.storage.get<RelayMode>(RELAY_KEY)) === "server" ? "server" : "direct";
    return this.relayMode;
  }

  private async setRelayMode(mode: RelayMode, announce: boolean): Promise<void> {
    if ((await this.getRelayMode()) === mode) return;
    this.relayMode = mode;
    await this.state.storage.put(RELAY_KEY, mode);
    if (announce) this.broadcast({ t: "relay", mode });
  }

  private async getServerOnly(): Promise<boolean> {
    this.serverOnlyCache ??= (await this.state.storage.get<boolean>(SERVER_ONLY_KEY)) === true;
    return this.serverOnlyCache;
  }

  private async setServerOnly(on: boolean): Promise<void> {
    if ((await this.getServerOnly()) === on) return;
    this.serverOnlyCache = on;
    if (on) await this.state.storage.put(SERVER_ONLY_KEY, true);
    else await this.state.storage.delete(SERVER_ONLY_KEY);
  }

  /**
   * Past DIRECT_MAX_CARS cars (players and the host's AI cars) the room goes through this object, everyone told at
   * once; back to direct at DIRECT_BACK_CARS. A host of an older game never hears of it, so its room stays direct. A
   * room whose host has no WebRTC goes through this object whatever its size
   */
  private async updateRelayMode(gone?: ServerSocket): Promise<RelayMode> {
    const players = this.playerSockets(gone);
    const host = players.map(attachmentOf).find((a) => a?.role === "host");
    const ai = (await this.loadRoomState()).settings.aiDrivers ?? 0;
    const cars = players.length + ai;
    const current = await this.getRelayMode();
    const canServe = host?.role === "host" && host.proto === PROTOCOL_VERSION;
    const next: RelayMode = (await this.getServerOnly())
      ? "server"
      : !canServe
        ? "direct"
        : cars > DIRECT_MAX_CARS
          ? "server"
          : cars <= DIRECT_BACK_CARS
            ? "direct"
            : current;
    await this.setRelayMode(next, true);
    return next;
  }

  /** Counts a socket's car state, clock or other control message against its per-second budget; false once it is flooding */
  private withinStateRate(ws: ServerSocket, kind: "state" | "clock" | "control", host: boolean): boolean {
    const now = this.now();
    let r = this.stateRates.get(ws);
    if (!r || now - r.windowStartMs >= 1000) {
      r = { windowStartMs: now, state: 0, clock: 0, control: 0 };
      this.stateRates.set(ws, r);
    }
    // The host sends its AI cars' states too
    const cap =
      kind === "state" ? MAX_STATE_PACKETS_PER_S * (host ? 1 + MAX_ROOM_AI : 1) : kind === "clock" ? MAX_CLOCK_PER_S : host ? MAX_HOST_CONTROL_PER_S : MAX_CONTROL_PER_S;
    return ++r[kind] <= cap;
  }

  /**
   * A car state from a player's socket: checked as a room's host checks one (who may send it, the car rule, a flood)
   * and kept for the tick's bundles. A socket sends for the peer id it joined with; the host also for its AI cars
   */
  private async takeState(ws: ServerSocket, who: Exclude<Attachment, { role: "refused" }>, data: ArrayBuffer): Promise<void> {
    // A player sends its own car, one packet at a time (a bundle is a relay's); a spectator has none
    if (who.peerId === undefined || isBundle(data) || (who.role === "guest" && who.watch)) return;
    let memory = this.stateInfo.get(ws);
    if (!memory) {
      memory = new StateInfoMemory();
      this.stateInfo.set(ws, memory);
    }
    const decoded = decodeState(data, memory);
    if (!decoded.ok) return;
    const pkt = sanitizePacket(decoded.packet);
    if (!pkt) return;
    const own = pkt.peerId === who.peerId;
    const hostsAi = who.role === "host" && isRoomAiId(pkt.peerId) && AI_ID_RE.test(pkt.peerId);
    if ((!own && !hostsAi) || !this.withinStateRate(ws, "state", who.role === "host")) return;
    // The room's car rule, as on the host: a car it doesn't allow never reaches the others
    if (!this.carRule) await this.loadRoomState();
    const rule = this.carRule;
    if (rule && (!isVehicleAllowed(pkt.vehicle, rule, { allowUnspecified: true }) || (own && !isVehicleAllowed(who.vehicle, rule, { allowUnspecified: true })))) return;
    if (decoded.info) memory.set(pkt.peerId, decoded.info);
    this.relayed.put(ws, pkt, decoded.info !== undefined);
    if (this.schedule === "inline") this.flushRelay();
    else this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushDue || this.schedule === "inline") return;
    this.flushDue = true;
    this.schedule(() => this.flushRelay(), Math.max(0, this.lastFlushMs + SERVER_RELAY_INTERVAL_MS - this.now()));
  }

  /** A relay tick: every player gets the others' newest states in one bundle. Public for the tests, which run the ticks */
  flushRelay(): void {
    this.flushDue = false;
    this.lastFlushMs = this.now();
    if (this.relayed.size === 0) return;
    const players = this.playerSockets().filter((ws) => {
      const a = attachmentOf(ws);
      return a !== null && a.role !== "refused" && a.peerId !== undefined;
    });
    this.relayed.flush(players, (ws, bundle) => {
      try {
        ws.send(bundle);
      } catch {
        // The socket closed meanwhile
      }
    });
  }

  /** A clock ping or pong between players of a server-relayed room: passed on as it came (to `to` alone when it names one) */
  private relayClock(ws: ServerSocket, who: Exclude<Attachment, { role: "refused" }>, data: Record<string, unknown>): void {
    if (who.peerId === undefined || data.from !== who.peerId || !this.withinStateRate(ws, "clock", false)) return;
    const msg = sanitizeControl(data.ctl);
    if (!msg || (msg.type !== "ping" && msg.type !== "pong")) return;
    const to = typeof data.to === "string" && PEER_ID_RE.test(data.to) ? data.to : undefined;
    const text = JSON.stringify(to ? { ctl: msg, from: who.peerId, to } : { ctl: msg, from: who.peerId });
    for (const other of this.playerSockets(undefined, true)) {
      if (other === ws) continue;
      const a = attachmentOf(other);
      if (!a || a.role === "refused" || a.peerId === undefined || (to !== undefined && a.peerId !== to)) continue;
      try {
        other.send(text);
      } catch {
        // The socket closed meanwhile
      }
    }
  }

  /**
   * A control message in a room this object relays alone (its host has no WebRTC), passed on the way the host passes
   * them on over WebRTC: a guest's goes to the host, and a hello, ready, ping or pong also to the other guests
   * (GUEST_RELAYED_CONTROL; to `to` alone when it names one); the host's goes to the guests (to `to` alone). Each goes
   * under the peer id its socket joined with, read again (sanitizeControl), within its socket's budget. So no guest
   * can reach another with the lobby, a start, an abort or a refusal, or speak as anyone else
   */
  private relayControl(ws: ServerSocket, who: Exclude<Attachment, { role: "refused" }>, data: Record<string, unknown>): void {
    if (who.peerId === undefined || data.from !== who.peerId) return;
    const msg = sanitizeControl(data.ctl);
    if (!msg) return;
    const fromHost = who.role === "host";
    if (!this.withinStateRate(ws, msg.type === "ping" || msg.type === "pong" ? "clock" : "control", fromHost)) return;
    const to = typeof data.to === "string" && PEER_ID_RE.test(data.to) ? data.to : undefined;
    const text = JSON.stringify(to ? { ctl: msg, from: who.peerId, to } : { ctl: msg, from: who.peerId });
    const toGuests = fromHost || GUEST_RELAYED_CONTROL.has(msg.type);
    for (const other of this.playerSockets()) {
      if (other === ws) continue;
      const a = attachmentOf(other);
      if (!a || a.role === "refused" || a.peerId === undefined) continue;
      // The host hears every guest (as over WebRTC: a sign of life, also when addressed to another guest)
      if (a.role === "guest" && (!toGuests || (to !== undefined && a.peerId !== to))) continue;
      try {
        other.send(text);
      } catch {
        // The socket closed meanwhile
      }
    }
  }

  /** Transitions from qualifying (or lobby) to racing, sorting the grid by qualifying best laps if qualifying ran */
  private async transitionToRacing(roomState: RoomSessionState, explicitPeers: string[] | null = null): Promise<void> {
    const peers = this.activeParticipants(roomState, explicitPeers);
    const fromQualifying = roomState.phase === "qualifying";
    const qualifying = fromQualifying ? sortQualifyingTimes(peers, roomState.qualifyingLaps) : [];
    const grid = buildRaceGrid(peers, {
      gridOrder: roomState.settings.gridOrder ?? "qualifying",
      qualifyingTimes: fromQualifying ? qualifying : undefined,
      fromQualifying,
      rng: this.rng,
    });
    const sessionId = roomState.sessionId ?? crypto.randomUUID().replace(/-/g, "").slice(0, 10);
    roomState.phase = "racing";
    roomState.sessionId = sessionId;
    roomState.qualifyingEndsAt = null;
    roomState.qualifying = qualifying;
    roomState.grid = grid;
    await this.state.storage.deleteAlarm();
    await this.saveRoomState(roomState);
    this.broadcast({
      t: "phase",
      phase: "racing",
      sessionId,
      grid,
      qualifying,
      settings: roomState.settings,
      startedAt: this.now(),
    });
  }

  /** Starts a private-room qualifying session and sets the Durable Object alarm for its deadline */
  private async startQualifyingSession(
    ws: ServerSocket,
    roomState: RoomSessionState,
    explicitPeers: string[] | null = null,
    requestedSessionId?: string,
  ): Promise<void> {
    if (roomState.kind === "public") {
      send(ws, { t: "error", code: "qualifying_private_only", message: "Qualifying is only available in private rooms" });
      return;
    }
    const minutes = roomState.settings.qualifyingMinutes ?? 0;
    if (minutes <= 0) {
      send(ws, { t: "error", code: "qualifying_disabled", message: "Qualifying duration must be greater than 0" });
      return;
    }
    const peers = this.activeParticipants(roomState, explicitPeers);
    const sessionId =
      requestedSessionId && PEER_ID_RE.test(requestedSessionId)
        ? requestedSessionId.slice(0, 32)
        : crypto.randomUUID().replace(/-/g, "").slice(0, 10);
    const qualifyingEndsAt = this.now() + minutes * 60_000;
    roomState.phase = "qualifying";
    roomState.sessionId = sessionId;
    roomState.qualifyingEndsAt = qualifyingEndsAt;
    roomState.qualifyingLaps = {};
    roomState.qualifying = sortQualifyingTimes(peers, {});
    roomState.grid = [];
    await this.saveRoomState(roomState);
    await this.state.storage.setAlarm(qualifyingEndsAt);
    this.broadcast({
      t: "phase",
      phase: "qualifying",
      sessionId,
      minutes,
      qualifyingEndsAt,
      settings: roomState.settings,
      times: roomState.qualifying,
    });
  }

  /** Fires when the qualifying timer expires: sorts the race grid by valid bestLapMs and transitions to racing */
  async alarm(): Promise<void> {
    const roomState = await this.loadRoomState();
    if (roomState.phase !== "qualifying" || roomState.qualifyingEndsAt === null) return;
    if (this.now() < roomState.qualifyingEndsAt) {
      await this.state.storage.setAlarm(roomState.qualifyingEndsAt);
      return;
    }
    await this.transitionToRacing(roomState);
  }

  /** Read-only snapshot of the current room state (used in tests and diagnostics) */
  async getRoomState(): Promise<RoomSessionState> {
    return this.loadRoomState();
  }

  private withinRate(ws: ServerSocket): boolean {
    const now = this.now();
    let r = this.rates.get(ws);
    if (!r || now - r.windowStartMs >= 10_000) {
      r = { windowStartMs: now, count: 0 };
      this.rates.set(ws, r);
    }
    return ++r.count <= MAX_MESSAGES_PER_10S;
  }

  async webSocketMessage(ws: ServerSocket, message: string | ArrayBuffer): Promise<void> {
    if (message instanceof ArrayBuffer) {
      const sender = attachmentOf(ws);
      if (sender && sender.role !== "refused") await this.takeState(ws, sender, message);
      return;
    }
    if (typeof message !== "string" || message.length > MAX_MESSAGE_CHARS) return;
    const who = attachmentOf(ws);
    if (!who || who.role === "refused") return;
    // A clock ping or pong (a server-relayed room's): counted on a budget of its own, as cars' states are. In a room
    // relayed here alone, any control message (relayControl)
    if (message.startsWith('{"ctl"')) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(message);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== "object") return;
      if (await this.getServerOnly()) this.relayControl(ws, who, parsed as Record<string, unknown>);
      else this.relayClock(ws, who, parsed as Record<string, unknown>);
      return;
    }
    if (!this.withinRate(ws)) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(message);
      if (!parsed || typeof parsed !== "object") return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    switch (msg.t) {
      case "signal": {
        // Nobody offers WebRTC in a room relayed here alone (an older game's guest might)
        if (typeof msg.data !== "object" || msg.data === null || (await this.getServerOnly())) return;
        if (who.role === "guest") {
          for (const host of this.state.getWebSockets(HOST_TAG)) {
            if (attachmentOf(host)?.role !== "host") continue;
            send(host, { t: "signal", from: who.id, data: msg.data });
          }
        } else if (typeof msg.to === "string" && /^[a-f0-9]{12}$/.test(msg.to)) {
          for (const guest of this.state.getWebSockets(guestTag(msg.to))) send(guest, { t: "signal", data: msg.data });
        }
        return;
      }

      case "join": {
        if (typeof msg.peerId !== "string" || !PEER_ID_RE.test(msg.peerId)) return;
        const nextPeerId = msg.peerId;
        const reportedVehicle = asRoomVehicle(msg.vehicle) ?? who.vehicle;
        // Once a socket binds a peerId, prevent switching it mid-connection (idempotent re-send is a no-op, or updates vehicle)
        if (who.peerId !== undefined) {
          if (who.peerId !== nextPeerId) {
            send(ws, { t: "error", code: "peer_id_locked", message: "Peer ID is already bound for this connection" });
            return;
          }
          if (reportedVehicle !== who.vehicle) {
            const updated: Attachment =
              who.role === "host"
                ? { role: "host", peerId: who.peerId, ...(reportedVehicle ? { vehicle: reportedVehicle } : {}), ...protoOf(who) }
                : { role: "guest", id: who.id, peerId: who.peerId, ...(who.token ? { token: who.token } : {}), ...(reportedVehicle ? { vehicle: reportedVehicle } : {}), ...protoOf(who), ...watchOf(who) };
            ws.serializeAttachment(updated);
            const roomState = await this.loadRoomState();
            const allowed = isVehicleAllowed(reportedVehicle, roomState.settings, { allowUnspecified: true });
            const pIdx = roomState.participants.indexOf(who.peerId);
            if (!allowed && reportedVehicle) {
              if (pIdx >= 0) roomState.participants.splice(pIdx, 1);
              await this.saveRoomState(roomState);
              send(ws, classMismatchPayload(roomState.settings, reportedVehicle));
            } else if (allowed && pIdx < 0) {
              roomState.participants.push(who.peerId);
              await this.saveRoomState(roomState);
            }
          }
          return;
        }
        // Prevent hijacking any currently connected socket's peerId/id or claiming the host default id as a guest
        let taken = who.role === "guest" && nextPeerId === "host";
        const replaceable: { socket: ServerSocket; id: string; peerId: string }[] = [];
        if (!taken) {
          for (const other of this.state.getWebSockets()) {
            if (other === ws) continue;
            const oa = attachmentOf(other);
            if (!oa || oa.role === "refused") continue;
            const conflict = senderPeerId(oa) === nextPeerId || (oa.role === "guest" && oa.id === nextPeerId);
            if (!conflict) continue;
            if (who.role === "guest" && who.token && oa.role === "guest" && oa.token === who.token) {
              replaceable.push({ socket: other, id: oa.id, peerId: senderPeerId(oa) });
              continue;
            }
            taken = true;
            break;
          }
        }
        if (taken) {
          send(ws, { t: "error", code: "peer_id_taken", message: "Peer ID is already owned by another connection" });
          return;
        }
        for (const r of replaceable) {
          r.socket.serializeAttachment({ role: "refused" } satisfies Attachment);
          close(r.socket, 4001, "replaced");
        }
        const oldPeerId = senderPeerId(who);
        const updated: Attachment =
          who.role === "host"
            ? { role: "host", peerId: nextPeerId, ...(reportedVehicle ? { vehicle: reportedVehicle } : {}), ...protoOf(who) }
            : { role: "guest", id: who.id, peerId: nextPeerId, ...(who.token ? { token: who.token } : {}), ...(reportedVehicle ? { vehicle: reportedVehicle } : {}), ...protoOf(who), ...watchOf(who) };
        ws.serializeAttachment(updated);
        if (who.role === "guest" && who.token) await this.rememberGuestToken([who.id, nextPeerId], who.token);
        const roomState = await this.loadRoomState();
        for (const r of replaceable) {
          for (const staleKey of new Set([r.peerId, r.id])) {
            if (staleKey === nextPeerId || staleKey === oldPeerId) continue;
            const stillOwned = this.state.getWebSockets().some((other) => {
              const a = attachmentOf(other);
              return a !== null && a.role !== "refused" && (senderPeerId(a) === staleKey || (a.role === "guest" && a.id === staleKey));
            });
            if (!stillOwned) {
              const staleIdx = roomState.participants.indexOf(staleKey);
              if (staleIdx >= 0) roomState.participants.splice(staleIdx, 1);
            }
          }
        }
        const vehicleAllowed = isVehicleAllowed(reportedVehicle, roomState.settings, { allowUnspecified: true });
        const idx = roomState.participants.indexOf(oldPeerId);
        if (!vehicleAllowed && reportedVehicle) {
          if (idx >= 0) roomState.participants.splice(idx, 1);
          const nextIdx = roomState.participants.indexOf(nextPeerId);
          if (nextIdx >= 0) roomState.participants.splice(nextIdx, 1);
        } else if (idx >= 0) {
          if (roomState.participants.includes(nextPeerId) && oldPeerId !== nextPeerId) {
            roomState.participants.splice(idx, 1);
          } else {
            roomState.participants[idx] = nextPeerId;
          }
        } else if (!roomState.participants.includes(nextPeerId)) {
          roomState.participants.push(nextPeerId);
        }
        if (oldPeerId !== nextPeerId && roomState.qualifyingLaps[oldPeerId] !== undefined) {
          const prev = roomState.qualifyingLaps[nextPeerId];
          roomState.qualifyingLaps[nextPeerId] =
            prev === undefined ? roomState.qualifyingLaps[oldPeerId] : Math.min(prev, roomState.qualifyingLaps[oldPeerId]);
          delete roomState.qualifyingLaps[oldPeerId];
        }
        await this.saveRoomState(roomState);
        if (!vehicleAllowed && reportedVehicle) {
          send(ws, classMismatchPayload(roomState.settings, reportedVehicle));
        }
        if (replaceable.length > 0) {
          for (const host of this.state.getWebSockets(HOST_TAG)) {
            if (attachmentOf(host)?.role !== "host") continue;
            for (const r of replaceable) send(host, { t: "left", id: r.id });
          }
        }
        return;
      }

      case "vehicle": {
        const nextVehicle = asRoomVehicle(msg.vehicle);
        if (!nextVehicle) return;
        const updated: Attachment =
          who.role === "host"
            ? { ...who, vehicle: nextVehicle }
            : { ...who, vehicle: nextVehicle };
        ws.serializeAttachment(updated);
        const roomState = await this.loadRoomState();
        const pid = senderPeerId(who);
        const allowed = isVehicleAllowed(nextVehicle, roomState.settings);
        const pIdx = roomState.participants.indexOf(pid);
        if (!allowed) {
          if (pIdx >= 0) {
            roomState.participants.splice(pIdx, 1);
            await this.saveRoomState(roomState);
          }
          send(ws, classMismatchPayload(roomState.settings, nextVehicle));
        } else if (pIdx < 0) {
          roomState.participants.push(pid);
          await this.saveRoomState(roomState);
        }
        return;
      }

      case "settings": {
        if (who.role !== "host" || !msg.settings || typeof msg.settings !== "object") return;
        const roomState = await this.loadRoomState();
        const rawSettings = msg.settings as Record<string, unknown>;
        const requestedQuali = typeof rawSettings.qualifyingMinutes === "number" ? rawSettings.qualifyingMinutes : 0;
        roomState.settings = sanitizeLobbySettings({ ...roomState.settings, ...rawSettings }, roomState.kind);
        // Re-validate connected sockets against the updated carClass/vehicle rule
        for (const sock of this.state.getWebSockets()) {
          const a = attachmentOf(sock);
          if (!a || a.role === "refused" || a.vehicle === undefined) continue;
          const pid = senderPeerId(a);
          const idx = roomState.participants.indexOf(pid);
          if (!isVehicleAllowed(a.vehicle, roomState.settings)) {
            if (idx >= 0) roomState.participants.splice(idx, 1);
            send(sock, classMismatchPayload(roomState.settings, a.vehicle));
          } else if (idx < 0) {
            roomState.participants.push(pid);
          }
        }
        await this.saveRoomState(roomState);
        if (roomState.kind === "public" && requestedQuali > 0) {
          send(ws, { t: "error", code: "qualifying_private_only", message: "Qualifying is only available in private rooms" });
        }
        this.broadcast({ t: "room_state", state: roomState });
        await this.updateRelayMode();
        return;
      }

      case "start_qualifying": {
        if (who.role !== "host") return;
        const roomState = await this.loadRoomState();
        const reqId = typeof msg.sessionId === "string" ? msg.sessionId : undefined;
        await this.startQualifyingSession(ws, roomState, cleanPeerList(msg.peers), reqId);
        return;
      }

      case "start_session": {
        if (who.role !== "host") return;
        const roomState = await this.loadRoomState();
        const explicitPeers = cleanPeerList(msg.peers);
        const reqId = typeof msg.sessionId === "string" ? msg.sessionId : undefined;
        if (roomState.kind === "private" && (roomState.settings.qualifyingMinutes ?? 0) > 0) {
          await this.startQualifyingSession(ws, roomState, explicitPeers, reqId);
        } else {
          roomState.settings = sanitizeLobbySettings(roomState.settings, roomState.kind);
          await this.transitionToRacing(roomState, explicitPeers);
        }
        return;
      }

      case "start_race": {
        if (who.role !== "host") return;
        const roomState = await this.loadRoomState();
        await this.transitionToRacing(roomState, cleanPeerList(msg.peers));
        return;
      }

      case "progress":
      case "lap": {
        const roomState = await this.loadRoomState();
        if (roomState.phase !== "qualifying" || !roomState.sessionId) return;
        if (who.vehicle !== undefined && !isVehicleAllowed(who.vehicle, roomState.settings)) {
          send(ws, classMismatchPayload(roomState.settings, who.vehicle));
          return;
        }
        let bestLapMs: number | null = null;
        if (msg.t === "progress") {
          const race = sanitizeRace(msg.race);
          if (!race || race.id !== roomState.sessionId) return;
          bestLapMs = race.best;
        } else {
          if (typeof msg.sessionId !== "string" || msg.sessionId !== roomState.sessionId) return;
          bestLapMs = typeof msg.bestLapMs === "number" && Number.isFinite(msg.bestLapMs) ? msg.bestLapMs : null;
        }
        if (bestLapMs === null || bestLapMs < MIN_LAP_MS || bestLapMs > MAX_LAP_MS) return;
        const peerId = senderPeerId(who);
        if (!roomState.participants.includes(peerId)) roomState.participants.push(peerId);
        const rounded = Math.round(bestLapMs);
        const prev = roomState.qualifyingLaps[peerId];
        if (prev !== undefined && rounded >= prev) return;
        roomState.qualifyingLaps[peerId] = rounded;
        roomState.qualifying = sortQualifyingTimes(roomState.participants, roomState.qualifyingLaps);
        await this.saveRoomState(roomState);
        this.broadcast({
          t: "qualifying_update",
          sessionId: roomState.sessionId,
          qualifyingEndsAt: roomState.qualifyingEndsAt,
          times: roomState.qualifying,
        });
        return;
      }

      case "kick": {
        if (who.role !== "host") return;
        if (typeof msg.peerId !== "string" || !PEER_ID_RE.test(msg.peerId)) return;
        const target = msg.peerId;
        if (target === senderPeerId(who)) return;
        const kickedIds: string[] = [];
        const kickedKeys = new Set<string>([target]);
        const barred = new Set(await this.getBarred());
        for (const sock of this.state.getWebSockets()) {
          const a = attachmentOf(sock);
          if (!a || a.role !== "guest" || (senderPeerId(a) !== target && a.id !== target)) continue;
          kickedIds.push(a.id);
          kickedKeys.add(a.id);
          kickedKeys.add(senderPeerId(a));
          if (a.token) barred.add(a.token);
          send(sock, { t: "kicked", reason: "host_kicked" });
          sock.serializeAttachment({ role: "refused" } satisfies Attachment);
          close(sock, 4003, "kicked");
        }
        // A guest whose socket had already dropped (reconnecting, or gone for now) is barred by its token all the same
        const tokens = await this.getGuestTokens();
        if (tokens[target]) barred.add(tokens[target]);
        // A room's guests are few; the list is capped all the same
        const nextBarred = [...barred].slice(-MAX_BARRED);
        this.barredCache = nextBarred;
        await this.state.storage.put(BARRED_KEY, nextBarred);
        const roomState = await this.loadRoomState();
        roomState.participants = roomState.participants.filter((p) => !kickedKeys.has(p));
        for (const key of kickedKeys) {
          delete roomState.qualifyingLaps[key];
          this.relayed.drop(key);
        }
        if (roomState.phase === "qualifying") roomState.qualifying = sortQualifyingTimes(roomState.participants, roomState.qualifyingLaps);
        await this.saveRoomState(roomState);
        for (const host of this.state.getWebSockets(HOST_TAG)) {
          if (attachmentOf(host)?.role !== "host") continue;
          for (const id of kickedIds) send(host, { t: "left", id });
        }
        this.broadcast({ t: "room_state", state: roomState });
        await this.updateRelayMode();
        return;
      }

      case "abort": {
        if (who.role !== "host") return;
        const roomState = await this.loadRoomState();
        roomState.phase = "lobby";
        roomState.sessionId = null;
        roomState.qualifyingEndsAt = null;
        roomState.qualifyingLaps = {};
        roomState.qualifying = [];
        roomState.grid = [];
        await this.state.storage.deleteAlarm();
        await this.saveRoomState(roomState);
        this.broadcast({ t: "phase", phase: "lobby", settings: roomState.settings });
        return;
      }

      default:
        return;
    }
  }

  async webSocketClose(ws: ServerSocket, code: number): Promise<void> {
    const who = attachmentOf(ws);
    // The states of its cars not yet passed on are forgotten: one passed on after the host was told the player left
    // would read, to the host, as the player back (a guest gone would stay in its lobby until it fell silent)
    this.relayed.dropFrom(ws);
    if (who && who.role !== "refused") {
      const peerId = senderPeerId(who);
      const stillOwnedElsewhere = this.state.getWebSockets().some((other) => {
        if (other === ws) return false;
        const oa = attachmentOf(other);
        return oa !== null && oa.role !== "refused" && senderPeerId(oa) === peerId;
      });
      if (!stillOwnedElsewhere) {
        const roomState = await this.loadRoomState();
        const idx = roomState.participants.indexOf(peerId);
        if (idx >= 0) {
          roomState.participants.splice(idx, 1);
          await this.saveRoomState(roomState);
        }
      }
      if (who.role === "host" && (await this.getServerOnly())) {
        // A room relayed here alone: its guests learn the host has gone only from here (a host taking its room back on
        // a new socket has it already: then nobody is told)
        const hostStays = this.state.getWebSockets(HOST_TAG).some((other) => other !== ws && attachmentOf(other)?.role === "host");
        if (!hostStays) {
          for (const guest of this.playerSockets(ws)) if (attachmentOf(guest)?.role === "guest") send(guest, { t: "host_left" });
        }
      }
      if (who.role === "guest") {
        // With its peer id once no other socket holds it: a room relayed here alone has no WebRTC link whose end
        // tells the host the guest has gone
        const gonePeer = !stillOwnedElsewhere && who.peerId !== undefined ? { peerId: who.peerId } : {};
        for (const host of this.state.getWebSockets(HOST_TAG)) {
          if (attachmentOf(host)?.role !== "host") continue;
          send(host, { t: "left", id: who.id, ...gonePeer });
        }
      }
      await this.updateRelayMode(ws);
    }
    close(ws, code === 1005 || code === 1006 ? 1000 : code, "closed");
  }

  async webSocketError(ws: ServerSocket): Promise<void> {
    close(ws, 1011, "error");
  }
}
