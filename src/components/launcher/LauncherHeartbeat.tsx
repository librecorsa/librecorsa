"use client";

import { useEffect } from "react";
import { startLauncherHeartbeat } from "@/lib/mods/launcher-imports";
import { startDesktopWindowReporter } from "@/lib/desktop/desktop-window";

/**
 * Tells the offline launcher (the desktop app) that this page of the game is open, so it quits once none is
 * (launcher/lifetime.go), and lc-desktop where its window is (desktop-window.ts). Nothing anywhere else: the game on
 * the web never asks.
 */
export function LauncherHeartbeat(): null {
  useEffect(() => {
    const stopBeat = startLauncherHeartbeat();
    const stopReport = startDesktopWindowReporter();
    return () => {
      stopBeat();
      stopReport();
    };
  }, []);
  return null;
}
