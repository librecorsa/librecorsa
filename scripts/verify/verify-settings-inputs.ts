/**
 * The settings rows only some inputs use, per input in use (input/inputs-in-use.ts and the `off` rules in
 * settings/defs.ts): Pedal help acts on keys and buttons only and steps aside for the car's TC and ABS; the steering
 * assists act on keys and on a stick; the phone's tilt goes round the stick. A row is off only when nothing in use needs it.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  brakeHelp,
  controllerFineTuning,
  controllerSteerAssist,
  keyAssistRowOff,
  padAssistRowOff,
  pedalHelpStrength,
  throttleHelp,
} from "../../src/components/settings/defs";
import { steeringFeel } from "../../src/components/menu/steps/ControllerStep";
import type { SettingsEnv } from "../../src/components/settings/env";
import { DRIVEN_KEEP_S, noteDevicePicked, noteDriving, resetInputsInUse } from "../../src/lib/input/inputs-in-use";
import { KeyboardPedalAssist } from "../../src/lib/input/keyboard-pedals";
import { DEFAULT_PLAYER_SETTINGS, type PlayerSettings } from "../../src/lib/settings/player-settings";
import { noAssistStickRange } from "../../src/lib/input/v4-pad-steer";
import { combineStickAndGyro } from "../../src/lib/input/gyro-steer";
import { serializeDriverAidsJson, type DriverAidsJson } from "../../src/lib/v4-aids-serializer";

let failed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message : String(err)}`);
  }
};

/** A plugged-in standard controller and a touch screen, or neither */
function hardware(pad: boolean, touch: boolean) {
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => (pad ? [{ mapping: "standard" }] : []) } });
  Object.defineProperty(globalThis, "window", { configurable: true, value: { matchMedia: () => ({ matches: touch }) } });
}

const noAids = { tc: 0, abs: 0 };
const env = (over: Partial<PlayerSettings> = {}, carAids = noAids) =>
  ({ settings: { ...DEFAULT_PLAYER_SETTINGS, assistPreset: "semi_pro", ...over }, carAids, vehicleModel: "amg-gt3" }) as unknown as SettingsEnv;

const steeringSpeed = controllerFineTuning.find((r) => r.id === "steeringRate")!;
const deadzone = controllerFineTuning.find((r) => r.id === "deadzone")!;
const feel = steeringFeel("feel");

/** Which rows are greyed: T/B/S the pedal helps and strength, K the keyboard's assist, A the pad's switch, R its sliders */
function greyed(e: SettingsEnv): string {
  const rows: [string, string | null | undefined][] = [
    ["T", throttleHelp.off!(e)],
    ["B", brakeHelp.off!(e)],
    ["S", pedalHelpStrength.off!(e)],
    ["K", keyAssistRowOff(e)],
    ["A", controllerSteerAssist.off!(e)],
    ["R", padAssistRowOff(e)],
  ];
  return rows.filter(([, off]) => off).map(([id]) => id).join("");
}

const frame = 1 / 60;
const drove = (keys: boolean, pad: boolean, touch: boolean, seconds = 1) => {
  for (let t = 0; t < seconds; t += frame) noteDriving(frame, { keys, pad, touch });
};
const fresh = (pad = false, touch = false) => {
  resetInputsInUse();
  hardware(pad, touch);
};

