"use client";

import React, { useEffect, useRef } from "react";
import { useTranslations } from "use-intl/react";
import { Icon } from "@/components/ui/icons/Icon";
import { notifications, notify } from "@/components/ui/notifications";

const SHOW_MS = 1800;
/** Long enough to read which key brings the sound back */
const MUTED_SHOW_MS = 3600;
/** One message for every press: it changes in place, its time starting again */
const ID = "mute";

export interface MuteToastProps {
  /** Settings > Audio > Mute: the engine, the tyres, the music and the menus */
  muted: boolean;
  /** Only announce changes while driving or watching a replay (the menus show it themselves) */
  active: boolean;
  /** Printed label of the Mute key (e.g. "M"); none while it has no key */
  muteKey?: string;
}

/**
 * The mute, said for a moment as its key is pressed, with the key that undoes it: it is saved, so a key pressed by
 * accident would leave the game silent for good. Through the notification centre (docs/DESIGN.md §11), a compact line
 * beside the camera's, said to screen readers by the centre's live region. Draws nothing itself.
 */
export function MuteToast({ muted, active, muteKey }: MuteToastProps) {
  const prev = useRef(muted);
  const tx = useTranslations("common.mute");

  useEffect(() => {
    const before = prev.current;
    prev.current = muted;
    if (before === muted || !active) return;
    const words = !muted ? tx("soundOn") : muteKey ? tx("undo", { key: muteKey }) : tx("muted");
    notify({
      id: ID,
      tone: "neutral",
      icon: <Icon name={muted ? "mute" : "volume"} size="md" />,
      title: words,
      announce: words,
      duration: muted ? MUTED_SHOW_MS : SHOW_MS,
      driving: true,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- said for a press of the key, in the words of that moment
  }, [muted, active]);

  // Gone at once when leaving the drive for a menu
  useEffect(() => {
    if (!active) notifications.dismiss(ID);
  }, [active]);
  useEffect(() => () => notifications.dismiss(ID), []);

  return null;
}
