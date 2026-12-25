/**
 * The force-feedback bridge's rules (scripts/ffb-bridge/bridge-core.ts), which `npm run ffb` and the desktop app's relay
 * (launcher/ffbrelay.go, checked by its Go tests) follow alike:
 *   npx tsx scripts/verify/verify-ffb-bridge.ts
 *  - FFB_ALLOW_ORIGIN as players type it (a trailing slash, quotes, upper case, no scheme) still matches the page
 *  - a wheel that refuses an optional property with ERROR_BUSY (a Simagic Alpha EVO's autocentre) is no busy wheel; a
 *    helper that fails on ERROR_BUSY is, worded without --telemetry-only and with the real menu path
 *  - the page's messages become the helper's lines, ABS and kerb levels included
 *  - the setup screen's terminal lines for PowerShell, Command Prompt and macOS/Linux, and Test direction offered
 *    whenever a bridge that can drive a wheel is connected
 *  - ABS reaches the bridge while it works (#17); a car held still (a grid before the lights, an online session's wait)
 *    and a stop (session change, reset, teleport, pause) leave no force on the wheel, on either path (#5)
 *  - the bridge itself, started with a trailing-slash FFB_ALLOW_ORIGIN, takes that page and refuses another (on a Mac or
 *    Linux it runs telemetry only, which is what it reports)
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createSocket } from "node:dgram";
import { request } from "node:http";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";
import {
  bridgeStatus,
  codeOfStatus,
  HELPER_IDLE_MS,
  HELPER_RETRY_MS,
  helperLineOf,
  httpStatusOf,
  isOptionalPropertyNote,
  mayStartHelper,
  normaliseOrigin,
  originAllowed,
  parseAllowedOrigins,
  parseBridgePort,
  parseTelemetryHost,
  shouldRelease,
  TEL_MAX_BYTES,
  telemetryPayloadOf,
  TEST_HOLD_MS,
  WHEEL_BUSY_HR,
  WHEEL_BUSY_MESSAGE,
  type BridgeHost,
  type BridgeHttpStatus,
} from "../ffb-bridge/bridge-core";
import { canTestDirection, type FfbStatus, WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import { DEFAULT_WHEEL_SETTINGS } from "../../src/lib/input/device-input";
import { WorkerFfb } from "../../src/lib/sim/runtime/worker-ffb";
import { FFB_SHAPE_KEYS, type FfbShapeSettings } from "../../src/lib/input/ffb-shaper";
import type { CarTelemetry } from "../../src/types/f1";

let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

/** A free TCP port on 127.0.0.1 */
const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => done(port));
    });
  });

/** HTTP GET / on the bridge: returns parsed JSON body */
const getHttpStatus = (port: number) =>
  new Promise<Record<string, unknown>>((done, fail) => {
    const req = request({ host: "127.0.0.1", port, path: "/", method: "GET" }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (raw += c));
      res.on("end", () => {
        try {
          done(JSON.parse(raw) as Record<string, unknown>);
        } catch (e) {
          fail(e);
        }
      });
    });
    req.on("error", fail);
    req.end();
  });

