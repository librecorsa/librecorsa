/**
 * verify-hardware-safety.ts: verifies the unified hardware safety coordinator, WheelFfbClient worker detach/handoff,
 * DualSense emergency release while writing, and DualSense audio/Bluetooth haptics watchdogs + lifecycle cutoffs.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HardwareSafetyCoordinator } from "../../src/lib/input/hardware-safety";
import { WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import { DualSenseHid } from "../../src/lib/input/webhid-dualsense";
import {
  AUDIO_HAPTICS_WATCHDOG_MS,
  DualSenseAudioHaptics,
  SILENT_HAPTICS,
  type HapticParams,
} from "../../src/lib/input/dualsense-audio-haptics";
import {
  BT_HAPTICS_WATCHDOG_MS,
  DualSenseBtHaptics,
} from "../../src/lib/input/dualsense-bt-haptics";
import {
  DS_USB_OUTPUT_REPORT_ID,
  DUALSENSE_PRODUCT_ID,
  SONY_VENDOR_ID,
  TRIGGER_OFF,
} from "../../src/lib/input/dualsense-protocol";

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(err as Error).message}`);
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const ACTIVE_HAPTICS: HapticParams = {
  ...SILENT_HAPTICS,
  gain: 1,
  engine: 0.45,
  engineHz: 120,
  kerbL: 0.6,
};

/** Minimal fake DOM event target for visibilitychange / pagehide tests in Node */
function withFakeLifecycleGlobals<T>(fn: (env: {
  setHidden: (hidden: boolean) => void;
  dispatchVisibility: () => void;
  dispatchPageHide: () => void;
  docListenerCount: () => number;
  winListenerCount: () => number;
}) => Promise<T>): Promise<T> {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  let hidden = false;
  const docListeners = new Map<string, Set<() => void>>();
  const winListeners = new Map<string, Set<() => void>>();

  const add = (map: Map<string, Set<() => void>>, type: string, cb: () => void) => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(cb);
  };
  const remove = (map: Map<string, Set<() => void>>, type: string, cb: () => void) => {
    map.get(type)?.delete(cb);
  };
  const dispatch = (map: Map<string, Set<() => void>>, type: string) => {
    for (const cb of [...(map.get(type) ?? [])]) cb();
  };

  g.document = {
    get hidden() {
      return hidden;
    },
    addEventListener: (type: string, cb: () => void) => add(docListeners, type, cb),
    removeEventListener: (type: string, cb: () => void) => remove(docListeners, type, cb),
  };
  g.window = {
    addEventListener: (type: string, cb: () => void) => add(winListeners, type, cb),
    removeEventListener: (type: string, cb: () => void) => remove(winListeners, type, cb),
  };

  return fn({
    setHidden: (v) => {
      hidden = v;
    },
    dispatchVisibility: () => dispatch(docListeners, "visibilitychange"),
    dispatchPageHide: () => dispatch(winListeners, "pagehide"),
    docListenerCount: () => docListeners.get("visibilitychange")?.size ?? 0,
    winListenerCount: () => winListeners.get("pagehide")?.size ?? 0,
  }).finally(() => {
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
  });
}

