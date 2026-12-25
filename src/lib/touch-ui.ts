"use client";

import { useSyncExternalStore } from "react";

/** Keep the visual layout and the direction a controller walks through it in sync, including on rotation. */
export type MenuLayout = "wide" | "portrait" | "landscape";

const wide = "(min-width: 64rem)";
const landscape = "(min-width: 36rem) and (orientation: landscape)";

function subscribe(onChange: () => void): () => void {
  const queries = [window.matchMedia(wide), window.matchMedia(landscape)];
  for (const query of queries) query.addEventListener("change", onChange);
  return () => {
    for (const query of queries) query.removeEventListener("change", onChange);
  };
}

export function readMenuLayout(): MenuLayout {
  if (window.matchMedia(wide).matches) return "wide";
  return window.matchMedia(landscape).matches ? "landscape" : "portrait";
}

export function useMenuLayout(): MenuLayout {
  return useSyncExternalStore(subscribe, readMenuLayout, () => "wide");
}
