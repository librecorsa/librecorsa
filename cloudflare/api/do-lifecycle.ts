/**
 * Shared lifecycle helpers for Cloudflare Durable Objects (`RoomServer`, `RaceServer`, `PresenceCounter`):
 * - `RelayFlushScheduler`: cancellable relay flush timer supporting default `setTimeout`, custom test/benchmark
 *   schedulers, and `"inline"` test mode.
 * - `SocketCleanupGuard`: idempotent per-socket teardown guard backed by a `WeakSet` so `webSocketError` followed by
 *   `webSocketClose` never duplicates cleanup.
 * - `safeClose` / `normalizeCloseCode`: best-effort WebSocket close helpers.
 */
import type { ServerSocket } from "./types";

export type FlushScheduleOption = ((run: () => void, ms: number) => void) | "inline";

/**
 * Cancellable scheduler for bundled state-relay flushes.
 * Works with the default `setTimeout` timer, custom callback schedulers (tests/benchmarks), and `"inline"` mode.
 */
export class RelayFlushScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = false;
  private lastFlushMs = -Infinity;
  private generation = 0;

  constructor(private readonly custom?: FlushScheduleOption) {}

  get isInline(): boolean {
    return this.custom === "inline";
  }

  get isScheduled(): boolean {
    return this.due;
  }

  /** Schedules `run` once for `intervalMs` after the last flush, unless one is already pending or mode is `"inline"`. */
  schedule(nowMs: number, intervalMs: number, run: () => void): void {
    if (this.due || this.custom === "inline") return;
    this.due = true;
    const delayMs = Math.max(0, this.lastFlushMs + intervalMs - nowMs);
    const gen = this.generation;
    const fire = () => {
      if (this.generation !== gen) return;
      this.timer = null;
      this.due = false;
      run();
    };
    if (typeof this.custom === "function") {
      this.custom(fire, delayMs);
    } else {
      this.timer = setTimeout(fire, delayMs);
    }
  }

  /** Marks a flush as starting now, cancelling any previously pending timer and recording `nowMs`. */
  markFlushed(nowMs: number): void {
    this.cancel();
    this.lastFlushMs = nowMs;
  }

  /** Cancels any pending `setTimeout` handle and invalidates queued callbacks from custom schedulers. */
  cancel(): void {
    this.generation++;
    this.due = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

/**
 * Tracks sockets whose disconnect teardown has already been claimed so `webSocketError` followed by
 * `webSocketClose` runs cleanup at most once per socket.
 */
export class SocketCleanupGuard {
  private readonly cleaned = new WeakSet<ServerSocket>();

  /** Returns `true` the first time `ws` is claimed for teardown, and `false` on subsequent calls. */
  claim(ws: ServerSocket): boolean {
    if (this.cleaned.has(ws)) return false;
    this.cleaned.add(ws);
    return true;
  }

  /** Marks `ws` as already cleaned (e.g. after synchronous replacement, kick, or room shutdown). */
  markCleaned(ws: ServerSocket): void {
    this.cleaned.add(ws);
  }
}

export function normalizeCloseCode(code: number): number {
  return code === 1005 || code === 1006 ? 1000 : code;
}

export function safeClose(ws: ServerSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closed
  }
}
