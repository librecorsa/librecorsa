/**
 * Wheel force-feedback and telemetry bridge: `npm run ffb`
 *
 * A browser cannot play DirectInput force feedback, so the sim streams its steering torque here over a localhost
 * WebSocket and this script pipes it to FfbHelper.exe (scripts/ffb-bridge/FfbHelper.cs), a small DirectInput program
 * that plays a constant-force effect on the wheel, the mechanism native PC sims use. The helper
 * is compiled on first run with the C# compiler that ships with Windows (.NET Framework 4.x): nothing is downloaded.
 * On macOS the helper is FfbHelperMac (scripts/ffb-bridge/FfbHelperMac.c), which drives a Logitech RS50 or G PRO
 * (PC mode) through the base's own force stream, the way the Linux driver for these bases does; it is compiled on first
 * run with clang from the Xcode command line tools (xcode-select --install), and its cap defaults to 35 % there.
 *
 *   npm run ffb                     drive the first force-feedback wheel
 *   npm run ffb -- --list           list game controllers and their force-feedback support
 *   npm run ffb -- --info           each force-feedback device's axes and constant-force support
 *   npm run ffb -- --device "R9"    pick the wheel by (part of) its name
 *   npm run ffb -- --max 0.6        cap the output at 60 % of the strength set in the wheel's own software
 *                                   (or FFB_MAX=0.6 npm run ffb; on macOS the cap is 0.35 unless one is given)
 *   npm run ffb -- --dry-run        no wheel: log what would be sent (checks the sim → bridge → helper pipeline)
 *   npm run ffb -- --direction 0    if Test direction moves nothing: the other DirectInput direction convention
 *                                   (if it pulls left first, turn on Invert in the game instead: see FfbHelper.cs)
 *   npm run ffb -- --telemetry-only no force feedback: relay telemetry only
 *
 * Force feedback needs Windows, or macOS with a Logitech RS50 / G PRO. The bridge opens the wheel only while the game
 * sends force through it, and lets it go a few seconds after that stops, so a bridge kept running for telemetry never
 * holds a wheel the page drives over WebHID. Without a usable wheel (none found, or it refused the effect) the bridge
 * keeps running and relays telemetry only; on Linux it always runs that way. On macOS the terminal that runs it may
 * need Input Monitoring (System Settings → Privacy & Security) before it may open the wheel.
 *
 * Then turn on Force feedback in the game's Settings → Force feedback (the bridge takes over whenever Force feedback →
 * Connection → Browser connection is off, or can't drive the wheel). Only pages served from this PC may connect (any
 * other page could otherwise move your wheel); allow a deployed copy with FFB_ALLOW_ORIGIN=https://your.site
 * (comma-separated; a trailing slash, quotes or upper case are fine). The desktop app runs this same relay itself
 * (launcher/ffbrelay.go), so its players need neither Node nor a terminal.
 * Telemetry: the sim's dashboard packets ({ t: "tel", port, d }) are relayed as UDP to 127.0.0.1:port; FFB_TELEMETRY_HOST
 * set to a LAN address (10.x, 172.16-31.x, 192.168.x) sends them to a tablet or PC on the same network instead.
 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { createHash } from "node:crypto";
import { createSocket, type Socket } from "node:dgram";
import { dirname, join, resolve } from "node:path";
import type { Duplex } from "node:stream";
import {
  BRIDGE_PORT,
  bridgeStatus,
  describeAllowed,
  HELPER_RETRY_MS,
  helperLineOf,
  isOptionalPropertyNote,
  isReleaseMessage,
  mayStartHelper,
  normaliseOrigin,
  originAllowed,
  parseAllowedOrigins,
  shouldRelease,
  TELEMETRY_ONLY_MESSAGE,
  TEST_HOLD_MS,
  type BridgeStatus,
  type HelperStatus,
} from "./bridge-core";

const PORT = Number(process.env.FFB_PORT ?? BRIDGE_PORT);
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
const HELPER_SRC = resolve(process.cwd(), isMac ? "scripts/ffb-bridge/FfbHelperMac.c" : "scripts/ffb-bridge/FfbHelper.cs");
const HELPER_EXE = resolve(process.cwd(), isMac ? "scripts/ffb-bridge/bin/FfbHelperMac" : "scripts/ffb-bridge/bin/FfbHelper.exe");
/** The helper's cap on macOS when neither --max nor FFB_MAX gives one: a new driver for direct-drive bases starts gently */
const MAC_DEFAULT_MAX = "0.35";
const ALLOW = parseAllowedOrigins(process.env.FFB_ALLOW_ORIGIN);
for (const bad of ALLOW.rejected) console.warn(`FFB_ALLOW_ORIGIN: "${bad}" is not a web address (such as https://librecorsa.org); left out.`);

