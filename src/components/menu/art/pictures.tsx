"use client";

import React from "react";
import type { AssistLevel } from "@/components/settings/defs";
import { cx } from "@/components/ui/styles";
import { keyLabel, type KeyBindings } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import type { TimeOfDayId, WeatherPresetId } from "@/lib/sim/weather";
import type { CameraMode } from "@/types/f1";
import { phoneScene, wheelScene } from "./device-scenes";
import { assistScene, cameraScene } from "./driving-scenes";
import { keyboardScene, keyLayoutScene } from "./keyboard-scenes";
import { Picture } from "./Picture";
import { timeScene, weatherScene } from "./sky-scenes";

/** The drawn pictures of the menu's choice tiles (`OptionTile`'s `picture`): what to show, each filling its frame */
export const AssistArt = ({ level }: { level: AssistLevel }) => <Picture name={`assist-${level}`} svg={() => assistScene(level)} />;
export const CameraArt = ({ mode }: { mode: CameraMode }) => <Picture name={`camera-${mode}`} svg={() => cameraScene(mode)} className="object-bottom" />;
export const WheelArt = () => <Picture name="wheel" svg={wheelScene} />;
export const PhoneArt = ({ tilt, pedals }: { tilt: boolean; pedals: boolean }) => <Picture name={`phone-${tilt}-${pedals}`} svg={() => phoneScene(tilt, pedals)} />;
export const TimeOfDayArt = ({ time }: { time: TimeOfDayId }) => <Picture name={`time-${time}`} svg={() => timeScene(time)} />;
export const WeatherArt = ({ weather }: { weather: WeatherPresetId }) => <Picture name={`weather-${weather}`} svg={() => weatherScene(weather)} />;

/** The keyboard, the player's own driving keys lit with what they print (Z Q S D on AZERTY) */
export function KeyboardArt({ keys }: { keys: KeyBindings }) {
  useKeyLayout();
  const drive = [...keys.throttle, ...keys.brake, ...keys.steerLeft, ...keys.steerRight];
  return <Picture name={`keyboard-${drive.map((k) => k + keyLabel(k)).join()}-${keyLabel("KeyQ")}`} svg={() => keyboardScene(keys)} />;
}

/**
 * A key layout: the keys that drive lit, the MFD's beside them, each half captioned with what it does. A phone's narrow
 * frame has the driving keys alone, and the tile's own line says the rest
 */
export function KeyLayoutArt({ drive, mfd, captions }: { drive: readonly string[]; mfd: readonly string[]; captions: { drive: string; mfd: string } }) {
  useKeyLayout();
  const name = `keys-${[...drive, ...mfd].map((k) => k + keyLabel(k)).join()}`;
  // The letters are left and the arrows right, as on the keyboard, in every reading direction
  const halves = drive[0].startsWith("Arrow") ? (["mfd", "drive"] as const) : (["drive", "mfd"] as const);
  return (
    <>
      <Picture name={`${name}-wide`} svg={() => keyLayoutScene(drive, mfd, true)} className="phone:hidden" />
      <Picture name={name} svg={() => keyLayoutScene(drive, mfd, false)} className="hidden phone:block" />
      <span dir="ltr" className="absolute inset-x-0 top-2 grid grid-cols-2 phone:hidden">
        {halves.map((half) => (
          <span key={half} dir="auto" className={cx("truncate px-2 text-center text-lc-caption font-semibold", half === "drive" ? "text-lc-chalk" : "text-lc-fog")}>
            {captions[half]}
          </span>
        ))}
      </span>
    </>
  );
}

/** The ground of the pictures, for a drawing that brings none of its own (`PadArt`) */
export const PictureGround = ({ children, className }: { children: React.ReactNode; className?: string }) => (
  <span className={cx("flex size-full items-center justify-center bg-lc-well p-3 phone:p-2", className)}>{children}</span>
);