check("a keyboard alone: the keyboard's rows live, the controller's greyed", () => {
  fresh();
  assert.equal(greyed(env()), "AR");
});
check("a controller chosen: the pedal helps and the keyboard's assist greyed, the controller's live", () => {
  fresh(true);
  assert.equal(greyed(env({ device: "controller" })), "TBSK");
  assert.equal(throttleHelp.off!(env({ device: "controller" })), "Keys and touch buttons only");
});
check("a controller driven with the device left on Keyboard: the same", () => {
  fresh(true);
  assert.equal(greyed(env()), "", "before driving, either may be used");
  drove(false, true, false);
  assert.equal(greyed(env()), "TBSK");
});
check("keys next to a controller: both live; the keys forgotten a minute of driving after their last use", () => {
  fresh(true);
  drove(true, true, false);
  assert.equal(greyed(env()), "");
  drove(false, true, false, DRIVEN_KEEP_S + 1);
  assert.equal(greyed(env()), "TBSK");
});
check("picking a device forgets what drove before", () => {
  fresh(true);
  drove(false, true, false);
  noteDevicePicked("keyboard");
  assert.equal(greyed(env()), "AR");
});
check("a wheel: nothing of the pedal helps or the assists; keys next to it bring the keyboard's back", () => {
  fresh();
  assert.equal(greyed(env({ device: "wheel" })), "TBSKAR");
  drove(true, false, false);
  assert.equal(greyed(env({ device: "wheel" })), "AR");
});
check("mouse steering with the buttons as pedals keeps the pedal helps under a controller", () => {
  fresh(true);
  const mouse = { device: "controller" as const, mouseSteer: true, mousePedals: { ...DEFAULT_PLAYER_SETTINGS.mousePedals, mode: "buttons" as const } };
  assert.equal(greyed(env(mouse)), "K");
});
check("touch: buttons have both helps; sliders none, auto accelerate only the throttle's; neither has a stick", () => {
  const touch = (patch: Partial<PlayerSettings["touch"]>) => env({ touch: { ...DEFAULT_PLAYER_SETTINGS.touch, ...patch } });
  fresh(false, true);
  assert.equal(greyed(touch({ layout: "buttons", tiltSteer: false, autoThrottle: false })), "AR");
  assert.equal(greyed(touch({ layout: "sliders", tiltSteer: false, autoThrottle: false })), "TBSKAR");
  assert.equal(greyed(touch({ layout: "sliders", tiltSteer: true, autoThrottle: true })), "BKAR");
  assert.equal(greyed(touch({ layout: "buttons", tiltSteer: true, autoThrottle: false })), "KAR");
});
check("phone tilt with a controller: everything the tilt goes round is greyed, and says so", () => {
  fresh(true, true);
  const tilt = env({ device: "controller", padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, phoneTilt: true } });
  assert.equal(greyed(tilt), "TBSKAR");
  for (const row of [controllerSteerAssist, steeringSpeed, deadzone, feel]) assert.equal(row.off!(tilt), "Phone tilt steers", row.id);
});
check("the steering assist off: its preset, sliders and Steering speed wait for it; the switch and dead zone stay", () => {
  fresh(true);
  const off = env({ device: "controller", gamepadAssist: false });
  assert.equal(padAssistRowOff(off), "Needs Controller steering assist");
  assert.equal(steeringSpeed.off!(off), "Needs Controller steering assist");
  assert.equal(controllerSteerAssist.off!(off), null);
  assert.equal(deadzone.off!(off), null);
});
check("Pedal help steps aside for the car's TC and ABS, and for the car's own aids", () => {
  fresh();
  assert.equal(throttleHelp.off!(env({}, { tc: 3, abs: 0 })), "Works with TC off");
  assert.equal(brakeHelp.off!(env({}, { tc: 3, abs: 0 })), null);
  assert.equal(brakeHelp.off!(env({}, { tc: 0, abs: 3 })), "Works with ABS off");
  assert.equal(pedalHelpStrength.off!(env({}, { tc: 3, abs: 3 })), "Works with TC or ABS off");
  assert.equal(throttleHelp.off!(env({ assistPreset: "pro" })), "Not with “Car’s own” TC & ABS");
});
check("the strength waits for a help that is switched on", () => {
  fresh();
  const keyboardTuning = { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, exitAssist: false, brakeAssist: false };
  assert.equal(pedalHelpStrength.off!(env({ keyboardTuning })), "Needs Throttle help or Brake help");
});

