/**
 * Donate's tip popup (`src/lib/bmc.ts`) on the site's cross-origin isolated pages: a browser with credentialless frames
 * shows Buy Me a Coffee's popup over the page, its frame marked before it gets an address; one without opens the popup's
 * page in a small window, and the tip page in a new tab only when that window is refused. The browser is a stand-in: the
 * script's part (the hidden button and the frame) is made here when window gets DOMContentLoaded.
 *
 *   npx tsx scripts/verify/verify-bmc-popup.ts
 */
import { SUPPORT_URL } from "../../src/lib/site";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failed++;
}

type Script = { crossOrigin?: string; src?: string; dataset: Record<string, string>; onload?: () => void; onerror?: () => void; remove(): void };

/** A page with its own copy of bmc.ts (which remembers its script) and the browser it runs in */
function page({ isolated, credentialless, refuse = 0 }: { isolated: boolean; credentialless: boolean; refuse?: number }) {
  const opened: { url: string; features: string }[] = [];
  const assigned: string[] = [];
  const scripts: Script[] = [];
  const attributes = new Set<string>();
  /** Whether the frame was already credentialless at each navigation */
  const framed: boolean[] = [];
  let clicks = 0;
  let button: { click(): void } | null = null;
  const frame = {
    parentElement: { style: { width: "0" }, click() {} },
    setAttribute: (name: string) => void attributes.add(name),
  };

  class Frame {}
  if (credentialless) Object.defineProperty(Frame.prototype, "credentialless", { value: false, writable: true });

  const window = {
    crossOriginIsolated: isolated,
    screenX: 100,
    screenY: 50,
    outerWidth: 1440,
    outerHeight: 900,
    location: { assign: (url: string) => void assigned.push(url) },
    open: (url: string, _target: string, features = "") => {
      opened.push({ url, features });
      // What an isolated page gets back: a handle that looks closed, with the window open all the same
      return opened.length <= refuse ? null : { closed: true, opener: null };
    },
    addEventListener() {},
    dispatchEvent() {
      // The script sets itself up: its frame has no address until the button's first click
      button = {
        click() {
          if (clicks++ === 0) framed.push(attributes.has("credentialless"));
        },
      };
      return true;
    },
  };
  const document = {
    readyState: "complete",
    getElementById: (id: string) => (button ? (id === "bmc-wbtn" ? button : id === "bmc-iframe" ? frame : null) : null),
    createElement: (): Script => ({ dataset: {}, remove() {} }),
    body: { appendChild: (s: Script) => void scripts.push(s) },
  };

  Object.assign(globalThis, {
    window,
    document,
    HTMLIFrameElement: Frame,
    MutationObserver: class {
      observe() {}
    },
  });
  delete require.cache[require.resolve("../../src/lib/bmc")];
  const bmc = require("../../src/lib/bmc") as typeof import("../../src/lib/bmc");
  return { open: bmc.openBmcPopup, opened, assigned, scripts, framed, attributes, clicks: () => clicks };
}

// Chromium on the site
{
  const p = page({ isolated: true, credentialless: true });
  p.open("Keep it free");
  const script = p.scripts[0];
  check("Isolated, credentialless frames: no new tab or window", p.opened.length === 0 && p.assigned.length === 0, JSON.stringify(p.opened));
  check("Its script is asked for with CORS", script?.crossOrigin === "anonymous" && !!script.src?.includes("cdnjs.buymeacoffee.com"), script?.src ?? "no script");
  script?.onload?.();
  check("The frame is credentialless before it gets an address", p.framed.length === 1 && p.framed[0] === true, JSON.stringify(p.framed));
  p.open("Keep it free");
  check("A second press opens the same popup", p.scripts.length === 1 && p.clicks() === 2);
}

// Firefox and Safari on the site
{
  const p = page({ isolated: true, credentialless: false });
  p.open("Keep it free & fast");
  const [w] = p.opened;
  check("Isolated, no credentialless frames: the popup's page in one window", p.opened.length === 1 && p.scripts.length === 0, JSON.stringify(p.opened));
  check(
    "It is the widget page, with the line in the page's language",
    !!w?.url.startsWith("https://www.buymeacoffee.com/widget/page/alpyalayg?") && w.url.includes("description=Keep%20it%20free%20%26%20fast"),
    w?.url ?? "",
  );
  check("Small and centred", !!w && /popup,width=480,height=760,left=580,top=120/.test(w.features), w?.features ?? "");
  check("A handle that looks closed is not a refusal", p.opened.length === 1 && p.assigned.length === 0);
}
{
  const p = page({ isolated: true, credentialless: false, refuse: 1 });
  p.open("x");
  check("Window refused: the tip page in a new tab", p.opened.length === 2 && p.opened[1]!.url === SUPPORT_URL && p.assigned.length === 0, JSON.stringify(p.opened));
}
{
  const p = page({ isolated: true, credentialless: false, refuse: 2 });
  p.open("x");
  check("Tab refused too: the tip page in this one", p.assigned[0] === SUPPORT_URL, JSON.stringify(p.assigned));
}

// A page that isn't isolated keeps the popup as it was: the frame with its cookies
{
  const p = page({ isolated: false, credentialless: true });
  p.open("x");
  p.scripts[0]?.onload?.();
  check("Not isolated: the popup, the frame left as the script made it", p.opened.length === 0 && p.framed.length === 1 && p.framed[0] === false);
}

// A blocker or no connection
{
  const p = page({ isolated: true, credentialless: true });
  p.open("x");
  p.scripts[0]?.onerror?.();
  check("The script can't load: the tip page", p.opened.length === 1 && p.opened[0]!.url === SUPPORT_URL, JSON.stringify(p.opened));
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nAll Donate popup checks passed");
