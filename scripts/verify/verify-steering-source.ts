/**
 * The steering stays on the wheel it was bound to (#432: "after pressing another button the wheel will not steer"):
 *   npx tsx scripts/verify/verify-steering-source.ts
 *
 * Through the real `connectedPads` (a faked `navigator.getGamepads`) and the real `DeviceInputReader.read`:
 *  - a base that shows the browser two gamepads under one `Gamepad.id` (a wheel and a second HID interface, or two of a
 *    kind) keeps each one's name while it stays plugged in, whichever slot a later one lands in, and gets its names back
 *    by what each one has (axes, buttons) after both were gone;
 *  - a wheel with no steering binding keeps steering when a button box shows up in a lower slot.
 * No hardware: the two-gamepads-one-id layout is how the game names such devices, not a capture of a MOZA R3.
 */
import assert from "node:assert/strict";
import { DEFAULT_PAD_BUTTONS } from "../../src/lib/input/bindings";
import { DEFAULT_WHEEL_SETTINGS, DeviceInputReader, connectedPads, type PadLike, type WheelSettings } from "../../src/lib/input/device-input";
import { resetPadNamesForTests } from "../../src/lib/input/menu-gamepad";

let passed = 0;
let failed = 0;
function check(name: string, fn: () => void) {
  resetPadNamesForTests();
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(e as Error).message.split("\n")[0]}`);
  }
}

const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
let slots: (PadLike | null)[] = [];
Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: DESKTOP, getGamepads: () => slots } });

const R3 = "MOZA R3 Racing Wheel and Pedals (Vendor: 346e Product: 0005)";
const pad = (id: string, index: number, axes: number[], buttons = 32, pressed: number[] = []): PadLike => ({
  id,
  index,
  mapping: "",
  connected: true,
  axes,
  buttons: Array.from({ length: buttons }, (_, i) => ({ pressed: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 })),
});
/** The wheel: steering on X, throttle on Z, brake on Rz (released at −1) */
const wheelPad = (index: number, steer: number, throttle = -1) => pad(R3, index, [steer, 0, throttle, 0, 0, -1, -1], 32);
/** The same base's second gamepad: a few buttons, no axis that moves */
const extraPad = (index: number, pressed: number[] = []) => pad(R3, index, [0, 0], 8, pressed);

const bound: WheelSettings = {
  ...DEFAULT_WHEEL_SETTINGS,
  rotationDeg: 360,
  steer: { padId: R3, axis: 0, center: 0, invert: false },
  throttle: { padId: R3, axis: 2, idle: -1, full: 1 },
  brake: { padId: R3, axis: 5, idle: -1, full: 1 },
};
const settings = (wheel: WheelSettings) => ({ wheel, padButtons: DEFAULT_PAD_BUTTONS });

console.log("== A base that is two gamepads under one id");
check("the wheel keeps its name when the second gamepad shows up in a lower slot", () => {
  const reader = new DeviceInputReader();
  slots = [null, wheelPad(1, 0.5, 1)];
  let frame = reader.read(connectedPads(), settings(bound), 1 / 60, "lc26");
  assert.equal(frame.source, "wheel");
  assert.ok((frame.analogSteer ?? 0) > 0.4, "steers before");
  assert.ok(frame.throttle > 0.9, "throttle before");
  // A button on the second gamepad: the browser shows it now, in the free slot under the wheel's
  slots = [extraPad(0, [3]), wheelPad(1, 0.5, 1)];
  const pads = connectedPads();
  assert.deepEqual(pads.map((p) => [p.index, p.id]), [[0, `${R3} #2`], [1, R3]], "the wheel is still the plain id");
  frame = reader.read(pads, settings(bound), 1 / 60, "lc26");
  assert.equal(frame.source, "wheel");
  assert.ok((frame.analogSteer ?? 0) > 0.4, `still steers (${frame.analogSteer})`);
  assert.ok(frame.throttle > 0.9, `the throttle still reads (${frame.throttle})`);
  assert.notEqual(frame.wheelLost, true);
});
check("the names hold for as long as both stay plugged in, and a third takes the next free one", () => {
  slots = [null, wheelPad(1, 0)];
  connectedPads();
  slots = [extraPad(0), wheelPad(1, 0)];
  for (let i = 0; i < 3; i++) assert.deepEqual(connectedPads().map((p) => p.id), [`${R3} #2`, R3]);
  slots = [extraPad(0), wheelPad(1, 0), extraPad(2)];
  assert.deepEqual(connectedPads().map((p) => p.id), [`${R3} #2`, R3, `${R3} #3`]);
  // The second unplugged: its name is free again, the others keep theirs
  slots = [null, wheelPad(1, 0), extraPad(2)];
  assert.deepEqual(connectedPads().map((p) => p.id), [R3, `${R3} #3`]);
  slots = [extraPad(0), wheelPad(1, 0), extraPad(2)];
  assert.deepEqual(connectedPads().map((p) => p.id), [`${R3} #2`, R3, `${R3} #3`]);
});
check("both gone and back in the other order (a USB reset, a WebHID connect): each gets its name back by its axes and buttons", () => {
  const reader = new DeviceInputReader();
  slots = [wheelPad(0, 0.5), extraPad(1)];
  assert.deepEqual(connectedPads().map((p) => p.id), [R3, `${R3} #2`]);
  reader.read(connectedPads(), settings(bound), 1 / 60, "lc26");
  slots = [null, null];
  assert.equal(reader.read(connectedPads(), settings(bound), 1 / 60, "lc26").wheelLost, true, "unplugged: the drive pauses");
  slots = [extraPad(0), wheelPad(1, 0.5)];
  const pads = connectedPads();
  assert.deepEqual(pads.map((p) => p.id), [`${R3} #2`, R3]);
  assert.ok((reader.read(pads, settings(bound), 1 / 60, "lc26").analogSteer ?? 0) > 0.4);
});
check("two of a kind, first seen together, are still numbered in slot order; one alone has the plain id", () => {
  const box = (index: number) => pad("Button Box (Vendor: 1209 Product: 0001)", index, [0], 16);
  slots = [box(0), box(1)];
  assert.deepEqual(connectedPads().map((p) => p.id), ["Button Box (Vendor: 1209 Product: 0001)", "Button Box (Vendor: 1209 Product: 0001) #2"]);
  resetPadNamesForTests();
  slots = [null, box(1)];
  assert.deepEqual(connectedPads().map((p) => p.id), ["Button Box (Vendor: 1209 Product: 0001)"]);
});

