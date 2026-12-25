import { SUPPORT_URL } from "@/lib/site";

/**
 * Buy Me a Coffee's own tip popup, over the page instead of a new tab. Its script loads on the first press of a Donate
 * that uses it, never before, so a page where nobody presses one (the game at /play) never downloads it.
 *
 * The script adds a floating cup button (#bmc-wbtn, hidden in globals.css) that opens the popup, and sets itself up on
 * window's DOMContentLoaded, which has long fired by the time anyone presses Donate: so the first press loads it, sends
 * window a DOMContentLoaded of its own (React's and Next's listeners are on document, which an event sent to window
 * never reaches) and clicks the hidden button. The popup's backdrop closes it, and on a phone, where the popup fills the
 * screen, the ✕ in its corner; Esc closes it here too.
 *
 * Every page of the site is cross-origin isolated (public/_headers, the game's SharedArrayBuffer), which refuses another
 * site's script and frame unless asked right. The script is asked for with CORS. The frame is marked credentialless
 * (Chromium), which loads Buy Me a Coffee's page without its cookies. Firefox and Safari have no such frame: there the
 * popup's page opens in a small window of its own over this one.
 *
 * Where neither works the tip page opens in a new tab instead: a blocker or no connection.
 */

const SCRIPT_URL = "https://cdnjs.buymeacoffee.com/1.0.0/widget.prod.min.js";
const SLUG = "alpyalayg";
const COLOR = "#FF813F";
/** The page the script frames, for the window that stands in for the frame */
const WIDGET_URL = `https://www.buymeacoffee.com/widget/page/${SLUG}`;

let loading = false;

/** The popup's backdrop: the script's full-window layer around the frame, which closes the popup when clicked */
function backdrop(): HTMLElement | null {
  return document.getElementById("bmc-iframe")?.parentElement ?? null;
}

/** Open while the backdrop covers the window (the script shrinks it to nothing when the popup closes) */
export function bmcPopupOpen(): boolean {
  return backdrop()?.style.width === "100%";
}

/** Told on each change of the backdrop's style: the popup opening or closing (BmcCodePanel.tsx) */
const listeners = new Set<() => void>();
let watched: HTMLElement | null = null;

/** Follows the backdrop once the script has made it */
function watch(): void {
  const b = backdrop();
  if (!b || b === watched) return;
  watched = b;
  new MutationObserver(() => listeners.forEach((l) => l())).observe(b, { attributes: true, attributeFilter: ["style"] });
}

/** For useSyncExternalStore with bmcPopupOpen: the listener hears the popup open and close */
export function subscribeBmcPopup(listener: () => void): () => void {
  listeners.add(listener);
  watch();
  return () => {
    listeners.delete(listener);
  };
}

/** Closes the popup if it is open; true when it was (a Back press it handled) */
export function closeBmcPopup(): boolean {
  if (!bmcPopupOpen()) return false;
  backdrop()?.click();
  return true;
}

/** The tip page in a new tab, or in this one where a popup blocker refuses the tab (the press was too long ago) */
function openTipPage(): void {
  let tab: Window | null = null;
  try {
    tab = window.open(SUPPORT_URL, "_blank");
    if (tab) tab.opener = null;
  } catch {
    // The tab opened, but in another browsing context group (a cross-origin isolated page): nothing to cut
  }
  if (!tab) window.location.assign(SUPPORT_URL);
}

/**
 * The popup's page in a small window in the middle of this one; false when the browser refuses it. Call it inside the
 * press. An isolated page gets back a handle that already looks closed, with the window open all the same: only no
 * handle at all is a refusal.
 */
function openPopupWindow(description: string): boolean {
  const width = 480;
  const height = 760;
  const left = Math.round(window.screenX + (window.outerWidth - width) / 2);
  const top = Math.round(window.screenY + (window.outerHeight - height) / 2);
  const url = `${WIDGET_URL}?description=${encodeURIComponent(description)}&color=${encodeURIComponent(COLOR)}`;
  let popup: Window | null = null;
  try {
    popup = window.open(url, "_blank", `popup,width=${width},height=${height},left=${left},top=${top}`);
    if (popup) popup.opener = null;
  } catch {
    // The window opened, but in another browsing context group: nothing to cut
  }
  return popup !== null;
}

/** Esc closes the popup before anything else on the page sees the key */
function onKey(e: KeyboardEvent): void {
  if (e.key !== "Escape" || !closeBmcPopup()) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

/**
 * Opens the tip popup, loading its script on the first press.
 * @param description the line under the name in the popup, in the page's language
 */
export function openBmcPopup(description = "Keep LibreCorsa free and its servers running"): void {
  const button = document.getElementById("bmc-wbtn");
  if (button) {
    button.click();
    return;
  }
  if (loading) return;
  const isolated = window.crossOriginIsolated;
  if (isolated && !("credentialless" in HTMLIFrameElement.prototype)) {
    if (!openPopupWindow(description)) openTipPage();
    return;
  }
  loading = true;

  const script = document.createElement("script");
  // CORS (the script's server allows any origin): an isolated page refuses it otherwise
  script.crossOrigin = "anonymous";
  script.src = SCRIPT_URL;
  script.async = true;
  // The script reads its settings from its own tag, found by this name
  script.dataset.name = "BMC-Widget";
  script.dataset.cfasync = "false";
  script.dataset.id = SLUG;
  script.dataset.description = description;
  script.dataset.message = "";
  script.dataset.color = COLOR;
  script.dataset.position = "Right";
  script.dataset.x_margin = "18";
  script.dataset.y_margin = "18";

  const open = () => {
    loading = false;
    const added = document.getElementById("bmc-wbtn");
    if (!added) {
      openTipPage();
      return;
    }
    window.addEventListener("keydown", onKey, true);
    // Before the click below gives the frame its address: the mark counts from the next page the frame loads
    if (isolated) document.getElementById("bmc-iframe")?.setAttribute("credentialless", "");
    watch();
    added.click();
  };
  script.onload = () => {
    // Pressed before the page finished parsing: the real event is still to come, after the script's listener
    if (document.readyState === "loading") {
      window.addEventListener("DOMContentLoaded", open, { once: true });
      return;
    }
    window.dispatchEvent(new Event("DOMContentLoaded"));
    open();
  };
  script.onerror = () => {
    loading = false;
    // A later press tries again with a fresh tag (the script finds the first tag of its name)
    script.remove();
    openTipPage();
  };
  document.body.appendChild(script);
}
