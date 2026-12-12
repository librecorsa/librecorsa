/**
 * The force-feedback bridge's rules, free of sockets and processes: which pages may connect, what a line from the wheel
 * helper (FfbHelper.cs) means, and the status the page is sent. `npm run ffb` (ffb-bridge.ts) runs on them, the
 * desktop app's relay (launcher/ffbrelay.go) follows the same rules and protocol, and
 * scripts/verify/verify-ffb-bridge.ts checks them.
 */

/** The port the game looks for the bridge on (src/lib/input/wheel-ffb.ts FFB_BRIDGE_PORT) */
export const BRIDGE_PORT = 18500;

/** HRESULT_FROM_WIN32(ERROR_BUSY): DirectInput's answer when another program holds the wheel */
export const WHEEL_BUSY_HR = "0x800700AA";
/** DIERR_OTHERAPPHASPRIO, as the helper words it: another program has the wheel's force feedback */
const OTHER_APP = "another program has the wheel's force feedback";

/**
 * What the bridge says about the wheel, as a code the game puts in the player's language (setup.bridge.codes):
 * - driving: the wheel takes force
 * - waiting: no force from the game yet, or the wheel was let go after it stopped
 * - opening: the helper is opening the wheel
 * - telemetryOnly: started with --telemetry-only, or on neither Windows nor macOS: no force feedback through the bridge
 * - busy: another program holds the wheel's force feedback
 * - noWheel: no force-feedback wheel (or none matching --device)
 * - refused: the wheel took no constant-force effect
 * - lost: the wheel stopped taking force while driving (unplugged, taken); the helper retries
 * - stopped: the helper quit for another reason
 */
export type BridgeCode = "driving" | "waiting" | "opening" | "telemetryOnly" | "busy" | "noWheel" | "refused" | "lost" | "stopped";

/** A STATUS line of the helper (`STATUS {json}`) */
export interface HelperStatus {
  ok: boolean;
  device: string | null;
  axes: number;
  error: string | null;
}

/** What the page is sent: the helper's status (English `error` for older pages) and its code */
export interface BridgeStatus extends HelperStatus {
  code: BridgeCode;
}

/** The English line for the busy wheel, which older pages show as it is (newer ones show setup.bridge.codes.busy) */
export const WHEEL_BUSY_MESSAGE =
  "The wheel is busy: another program holds its force feedback (another sim, the wheel's own software, or a browser " +
  "tab driving it under Force feedback → Connection → Browser connection). Close it; the bridge tries again by itself";
export const TELEMETRY_ONLY_MESSAGE = "Telemetry only: no force feedback through the bridge";

/** The code for a status line of the helper */
export function codeOfStatus(s: HelperStatus): BridgeCode {
  if (s.ok) return "driving";
  const e = s.error ?? "";
  if (!e) return "waiting";
  if (e.includes(WHEEL_BUSY_HR) || e.includes(OTHER_APP)) return "busy";
  if (e === "Opening the wheel") return "opening";
  if (e.startsWith("No force-feedback wheel found") || e.startsWith("No force-feedback device matches")) return "noWheel";
  if (e.startsWith("No device took a force-feedback effect")) return "refused";
  if (e.startsWith("Lost the wheel")) return "lost";
  if (e.startsWith("Telemetry only")) return "telemetryOnly";
  return "stopped";
}

/** The status the page is sent for a helper status: busy worded for older pages too */
export function bridgeStatus(s: HelperStatus): BridgeStatus {
  const code = codeOfStatus(s);
  return { ...s, error: code === "busy" ? WHEEL_BUSY_MESSAGE : s.error, code };
}

/**
 * A LOG line the helper writes when the wheel refuses an optional property (the centring spring, the device gain)
 * and it carries on. Some drivers answer that with ERROR_BUSY even though the wheel then takes force (a Simagic Alpha
 * EVO refuses the autocentre property so): it is a note in the bridge's log, never a warning in the game.
 */
export function isOptionalPropertyNote(line: string): boolean {
  return line.startsWith("The wheel refused SetProperty(");
}

// ---- Origins

/**
 * An origin as a browser sends it in its Origin header (scheme://host[:port], lower case, default port left out, no
 * path or trailing slash), from what a player may type: "https://librecorsa.org/", " HTTPS://LibreCorsa.org ",
 * "librecorsa.org" (https assumed), quoted or not. Null when it can't be one.
 */