/** Telemetry UDP destination: 127.0.0.1, or a private LAN IPv4 from FFB_TELEMETRY_HOST (anything else is ignored) */
function telemetryHost(): string {
  const raw = (process.env.FFB_TELEMETRY_HOST ?? "").trim();
  if (!raw) return "127.0.0.1";
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (m) {
    const [a, b, c, d] = m.slice(1).map(Number);
    const priv = a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
    if (priv && [a, b, c, d].every((n) => n <= 255)) return raw;
  }
  console.warn(`FFB_TELEMETRY_HOST=${raw} is not a private LAN IPv4 address (10.x, 172.16-31.x, 192.168.x); telemetry stays on 127.0.0.1.`);
  return "127.0.0.1";
}
const TELEMETRY_HOST = telemetryHost();

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Compiles FfbHelperMac with clang from the Xcode command line tools */
function buildMacHelper(): void {
  mkdirSync(dirname(HELPER_EXE), { recursive: true });
  console.log("Building FfbHelperMac …");
  const r = spawnSync(
    "clang",
    ["-O2", "-Wall", HELPER_SRC, "-o", HELPER_EXE, "-framework", "IOKit", "-framework", "CoreFoundation"],
    { encoding: "utf8" }
  );
  if (r.error) fail("clang was not found: install the Xcode command line tools (xcode-select --install), then run npm run ffb again.");
  if (r.status !== 0) fail(`Building the force-feedback helper failed:\n${r.stdout}${r.stderr}`);
}

/** Compiles the helper (FfbHelper.exe, or FfbHelperMac on macOS) when it is missing or older than its source */
function ensureHelper(): void {
  if (existsSync(HELPER_EXE) && statSync(HELPER_EXE).mtimeMs >= statSync(HELPER_SRC).mtimeMs) return;
  if (isMac) return buildMacHelper();
  const windir = process.env.WINDIR ?? "C:\\Windows";
  const csc = [
    join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ].find((p) => existsSync(p));
  if (!csc) fail("The .NET Framework 4 C# compiler (csc.exe) was not found; it ships with Windows 10 / 11.");
  mkdirSync(dirname(HELPER_EXE), { recursive: true });
  console.log("Building FfbHelper.exe …");
  const r = spawnSync(csc, ["-nologo", "-optimize+", "-target:exe", `-out:${HELPER_EXE}`, HELPER_SRC], { encoding: "utf8" });
  if (r.status !== 0) {
    const out = `${r.stdout}${r.stderr}`;
    if (out.includes("CS0016") && existsSync(HELPER_EXE)) {
      console.warn("Note: FfbHelper.exe is currently in use by a running bridge instance; using existing binary until restarted.");
      return;
    }
    fail(`Building the force-feedback helper failed:\n${out}`);
  }
}

// ---- Minimal WebSocket server (RFC 6455): text frames in, text frames out

function wsFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const n = payload.length;
  const head = n < 126 ? Buffer.from([0x81, n]) : Buffer.from([0x81, 126, n >> 8, n & 0xff]);
  return Buffer.concat([head, payload]);
}

/** Splits buffered client frames; returns the unconsumed tail */
function readFrames(buf: Buffer, onFrame: (opcode: number, payload: Buffer) => void): Buffer {
  while (buf.length >= 2) {
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) break;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) break;
      len = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    if (!masked || len > 65536) {
      onFrame(0x8, Buffer.alloc(0)); // clients must mask; oversized frames are not ours: close
      return Buffer.alloc(0);
    }
    const total = offset + 4 + len;
    if (buf.length < total) break;
    const mask = buf.subarray(offset, offset + 4);
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) payload[i] = buf[offset + 4 + i] ^ mask[i & 3];
    onFrame(opcode, payload);
    buf = buf.subarray(total);
  }
  return buf;
}

