/**
 * Runs `measure` now, and again whenever the page could have moved what it reads: the window resized, one of the
 * elements it measures (the ones `selectors` name, and `own`: the caller's own box) changed size, or one of the
 * named ones appeared or left. Measuring asks the browser for a layout, which it has
 * to work out there and then, so it never runs more than once a frame and never on a frame where nothing moved (the
 * lap toast used to measure two and a half times a second whether or not anything had, for as long as it was up).
 * Returns the teardown.
 */
export function watchLayout(selectors: readonly string[], measure: () => void, own?: () => Element | null): () => void {
  let stopped = false;
  let frame = 0;
  const watched = new Set<Element>();
  const schedule = () => {
    if (stopped || frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      if (!stopped) run();
    });
  };
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
  const run = () => {
    measure();
    if (!resize) return;
    // Watch what is on the page now: a panel opening or closing is what moves the answer most of the time
    const here = new Set<Element>();
    const mine = own?.();
    if (mine) here.add(mine);
    for (const selector of selectors) for (const el of document.querySelectorAll(selector)) here.add(el);
    for (const el of watched) {
      if (here.has(el)) continue;
      resize.unobserve(el);
      watched.delete(el);
    }
    for (const el of here) {
      if (watched.has(el)) continue;
      resize.observe(el);
      watched.add(el);
    }
  };
  /** An element added or taken away is one of the ones measured, or holds one */
  const matters = (nodes: NodeList) => {
    for (const node of nodes) {
      if (!(node instanceof Element)) continue;
      for (const selector of selectors) if (node.matches(selector) || node.querySelector(selector)) return true;
    }
    return false;
  };
  const added =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver((records) => {
          for (const r of records) if (matters(r.addedNodes) || matters(r.removedNodes)) return schedule();
        });
  added?.observe(document.body, { childList: true, subtree: true });
  window.addEventListener("resize", schedule);
  run();
  return () => {
    stopped = true;
    if (frame) window.cancelAnimationFrame(frame);
    resize?.disconnect();
    added?.disconnect();
    window.removeEventListener("resize", schedule);
  };
}
