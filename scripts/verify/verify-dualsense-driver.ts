/**
 * verify-dualsense-driver.ts: the DualSense driver's silent HD-haptics tries (src/lib/input/dualsense-driver.ts).
 *
 * The pad's audio and HID singletons are replaced with stand-ins, so the retry latch is checked without a browser:
 * a silent try that fails with a reason stops the tries, an error left by a start the player asked for keeps its
 * message, and haptics going unwanted and wanted again while a start is still in flight gets a fresh try once that
 * start fails, instead of latching on the old failure (and once that start succeeds, nothing is owed a fresh try).
 */
import assert from "node:assert/strict";
import type { CarTelemetry } from "../../src/types/f1";
import { DEFAULT_DUALSENSE_SETTINGS } from "../../src/lib/settings/player-settings";
import { DualSenseAudioHaptics, dualSenseAudioHaptics } from "../../src/lib/input/dualsense-audio-haptics";
import { dualSenseBtHaptics } from "../../src/lib/input/dualsense-bt-haptics";
import { dualSenseHid } from "../../src/lib/input/webhid-dualsense";
import { DualSenseDriver, type DualSenseDriveOptions } from "../../src/lib/input/dualsense-driver";

type HapticsState = ReturnType<typeof dualSenseAudioHaptics.getStatus>["state"];

/** The stand-in pad: its link, the haptics state, and the starts the driver asked for */
const pad = {
  usb: true,
  btHaptics: false,
  btRunning: false,
  btStarts: 0,
  btStops: 0,
  state: "off" as HapticsState,
  starts: [] as { ask: boolean; settle: (ok: boolean, state: HapticsState) => void }[],
};

const haptics = dualSenseAudioHaptics as unknown as Record<string, unknown>;
haptics.running = () => pad.state === "on";
haptics.getStatus = () => ({ state: pad.state });
haptics.start = (ask: boolean) => {
  pad.state = "starting";
  return new Promise<boolean>((resolve) => {
    pad.starts.push({
      ask,
      settle: (ok, state) => {
        pad.state = state;
        resolve(ok);
      },
    });
  });
};
haptics.stop = async () => {
  pad.state = "off";
};
haptics.update = () => {};
haptics.pulse = () => {};
haptics.silence = () => {};
const bt = dualSenseBtHaptics as unknown as Record<string, unknown>;
bt.running = () => pad.btRunning;
bt.start = () => {
  pad.btStarts++;
  pad.btRunning = true;
  return true;
};
bt.stop = () => {
  pad.btStops++;
  pad.btRunning = false;
};
bt.update = () => {};
bt.pulse = () => {};
bt.silence = () => {};
const hid = dualSenseHid as unknown as Record<string, unknown>;
hid.transportNow = () => (pad.usb ? "usb" : "bluetooth");
hid.supportsBtHaptics = () => !pad.usb && pad.btHaptics;
hid.connected = () => false;
hid.quiet = () => {};

const telemetry = {} as CarTelemetry;
const options = (hdHaptics: boolean): DualSenseDriveOptions => ({
  driving: true,
  rumbleOn: true,
  settings: { ...DEFAULT_DUALSENSE_SETTINGS, hdHaptics },
  triggerSlipAlwaysOn: false,
  driverColor: "#ffffff",
});
/** Lets a settled start's `.then` run before the next frame */
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