// ---- Main

const args = process.argv.slice(2);

if (args.includes("--list") || args.includes("--info")) {
  if (!isWindows) {
    fail(
      isMac
        ? "Listing wheels uses DirectInput and runs on Windows only. On macOS the bridge drives a Logitech RS50 or G PRO in PC mode."
        : "Listing wheels uses DirectInput and runs on Windows only."
    );
  }
  ensureHelper();
  const r = spawnSync(HELPER_EXE, [args.includes("--info") ? "--info" : "--list"], { stdio: "inherit" });
  process.exit(r.status ?? 0);
}

/** Windows drives any DirectInput wheel; macOS a Logitech RS50 / G PRO (FfbHelperMac.c); elsewhere telemetry only */
const TEST_HELPER_SCRIPT = process.env.FFB_TEST_HELPER_SCRIPT?.trim() || "";
const forceCapable = isWindows || isMac || Boolean(TEST_HELPER_SCRIPT);
const telemetryOnly = args.includes("--telemetry-only") || !forceCapable;
if (!forceCapable) console.log("Force feedback through the bridge needs Windows, or macOS with a Logitech RS50 / G PRO; relaying telemetry only.");

/** The helper's options: the bridge's own, with --max from FFB_MAX when not given (on macOS MAC_DEFAULT_MAX when neither is) */
function helperArgs(): string[] {
  if (args.includes("--max")) return args;
  const max = process.env.FFB_MAX?.trim() || (isMac ? MAC_DEFAULT_MAX : "");
  return max ? [...args, "--max", max] : args;
}

// Built now, so a build error shows at start rather than at the first force
if (!telemetryOnly && !TEST_HELPER_SCRIPT) ensureHelper();

/** Before the page sends force (or after the wheel was let go): the browser shows "waiting for the wheel" */
const WAITING: HelperStatus = { ok: false, device: null, axes: 0, error: null };
let status: BridgeStatus = bridgeStatus(telemetryOnly ? { ok: false, device: null, axes: 0, error: TELEMETRY_ONLY_MESSAGE } : WAITING);
let client: Duplex | null = null;
let shuttingDown = false;
/**
 * When the helper last failed to drive the wheel (none found, another program holds it, it refused the effect, it
 * crashed): the next force tries again once HELPER_RETRY_MS has passed, so closing the other program is enough
 */
let helperFailedAtMs = -Infinity;
let helper: ChildProcessWithoutNullStreams | null = null;
/** The helper being stopped because the page stopped sending force: its exit lets go of the wheel, it is not a failure */
let releasing: ChildProcessWithoutNullStreams | null = null;
let lastForceMs = 0;
/** A direction test holds the wheel until then, though the page sends no force on the setup screen */
let testHoldUntilMs = 0;
/** A direction test pressed while the helper was letting go of the wheel: played once it has, by a new helper */
let testAfterRelease: string | null = null;

function setStatus(next: HelperStatus) {
  status = bridgeStatus(next);
  client?.write(wsFrame(JSON.stringify({ type: "status", host: "node", ...status })));
}

/** The helper exited: let go of the wheel after an idle stop, or wait to try again after a failure */
function helperExited(h: ChildProcessWithoutNullStreams, why: string) {
  if (helper !== h) return;
  helper = null;
  if (shuttingDown) process.exit(0);
  if (releasing === h) {
    releasing = null;
    setStatus(WAITING);
    console.log("Let go of the wheel: no force from the page. It opens again with the next one.");
    if (testAfterRelease !== null) {
      const line = testAfterRelease;
      testAfterRelease = null;
      startHelper(true);
      toHelper(line);
    }
    return;
  }
  helperFailedAtMs = Date.now();
  // The helper's own reason when it gave one (busy, no wheel, refused): the game words it from its code
  if (status.ok || !status.error || status.code === "opening") {
    setStatus({ ok: false, device: null, axes: 0, error: "The bridge's wheel helper stopped" });
  }
  console.log(
    `Force-feedback helper ${why}: no force feedback for now. Telemetry still goes out; the wheel is tried again ` +
      `${HELPER_RETRY_MS / 1000} s from now if the game still sends force. Ctrl+C to stop.`
  );
}