/** Builds a masked client text frame (RFC 6455) */
const maskedFrame = (text: string): Buffer => {
  const payload = Buffer.from(text, "utf8");
  const head =
    payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
  const mask = Buffer.from([1, 2, 3, 4]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([head, mask, masked]);
};

/** A WebSocket handshake from `origin`: the status code, and the first text frame's JSON when it upgraded */
const handshake = (port: number, origin: string, extra?: Buffer) =>
  new Promise<{ status: number; first: Record<string, unknown> | null }>((done, fail) => {
    const req = request({
      host: "127.0.0.1",
      port,
      headers: { Connection: "Upgrade", Upgrade: "websocket", Origin: origin, "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" },
    });
    req.on("upgrade", (_res, socket, head: Buffer) => {
      if (extra) socket.write(extra);
      // The first frame may come in the same packet as the 101 answer: Node hands it over as `head` then
      let buf = head;
      const frame = () => {
        if (buf.length < 2) return false;
        const len = buf[1] & 0x7f;
        const off = len === 126 ? 4 : 2;
        const n = len === 126 ? (buf.length >= 4 ? buf.readUInt16BE(2) : Infinity) : len;
        if (buf.length < off + n) return false;
        const finish = () => {
          socket.destroy();
          done({ status: 101, first: JSON.parse(buf.subarray(off, off + n).toString("utf8")) });
        };
        if (extra) setTimeout(finish, 80);
        else finish();
        return true;
      };
      if (frame()) return;
      socket.on("data", (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        frame();
      });
    });
    req.on("response", (res) => {
      res.resume();
      done({ status: res.statusCode ?? 0, first: null });
    });
    req.on("error", fail);
    req.setTimeout(10_000, () => req.destroy(new Error(`no answer from the bridge to ${origin} in 10 s`)));
    req.end();
  });

async function main() {
await check("the cases the desktop app's relay is tested on too (scripts/ffb-bridge/bridge-cases.json)", () => {
  type Status = { ok: boolean; device: string | null; axes: number; error: string | null };
  const cases = JSON.parse(readFileSync(resolve("scripts/ffb-bridge/bridge-cases.json"), "utf8")) as {
    origins: { raw: string; want: string | null }[];
    allowList: { raw: string; origins: string[]; rejected: string[] }[];
    allowed: { allow: string; origin: string; want: boolean }[];
    codes: { status: Status; code: string; busyWording?: boolean }[];
    notes: { line: string; optional: boolean }[];
    lines: { msg: unknown; line: string | null }[];
    telemetryHosts: { raw: string; host: string; rejected: boolean }[];
    bridgePorts: { raw: string; want: number }[];
    telemetryPayloads: { port: unknown; d: unknown; valid: boolean }[];
    httpStatus: { host: BridgeHost; port: number; status: Status; want: BridgeHttpStatus }[];
  };
  for (const c of cases.origins) assert.equal(normaliseOrigin(c.raw), c.want, `origin ${c.raw}`);
  for (const c of cases.allowList) assert.deepEqual(parseAllowedOrigins(c.raw), { origins: c.origins, rejected: c.rejected }, c.raw);
  for (const c of cases.allowed) assert.equal(originAllowed(c.origin || undefined, parseAllowedOrigins(c.allow).origins), c.want, `${c.origin} with ${c.allow}`);
  for (const c of cases.codes) {
    const sent = bridgeStatus(c.status);
    assert.equal(sent.code, c.code, String(c.status.error));
    assert.equal(sent.error, c.busyWording ? WHEEL_BUSY_MESSAGE : c.status.error);
  }
  for (const c of cases.notes) assert.equal(isOptionalPropertyNote(c.line), c.optional, c.line);
  for (const c of cases.lines) assert.equal(helperLineOf(c.msg), c.line, JSON.stringify(c.msg));
  for (const c of cases.telemetryHosts) {
    assert.deepEqual(parseTelemetryHost(c.raw), { host: c.host, rejected: c.rejected }, `telemetryHost ${c.raw}`);
  }
  for (const c of cases.bridgePorts) {
    assert.equal(parseBridgePort(c.raw), c.want, `bridgePort ${c.raw}`);
  }
  for (const c of cases.telemetryPayloads) {
    const got = telemetryPayloadOf(c.port, c.d);
    assert.equal(got !== null, c.valid, `telemetryPayload port=${String(c.port)} d=${JSON.stringify(c.d)}`);
  }
  // Oversized payload (> 8 KiB) is rejected
  assert.equal(telemetryPayloadOf(20777, { pad: "x".repeat(TEL_MAX_BYTES) }), null);
  for (const c of cases.httpStatus) {
    assert.deepEqual(httpStatusOf(c.host, c.port, c.status), c.want, `httpStatus ${c.host}:${c.port}`);
  }
});

await check("origins: trailing slash, case, quotes, spaces and a bare host all read as the browser's Origin", () => {
  for (const raw of ["https://librecorsa.org/", " HTTPS://LibreCorsa.org ", '"https://librecorsa.org"', "'https://librecorsa.org/'", "librecorsa.org", "https://librecorsa.org/play?x=1", "https://librecorsa.org:443"]) {
    assert.equal(normaliseOrigin(raw), "https://librecorsa.org", raw);
  }
  assert.equal(normaliseOrigin("http://192.168.1.20:3000/"), "http://192.168.1.20:3000");
  assert.equal(normaliseOrigin(""), null);
  assert.equal(normaliseOrigin("ftp://librecorsa.org"), null);
  assert.equal(normaliseOrigin("https://"), null);
});

await check("FFB_ALLOW_ORIGIN: commas, semicolons or spaces between origins; unreadable ones reported, duplicates once", () => {
  const { origins, rejected } = parseAllowedOrigins('https://librecorsa.org/, https://LIBRECORSA.org;http://10.0.0.5:3000/ "ftp://x"');
  assert.deepEqual(origins, ["https://librecorsa.org", "http://10.0.0.5:3000"]);
  assert.deepEqual(rejected, ['"ftp://x"']);
  assert.deepEqual(parseAllowedOrigins(undefined), { origins: [], rejected: [] });
});

await check("pages on this PC always connect; others only when allowed", () => {
  const allowed = parseAllowedOrigins("https://librecorsa.org/").origins;
  assert.ok(originAllowed("https://librecorsa.org", allowed), "the site, set with a trailing slash");
  assert.ok(originAllowed("http://127.0.0.1:47826", []), "the desktop app");
  assert.ok(originAllowed("http://localhost:3000", []), "a dev server");
  assert.ok(!originAllowed("https://librecorsa.org", []), "the site without FFB_ALLOW_ORIGIN");
  assert.ok(!originAllowed("https://evil.example", allowed));
  assert.ok(!originAllowed("https://librecorsa.org.evil.example", allowed));
  assert.ok(!originAllowed(undefined, allowed));
  assert.ok(!originAllowed("null", allowed), "an opaque origin");
});

await check("an optional property refused with ERROR_BUSY is a note, not a busy wheel (Simagic Alpha EVO)", () => {
  const autocentre = `The wheel refused SetProperty(autocentre) (${WHEEL_BUSY_HR}); carrying on. If the rim pulls to the centre by itself, turn the centring spring off in the wheel's own software`;
  const gain = `The wheel refused SetProperty(gain) (${WHEEL_BUSY_HR}); carrying on`;
  assert.ok(isOptionalPropertyNote(autocentre));
  assert.ok(isOptionalPropertyNote(gain));
  assert.ok(!isOptionalPropertyNote("Driving SIMAGIC Alpha EVO Wheelbase at 500 Hz, output cap 100%. Ctrl+C to stop."));
  // The helper then reports the wheel as driven: the page is told so
  const driving = bridgeStatus({ ok: true, device: "SIMAGIC Alpha EVO Wheelbase", axes: 1, error: null });
  assert.equal(driving.code, "driving");
  assert.equal(driving.error, null);
});

await check("a helper that fails on ERROR_BUSY or another program's priority is busy, worded without --telemetry-only", () => {
  const busy = bridgeStatus({ ok: false, device: "X", axes: 0, error: `No device took a force-feedback effect (X: Acquire failed (${WHEEL_BUSY_HR})).` });
  assert.equal(busy.code, "busy");
  assert.equal(busy.error, WHEEL_BUSY_MESSAGE);
  assert.equal(codeOfStatus({ ok: false, device: null, axes: 0, error: "another program has the wheel's force feedback (close the other sim, then restart the bridge)" }), "busy");
});

await check("the helper's other states have codes the game words", () => {
  const code = (error: string | null) => codeOfStatus({ ok: false, device: null, axes: 0, error });
  assert.equal(code(null), "waiting");
  assert.equal(code("Opening the wheel"), "opening");
  assert.equal(code("No force-feedback wheel found (is it switched on and plugged in?)"), "noWheel");
  assert.equal(code('No force-feedback device matches "R9" (run with --list)'), "noWheel");
  assert.equal(code("No device took a force-feedback effect (X: CreateEffect (constant force) failed (0x80040201))."), "refused");
  assert.equal(code("Lost the wheel (unplugged, or another program took its force feedback); retrying"), "lost");
  assert.equal(code("Telemetry only: no force feedback through the bridge"), "telemetryOnly");
  assert.equal(code("The bridge's wheel helper stopped"), "stopped");
});

await check("the page's messages become the helper's lines: force, kerb, ABS, the 500 Hz samples, the direction test", () => {
  assert.equal(helperLineOf({ t: "f", f: 0.5, k: 0, a: 0.2 }), "F 0.5000 0.000 0.200");
  assert.equal(helperLineOf({ t: "f", f: -0.25, k: 0.35, a: 0.2, s: [0.1, -0.2] }), "F -0.2500 0.350 0.200 0.1000 -0.2000");
  assert.equal(helperLineOf({ t: "f", f: Number.NaN, k: "x", a: null }), "F 0.0000 0.000 0.000");
  assert.equal(helperLineOf({ t: "f", f: 0, s: Array.from({ length: 40 }, () => 0.1) })?.split(" ").length, 4 + 16, "16 samples at most");
  assert.equal(helperLineOf({ t: "test", inv: true }), "T -1");
  assert.equal(helperLineOf({ t: "test" }), "T 1");
  assert.equal(helperLineOf({ t: "z" }), "Z");
  assert.equal(helperLineOf({ t: "tel", port: 20777, d: {} }), null);
  assert.equal(helperLineOf("F 1"), null);
});

await check("a direction test opens the wheel at once and holds it through the pulls; force waits out a failure", () => {
  const failedAt = 50_000;
  assert.ok(!mayStartHelper(failedAt + 2000, failedAt, false), "force right after a busy wheel waits");
  assert.ok(mayStartHelper(failedAt + HELPER_RETRY_MS, failedAt, false));
  assert.ok(mayStartHelper(failedAt + 2000, failedAt, true), "Test direction tries at once");
  // The setup screen sends no force: the test alone keeps the wheel open while it opens (up to a few s) and pulls 2.3 s
  const press = 100_000;
  const hold = press + TEST_HOLD_MS;
  assert.ok(TEST_HOLD_MS >= HELPER_IDLE_MS + 2300, "longer than the idle release plus the pulls");
  assert.ok(!shouldRelease(press + HELPER_IDLE_MS + 500, 0, hold), "not let go mid-test");
  assert.ok(shouldRelease(hold, 0, hold), "let go after it");
  assert.ok(!shouldRelease(hold + 10, hold, hold), "while driving, force keeps it");
  assert.ok(shouldRelease(hold + HELPER_IDLE_MS, hold, hold));
});

await check("Test direction: offered whenever a bridge that can drive a wheel is connected, before any drive", () => {
  const bridge = (over: Partial<FfbStatus>): FfbStatus => ({ connection: "connected", device: null, error: null, code: null, host: null, ...over });
  // Connected and waiting (the wheel isn't open until force arrives): the test opens it
  assert.ok(canTestDirection(bridge({ code: "waiting" }), false));
  assert.ok(canTestDirection(bridge({ code: "driving", device: "SIMAGIC Alpha EVO" }), false));
  // The autocentre note never blocks it, and neither does a wheel that was busy a moment ago (the test retries it)
  assert.ok(canTestDirection(bridge({ code: "busy", error: WHEEL_BUSY_MESSAGE }), false));
  assert.ok(canTestDirection(bridge({ code: null, error: "Wheel not ready" }), false), "an older bridge");
  assert.ok(canTestDirection(bridge({ code: "driving", host: "launcher", device: "X" }), false), "the desktop app's relay");
  assert.ok(!canTestDirection(bridge({ code: "telemetryOnly" }), false), "a telemetry-only bridge moves no wheel");
  assert.ok(!canTestDirection({ connection: "unreachable", device: null, error: null }, false));
  assert.ok(canTestDirection({ connection: "unreachable", device: null, error: null }, true), "the browser's own wheel");
});

/** A car in a corner (or braking in a straight line) with this physics torque, ABS working or not */
function carAt(o: { torque: number; abs?: boolean; speedKmh?: number }): CarTelemetry {
  return {
    speedKmh: o.speedKmh ?? 197,
    steering: 0.3,
    rpm: 6000,
    gear: 4,
    throttle: 0,
    brake: o.abs ? 1 : 0,
    lateralG: 2,
    longitudinalG: 0,
    ffbTorqueNorm: o.torque,
    tireSlipRatio: [0.8, 0.8, 0.7, 0.7],
    wheelSlipRatios: [0, 0, 0, 0],
    wheelSlipAnglesDeg: [3, 3, 3, 3],
    wheelLoadsN: [5000, 5000, 6000, 6000],
    wheelSurfaces: ["asphalt", "asphalt", "asphalt", "asphalt"],
    suspensionTravelMm: [20, 20, 25, 25],
    onKerbLeft: false,
    onKerbRight: false,
    surface: "asphalt",
    f12026: { absActive: o.abs === true, tcActive: false, carId: "nissan-r33-jgtc" },
  } as unknown as CarTelemetry;
}

/** The page's force feedback client, with what it would send the bridge (or the WebHID wheel) kept */
function client(hid = false) {
  const c = new WheelFfbClient();
  const sent: { t: string; f: number; k: number; a: number; s?: number[] }[] = [];
  const hidOut: number[] = [];
  const inner = c as unknown as { send(m: object): boolean; keepConnection(): void };
  inner.send = (m) => {
    sent.push(m as (typeof sent)[number]);
    return true;
  };
  inner.keepConnection = () => {};
  if (hid) c.hidSink = (f) => hidOut.push(f);
  return { c, sent, hidOut };
}
const ffbWheel = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: false, ffbFilterS: 0.05 };

await check("ABS reaches the bridge while it works, at the ABS effect's level, and the helper line carries it (#17)", () => {
  const { c, sent } = client();
  let ms = 1000;
  for (let i = 0; i < 5; i++, ms += 16) c.update(carAt({ torque: 0.1, abs: true, speedKmh: 120 }), ffbWheel, [], ms, true, "nissan-r33-jgtc");
  const braking = sent.at(-1)!;
  assert.equal(braking.a, ffbWheel.ffbAbs);
  assert.ok(ffbWheel.ffbAbs > 0, "on by default");
  assert.equal(helperLineOf(braking)?.split(" ")[3], ffbWheel.ffbAbs.toFixed(3));
  c.update(carAt({ torque: 0.1, speedKmh: 120 }), ffbWheel, [], ms, true, "nissan-r33-jgtc");
  assert.equal(sent.at(-1)!.a, 0, "none once it lets go");
  c.dispose();
});

await check("a car held still sends one zero cutoff on transition and keeps the zero force stream (#5)", () => {
  const { c, sent } = client();
  let ms = 1000;
  for (let i = 0; i < 30; i++, ms += 16) c.update(carAt({ torque: -0.7 }), ffbWheel, [], ms, true);
  assert.ok(sent.at(-1)!.f < -0.3, `turning: ${sent.at(-1)!.f}`);
  const beforeHold = sent.length;
  // On the grid the car isn't stepped: its telemetry is still the corner's, and the session says it isn't driving
  for (let i = 0; i < 30; i++, ms += 16) {
    c.update(carAt({ torque: -0.7, speedKmh: 0 }), ffbWheel, [], ms, false);
    const p = sent.at(-1)!;
    assert.ok(p.f === 0 && p.k === 0 && p.a === 0 && !p.s?.length, JSON.stringify(p));
  }
  const duringHold = sent.slice(beforeHold);
  assert.deepEqual(duringHold[0], { t: "z" }, "one-shot zero cutoff on driving -> inactive transition");
  assert.equal(duringHold.filter((p) => p.t === "z").length, 1, "zero cutoff sent only once");
  assert.equal(duringHold.slice(1).length, 30, "zero force stream kept alive across hold");
  c.dispose();
});

await check("a stop (session change, reset, teleport, pause) sends { t: 'z' } + zero force, keeps zero stream while FFB is on, and stops when FFB is off (#5)", () => {
  const { c, sent } = client();
  let ms = 1000;
  for (let i = 0; i < 30; i++, ms += 16) c.update(carAt({ torque: -0.7, abs: true }), ffbWheel, [], ms, true);
  const beforeStop = sent.length;
  c.stop();
  assert.deepEqual(sent.slice(beforeStop), [{ t: "z" }, { t: "f", f: 0, k: 0, a: 0 }]);
  assert.equal(c.force, 0);
  const afterStop = sent.length;
  // Subsequent inactive frames with FFB enabled keep the zero stream so the helper stays alive across pauses
  for (let i = 0; i < 10; i++, ms += 16) c.update(carAt({ torque: -0.7, speedKmh: 0 }), ffbWheel, [], ms, false);
  const whilePaused = sent.slice(afterStop);
  assert.equal(whilePaused.length, 10, "zero stream kept alive while paused with FFB enabled");
  assert.ok(whilePaused.every((p) => p.t === "f" && p.f === 0 && p.k === 0 && p.a === 0), "all pause packets are zero force");
  // Disabling FFB while already paused (already at zero force) emits { t: "z" } once without an extra force packet and stops streaming
  const beforeDisable = sent.length;
  for (let i = 0; i < 5; i++, ms += 16) c.update(carAt({ torque: -0.7, speedKmh: 0 }), { ...ffbWheel, ffbEnabled: false }, [], ms, false);
  assert.deepEqual(sent.slice(beforeDisable), [{ t: "z" }]);
  // The car is placed elsewhere, straight and still: its first frame's force is its own, with no filter tail
  c.update(carAt({ torque: 0, speedKmh: 0 }), ffbWheel, [], ms + 16, true);
  assert.equal(sent.at(-1)!.f, 0);
  // Disabling FFB while actively driving emits { t: "z" } followed by one zero-force packet (older launcher compatibility) and stops streaming
  const beforeDrivingDisable = sent.length;
  for (let i = 0; i < 3; i++, ms += 16) c.update(carAt({ torque: -0.7 }), { ...ffbWheel, ffbEnabled: false }, [], ms + 32, true);
  assert.deepEqual(sent.slice(beforeDrivingDisable), [{ t: "z" }, { t: "f", f: 0, k: 0, a: 0 }]);
  c.dispose();
});

await check("WorkerFfb emits { t: 'z' } + zero force on one-shot stops and keeps zero stream while inactive, stopping on !drive", () => {
  const out: object[] = [];
  const wf = new WorkerFfb((ev) => {
    if (ev.type === "ffb" && "out" in ev) out.push(ev.out);
  }, null);
  const settings = Object.fromEntries(FFB_SHAPE_KEYS.map((k) => [k, ffbWheel[k]])) as FfbShapeSettings;
  const setDrive = (drive: boolean) => wf.handle({ type: "ffb", op: "config", settings, vehicle: "nissan-r33-jgtc", carLockDeg: 540, drive });
  setDrive(true);
  // Active driving emits force packets
  wf.handle({ type: "ffb", op: "frame", active: true, rimDeg: 0, dtS: 0.016 });
  wf.afterStep(carAt({ torque: 0.5 }), 0.016, true, true);
  assert.equal((out.at(-1) as { t: string }).t, "f");

  // Transition to inactive / unstepped emits { t: "z" } ONCE and keeps streaming zero force
  out.length = 0;
  wf.handle({ type: "ffb", op: "frame", active: false, rimDeg: 0, dtS: 0.016 });
  for (let i = 0; i < 5; i++) wf.afterStep(carAt({ torque: 0.5 }), 0.016, false, true);
  assert.deepEqual(out[0], { t: "z" });
  assert.equal(out.length, 6);
  assert.ok(out.slice(1).every((p) => JSON.stringify(p) === JSON.stringify({ t: "f", f: 0, k: 0, a: 0 })));

  // Resume driving, then stop -> emits { t: "z" } + zero force once; further inactive steps stream zero force without extra { t: "z" }
  out.length = 0;
  wf.handle({ type: "ffb", op: "frame", active: true, rimDeg: 0, dtS: 0.016 });
  wf.afterStep(carAt({ torque: 0.5 }), 0.016, true, true);
  out.length = 0;
  wf.handle({ type: "ffb", op: "stop" });
  for (let i = 0; i < 5; i++) wf.afterStep(carAt({ torque: 0.5 }), 0.016, true, true);
  assert.deepEqual(out[0], { t: "z" });
  assert.equal(out.length, 7);
  assert.ok(out.slice(1).every((p) => JSON.stringify(p) === JSON.stringify({ t: "f", f: 0, k: 0, a: 0 })));

  // emergencyStop -> emits { t: "z" } followed by one zero-force packet
  out.length = 0;
  wf.handle({ type: "ffb", op: "emergencyStop" });
  assert.deepEqual(out, [{ t: "z" }, { t: "f", f: 0, k: 0, a: 0 }]);

  // !drive transition -> emits { t: "z" } followed by one zero-force packet and stops streaming
  out.length = 0;
  setDrive(false);
  wf.afterStep(carAt({ torque: 0.5 }), 0.016, false, true);
  assert.deepEqual(out, [{ t: "z" }, { t: "f", f: 0, k: 0, a: 0 }]);
  wf.dispose();
});

await check("on the WebHID wheel a stop zeroes it there and opens nothing on the bridge (#5)", () => {
  const { c, sent, hidOut } = client(true);
  const hidWheel = { ...ffbWheel, hidFfb: true };
  let ms = 1000;
  for (let i = 0; i < 10; i++, ms += 16) c.update(carAt({ torque: 0.6 }), hidWheel, [], ms, true);
  assert.ok(hidOut.some((f) => Math.abs(f) > 0.2), "the wheel was driven");
  const before = sent.length;
  c.stop();
  assert.equal(hidOut.at(-1), 0);
  assert.equal(sent.length, before, "a zero force to the bridge would open the wheel there");
  c.update(carAt({ torque: 0.6, speedKmh: 0 }), hidWheel, [], ms, false);
  assert.equal(hidOut.at(-1), 0, "held still");
  c.dispose();
});

await check("giving up the bridge to WebHID sends { t: 'z' } + zero force once and stops streaming to the bridge", () => {
  const { c, sent, hidOut } = client(true);
  let ms = 1000;
  // Drive on the bridge first (hidFfb off)
  for (let i = 0; i < 5; i++, ms += 16) c.update(carAt({ torque: 0.5 }), ffbWheel, [], ms, true);
  assert.ok(sent.length === 5 && sent.every((p) => p.t === "f"));
  // Switch to WebHID: bridgeDrives turns false, sends one-shot { t: "z" } + zero force, then stops streaming to bridge
  const beforeSwitch = sent.length;
  const hidWheel = { ...ffbWheel, hidFfb: true };
  for (let i = 0; i < 5; i++, ms += 16) c.update(carAt({ torque: 0.5 }), hidWheel, [], ms, true);
  assert.deepEqual(sent.slice(beforeSwitch), [{ t: "z" }, { t: "f", f: 0, k: 0, a: 0 }]);
  assert.ok(hidOut.length > 0, "WebHID took over force output");
  c.dispose();
});

if (process.platform === "win32") {
  console.log("  --  the running bridge is checked on macOS and Linux; on Windows it would open the wheel");
} else {
  await check("the bridge takes a page allowed with a trailing slash, refuses another, and says it relays telemetry only", async () => {
    const port = await freePort();
    // --telemetry-only: on macOS the bridge drives an RS50 or G PRO otherwise (and builds its helper at start)
    const bridge = spawn(process.execPath, ["--import", "tsx", resolve("scripts/ffb-bridge/ffb-bridge.ts"), "--telemetry-only"], {
      env: { ...process.env, FFB_PORT: String(port), FFB_ALLOW_ORIGIN: "https://librecorsa.org/" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    bridge.stdout.on("data", (c: Buffer) => (log += c.toString()));
    bridge.stderr.on("data", (c: Buffer) => (log += c.toString()));
    try {
      const started = Date.now();
      while (!log.includes("Pages it takes") && Date.now() - started < 20_000) await new Promise((r) => setTimeout(r, 50));
      assert.ok(log.includes("Pages it takes: pages on this PC (localhost, 127.0.0.1), https://librecorsa.org."), log);
      const httpJson = await getHttpStatus(port);
      assert.equal(httpJson.bridge, "librecorsa-ffb");
      assert.equal(httpJson.host, "node");
      assert.equal(httpJson.port, port);
      assert.equal(httpJson.code, "telemetryOnly");
      assert.equal(httpJson.ok, false);
      const udp1 = createSocket("udp4");
      const udp2 = createSocket("udp4");
      try {
        await new Promise<void>((r) => udp1.bind(0, "127.0.0.1", r));
        await new Promise<void>((r) => udp2.bind(0, "127.0.0.1", r));
        const p1 = udp1.address().port;
        const p2 = udp2.address().port;
        const got1: string[] = [];
        const got2: string[] = [];
        udp1.on("message", (m) => got1.push(m.toString("utf8")));
        udp2.on("message", (m) => got2.push(m.toString("utf8")));
        const frames = Buffer.concat([
          maskedFrame(JSON.stringify({ t: "tel", port: p1, d: [1] })),
          maskedFrame(JSON.stringify({ t: "tel", port: p1, d: { v: 1, speedKmh: 120 } })),
          maskedFrame(JSON.stringify({ t: "tel", port: p2, d: { v: 1, speedKmh: 140 } })),
        ]);
        const site = await handshake(port, "https://librecorsa.org", frames);
        assert.equal(site.status, 101);
        assert.equal(site.first?.type, "status");
        assert.equal(site.first?.code, "telemetryOnly");
        assert.equal(site.first?.host, "node");
        assert.deepEqual(got1, [JSON.stringify({ v: 1, speedKmh: 120 })], "array payload rejected, object delivered");
        assert.deepEqual(got2, [JSON.stringify({ v: 1, speedKmh: 140 })], "second port delivered");
        assert.ok(log.includes(`Telemetry → udp://127.0.0.1:${p1}`), log);
        assert.ok(log.includes(`Telemetry → udp://127.0.0.1:${p2}`), "port change logged");
      } finally {
        udp1.close();
        udp2.close();
      }
      const other = await handshake(port, "https://evil.example");
      assert.equal(other.status, 403);
      await new Promise((r) => setTimeout(r, 100));
      assert.ok(log.includes("Refused a connection from https://evil.example"), log);
      assert.ok(log.includes("FFB_ALLOW_ORIGIN=https://evil.example"), "the refusal says what to set");
    } finally {
      bridge.kill();
    }
  });
}

console.log(`\nverify-ffb-bridge: ${passed} checks passed`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  }
);
