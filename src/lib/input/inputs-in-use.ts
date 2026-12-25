/**
 * Which inputs the player is driving with, for the settings rows only some inputs use (Pedal help on keys and buttons,
 * the steering assists on keys and a stick). A player may use two at once, so this is a set: what has driven the car
 * lately, and the device chosen in the settings. A row is greyed only when none of them needs it.
 *
 * The drive session notes what drives (`noteDriving`, by driving time, so nothing changes while a menu is up) and the
 * device being picked (`noteDevicePicked`). The default device, Keyboard, says nothing until it is picked: many players
 * with a controller never change it.
 */
import { isTouchDevice } from "@/lib/input/touch-input";
import type { PlayerSettings } from "@/lib/settings/player-settings";

export type DrivenInput = "keys" | "pad" | "touch";

/** An input still counts this much driving after it last drove */
export const DRIVEN_KEEP_S = 60;

let clockS = 0;
const lastDrivenS = new Map<DrivenInput, number>();
let picked: PlayerSettings["device"] | null = null;

/** One frame of driving: `used` says which inputs moved the car in it (none in a frame says nothing) */
export function noteDriving(dtSeconds: number, used: Readonly<Record<DrivenInput, boolean>>): void {
  if (!used.keys && !used.pad && !used.touch) return;
  clockS += dtSeconds;
  if (used.keys) lastDrivenS.set("keys", clockS);
  if (used.pad) lastDrivenS.set("pad", clockS);
  if (used.touch) lastDrivenS.set("touch", clockS);
}

/** The player changed the input device: that is the newest thing known, so what drove before is forgotten */
export function noteDevicePicked(device: PlayerSettings["device"]): void {
  picked = device;
  lastDrivenS.clear();
}

/** As on a fresh page (the tests) */
export function resetInputsInUse(): void {
  clockS = 0;
  lastDrivenS.clear();
  picked = null;
}

/** What the browser has plugged in, read when a row is drawn */
function hardware(): { pad: boolean; touchScreen: boolean } {
  let pad = false;
  try {
    pad = Array.from(globalThis.navigator?.getGamepads?.() ?? []).some((p) => p?.mapping === "standard");
  } catch {
    // (a permissions policy may refuse the gamepads)
  }
  return { pad, touchScreen: isTouchDevice() };
}

export interface InputsInUse {
  /** Something in use presses the pedals on or off, as Pedal help needs: keys, pedal buttons or auto accelerate */
  throttleButton: boolean;
  brakeButton: boolean;
  /** Keys or steering buttons, which steer through the keyboard's assist */
  keySteering: boolean;
  /** A controller's stick steers, through the controller's assist */
  stickSteering: boolean;
  /** The phone's tilt steers in place of the controller's stick */
  phoneTiltSteering: boolean;
}

export function inputsInUse(s: PlayerSettings, hw: { pad: boolean; touchScreen: boolean } = hardware()): InputsInUse {
  const chosen = picked ?? (s.device !== "keyboard" ? s.device : null);
  const driven = new Set<DrivenInput>();
  for (const [input, at] of lastDrivenS) if (clockS - at <= DRIVEN_KEEP_S) driven.add(input);
  const touchUp = s.touch.mode === "on" || (s.touch.mode === "auto" && hw.touchScreen);
  const known = driven.size > 0 || chosen !== null;
  // With nothing chosen or driven yet: a phone is its touch screen, else the keyboard, and a controller plugged in
  const keys = known ? driven.has("keys") || chosen === "keyboard" : !touchUp;
  const pad = known ? driven.has("pad") || chosen === "controller" : hw.pad;
  const touch = known ? driven.has("touch") : touchUp;
  const tilt = pad && s.padTuning.phoneTilt && hw.touchScreen;
  const mouseButtons = s.mouseSteer && s.mousePedals.mode === "buttons";
  const touchButtons = touch && s.touch.layout === "buttons";
  return {
    throttleButton: keys || mouseButtons || touchButtons || (touch && s.touch.autoThrottle),
    brakeButton: keys || mouseButtons || touchButtons,
    keySteering: keys || (touchButtons && !s.touch.tiltSteer),
    stickSteering: pad && !tilt,
    phoneTiltSteering: tilt,
  };
}
