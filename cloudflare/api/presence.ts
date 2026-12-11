/**
 * The live count: how many tabs have the game (/play) open and in view right now. One object counts them all:
 *   GET   with Upgrade: websocket   a tab's connection (src/lib/net/live-heartbeat.ts)
 *   POST  a heartbeat               -> 204 (the game before the connection: one a minute per tab in view)
 *   GET   the count                 -> { live }
 *
 * A tab in view holds one connection open and sends "ping" on it every half minute; hidden, it sends nothing. The
 * runtime answers each ping with "pong" itself (setWebSocketAutoResponse) and notes when, without waking this object,
 * so the pings cost next to nothing, and a tab is one request for as long as it stays open, where a heartbeat was
 * one a minute through the Worker and this object. A connection pinged (or opened) within the last LIVE_WINDOW_MS is
 * a tab in view. One silent for IDLE_CLOSE_MS is closed: a tab hidden that long opens a new one when it is shown.
 *
 * Nothing about who is connected is kept: no address, no id, only when each connection opened. The heartbeats of the
 * game from before the connections are kept as before, their arrival times in memory, and counted with them. The
 * Worker limits how often one address may connect or beat (LIVE_LIMIT) before either gets here.
 *
 * An idle object can be put to sleep after about ten seconds, and its memory goes with it; a pending timer keeps it
 * awake. So while any heartbeat is still within the minute, a timer runs until it has passed. The connections don't
 * need it: the runtime keeps them, and their open and ping times, while the object sleeps.
 */
import { normalizeCloseCode, safeClose, SocketCleanupGuard } from "./do-lifecycle";
import { workers, type DurableObjectState, type Env, type ServerSocket } from "./types";

/** Each tab in view beats once in this long (ms): the heartbeats of the last such window are the tabs */
export const LIVE_WINDOW_MS = 60_000;
/** A tab in view pings its connection this often (ms): two in each window, so one late timer never drops it */
export const LIVE_PING_MS = 30_000;
/** What a tab sends, and what the runtime answers */
export const LIVE_PING = "ping";
export const LIVE_PONG = "pong";
/** A connection silent this long (ms) is closed: a tab hidden for a while, or one gone without a word */
export const IDLE_CLOSE_MS = 30 * 60_000;
/** More connections than this are refused (the tab beats instead): the object's memory stays bounded */
export const MAX_SOCKETS = 30_000;
/** More heartbeats than this in a minute are not kept (memory stays bounded whatever arrives) */
const MAX_BEATS = 200_000;

/** What each connection carries: when it opened (ms), or was last pinged where the runtime doesn't answer pings */
type Heard = { at: number };

export class PresenceCounter {
  /** Arrival times (ms) of the heartbeats within the window, oldest first */
  private beats: number[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly cleanupGuard = new SocketCleanupGuard();
  private alarmScheduledAt: number | null = null;

  constructor(
    private readonly state: DurableObjectState,
    _env: Env,
    /** Replaced in tests */
    private readonly now: () => number = Date.now,
  ) {
    if (typeof workers.WebSocketRequestResponsePair === "function") {
      state.setWebSocketAutoResponse(new workers.WebSocketRequestResponsePair(LIVE_PING, LIVE_PONG));
    }
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      if (this.state.getWebSockets().length >= MAX_SOCKETS) {
        // Room made by closing the idle ones, if there are any; count active non-closed sockets directly
        // because Workers does not decrement getWebSockets().length synchronously after ws.close()
        const { active } = this.sockets();
        if (active >= MAX_SOCKETS) return new Response("Full", { status: 503 });
      }
      const pair = new workers.WebSocketPair();
      this.connect(pair[1]);
      await this.ensureIdleAlarm(this.now() + IDLE_CLOSE_MS);
      return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
    }
    if (request.method === "POST") {
      this.beat();
      return new Response(null, { status: 204 });
    }
    if (request.method === "GET") return Response.json({ live: this.count() });
    return new Response("Method not allowed", { status: 405 });
  }

  /** A tab's connection, open now: it counts at once, before its first ping */
  connect(ws: ServerSocket): void {
    this.state.acceptWebSocket(ws);
    ws.serializeAttachment({ at: this.now() } satisfies Heard);
    void this.ensureIdleAlarm(this.now() + IDLE_CLOSE_MS);
  }

  /** One heartbeat, now */
  beat(): void {
    this.prune();
    if (this.beats.length < MAX_BEATS) this.beats.push(this.now());
    this.keepAwake();
  }