async function main() {
  console.log("HardwareSafetyCoordinator");

  await check("stopAllOutputs() stops registered handles and all global drivers", () => {
    const calls: string[] = [];
    const coord = new HardwareSafetyCoordinator({
      wheelFfb: { stop: () => calls.push("wheelFfb.stop") },
      webHidFfb: { emergencyStop: () => calls.push("webHidFfb.emergencyStop") },
      dualSenseHid: {
        quiet: () => calls.push("dualSenseHid.quiet"),
        release: () => calls.push("dualSenseHid.release"),
      },
      dualSenseAudioHaptics: { silence: () => calls.push("audio.silence") },
      dualSenseBtHaptics: { silence: () => calls.push("bt.silence") },
    });
    const unregister = coord.register({
      haptics: { stop: () => calls.push("haptics.stop") },
      dualSense: { stop: () => calls.push("dualSense.stop") },
      simWorker: { post: () => calls.push("simWorker.emergencyStop") },
    });

    coord.stopAllOutputs();
    assert.deepEqual(calls, [
      "haptics.stop",
      "dualSense.stop",
      "wheelFfb.stop",
      "dualSenseHid.quiet",
      "audio.silence",
      "bt.silence",
    ]);

    calls.length = 0;
    unregister();
    coord.stopAllOutputs();
    assert.deepEqual(calls, [
      "wheelFfb.stop",
      "dualSenseHid.quiet",
      "audio.silence",
      "bt.silence",
    ]);
  });

  await check("emergencyStopAllOutputs() sends synchronous emergency stops to worker, WebHID wheel, and DualSense drivers", () => {
    const calls: string[] = [];
    const coord = new HardwareSafetyCoordinator({
      wheelFfb: { stop: () => calls.push("wheelFfb.stop") },
      webHidFfb: { emergencyStop: () => calls.push("webHidFfb.emergencyStop") },
      dualSenseHid: {
        quiet: () => calls.push("dualSenseHid.quiet"),
        release: () => calls.push("dualSenseHid.release"),
      },
      dualSenseAudioHaptics: { silence: () => calls.push("audio.silence") },
      dualSenseBtHaptics: { silence: () => calls.push("bt.silence") },
    });
    coord.register({
      haptics: { stop: () => calls.push("haptics.stop") },
      dualSense: { stop: () => calls.push("dualSense.stop") },
      simWorker: {
        post: (cmd) => calls.push(`simWorker.${cmd.type}.${cmd.op}`),
      },
    });

    coord.emergencyStopAllOutputs();
    assert.deepEqual(calls, [
      "haptics.stop",
      "dualSense.stop",
      "simWorker.ffb.emergencyStop",
      "wheelFfb.stop",
      "webHidFfb.emergencyStop",
      "dualSenseHid.release",
      "audio.silence",
      "bt.silence",
    ]);
  });

  await check("coordinator never throws when a device or driver throws", () => {
    const calls: string[] = [];
    const coord = new HardwareSafetyCoordinator({
      wheelFfb: {
        stop: () => {
          throw new Error("bridge closed");
        },
      },
      webHidFfb: {
        emergencyStop: () => {
          throw new Error("hid gone");
        },
      },
      dualSenseHid: {
        quiet: () => calls.push("dualSenseHid.quiet"),
        release: () => {
          throw new Error("pad disconnected");
        },
      },
      dualSenseAudioHaptics: { silence: () => calls.push("audio.silence") },
      dualSenseBtHaptics: { silence: () => calls.push("bt.silence") },
    });
    coord.register({
      haptics: {
        stop: () => {
          throw new Error("gamepad gone");
        },
      },
      dualSense: { stop: () => calls.push("dualSense.stop") },
      simWorker: {
        post: () => {
          throw new Error("worker terminated");
        },
      },
    });

    assert.doesNotThrow(() => coord.stopAllOutputs());
    assert.deepEqual(calls, ["dualSense.stop", "dualSenseHid.quiet", "audio.silence", "bt.silence"]);

    calls.length = 0;
    assert.doesNotThrow(() => coord.emergencyStopAllOutputs());
    assert.deepEqual(calls, ["dualSense.stop", "audio.silence", "bt.silence"]);
  });

  console.log("WheelFfbClient attachWorker");

  await check("attachWorker(null) releases worker WebHID ownership, reconnects on page, and hands off to the next worker", async () => {
    const client = new WheelFfbClient();
    const posted1: unknown[] = [];
    let unlistenCalls = 0;
    let reconnectCalls = 0;
    let disposeCalls = 0;
    const fakeHid: {
      status: { state: string; device: string | null; message: string | null };
      device: { vendorId: number; productId: number; productName: string };
      lastVendorId: () => number;
      reconnect: () => Promise<null>;
      dispose: () => Promise<void>;
    } = {
      status: { state: "idle", device: "Test Wheel", message: null },
      device: { vendorId: 0x046d, productId: 0xc24f, productName: "Test Wheel" },
      lastVendorId: () => 0x046d,
      reconnect: () => {
        reconnectCalls++;
        fakeHid.status = { state: "ready", device: "Test Wheel", message: null };
        return Promise.resolve(null);
      },
      dispose: () => {
        disposeCalls++;
        fakeHid.status = { state: "idle", device: null, message: null };
        return Promise.resolve();
      },
    };
    const raw = client as unknown as Record<string, unknown>;
    raw.hidLinked = fakeHid;
    raw.hidFfbOn = true;
    raw.hidOwner = "worker";
    raw.unlistenWorker = () => {
      unlistenCalls++;
    };
    raw.worker = {
      post: (cmd: unknown) => posted1.push(cmd),
      listen: () => () => {},
    };

    // Detaching the worker must disconnect worker HID and reconnect on the page so the next session receives the wheel
    client.attachWorker(null);
    assert.equal(unlistenCalls, 1, "attachWorker(null) must unsubscribe from previous worker");
    assert.deepEqual(posted1, [{ type: "ffb", op: "hidDisconnect" }]);
    assert.equal(raw.hidOwner, "page", "attachWorker(null) must return WebHID ownership to the page");
    assert.equal(reconnectCalls, 1, "attachWorker(null) must reopen WebHID on the page for the next session");

    // Attaching a new session's worker hands the reopened wheel over cleanly
    const posted2: unknown[] = [];
    let listened2 = 0;
    client.attachWorker({
      post: (cmd: unknown) => posted2.push(cmd),
      listen: () => {
        listened2++;
        return () => {};
      },
    });
    await Promise.resolve();
    assert.equal(listened2, 1, "attachWorker(next) must subscribe to the new worker");
    assert.equal(disposeCalls, 1, "attachWorker(next) must close the page handle before handing off");
    assert.equal(raw.hidOwner, "worker", "attachWorker(next) must hand WebHID ownership to the new worker");
    assert.equal(posted2.length, 1, "attachWorker(next) must post hidConnect to the new worker");
    assert.equal((posted2[0] as { type: string; op: string }).type, "ffb");
    assert.equal((posted2[0] as { type: string; op: string }).op, "hidConnect");
  });

  console.log("DualSenseHid emergency release");

  await check("release() sends zero-output HID report immediately even when writing is true and clears timers", () => {
    const reports: { reportId: number; data: Uint8Array }[] = [];
    const fakeDevice = {
      vendorId: SONY_VENDOR_ID,
      productId: DUALSENSE_PRODUCT_ID,
      productName: "DualSense",
      opened: true,
      collections: [],
      open: async () => {},
      close: async () => {},
      sendReport: (reportId: number, data: BufferSource) => {
        const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data as ArrayBuffer);
        reports.push({ reportId, data: bytes });
        return Promise.resolve();
      },
      sendFeatureReport: async () => {},
      receiveFeatureReport: async () => new DataView(new ArrayBuffer(0)),
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    const hid = new DualSenseHid(() => null);
    const raw = hid as unknown as Record<string, unknown>;
    raw.device = fakeDevice;
    raw.transport = "usb";
    raw.reportLength = 47;
    raw.writing = true; // simulate an in-flight HID write
    raw.sentRumble = true;
    raw.flushTimer = setTimeout(() => {}, 10_000);
    raw.testTimer = setTimeout(() => {}, 10_000);
    raw.test = { output: { rumble: { low: 1, high: 1 } }, untilMs: performance.now() + 10_000 };

    hid.release();

    assert.equal(reports.length, 1, "sendReport must be called synchronously even while writing is true");
    assert.equal(reports[0]!.reportId, DS_USB_OUTPUT_REPORT_ID);
    // USB common block starts at offset 0: byte 2 = high motor (0), byte 3 = low motor (0)
    assert.equal(reports[0]!.data[2], 0, "high rumble motor must be 0");
    assert.equal(reports[0]!.data[3], 0, "low rumble motor must be 0");
    // Triggers must be TRIGGER_OFF (mode 0x05 at bytes 10 and 21)
    assert.equal(reports[0]!.data[10], 0x05, "right trigger must be Off");
    assert.equal(reports[0]!.data[21], 0x05, "left trigger must be Off");
    assert.equal(raw.flushTimer, null, "flushTimer must be cleared");
    assert.equal(raw.testTimer, null, "testTimer must be cleared");
    assert.equal(raw.test, null, "test state must be cleared");
    assert.deepEqual((raw.desired as { leftTrigger: unknown; rightTrigger: unknown }).leftTrigger, TRIGGER_OFF);
    assert.deepEqual((raw.desired as { leftTrigger: unknown; rightTrigger: unknown }).rightTrigger, TRIGGER_OFF);
  });

  console.log("DualSenseAudioHaptics watchdog & lifecycle");

  await check("audio haptics auto-silence within 500 ms when update() stops, stay alive on steady updates, and silence on visibilitychange/pagehide", async () => {
    assert.equal(AUDIO_HAPTICS_WATCHDOG_MS, 500);
    await withFakeLifecycleGlobals(async (env) => {
      const posted: { type: string; params?: HapticParams }[] = [];
      const audio = new DualSenseAudioHaptics();
      const raw = audio as unknown as Record<string, unknown>;
      raw.node = {
        port: { postMessage: (msg: { type: string; params?: HapticParams }) => posted.push(msg) },
        disconnect: () => {},
      };

      // Keep updating with identical active params for 600ms (> 500ms watchdog) — must NOT silence
      for (let i = 0; i < 6; i++) {
        audio.update({ ...ACTIVE_HAPTICS });
        await sleep(110);
      }
      assert.equal(posted.length, 1, "steady identical updates should not be silenced by watchdog");
      assert.equal(posted[0]!.params?.gain, 1);

      // Now stop updating and wait past 500ms — watchdog must silence automatically
      await sleep(AUDIO_HAPTICS_WATCHDOG_MS + 80);
      assert.equal(posted.length, 2, "watchdog must post SILENT_HAPTICS after 500 ms of inactivity");
      assert.deepEqual(posted[1]!.params, SILENT_HAPTICS);

      // visibilitychange (hidden) silences immediately
      audio.update({ ...ACTIVE_HAPTICS });
      assert.equal(posted.length, 3);
      env.setHidden(true);
      env.dispatchVisibility();
      assert.equal(posted.length, 4, "visibilitychange(hidden) must silence immediately");
      assert.deepEqual(posted[3]!.params, SILENT_HAPTICS);

      // pagehide silences immediately
      env.setHidden(false);
      audio.update({ ...ACTIVE_HAPTICS });
      assert.equal(posted.length, 5);
      env.dispatchPageHide();
      assert.equal(posted.length, 6, "pagehide must silence immediately");
      assert.deepEqual(posted[5]!.params, SILENT_HAPTICS);

      await audio.stop();
      assert.equal(env.docListenerCount(), 0, "stop() must remove visibilitychange listener");
      assert.equal(env.winListenerCount(), 0, "stop() must remove pagehide listener");
    });
  });

  console.log("DualSenseBtHaptics watchdog & lifecycle");

  await check("BT haptics auto-silence within 500 ms when update() stops, stay alive on steady updates, and silence on visibilitychange/pagehide", async () => {
    assert.equal(BT_HAPTICS_WATCHDOG_MS, 500);
    await withFakeLifecycleGlobals(async (env) => {
      const bt = new DualSenseBtHaptics();
      const synth = (bt as unknown as { synth: { renderBlock: (out: Uint8Array) => number } }).synth;
      const buf = new Uint8Array(64);

      // Keep updating with active params for 600ms (> 500ms watchdog) — synth must stay audible
      for (let i = 0; i < 6; i++) {
        bt.update({ ...ACTIVE_HAPTICS });
        await sleep(110);
      }
      assert.ok(synth.renderBlock(buf) > 0, "BT synth must remain active while updates arrive regularly");

      // Stop updating and wait past 500ms — watchdog must silence automatically
      await sleep(BT_HAPTICS_WATCHDOG_MS + 80);
      assert.equal(synth.renderBlock(buf), 0, "BT watchdog must silence synth within 500 ms");

      // visibilitychange (hidden) silences immediately
      bt.update({ ...ACTIVE_HAPTICS });
      assert.ok(synth.renderBlock(buf) > 0);
      env.setHidden(true);
      env.dispatchVisibility();
      assert.equal(synth.renderBlock(buf), 0, "visibilitychange(hidden) must silence BT synth immediately");

      // pagehide silences immediately
      env.setHidden(false);
      bt.update({ ...ACTIVE_HAPTICS });
      assert.ok(synth.renderBlock(buf) > 0);
      env.dispatchPageHide();
      assert.equal(synth.renderBlock(buf), 0, "pagehide must silence BT synth immediately");

      bt.stop();
      assert.equal(env.docListenerCount(), 0, "stop() must remove visibilitychange listener");
      assert.equal(env.winListenerCount(), 0, "stop() must remove pagehide listener");
    });
  });

  await check("audio and BT haptics skip lifecycle listener calls when window/document lack addEventListener/removeEventListener", async () => {
    const g = globalThis as Record<string, unknown>;
    const prevDoc = g.document;
    const prevWin = g.window;
    g.document = {};
    g.window = {};
    try {
      const audio = new DualSenseAudioHaptics();
      const rawAudio = audio as unknown as Record<string, unknown>;
      rawAudio.node = { port: { postMessage: () => {} }, disconnect: () => {} };
      assert.doesNotThrow(() => audio.update({ ...ACTIVE_HAPTICS }));
      await audio.stop();

      const bt = new DualSenseBtHaptics();
      assert.doesNotThrow(() => bt.update({ ...ACTIVE_HAPTICS }));
      assert.doesNotThrow(() => bt.stop());
    } finally {
      if (prevDoc === undefined) delete g.document;
      else g.document = prevDoc;
      if (prevWin === undefined) delete g.window;
      else g.window = prevWin;
    }
  });

  console.log("App lifecycle wiring");

  await check("DriveSession, LibreCorsaSimulator, and play/error.tsx wire coordinator and cleanups", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const driveSession = fs.readFileSync(path.join(root, "src/lib/drive-session.ts"), "utf8");
    const simulator = fs.readFileSync(path.join(root, "src/components/LibreCorsaSimulator.tsx"), "utf8");
    const playError = fs.readFileSync(path.join(root, "src/app/play/error.tsx"), "utf8");

    assert.match(driveSession, /registerHardwareSafetyHandles\(\{\s*haptics,\s*dualSense,\s*simWorker\s*\}\)/);
    assert.match(driveSession, /const onVisibilityChange = \(\) => \{[\s\S]*?stopAllOutputs\(\);/);
    assert.match(driveSession, /const onPageHide = \(\) => \{[\s\S]*?emergencyStopAllOutputs\(\);/);
    const blurMatch = driveSession.match(/const onWindowBlur = \(\) => \{([\s\S]*?)\n    \};/);
    assert.ok(blurMatch, "onWindowBlur handler must exist");
    assert.doesNotMatch(blurMatch[1]!, /stopAllOutputs\(\)/, "onWindowBlur must not call stopAllOutputs()");
    assert.match(driveSession, /wheelFfb\.attachWorker\(null\);/);
    assert.doesNotMatch(driveSession, /reopenHidOnPage:\s*false/);

    assert.match(
      simulator,
      /useEffect\(\(\) => \{[\s\S]*?hidFfbWanted[\s\S]*?return \(\) => \{[\s\S]*?stopAllOutputs\(\);[\s\S]*?webHidFfb\.dispose\(\);[\s\S]*?\};[\s\S]*?\}, \[hidFfbWanted\]\)/
    );

    assert.match(playError, /useEffect\(\(\) => \{\s*emergencyStopAllOutputs\(\);\s*\}, \[\]\)/);
  });

  console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ""}`);
  if (failed > 0) process.exit(1);
}

void main();
