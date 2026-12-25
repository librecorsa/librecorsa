/**
 * The notice while the car ignores the player's steering and pedals (#432), and what a wheel's buttons can reach:
 *   npx tsx scripts/verify/verify-input-off-notice.ts
 *
 * Covers the rule the HUD draws (`inputOffNotice`), not the drawing: the free camera and the autopilot each name the
 * control that hands the car back on the device that drives, and nothing shows in a replay, while watching or on the
 * cool-down lap. Also that no default wheel button (the unconfigured wheel's fallback, any listed preset) reaches the
 * free camera, which a controller or wheel button only toggles once the player binds one.
 */
import assert from "node:assert/strict";
import { inputOffNotice, type InputOffState } from "../../src/lib/input/input-off-notice";
import { BUMPER_SHIFT_BUTTONS, GT_STYLE_BUTTONS, PAD_ACTIONS, WHEEL_FALLBACK_BUTTONS } from "../../src/lib/input/bindings";
import { KNOWN_DEVICES } from "../../src/lib/input/wheel-devices";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const base: InputOffState = {
  cameraMode: "cockpit",
  autopilot: false,
  own: true,
  flagged: false,
  device: "wheel",
  freeCameraKey: "F7",
  autopilotKey: "P",
  freeCameraButton: { controller: null, wheel: null },
};

console.log("== The notice");
check("driving normally: nothing", () => {
  assert.equal(inputOffNotice(base), null);
  assert.equal(inputOffNotice({ ...base, cameraMode: "tv_side" }), null);
});
check("free camera on a wheel with no button bound names the key", () => {
  assert.deepEqual(inputOffNotice({ ...base, cameraMode: "free" }), { reason: "freeCamera", control: { kind: "key", label: "F7" } });
  assert.deepEqual(inputOffNotice({ ...base, cameraMode: "free", device: "controller" }), { reason: "freeCamera", control: { kind: "key", label: "F7" } });
  assert.deepEqual(inputOffNotice({ ...base, cameraMode: "free", device: undefined }), { reason: "freeCamera", control: { kind: "key", label: "F7" } });
});
check("free camera with a button bound on the device that drives names the button", () => {
  const s = { ...base, cameraMode: "free", freeCameraButton: { controller: "LS", wheel: "Button 14" } };
  assert.deepEqual(inputOffNotice(s), { reason: "freeCamera", control: { kind: "button", label: "Button 14" } });
  assert.deepEqual(inputOffNotice({ ...s, device: "controller" }), { reason: "freeCamera", control: { kind: "button", label: "LS" } });
  // The keyboard is told its key, whatever a pad has bound
  assert.deepEqual(inputOffNotice({ ...s, device: "keyboard" }), { reason: "freeCamera", control: { kind: "key", label: "F7" } });
});
check("free camera with nothing to press (key unbound, touch) points at the pause menu", () => {
  assert.deepEqual(inputOffNotice({ ...base, cameraMode: "free", freeCameraKey: "—" }), { reason: "freeCamera", control: { kind: "menu" } });
  assert.deepEqual(inputOffNotice({ ...base, cameraMode: "free", device: "touch" }), { reason: "freeCamera", control: { kind: "menu" } });
});
check("autopilot: a pedal on a wheel, a pad or touch, the key on the keyboard", () => {
  assert.deepEqual(inputOffNotice({ ...base, autopilot: true }), { reason: "autopilot", control: { kind: "pedal" } });
  assert.deepEqual(inputOffNotice({ ...base, autopilot: true, device: "controller" }), { reason: "autopilot", control: { kind: "pedal" } });
  assert.deepEqual(inputOffNotice({ ...base, autopilot: true, device: "touch" }), { reason: "autopilot", control: { kind: "pedal" } });
  assert.deepEqual(inputOffNotice({ ...base, autopilot: true, device: "keyboard" }), { reason: "autopilot", control: { kind: "key", label: "P" } });
  assert.deepEqual(inputOffNotice({ ...base, autopilot: true, device: undefined, autopilotKey: "" }), { reason: "autopilot", control: { kind: "pedal" } });
});
check("the free camera is said first: it takes the pedals that would take the car back", () => {
  assert.equal(inputOffNotice({ ...base, cameraMode: "free", autopilot: true })?.reason, "freeCamera");
});
check("not in a replay or while watching, and not the cool-down lap's autopilot", () => {
  assert.equal(inputOffNotice({ ...base, cameraMode: "free", own: false }), null);
  assert.equal(inputOffNotice({ ...base, autopilot: true, own: false }), null);
  assert.equal(inputOffNotice({ ...base, autopilot: true, flagged: true }), null);
  // The free camera still takes the car after the flag
  assert.equal(inputOffNotice({ ...base, cameraMode: "free", flagged: true })?.reason, "freeCamera");
});

console.log("== What a wheel's buttons reach by default");
check("the autopilot is no controller or wheel action", () => {
  assert.ok(!PAD_ACTIONS.some(({ id }) => (id as string) === "autopilot" || (id as string) === "replay" || (id as string) === "mouseSteer"));
});
check("no default layout gives the free camera a button", () => {
  for (const map of [WHEEL_FALLBACK_BUTTONS, BUMPER_SHIFT_BUTTONS, GT_STYLE_BUTTONS]) assert.equal(map.freeCamera, null);
});
check("no listed wheel (MOZA R3 included) pre-binds the free camera or the TV camera", () => {
  const r3 = KNOWN_DEVICES.filter((d) => d.vendorId === 0x346e && [0x0005, 0x0015, 0x0017].includes(d.productId));
  assert.equal(r3.length, 3);
  for (const d of KNOWN_DEVICES) {
    assert.equal(d.buttons?.freeCamera, undefined, d.name);
    assert.equal(d.buttons?.tvCamera, undefined, d.name);
  }
});

console.log(`\n${passed} checks passed`);