console.log("== A wheel with no steering binding");
check("a button box showing up in a lower slot does not take the steering from it", () => {
  const reader = new DeviceInputReader();
  const wheelId = "Some Wheel Base (Vendor: 1234 Product: 0001)";
  const boxId = "Button Box (Vendor: 1209 Product: 0001)";
  slots = [null, pad(wheelId, 1, [0.5, 0, 0], 16)];
  let frame = reader.read(connectedPads(), settings(DEFAULT_WHEEL_SETTINGS), 1 / 60);
  assert.equal(frame.source, "legacy");
  assert.ok((frame.analogSteer ?? 0) > 0.4);
  slots = [pad(boxId, 0, [0, 0], 16, [2]), pad(wheelId, 1, [0.5, 0, 0], 16)];
  frame = reader.read(connectedPads(), settings(DEFAULT_WHEEL_SETTINGS), 1 / 60);
  assert.ok((frame.analogSteer ?? 0) > 0.4, `the wheel still steers (${frame.analogSteer})`);
  // Unplugged, the steering goes to what is left, as before
  slots = [pad(boxId, 0, [0.25, 0], 16), null];
  frame = reader.read(connectedPads(), settings(DEFAULT_WHEEL_SETTINGS), 1 / 60);
  assert.ok(Math.abs((frame.analogSteer ?? 0) - 0.25) < 1e-6);
});
check("a controller with the standard layout still takes over from an unbound wheel, as it always did", () => {
  const reader = new DeviceInputReader();
  slots = [null, pad("Some Wheel Base (Vendor: 1234 Product: 0001)", 1, [0.5, 0, 0], 16)];
  reader.read(connectedPads(), settings(DEFAULT_WHEEL_SETTINGS), 1 / 60);
  slots = [{ ...pad("Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)", 0, [0.1, 0, 0, 0], 17), mapping: "standard" }, slots[1]];
  assert.equal(reader.read(connectedPads(), settings(DEFAULT_WHEEL_SETTINGS), 1 / 60).source, "controller");
});

console.log(`\n${passed} checks passed${failed ? `, ${failed} failed` : ""}`);
if (failed) process.exit(1);
