import {
  DEFAULT_PAD_PEDAL_SOURCES,
  DEFAULT_PAD_STEER_STICK,
  matchPedalSet,
  PAD_LAYOUTS,
  type PadButtonBindings,
  type PadPedalSources,
  type PadSteerStick,
} from "@/lib/input/bindings";
import { DEFAULT_TELEMETRY_PORT, type InputDevice } from "@/lib/input/device-input";
import type { PlayerSettings } from "@/lib/settings/player-settings";

/**
 * SteerLink, the Windows app behind Settings > Controls > Phone Link: a phone, tilted like a steering wheel, that the
 * PC sees as an Xbox 360 controller (left stick steers, RT and LT are the pedals, RB and LB change gear). It listens
 * for our UDP telemetry on this PC (its shift lights and shift sound), on our default port.
 */
export const STEERLINK_URL = "https://steerlink.pages.dev/";
export const STEERLINK_PORT = DEFAULT_TELEMETRY_PORT;

/** The settings SteerLink's controls change: what Undo puts back */
export interface SteerLinkControls {
  device: InputDevice;
  padButtons: PadButtonBindings;
  pedalSources: PadPedalSources;
  steerStick: PadSteerStick;
  phoneTilt: boolean;
}

export const steerLinkControlsOf = (s: PlayerSettings): SteerLinkControls => ({
  device: s.device,
  padButtons: s.padButtons,
  pedalSources: s.padTuning.pedalSources,
  steerStick: s.padTuning.steerStick,
  phoneTilt: s.padTuning.phoneTilt,
});

export const withSteerLinkControls = (s: PlayerSettings, c: SteerLinkControls): PlayerSettings => ({
  ...s,
  device: c.device,
  padButtons: c.padButtons,
  padTuning: { ...s.padTuning, pedalSources: c.pedalSources, steerStick: c.steerStick, phoneTilt: c.phoneTilt },
});

/**
 * The controls SteerLink drives with: the Bumper shift layout and the triggers. The clutch goes too: SteerLink has
 * none, and one bound to a bumper would take a gear with it
 */
export const applySteerLinkControls = (s: PlayerSettings): PlayerSettings =>
  withSteerLinkControls(s, {
    device: "controller",
    padButtons: { ...PAD_LAYOUTS.bumper.buttons },
    pedalSources: { ...DEFAULT_PAD_PEDAL_SOURCES },
    steerStick: DEFAULT_PAD_STEER_STICK,
    phoneTilt: false,
  });

/**
 * Whether SteerLink can drive as the settings are now: its stick, pedals and gears where it sends them. The other
 * buttons don't matter to it, so a layout the player changed elsewhere still counts
 */
export function steerLinkControlsReady(s: PlayerSettings): boolean {
  const { pedalSources, steerStick, phoneTilt } = s.padTuning;
  const { shiftUp, shiftDown } = PAD_LAYOUTS.bumper.buttons;
  return (
    s.device === "controller" &&
    !phoneTilt &&
    steerStick === DEFAULT_PAD_STEER_STICK &&
    matchPedalSet(pedalSources, steerStick) === "triggers" &&
    s.padButtons.shiftUp === shiftUp &&
    s.padButtons.shiftDown === shiftDown
  );
}