/** Opens the wheel: the helper starts on the first force (or direction test) the page sends, never before */
function startHelper(test: boolean) {
  if (helper || telemetryOnly || shuttingDown || !mayStartHelper(Date.now(), helperFailedAtMs, test)) return;
  const h = TEST_HELPER_SCRIPT
    ? spawn(process.execPath, [TEST_HELPER_SCRIPT], { windowsHide: true })
    : spawn(HELPER_EXE, helperArgs(), { windowsHide: true });
  helper = h;
  setStatus({ ok: false, device: null, axes: 0, error: "Opening the wheel" });
  // A force write that lands after the helper died but before its "exit" raises EPIPE here; "exit" handles the rest
  h.stdin.on("error", () => {});
  let helperOut = "";
  h.stdout.setEncoding("utf8");
  h.stdout.on("data", (chunk: string) => {
    helperOut += chunk;
    let nl: number;
    while ((nl = helperOut.indexOf("\n")) >= 0) {
      const line = helperOut.slice(0, nl).trim();
      helperOut = helperOut.slice(nl + 1);
      if (line.startsWith("STATUS ")) {
        let next: HelperStatus;
        try {
          next = JSON.parse(line.slice(7)) as HelperStatus;
        } catch {
          continue;
        }
        setStatus(next);
        console.log(status.ok ? `Wheel: ${status.device}` : `Wheel: ${status.error}`);
      } else if (line.startsWith("LOG ")) {
        const msg = line.slice(4);
        // An optional property the wheel refused (its centring spring, its gain): the wheel still takes force. A note
        // here only; the game shows the wheel as driven (some Simagic drivers answer the autocentre property with
        // ERROR_BUSY although nothing else holds the wheel)
        console.log(isOptionalPropertyNote(msg) ? `Note: ${msg}` : msg);
      } else if (line) {
        console.log(line);
      }
    }
  });
  h.stderr.pipe(process.stderr);
  h.on("exit", (code) => helperExited(h, `exited (${code ?? "signal"})`));
  h.on("error", (e) => helperExited(h, `failed to start (${e.message})`));
}

const toHelper = (line: string) => {
  if (helper && helper.stdin.writable) helper.stdin.write(`${line}\n`);
};

/** Immediately tells the active helper to quit ("Q") so it lets go of DirectInput / the wheel */
function releaseHelper() {
  if (!helper || releasing === helper) return;
  const h = helper;
  releasing = h;
  testHoldUntilMs = 0;
  lastForceMs = 0;
  toHelper("Q");
  setTimeout(() => {
    if (helper === h) h.kill();
  }, 1000).unref();
}

// Lets go of the wheel once the page has sent no force for HELPER_IDLE_MS
if (!telemetryOnly) {
  setInterval(() => {
    if (!helper || releasing === helper || !shouldRelease(Date.now(), lastForceMs, testHoldUntilMs)) return;
    releaseHelper();
  }, 500).unref();
}

// ---- Telemetry out: one browser packet → one UDP datagram

const TEL_MAX_BYTES = 8 * 1024;
const TEL_RATE_PER_S = 120;
let telSocket: Socket | null = null;
let telLogged = false;
let telErrLogged = false;
/** Token bucket: refills at TEL_RATE_PER_S, holds at most one second of datagrams */
let telTokens = TEL_RATE_PER_S;
let telLastMs = Date.now();

function telemetrySocket(): Socket {
  if (!telSocket) {
    telSocket = createSocket("udp4");
    telSocket.on("error", (e) => {
      if (!telErrLogged) console.warn(`Telemetry socket: ${e.message}`);
      telErrLogged = true;
    });
    process.once("exit", () => telSocket?.close());
  }
  return telSocket;
}