let failed = 0;
async function check(name: string, fn: () => Promise<void>) {
  pad.usb = true;
  pad.btHaptics = false;
  pad.btRunning = false;
  pad.btStarts = 0;
  pad.btStops = 0;
  pad.state = "off";
  pad.starts = [];
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(error as Error).message}`);
  }
}

async function main() {
  await check("a silent try that fails with a reason stops the tries", async () => {
    const driver = new DualSenseDriver();
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 1);
    pad.starts[0].settle(false, "error");
    await tick();
    for (let i = 0; i < 5; i++) driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 1, "no more silent tries over the error");
  });

  await check("haptics wanted again while a start is in flight get a fresh try once it fails", async () => {
    const driver = new DualSenseDriver();
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 1);
    // The pad leaves USB and comes back while that start is still in flight
    pad.usb = false;
    driver.update(telemetry, 1 / 60, options(true));
    pad.usb = true;
    driver.update(telemetry, 1 / 60, options(true));
    pad.starts[0].settle(false, "error");
    await tick();
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 2, "a fresh try right away, not a latched give-up");
    pad.starts[1].settle(true, "on");
    await tick();
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.state, "on");
  });

  await check("a start that succeeds after a cycle leaves no fresh try behind for a later error", async () => {
    const driver = new DualSenseDriver();
    driver.update(telemetry, 1 / 60, options(true));
    // Off and on again while that start is in flight, and then it succeeds
    pad.usb = false;
    driver.update(telemetry, 1 / 60, options(true));
    pad.usb = true;
    driver.update(telemetry, 1 / 60, options(true));
    pad.starts[0].settle(true, "on");
    await tick();
    for (let i = 0; i < 3; i++) driver.update(telemetry, 1 / 60, options(true));
    // Later, still wanted, the player starts haptics from Settings and that start fails with its message
    void dualSenseAudioHaptics.start(true);
    driver.update(telemetry, 1 / 60, options(true));
    pad.starts[1].settle(false, "error");
    await tick();
    for (let i = 0; i < 5; i++) driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 2, "no silent try over the player's error");
  });

  await check("an error from a start the player asked for keeps its message", async () => {
    const driver = new DualSenseDriver();
    // Settings starts haptics (ask: true) the same frame the setting comes on
    void dualSenseAudioHaptics.start(true);
    driver.update(telemetry, 1 / 60, options(true));
    pad.starts[0].settle(false, "error");
    await tick();
    for (let i = 0; i < 5; i++) driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 1, "no silent try over the player's error");
  });

  await check("switching the setting off and on again tries once more, even over an old error", async () => {
    const driver = new DualSenseDriver();
    driver.update(telemetry, 1 / 60, options(true));
    pad.starts[0].settle(false, "error");
    await tick();
    driver.update(telemetry, 1 / 60, options(false));
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 2);
  });

  await check("Bluetooth with report 0x32 starts BT HD haptics without probing USB audio", async () => {
    pad.usb = false;
    pad.btHaptics = true;
    const driver = new DualSenseDriver();
    driver.update(telemetry, 1 / 60, options(true));
    assert.equal(pad.starts.length, 0, "USB audio not probed on Bluetooth");
    assert.equal(pad.btStarts, 1);
    assert.equal(pad.btRunning, true);
    driver.update(telemetry, 1 / 60, options(false));
    assert.equal(pad.btStops, 1);
    assert.equal(pad.btRunning, false);
  });

  await check("DualSenseAudioHaptics.stop() cancels an in-flight doStart() and closes AudioContext / disconnects node", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prevWindow = g.window;
    const prevAudioContext = g.AudioContext;
    const prevAudioWorkletNode = g.AudioWorkletNode;
    const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevCreateObjectURL = URL.createObjectURL;
    const prevRevokeObjectURL = URL.revokeObjectURL;

    let addModuleGate: (() => void) | null = null;
    let resumeGate: (() => void) | null = null;
    let ctxClosed = 0;
    let nodeDisconnected = 0;

    class FakeAudioContext {
      state = "suspended";
      destination = { maxChannelCount: 4, channelCount: 2, channelCountMode: "max", channelInterpretation: "speakers" };
      audioWorklet = {
        addModule: () =>
          addModuleGate
            ? new Promise<void>((resolve) => {
                const done = addModuleGate!;
                addModuleGate = () => {
                  done();
                  resolve();
                };
              })
            : Promise.resolve(),
      };
      async setSinkId(_id: string) {}
      resume() {
        if (!resumeGate) {
          this.state = "running";
          return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
          const done = resumeGate!;
          resumeGate = () => {
            this.state = "running";
            done();
            resolve();
          };
        });
      }
      async close() {
        ctxClosed++;
      }
    }

    class FakeAudioWorkletNode {
      port = { postMessage: () => {} };
      connect() {}
      disconnect() {
        nodeDisconnected++;
      }
    }

    try {
      g.window = {};
      g.AudioContext = FakeAudioContext;
      g.AudioWorkletNode = FakeAudioWorkletNode;
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          mediaDevices: {
            enumerateDevices: async () => [{ kind: "audiooutput", deviceId: "ds-usb", label: "DualSense Wireless Controller" }],
          },
        },
      });
      URL.createObjectURL = () => "blob:fake-worklet";
      URL.revokeObjectURL = () => {};

      // Case 1: stop() during addModule()
      const audio = new DualSenseAudioHaptics();
      addModuleGate = () => {};
      const firstStart = audio.start(false);
      await tick();
      await audio.stop();
      addModuleGate();
      const firstOk = await firstStart;
      assert.equal(firstOk, false, "cancelled start returns false");
      assert.equal(audio.running(), false, "cancelled start does not become running");
      assert.equal(audio.getStatus().state, "off", "status stays off after cancellation");
      assert.equal(ctxClosed, 1, "leaked AudioContext was closed on addModule cancellation");

      // Case 2: stop() during resume() after node creation, plus immediate restart
      addModuleGate = null;
      resumeGate = () => {};
      const secondStart = audio.start(false);
      await tick();
      await audio.stop();
      const releaseOldResume = resumeGate!;
      resumeGate = null;
      const thirdStart = audio.start(false);
      assert.equal(await thirdStart, true, "fresh start after stop succeeds");
      assert.equal(audio.running(), true);
      releaseOldResume();
      assert.equal(await secondStart, false, "old start returns false after settling");
      assert.equal(nodeDisconnected, 1, "cancelled AudioWorkletNode disconnected");
      assert.equal(ctxClosed, 2, "cancelled AudioContext closed");
      assert.equal(audio.running(), true, "old cancelled start did not disturb newer active session");
      await audio.stop();
    } finally {
      if (prevWindow === undefined) delete g.window;
      else g.window = prevWindow;
      if (prevAudioContext === undefined) delete g.AudioContext;
      else g.AudioContext = prevAudioContext;
      if (prevAudioWorkletNode === undefined) delete g.AudioWorkletNode;
      else g.AudioWorkletNode = prevAudioWorkletNode;
      if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
      URL.createObjectURL = prevCreateObjectURL;
      URL.revokeObjectURL = prevRevokeObjectURL;
    }
  });

  if (failed) {
    console.log(`\n${failed} DualSense driver check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll DualSense driver checks passed.");
}

void main();