check("0 % is none: pedal help strength 0 leaves the keys' pedals whole", () => {
  const help = new KeyboardPedalAssist();
  for (let i = 0; i < 500; i++) {
    assert.equal(help.brakeScale(true, 1, 1.4, 0.002, true, 0), 1);
    assert.equal(help.throttleScale(true, 1, 1.6, 20, 0.002, true, 0), 1);
  }
});
check("0 % is none: self-steer and yaw damping at 0 reach V4 as nothing", () => {
  const steering = (selfSteerStrength: number, dampingStrength: number) => {
    const t = { selfSteerStrength, dampingStrength };
    const s = {
      ...DEFAULT_PLAYER_SETTINGS,
      padTuning: { ...DEFAULT_PLAYER_SETTINGS.padTuning, ...t },
      keyboardTuning: { ...DEFAULT_PLAYER_SETTINGS.keyboardTuning, ...t },
    };
    return (JSON.parse(serializeDriverAidsJson("amg-gt3", s, { tcLevel: 0, tc2Level: 1, tcSlipAngleLevel: 0, absLevel: 0 }, true, true, "f")) as DriverAidsJson).steering;
  };
  const none = steering(0, 0);
  for (const device of [none.controller, none.keyboard]) {
    assert.equal(device.max_self_steer_angle_deg, 0);
    assert.equal(device.damping_strength, 0);
  }
  assert.equal(none.controller.pad_free_wheel, 0);
  const some = steering(0.05, 0.05);
  assert.ok(Number(some.controller.max_self_steer_angle_deg) > 0 && Number(some.controller.damping_strength) > 0);
  // The free wheel is self-steer in a slide: whole from the default 50 % up, in step with the slider below it
  const free = [0, 0.05, 0.25, 0.45, 0.5, 0.75, 1].map((s) => steering(s, 0.5).controller.pad_free_wheel);
  assert.deepEqual(free.map((x) => Number(Number(x).toFixed(9))), [0, 0.1, 0.5, 0.9, 1, 1, 1]);
});

check("steering assist off: less lock with speed, from the speed alone", () => {
  const lock = 21.4;
  const wheelDeg = [30, 60, 120, 180, 240].map((kmh) => noAssistStickRange(kmh / 3.6, lock) * lock);
  assert.equal(wheelDeg[0], lock, "full lock at pit speed");
  assert.deepEqual(wheelDeg.slice(1).map((d) => d.toFixed(1)), ["10.4", "6.0", "5.0", "4.6"]);
  assert.equal(noAssistStickRange(-3, lock), 1, "reversing");
});

check("steering assist off: the stick's part gets less lock with speed, a gyro's tilt goes to the rack in full (#685)", () => {
  const range = noAssistStickRange(120 / 3.6, 21.4);
  for (const side of [1, -1]) {
    assert.equal(combineStickAndGyro(0, side, range), side, "a full tilt is full lock at 120 km/h");
    assert.equal(combineStickAndGyro(0, 0.5 * side, range), 0.5 * side, "half a tilt is half lock");
    assert.equal(combineStickAndGyro(side, 0, range), side * range, "a full stick keeps its speed range");
    assert.equal(combineStickAndGyro(side, undefined, range), side * range, "without a gyro too");
    assert.equal(combineStickAndGyro(side, 0.25 * side, range), side * (range + 0.25), "the two add");
    assert.equal(combineStickAndGyro(side, 0.9 * side, range), side, "held to full lock");
    assert.equal(combineStickAndGyro(side, -0.25 * side, range), side * (range - 0.25), "one against the other");
  }
  // With the assist on the range is 1: the sum as it was
  assert.equal(combineStickAndGyro(0.3, 0.4, 1), combineStickAndGyro(0.3, 0.4));
  const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
  assert.match(session, /padSteer: [^\n]*combineStickAndGyro\(padStick, gyroStick, stickRange\)/, "the session scales the stick before the gyro is added");
  assert.doesNotMatch(session, /gamepadStick \* stickRange/, "and not the sum");
});

console.log(failed ? `\n${failed} check(s) failed` : "\nall settings-input checks passed");
process.exit(failed ? 1 : 0);
