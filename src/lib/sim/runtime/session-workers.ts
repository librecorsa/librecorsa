import type { WheelFfbClient } from "@/lib/input/wheel-ffb";
import { createSimHost, type SimHost } from "./sim-host";
import { startFfbWorker, startSimWorker, type FfbWorkerHost, type WorkerTransport } from "./worker-sim-host";

/** One session owns at most one worker for TS physics or wheel output. V4 has its own transport. */
export class SessionWorkers {
  simWorker: WorkerTransport | null = null;
  simHost: SimHost | null = null;
  private wheelWorker: FfbWorkerHost | null = null;
  private simAttempted = false;
  private wheelAttempted = false;
  private closed = false;
  /** Installed once the session has built its first car. */
  onSimStart?: (host: SimHost) => void;

  constructor(
    private readonly enabled: boolean,
    private readonly v4Requested: boolean,
    private readonly v4FfbOn: boolean,
    private readonly wheel: Pick<WheelFfbClient, "attachWorker" | "stop">,
    private readonly wallNowMs: () => number
  ) {}

  get standalone(): boolean {
    return this.wheelWorker !== null && this.wheelWorker.failed === null;
  }

  select(wheelActive: boolean): void {
    if (!this.enabled || this.closed || this.simAttempted) return;
    if (!this.v4Requested || (wheelActive && !this.v4FfbOn)) {
      this.ensureSimWorker();
    } else if (!wheelActive) {
      if (this.wheelWorker) this.releaseWheel();
      this.wheelAttempted = false;
    } else if (!this.wheelAttempted) {
      this.wheelAttempted = true;
      try {
        this.wheelWorker = startFfbWorker();
        this.wheel.attachWorker(this.wheelWorker);
      } catch (reason) {
        console.warn("[sim] playing wheel feedback on the page:", reason);
      }
    }
  }

  /** Also called at the start of a legacy worker race, never for a speculative menu warm-up. */
  ensureSimWorker(): SimHost | null {
    if (!this.enabled || this.closed || this.simAttempted) return this.simHost;
    this.simAttempted = true;
    try {
      this.simWorker = startSimWorker();
    } catch (reason) {
      console.warn("[sim] worker unavailable, simulating on the page:", reason);
      this.releaseWheel();
      return null;
    }
    this.simHost = createSimHost(this.simWorker, this.wallNowMs);
    this.releaseWheel(this.simWorker);
    this.onSimStart?.(this.simHost);
    return this.simHost;
  }

  emergencyStop(): void {
    (this.wheelWorker ?? this.simWorker)?.post({ type: "ffb", op: "emergencyStop" });
  }

  private releaseWheel(next: WorkerTransport | null = null): void {
    if (this.wheelWorker) {
      this.wheel.stop();
      this.emergencyStop();
    }
    this.wheel.attachWorker(next);
    this.wheelWorker?.dispose();
    this.wheelWorker = null;
  }

  dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.releaseWheel();
    this.simHost?.dispose();
    this.simHost = null;
    this.simWorker = null;
  }
}
