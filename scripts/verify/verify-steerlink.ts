/**
 * Settings > Controls > Phone Link (SteerLink, input/steerlink.ts): what Apply sets is what SteerLink sends as an Xbox
 * 360 controller, whatever the controls were before, and Undo puts all of it back.
 *   npx tsx scripts/verify/verify-steerlink.ts
 */
import assert from "node:assert/strict";
import { PAD_LAYOUT_IDS, PAD_LAYOUTS, withPedalSet } from "../../src/lib/input/bindings";
import { padPedals } from "../../src/lib/input/device-input";
import {
  applySteerLinkControls,
  steerLinkControlsOf,
  steerLinkControlsReady,
  withSteerLinkControls,
} from "../../src/lib/input/steerlink";
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings, type PlayerSettings } from "../../src/lib/settings/player-settings";

const d = DEFAULT_PLAYER_SETTINGS;
/** Xbox 360 buttons as the Gamepad API numbers them */
const LB = 4, RB = 5, LT = 6, RT = 7;
const pad = (pressed: Record<number, number>) =>
  ({
    id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)",
    mapping: "standard",
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: (pressed[i] ?? 0) > 0.5, touched: false, value: pressed[i] ?? 0 })),
  }) as unknown as Gamepad;

const starts: Record<string, PlayerSettings> = {
  defaults: d,
  keyboard: { ...d, device: "keyboard" },
  wheel: { ...d, device: "wheel" },
  "right stick steers": { ...d, padTuning: { ...d.padTuning, steerStick: "right" } },
  "phone tilt": { ...d, padTuning: { ...d.padTuning, phoneTilt: true } },
  "clutch on RB": { ...d, padTuning: { ...d.padTuning, pedalSources: { ...d.padTuning.pedalSources, clutch: { kind: "button", button: RB } } } },
};
for (const id of PAD_LAYOUT_IDS)
  starts[`layout ${id}`] = {
    ...d,
    device: "controller",
    padButtons: { ...PAD_LAYOUTS[id].buttons },
    padTuning: { ...d.padTuning, pedalSources: withPedalSet(d.padTuning.pedalSources, PAD_LAYOUTS[id].pedals) },
  };

for (const [name, before] of Object.entries(starts)) {
  const s = applySteerLinkControls(before);
  assert.equal(s.device, "controller", name);
  assert.deepEqual([s.padButtons.shiftUp, s.padButtons.shiftDown], [RB, LB], name);
  assert.equal(s.padTuning.steerStick, "left", name);
  assert.equal(s.padTuning.phoneTilt, false, name);
  assert.ok(padPedals(pad({ [RT]: 1 }), s.padTuning).throttle > 0.99, `${name}: RT is the throttle`);
  assert.ok(padPedals(pad({ [LT]: 1 }), s.padTuning).brake > 0.99, `${name}: LT is the brake`);
  assert.equal(steerLinkControlsReady(s), true, name);
  // Saved and loaded again, it still counts as set up
  assert.equal(steerLinkControlsReady(parsePlayerSettings(JSON.parse(JSON.stringify(s)))), true, `${name}: after a reload`);
  assert.deepEqual(withSteerLinkControls(s, steerLinkControlsOf(before)), before, `${name}: Undo`);
  console.log(`  ok  from ${name}`);
}

assert.equal(steerLinkControlsReady({ ...d, device: "controller" }), false, "GT style has the camera and the HUD on the bumpers");
const applied = applySteerLinkControls(d);
assert.equal(steerLinkControlsReady({ ...applied, padButtons: { ...applied.padButtons, camera: null } }), true, "another button changed");
assert.equal(steerLinkControlsReady({ ...applied, padButtons: { ...applied.padButtons, shiftUp: 0 } }), false, "a gear moved");
console.log("verify-steerlink: all checks passed");
