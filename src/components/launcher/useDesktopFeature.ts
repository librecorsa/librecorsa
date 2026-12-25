"use client";

import { useEffect, useState } from "react";
import { desktopHas, type DesktopFeature } from "@/lib/desktop/desktop-window";

/**
 * Whether the game runs under an lc-desktop that does `feature` ("window", "quit"): false until it has answered, and
 * always in a browser, on librecorsa.org and under the old launcher, so nothing for the desktop app shows there
 */
export function useDesktopFeature(feature: DesktopFeature): boolean {
  const [has, setHas] = useState(false);
  useEffect(() => {
    let live = true;
    void desktopHas(feature).then((h) => {
      if (live) setHas(h);
    });
    return () => {
      live = false;
    };
  }, [feature]);
  return has;
}
