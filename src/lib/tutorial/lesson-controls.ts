/**
 * The controls the guided first lap names: the ones the player has bound, on the device they are driving with now. No
 * DOM and no words: GuidedLapCard.tsx draws them as keys, buttons and names.
 */
import type { PadPedalSource } from "@/lib/input/bindings";
import type { ButtonBinding } from "@/lib/input/device-input";
import type { PlayerSettings } from "@/lib/settings/player-settings";
import type { CarTelemetry } from "@/types/f1";
import type { LessonAids } from "./guided-lap";

export type LessonDevice = NonNullable<CarTelemetry["drivingInput"]>;
/** A control with no key or button of its own, by name */
export type LessonControlName = "throttle" | "brake" | "wheel" | "steering" | "tilt" | "mouse" | "mouseLeft" | "mouseRight" | "mouseForward" | "mouseBack";
export type LessonControl =
  /** A `KeyboardEvent.code` */
  | { key: string }
  /** A standard-mapping button */
  | { pad: number }
  | { stick: "left" | "right"; dir: "up" | "down" | "left" | "right" | null }
  | { wheel: ButtonBinding }
  | { name: LessonControlName };

export interface LessonControls {
  device: LessonDevice;
  throttle: LessonControl | null;
  brake: LessonControl | null;
  /** Towards the corner's side */
  steer: LessonControl | null;
  /** Starts the lap again; null where only the pause menu does (touch) */
  restart: LessonControl | null;
  /** The MFD's page button, else the one that opens it, which skips the lesson while it runs; null: the card's own button */
  skip: LessonControl | null;
  /** `skip` is the MFD's opening button: it has no page button here */
  skipOnToggle: boolean;
  /** With a manual gearbox only */
  gearUp: LessonControl | null;
}

/** The device driven with now, else the one set up (the touch controls while they show and nothing else is picked) */
export const lessonDevice = (used: LessonDevice | undefined, setting: PlayerSettings["device"], touchShown: boolean): LessonDevice =>
  used ?? (setting === "keyboard" && touchShown ? "touch" : setting);

const key = (codes: readonly string[] | undefined): LessonControl | null => (codes?.[0] ? { key: codes[0] } : null);
const pad = (button: number | null | undefined): LessonControl | null => (button === null || button === undefined ? null : { pad: button });

/** A controller's pedal: a trigger, half a stick, or a whole one */
function pedal(source: PadPedalSource | null): LessonControl | null {
  if (!source) return null;
  if (source.kind === "button") return { pad: source.button };
  if (source.kind === "stick") return { stick: source.stick, dir: null };
  const across = source.axis % 2 === 0;
  return { stick: source.axis < 2 ? "left" : "right", dir: across ? (source.sign < 0 ? "left" : "right") : source.sign < 0 ? "up" : "down" };
}

type Bindings = Pick<PlayerSettings, "keys" | "padButtons" | "padTuning" | "wheel" | "mouseSteer" | "mousePedals" | "touch" | "autoGearbox">;

export function lessonControls(device: LessonDevice, s: Bindings, side: 1 | -1): LessonControls {
  const dir = side > 0 ? "right" : "left";
  switch (device) {
    case "controller":
      return {
        device,
        throttle: pedal(s.padTuning.pedalSources.throttle),
        brake: pedal(s.padTuning.pedalSources.brake),
        steer: { stick: s.padTuning.steerStick ?? "left", dir },
        restart: pad(s.padButtons.restart),
        skip: pad(s.padButtons.mfdPage ?? s.padButtons.mfd),
        skipOnToggle: s.padButtons.mfdPage == null,
        gearUp: s.autoGearbox ? null : pad(s.padButtons.shiftUp),
      };
    case "wheel": {
      const own = (b: ButtonBinding | null | undefined): LessonControl | null => (b ? { wheel: b } : null);
      return {
        device,
        throttle: { name: "throttle" },
        brake: { name: "brake" },
        steer: { name: "wheel" },
        // (a button the rim has none for is on the keyboard beside it)
        restart: own(s.wheel.buttons.restart) ?? key(s.keys.restart),
        skip: own(s.wheel.buttons.mfdPage) ?? own(s.wheel.buttons.mfd) ?? key(s.keys.mfdPage),
        skipOnToggle: !s.wheel.buttons.mfdPage && Boolean(s.wheel.buttons.mfd),
        gearUp: s.autoGearbox ? null : own(s.wheel.buttons.shiftUp),
      };
    }
    case "touch":
      return {
        device,
        throttle: { name: "throttle" },
        brake: { name: "brake" },
        steer: { name: s.touch.tiltSteer ? "tilt" : "steering" },
        restart: null,
        skip: null,
        skipOnToggle: false,
        // (the shift pads are on screen with their own names)
        gearUp: null,
      };
    default: {
      const mouse = s.mouseSteer ? s.mousePedals.mode : "off";
      const height = (forward: boolean): LessonControl => ({ name: forward !== s.mousePedals.invert ? "mouseForward" : "mouseBack" });
      return {
        device: "keyboard",
        throttle: mouse === "buttons" ? { name: "mouseLeft" } : mouse === "height" ? height(true) : key(s.keys.throttle),
        brake: mouse === "buttons" ? { name: "mouseRight" } : mouse === "height" ? height(false) : key(s.keys.brake),
        steer: s.mouseSteer ? { name: "mouse" } : key(side > 0 ? s.keys.steerRight : s.keys.steerLeft),
        restart: key(s.keys.restart),
        skip: key(s.keys.mfdPage) ?? key(s.keys.mfd),
        skipOnToggle: !s.keys.mfdPage[0],
        gearUp: s.autoGearbox ? null : key(s.keys.shiftUp),
      };
    }
  }
}

/** What the touch controls do by themselves (their auto throttle and auto brakes work only while they drive) */
export const lessonAids = (device: LessonDevice, touch: Pick<PlayerSettings["touch"], "autoThrottle" | "autoBrake">): LessonAids => ({
  throttle: device === "touch" && touch.autoThrottle,
  // (the low setting only helps out late: the braking is still the driver's to do)
  brake: device === "touch" && touch.autoBrake === "high",
});
