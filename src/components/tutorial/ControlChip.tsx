"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { t } from "@/i18n/runtime";
import { useInputMode } from "@/components/menu/input-mode";
import { ARROW_OF, PadButton } from "@/components/hud/mfd/MfdPrompts";
import { KeyCap, PadGlyph } from "@/components/ui/prompts";
import { keyLabel, padButtonLabel } from "@/lib/input/bindings";
import { neutralWords } from "@/lib/input/neutral-control";
import type { LessonControl } from "@/lib/tutorial/lesson-controls";

/** One of the player's own controls: its key cap or button glyph, else its name in a cap */
export const ControlChip: React.FC<{ control: LessonControl }> = ({ control }) => {
  const tx = useTranslations("hud.guidedLap.control");
  const { family } = useInputMode();
  if ("key" in control) return ARROW_OF[control.key] ? <KeyCap arrow={ARROW_OF[control.key]} /> : <KeyCap>{keyLabel(control.key)}</KeyCap>;
  if ("pad" in control) return <PadButton button={control.pad} family={family} />;
  if ("stick" in control) {
    const stick = control.stick === "left" ? "ls" : "rs";
    return <PadGlyph button={control.dir ? `${stick}-${control.dir}` : stick} family={family} />;
  }
  return <KeyCap>{"wheel" in control ? neutralWords().wheelButton(control.wheel) : tx(control.name)}</KeyCap>;
};

/** The same in words, for the headset's line */
export function controlText(control: LessonControl): string {
  if ("key" in control) return keyLabel(control.key);
  if ("pad" in control) return padButtonLabel(control.pad);
  if ("stick" in control)
    return control.dir ? t("common.pad.stickDirection", { side: control.stick, direction: control.dir }) : t("common.pad.stick", { side: control.stick });
  return "wheel" in control ? neutralWords().wheelButton(control.wheel) : t(`hud.guidedLap.control.${control.name}`);
}