  /** Tabs in view: the connections pinged in the last window, and the heartbeats of the last window */
  count(): number {
    this.prune();
    return this.sockets().live + this.beats.length;
  }

  /**
   * Sweeps connections silent for IDLE_CLOSE_MS, returning how many are in view (`live`), how many remain active
   * (`active`), and the earliest timestamp when an active socket could become idle (`nextIdleAt`).
   */
  private sockets(): { live: number; active: number; nextIdleAt: number | null } {
    const now = this.now();
    let live = 0;
    let active = 0;
    let nextIdleAt: number | null = null;
    for (const ws of this.state.getWebSockets()) {
      if (ws.readyState >= 2) continue;
      const heardAt = this.lastHeard(ws);
      const silent = now - heardAt;
      if (silent >= IDLE_CLOSE_MS) {
        this.cleanupGuard.markCleaned(ws);
        safeClose(ws, 1000, "idle");
        continue;
      }
      active++;
      if (silent < LIVE_WINDOW_MS) live++;
      const idleAt = heardAt + IDLE_CLOSE_MS;
      if (nextIdleAt === null || idleAt < nextIdleAt) nextIdleAt = idleAt;
    }
    return { live, active, nextIdleAt };
  }

  private async ensureIdleAlarm(targetMs: number): Promise<void> {
    if (this.alarmScheduledAt !== null && this.alarmScheduledAt <= targetMs) return;
    const existing = this.state.storage.getAlarm ? await this.state.storage.getAlarm() : null;
    if (existing !== null && existing <= targetMs) {
      this.alarmScheduledAt = existing;
      return;
    }
    this.alarmScheduledAt = targetMs;
    await this.state.storage.setAlarm(targetMs);
  }

  /** Sweeps idle connections and reschedules only while active sockets remain */
  async alarm(): Promise<void> {
    this.alarmScheduledAt = null;
    const { active, nextIdleAt } = this.sockets();
    if (active === 0 || nextIdleAt === null) {
      await this.state.storage.deleteAlarm();
      return;
    }
    this.alarmScheduledAt = nextIdleAt;
    await this.state.storage.setAlarm(nextIdleAt);
  }

  /** When this connection was last heard from (ms): its last ping the runtime answered, else when it opened */
  private lastHeard(ws: ServerSocket): number {
    const heard = (ws.deserializeAttachment() as Heard | null)?.at;
    const pinged = this.state.getWebSocketAutoResponseTimestamp?.(ws)?.getTime();
    return Math.max(typeof heard === "number" ? heard : 0, typeof pinged === "number" ? pinged : 0);
  }

  /**
   * A message the runtime didn't answer itself: a ping where there is no automatic answer (local development, the
   * checks) is answered here and counts as heard from. Anything else is ignored.
   */
  async webSocketMessage(ws: ServerSocket, message: string | ArrayBuffer): Promise<void> {
    if (message !== LIVE_PING) return;
    ws.serializeAttachment({ at: this.now() } satisfies Heard);
    try {
      ws.send(LIVE_PONG);
    } catch {
      // Gone already
    }
  }

  async webSocketClose(ws: ServerSocket, code: number): Promise<void> {
    await this.handleDisconnect(ws, normalizeCloseCode(code), "closed");
  }

  async webSocketError(ws: ServerSocket): Promise<void> {
    await this.handleDisconnect(ws, 1011, "error");
  }

  private async handleDisconnect(ws: ServerSocket, code: number, reason: string): Promise<void> {
    safeClose(ws, code, reason);
    if (!this.cleanupGuard.claim(ws)) return;
    const anyOpen = this.state.getWebSockets().some((other) => other !== ws && other.readyState < 2);
    if (!anyOpen) {
      this.alarmScheduledAt = null;
      await this.state.storage.deleteAlarm();
    }
  }

  private prune(): void {
    const from = this.now() - LIVE_WINDOW_MS;
    let i = 0;
    while (i < this.beats.length && this.beats[i] <= from) i++;
    if (i > 0) this.beats.splice(0, i);
  }

  /** Until the last heartbeat has left the window, a timer keeps the object (and so the count) in memory */
  private keepAwake(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.prune();
      if (this.beats.length > 0) this.keepAwake();
    }, LIVE_WINDOW_MS + 1_000);
  }

  /** Stops the timer (tests) */
  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