function sendTelemetry(port: unknown, d: unknown) {
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1024 || port > 65535) return;
  if (typeof d !== "object" || d === null) return;
  const body = Buffer.from(JSON.stringify(d), "utf8");
  if (body.length > TEL_MAX_BYTES) return;

  const now = Date.now();
  telTokens = Math.min(TEL_RATE_PER_S, telTokens + ((now - telLastMs) / 1000) * TEL_RATE_PER_S);
  telLastMs = now;
  if (telTokens < 1) return;
  telTokens -= 1;

  if (!telLogged) {
    telLogged = true;
    console.log(`Telemetry → udp://${TELEMETRY_HOST}:${port}`);
  }
  telemetrySocket().send(body, port, TELEMETRY_HOST);
}

/** One browser message → one helper line, or one telemetry datagram */
function onMessage(text: string) {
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
    lastForceMs = Date.now();
    startHelper(false);
  } else if (msg.t === "test") {
    testHoldUntilMs = Date.now() + TEST_HOLD_MS;
    startHelper(true);
  }
  const line = helperLineOf(msg);
  if (line !== null && msg.t === "test" && helper !== null && releasing === helper) testAfterRelease = line;
  else if (line !== null) toHelper(line);
  else if (msg.t === "tel") sendTelemetry(msg.port, msg.d);
}

const server = createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ bridge: "librecorsa-ffb", port: PORT, ...status }));
});

server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
  const key = req.headers["sec-websocket-key"];
  if (!key || !originAllowed(req.headers.origin, ALLOW.origins)) {
    const asked = req.headers.origin ? normaliseOrigin(req.headers.origin) : null;
    console.log(
      `Refused a connection from ${req.headers.origin ?? "a page that gave no origin"}: the bridge takes ${describeAllowed(ALLOW.origins)}.` +
        (asked ? ` To allow it, start the bridge with FFB_ALLOW_ORIGIN=${asked} (the game's Settings → Force feedback shows the command for your terminal).` : "")
    );
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);

  // One sim at a time: a new tab takes over, and the old one is told so it does not reconnect and take it back
  if (client) {
    client.write(wsFrame(JSON.stringify({ type: "replaced" })));
    client.end(Buffer.from([0x88, 0]));
  }
  client = socket;
  console.log(`Sim connected (${req.headers.origin}).`);
  socket.write(wsFrame(JSON.stringify({ type: "status", host: "node", ...status })));

  let pending: Buffer = Buffer.alloc(0);
  socket.on("data", (chunk: Buffer) => {
    pending = readFrames(Buffer.concat([pending, chunk]), (opcode, payload) => {
      if (opcode === 0x1) onMessage(payload.toString("utf8"));
      else if (opcode === 0x9) socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
      else if (opcode === 0x8) socket.end(Buffer.from([0x88, 0]));
    });
  });
  const onGone = () => {
    if (client !== socket) return;
    client = null;
    toHelper("Z");
    console.log("Sim disconnected.");
  };
  socket.on("close", onGone);
  socket.on("error", onGone);
});

server.on("error", (e: NodeJS.ErrnoException) => {
  fail(
    e.code === "EADDRINUSE"
      ? `Port ${PORT} is in use: is the bridge already running? The LibreCorsa desktop app runs it too, so with the app open there is no need for this one.`
      : String(e)
  );
});
server.listen(PORT, "127.0.0.1", () => {
  console.log(
    telemetryOnly
      ? `Telemetry bridge on ws://127.0.0.1:${PORT}. Turn on Telemetry out in the game's Settings → Profile and data → Data. Ctrl+C to stop.`
      : `Force-feedback bridge on ws://127.0.0.1:${PORT}. Turn on Force feedback in the game's Settings → Force feedback; with ` +
          `Force feedback → Connection → Browser connection off (or unable to drive your wheel) the force comes here. The ` +
          `bridge opens the wheel when the game sends force through it, and lets it go when that stops. Ctrl+C to stop.`
  );
  console.log(`Pages it takes: ${describeAllowed(ALLOW.origins)}.`);
});

const shutdown = () => {
  shuttingDown = true;
  if (!helper) process.exit(0);
  toHelper("Q");
  setTimeout(() => process.exit(0), 600).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
