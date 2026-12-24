import { useEffect, type RefObject } from "react";
import { placeInColumn } from "@/lib/perf-overlay/place";
import type { PerfOverlayLevel } from "@/lib/perf-overlay/levels";
import { watchLayout } from "./watch-layout";

/** The HUD's boxes: every corner group of every layout, and what the lap card steps over */
const BOXES = ["[style*='--lc-hud-part']", "[data-hud-avoid]"];

/**
 * Keeps the performance overlay (`root`) off the HUD's boxes in its column, on every layout and as they open and
 * close: moved down or up to where there is room, and its lower rows (`data-perf-cut`, the last first) left off where
 * there isn't enough. One the player has moved in the HUD editor stays where it was put. Measured when the layout
 * changes, never per frame.
 */
export function usePerfPlace(root: RefObject<HTMLElement | null>, level: Exclude<PerfOverlayLevel, "off">, on: boolean): void {
  useEffect(() => {
    const el = root.current;
    const wrapper = el?.parentElement;
    if (!on || !el || !wrapper) return;
    const cuts = () => el.querySelectorAll<HTMLElement>("[data-perf-cut]");
    // (`translate`, not `transform`: the wrapper's transform is the HUD layout's, and the editor's outline follows both)
    const reset = () => {
      wrapper.style.translate = "";
      for (const cut of cuts()) cut.style.display = "";
    };
    const place = () => {
      reset();
      if (wrapper.style.transform.includes("translate")) return;
      const box = el.getBoundingClientRect();
      if (box.height === 0) return;
      const scale = box.height / el.offsetHeight;
      const taken: DOMRect[] = [];
      for (const other of document.querySelectorAll(BOXES.join())) {
        if (other.contains(el)) continue;
        const r = other.getBoundingClientRect();
        if (r.height > 0 && Math.min(r.right, box.right) - Math.max(r.left, box.left) > 2) taken.push(r);
      }
      // (Basic's one line may reach a couple of px into a box's top padding: it sits above the lap time box)
      const slot = placeInColumn(taken, box.top, box.height, window.innerHeight, level === "basic" ? -2 : 6);
      const list = cuts();
      for (let i = list.length - 1; i >= 0 && el.offsetHeight * scale > slot.bottom - slot.top + 0.5; i--) list[i].style.display = "none";
      // (on big screens the HUD is zoomed: the boxes are read in screen px, the move is given in the HUD's)
      const zoom = (wrapper as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom ?? 1;
      wrapper.style.translate = `0 ${(slot.top - box.top) / zoom}px`;
    };
    const stop = watchLayout(BOXES, place, () => el);
    // A move, a resize or a reset in the HUD editor changes only the wrapper's transform: no box changes size
    let transform = wrapper.style.transform;
    const styled = new MutationObserver(() => {
      if (wrapper.style.transform === transform) return;
      transform = wrapper.style.transform;
      place();
    });
    styled.observe(wrapper, { attributeFilter: ["style"] });
    return () => {
      styled.disconnect();
      stop();
      reset();
    };
  }, [root, level, on]);
}
