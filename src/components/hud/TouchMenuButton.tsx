"use client";

/**
 * A touch screen's way into the pause menu while no touch driving controls are up (a controller, a wheel or the keys
 * drive a phone, a tablet or a touch screen): a small icon button in a top corner, never over the view. Top-right, where
 * the layout's group starts under it (`data-hud-top-right`, globals.css); on the Phone HUD top-left, where it already
 * leaves room for the touch controls' pause button. While one of those drives the car it fades out after a few seconds;
 * a tap anywhere, a car standing still or the pad unplugged brings it back.
 */
import React, { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CarTelemetry } from "@/types/f1";
import { isTouchDevice } from "@/lib/input/touch-input";
import { IconButton } from "../ui/Button";
import { Icon } from "../ui/icons/Icon";

/** How long the car is driven by a controller, a wheel or the keys before the button fades out */
export const TOUCH_MENU_FADE_MS = 4000;
/** The room a layout's corner group leaves for the button: its 44 px and a gap (globals.css has the same) */
export const TOUCH_MENU_ROOM = 52;
/** Under this the car stands still (the touch pads offer reverse under it) */
const STANDING_KMH = 5;

/**
 * Whether the button may fade: a controller, a wheel or the keys are driving a moving car. Anything else keeps it up:
 * touch, nothing used yet, the pad unplugged (`drivingInput` goes with it) and the autopilot
 */
export function touchMenuMayFade(t: Pick<CarTelemetry, "drivingInput" | "speedKmh" | "aiAutopilot">): boolean {
  const input = t.drivingInput;
  return (input === "controller" || input === "wheel" || input === "keyboard") && !t.aiAutopilot && Math.abs(t.speedKmh) >= STANDING_KMH;
}

function subscribePointer(onChange: () => void) {
  const query = window.matchMedia?.("(pointer: coarse)");
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** A touch screen (a tablet laid down off its keyboard becomes one mid-drive) */
export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribePointer, isTouchDevice, () => false);
}

interface TouchMenuButtonProps {
  /** Its name, for a screen reader */
  label: string;
  /** Which top corner is free for it */
  corner: "left" | "right";
  /** `touchMenuMayFade`, while the HUD is live */
  mayFade: boolean;
  onPress: () => void;
}

export const TouchMenuButton = React.memo(function TouchMenuButton({ label, corner, mayFade, onPress }: TouchMenuButtonProps) {
  const [faded, setFaded] = useState(false);
  // Each wake starts the count again
  const [wakes, setWakes] = useState(0);
  // Only a press that began on the button opens the menu: the tap that brings a faded button back must not
  const pressed = useRef(false);
  useEffect(() => {
    const wake = () => {
      pressed.current = false;
      setFaded(false);
      setWakes((n) => n + 1);
    };
    window.addEventListener("pointerdown", wake, true);
    window.addEventListener("gamepaddisconnected", wake);
    return () => {
      window.removeEventListener("pointerdown", wake, true);
      window.removeEventListener("gamepaddisconnected", wake);
    };
  }, []);
  useEffect(() => {
    setFaded(false);
    if (!mayFade) return;
    const id = window.setTimeout(() => setFaded(true), TOUCH_MENU_FADE_MS);
    return () => window.clearTimeout(id);
  }, [mayFade, wakes]);

  const gone = faded && mayFade;
  const click = (e: React.MouseEvent<HTMLButtonElement>) => {
    // (no `detail`: a keyboard or a screen reader, which press without a pointer)
    if (e.detail > 0) {
      if (!pressed.current) return;
      pressed.current = false;
      // Or Space, a driving key, would press it again
      e.currentTarget.blur();
    }
    onPress();
  };

  return (
    <span
      data-hud-menu=""
      // The performance overlay, in the same corner, moves clear of it (use-perf-place.ts)
      data-hud-avoid=""
      data-faded={gone ? "" : undefined}
      onPointerDown={() => (pressed.current = true)}
      className={`absolute top-3 flex transition-opacity ease-lc ${corner === "left" ? "left-4" : "right-4"} ${gone ? "pointer-events-none opacity-0 duration-lc-slow" : "pointer-events-auto duration-lc-fast"}`}
    >
      {/* One solid look over every layout, as the touch pause button: a third-party skin's thin frame loses an icon */}
      <IconButton
        aria-label={label}
        variant="secondary"
        icon={<Icon name="menu" />}
        onClick={click}
        // The kit's buttons take the focus on hover, for menus; over the drive Space would then press this one
        onPointerEnter={(e) => {
          if (document.activeElement === e.currentTarget) e.currentTarget.blur();
        }}
      />
    </span>
  );
});
