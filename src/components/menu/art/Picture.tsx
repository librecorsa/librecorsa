"use client";

import React, { useMemo, useSyncExternalStore } from "react";
import { cx } from "@/components/ui/styles";

const never = () => () => {};
/** Pictures drawn already, by name and colour-vision palette: each is worked out once a visit */
const drawn = new Map<string, string>();

/**
 * A picture drawn in code (`driving-scenes.ts` and the like) as one image: a scene is a thousand shapes, which the page
 * keeps as one. Fills its frame, cut from the middle. Hidden from screen readers: the tile beside it has the words.
 */
export function Picture({ name, svg, className }: { name: string; svg: () => string; className?: string }) {
  // Drawn in the browser only (it reads the page's colours): a prerendered page fills its frame once it is up
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const palette = inBrowser ? (document.documentElement.dataset.palette ?? "") : "";
  const src = useMemo(() => {
    if (!inBrowser) return undefined;
    const key = `${name}|${palette}`;
    let url = drawn.get(key);
    if (!url) drawn.set(key, (url = URL.createObjectURL(new Blob([svg()], { type: "image/svg+xml" }))));
    return url;
  }, [name, palette, inBrowser]); // eslint-disable-line react-hooks/exhaustive-deps
  // eslint-disable-next-line @next/next/no-img-element
  return src ? <img src={src} alt="" draggable={false} className={cx("block size-full object-cover", className)} /> : null;
}