export function normaliseOrigin(raw: string): string | null {
  let s = raw.trim().replace(/^["']+|["']+$/g, "").trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    if (!u.hostname) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** FFB_ALLOW_ORIGIN (commas, semicolons or spaces between origins) as origins, and what could not be read as one */
export function parseAllowedOrigins(raw: string | undefined): { origins: string[]; rejected: string[] } {
  const origins: string[] = [];
  const rejected: string[] = [];
  for (const part of (raw ?? "").split(/[,;\s]+/)) {
    if (!part.trim()) continue;
    const o = normaliseOrigin(part);
    if (o === null) rejected.push(part.trim());
    else if (!origins.includes(o)) origins.push(o);
  }
  return { origins, rejected };
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether a page of `origin` may connect: one served from this PC, or one of `allowed` */
export function originAllowed(origin: string | undefined, allowed: readonly string[]): boolean {
  if (!origin) return false;
  const o = normaliseOrigin(origin);
  if (o === null) return false;
  if (allowed.includes(o)) return true;
  try {
    return LOOPBACK_HOSTS.has(new URL(o).hostname);
  } catch {
    return false;
  }
}

/** The pages the bridge takes, for its log: this PC's own and the allowed ones */
export function describeAllowed(allowed: readonly string[]): string {
  return ["pages on this PC (localhost, 127.0.0.1)", ...allowed].join(", ");
}

// ---- The page's messages

/** One message from the page, as a line for the helper (null: not one for it) */
export function helperLineOf(msg: unknown): string | null {
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as { t?: unknown; f?: unknown; k?: unknown; a?: unknown; s?: unknown; inv?: unknown };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  if (m.t === "f") {
    const sub = Array.isArray(m.s) && m.s.length > 0 ? " " + m.s.slice(0, 16).map((v) => num(v).toFixed(4)).join(" ") : "";
    return `F ${num(m.f).toFixed(4)} ${num(m.k).toFixed(3)} ${num(m.a).toFixed(3)}${sub}`;
  }
  if (m.t === "test") return m.inv === true ? "T -1" : "T 1";
  return null;
}

/** Whether a page message asks the bridge to let go of the wheel at once (e.g. switching to WebHID) */
export function isReleaseMessage(msg: unknown): boolean {
  return typeof msg === "object" && msg !== null && (msg as { t?: unknown }).t === "release";
}

/** After the helper failed, the next force from the page opens the wheel again once this long has passed (ms) */
export const HELPER_RETRY_MS = 10_000;
/**
 * No force from the page for this long (ms) and the helper is stopped, which lets go of the wheel: the page switched to
 * WebHID force feedback, switched force feedback off, or closed. The next force opens the wheel again
 */
export const HELPER_IDLE_MS = 3000;
/**
 * A direction test keeps the wheel open this long (ms) after the press, with no force from the page: the helper opens
 * the wheel first (it reads the test once the wheel is open), then pulls for 2.3 s
 */
export const TEST_HOLD_MS = 8000;

/**
 * Whether the helper may start now: a force waits HELPER_RETRY_MS after a failure, so a busy wheel isn't hammered, but
 * a press of Test direction tries at once (the player has just closed the other program)
 */
export const mayStartHelper = (nowMs: number, failedAtMs: number, test: boolean): boolean => test || nowMs - failedAtMs >= HELPER_RETRY_MS;

/** Whether a running helper should let go of the wheel: no force for HELPER_IDLE_MS and no direction test in hand */
export const shouldRelease = (nowMs: number, lastForceMs: number, testHoldUntilMs: number): boolean =>
  nowMs - lastForceMs >= HELPER_IDLE_MS && nowMs >= testHoldUntilMs;

/** Minimal handle to a spawned wheel helper process */
export interface BridgeHelperHandle {
  writeLine(line: string): void;
  kill(): void;
}

export interface BridgeControllerDeps {
  telemetryOnly: boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  spawnHelper: (callbacks: { onStatus: (next: HelperStatus) => void; onExit: (why: string) => void }) => BridgeHelperHandle;
  onStatus: (status: BridgeStatus) => void;
  onTelemetry?: (port: unknown, d: unknown) => void;
  onLog?: (message: string) => void;
  onShutdownExit?: () => void;
}

export interface BridgeController {
  getStatus(): BridgeStatus;
  onMessage(text: string): void;
  releaseHelper(): void;
  onIdleTick(): void;
  onClientGone(): void;
  shutdown(): void;
}

/** Before the page sends force (or after the wheel was let go): the browser shows "waiting for the wheel" */
const WAITING_STATUS: HelperStatus = { ok: false, device: null, axes: 0, error: null };

/**
 * Helper lifecycle controller shared by `scripts/ffb-bridge/ffb-bridge.ts` and `scripts/verify/verify-ffb-bridge.ts`.
 * Owns helper start, `{ t: "release" }` immediate release, idle release, 1 s kill fallback, and queued direction tests.
 */
export function createBridgeController(deps: BridgeControllerDeps): BridgeController {
  const now = deps.now ?? (() => Date.now());
  const setTimer =
    deps.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });

  let status: BridgeStatus = bridgeStatus(
    deps.telemetryOnly ? { ok: false, device: null, axes: 0, error: TELEMETRY_ONLY_MESSAGE } : WAITING_STATUS
  );
  let shuttingDown = false;
  let helperFailedAtMs = -Infinity;
  let helper: BridgeHelperHandle | null = null;
  let releasing: BridgeHelperHandle | null = null;
  let lastForceMs = 0;
  let testHoldUntilMs = 0;
  let testAfterRelease: string | null = null;

  const setStatus = (next: HelperStatus) => {
    status = bridgeStatus(next);
    deps.onStatus(status);
  };

  const toHelper = (line: string) => {
    helper?.writeLine(line);
  };

  const helperExited = (h: BridgeHelperHandle, why: string) => {
    if (helper !== h) return;
    helper = null;
    if (shuttingDown) {
      deps.onShutdownExit?.();
      return;
    }
    if (releasing === h) {
      releasing = null;
      setStatus(WAITING_STATUS);
      deps.onLog?.("Let go of the wheel: no force from the page. It opens again with the next one.");
      if (testAfterRelease !== null) {
        const line = testAfterRelease;
        testAfterRelease = null;
        startHelper(true);
        toHelper(line);
      }
      return;
    }
    helperFailedAtMs = now();
    // The helper's own reason when it gave one (busy, no wheel, refused): the game words it from its code
    if (status.ok || !status.error || status.code === "opening") {
      setStatus({ ok: false, device: null, axes: 0, error: "The bridge's wheel helper stopped" });
    }
    deps.onLog?.(
      `Force-feedback helper ${why}: no force feedback for now. Telemetry still goes out; the wheel is tried again ` +
        `${HELPER_RETRY_MS / 1000} s from now if the game still sends force. Ctrl+C to stop.`
    );
  };

  const startHelper = (test: boolean) => {
    if (helper || deps.telemetryOnly || shuttingDown || !mayStartHelper(now(), helperFailedAtMs, test)) return;
    let handle: BridgeHelperHandle | null = null;
    const h = deps.spawnHelper({
      onStatus: (next) => {
        if (helper !== handle) return;
        setStatus(next);
      },
      onExit: (why) => {
        if (handle) helperExited(handle, why);
      },
    });
    handle = h;
    helper = h;
    setStatus({ ok: false, device: null, axes: 0, error: "Opening the wheel" });
  };

  const releaseHelper = () => {
    if (!helper || releasing === helper) return;
    const h = helper;
    releasing = h;
    testHoldUntilMs = 0;
    lastForceMs = 0;
    toHelper("Q");
    setTimer(() => {
      if (helper === h) h.kill();
    }, 1000);
  };

  return {
    getStatus: () => status,
    releaseHelper,
    onIdleTick: () => {
      if (!helper || releasing === helper || !shouldRelease(now(), lastForceMs, testHoldUntilMs)) return;
      releaseHelper();
    },
    onClientGone: () => {
      toHelper("Z");
    },
    shutdown: () => {
      shuttingDown = true;
      if (!helper) {
        deps.onShutdownExit?.();
        return;
      }
      toHelper("Q");
      setTimer(() => deps.onShutdownExit?.(), 600);
    },
    onMessage: (text: string) => {
      let msg: { t?: string; port?: number; d?: unknown };
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      if (isReleaseMessage(msg)) {
        releaseHelper();
        return;
      }
      if (msg.t === "f") {
        lastForceMs = now();
        startHelper(false);
      } else if (msg.t === "test") {
        testHoldUntilMs = now() + TEST_HOLD_MS;
        startHelper(true);
      }
      const line = helperLineOf(msg);
      if (line !== null && msg.t === "test" && helper !== null && releasing === helper) testAfterRelease = line;
      else if (line !== null) toHelper(line);
      else if (msg.t === "tel") deps.onTelemetry?.(msg.port, msg.d);
    },
  };
}
