/**
 * Verifies the shared transition focus helper (`focusTarget`) in `src/components/menu/useFocusNav.ts`:
 *   - checks visibility (`visible()` / `checkVisibility()` / bounding box / inert / aria-hidden / disabled)
 *     before focusing any direct target;
 *   - falls back in order: `focusZone` -> `entryOf`/`focusables` -> `tabStops(container)[0]` ->
 *     `tabIndex={-1}` container;
 *   - supports `preferTabStops` (e.g. Showroom ViewerLayout where BackButton carries `data-nav-skip=""`);
 *   - resolves non-focusable wrappers (e.g. `[data-series-id="..."]`) to their first visible focusable child;
 *   - omits `focusVisible: true` when `currentInputMode()` is `"pointer"` and includes it for `"pad"`.
 *
 *   node scripts/verify/run-verify.mjs focus-transition
 */
import { focusTarget } from "../../src/components/menu/useFocusNav";
import { notePadInput } from "../../src/components/menu/input-mode";

let failures = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  if (ok) passed++;
  else failures++;
  console.log(`${ok ? "  ok " : "FAIL "} ${name}${!ok && detail ? `: ${detail}` : ""}`);
};

interface FocusCall {
  id: string;
  options: Record<string, unknown> | undefined;
}

class FakeElement {
  tagName: string;
  id: string;
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  isConnected = true;
  tabIndex: number;
  disabled = false;
  rect = { left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40 };
  visibleFlag = true;
  focusCalls: FocusCall[];

  constructor(tagName: string, id: string, focusCalls: FocusCall[], opts: { tabIndex?: number; attrs?: Record<string, string>; visible?: boolean; disabled?: boolean } = {}) {
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.focusCalls = focusCalls;
    this.tabIndex = opts.tabIndex ?? (this.tagName === "BUTTON" || this.tagName === "A" ? 0 : -1);
    this.disabled = opts.disabled ?? false;
    if (opts.visible === false) {
      this.visibleFlag = false;
      this.rect = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    if (opts.attrs) {
      for (const [k, v] of Object.entries(opts.attrs)) this.attrs.set(k, v);
    }
  }

  append(...nodes: FakeElement[]): this {
    for (const n of nodes) {
      n.parentElement = this;
      this.children.push(n);
    }
    return this;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  getBoundingClientRect(): DOMRect {
    return this.rect as DOMRect;
  }

  checkVisibility(): boolean {
    let cur: FakeElement | null = this;
    while (cur) {
      if (!cur.visibleFlag) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  focus(options?: Record<string, unknown>): void {
    this.focusCalls.push({ id: this.id, options });
  }

  scrollIntoView(): void {
    // no-op
  }

  contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector
      .split(",")
      .map((s) => s.trim())
      .some((part) => this.matchesSingle(part));
  }

  private matchesSingle(part: string): boolean {
    if (part === ":disabled") return this.disabled;
    if (part === "label") return this.tagName === "LABEL";
    if (part === 'button:not([disabled])') return this.tagName === "BUTTON" && !this.disabled;
    if (part === "a[href]") return this.tagName === "A" && this.attrs.has("href");
    if (part === '[tabindex]:not([tabindex="-1"])') return this.attrs.has("tabindex") && this.attrs.get("tabindex") !== "-1";
    if (part.startsWith("[") && part.endsWith("]")) {
      const inner = part.slice(1, -1);
      const eq = inner.indexOf("=");
      if (eq === -1) return this.attrs.has(inner);
      const key = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^['"]|['"]$/g, "");
      return this.attrs.get(key) === val;
    }
    return false;
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

// Install minimal DOM globals for instanceof HTMLElement checks inside useFocusNav
(globalThis as unknown as { HTMLElement: typeof FakeElement }).HTMLElement = FakeElement;

// ---- 1. Hidden rail falls back to panel zone, pointer mode omits focusVisible: true
console.log("focusTarget: hidden rail -> fallbackZone (pointer mode)");
{
  const calls: FocusCall[] = [];
  const root = new FakeElement("div", "root", calls);
  const rail = new FakeElement("nav", "rail", calls, { attrs: { "data-nav-zone": "rail" }, visible: false });
  const hiddenRailBtn = new FakeElement("button", "rail-race", calls, { attrs: { "data-rail-id": "race" }, visible: false });
  rail.append(hiddenRailBtn);
  const panel = new FakeElement("section", "panel", calls, { attrs: { "data-nav-zone": "panel" } });
  const panelDefault = new FakeElement("button", "panel-start", calls, { attrs: { "data-nav-default": "" } });
  panel.append(panelDefault);
  root.append(rail, panel);

  const ok = focusTarget('[data-rail-id="race"]', {
    container: root as unknown as Element,
    fallbackZone: "panel",
  });
  check("returns true when falling back to panel zone", ok);
  check("skips hidden rail button and focuses panel default", calls.length === 1 && calls[0].id === "panel-start", JSON.stringify(calls));
  check("pointer mode calls focus({ preventScroll: true }) without focusVisible: true", calls[0]?.options?.preventScroll === true && calls[0]?.options?.focusVisible === undefined, JSON.stringify(calls[0]?.options));
}

// ---- 2. Visible direct target focuses directly
console.log("focusTarget: visible direct target");
{
  const calls: FocusCall[] = [];
  const root = new FakeElement("div", "root", calls);
  const rail = new FakeElement("nav", "rail", calls, { attrs: { "data-nav-zone": "rail" } });
  const railBtn = new FakeElement("button", "rail-race", calls, { attrs: { "data-rail-id": "race" } });
  rail.append(railBtn);
  const panel = new FakeElement("section", "panel", calls, { attrs: { "data-nav-zone": "panel" } });
  panel.append(new FakeElement("button", "panel-start", calls));
  root.append(rail, panel);

  const ok = focusTarget('[data-rail-id="race"]', {
    container: root as unknown as Element,
    fallbackZone: "panel",
  });
  check("focuses visible rail button directly", ok && calls.length === 1 && calls[0].id === "rail-race", JSON.stringify(calls));
}

// ---- 3. preferTabStops picks BackButton with data-nav-skip="" (Showroom ViewerLayout)
console.log("focusTarget: preferTabStops for Showroom ViewerLayout");
{
  const calls: FocusCall[] = [];
  const root = new FakeElement("div", "showroom-root", calls);
  const doneBtn = new FakeElement("button", "viewer-done", calls, { attrs: { "data-nav-skip": "" } });
  const panelsBtn = new FakeElement("button", "viewer-panels", calls, { attrs: { "data-nav-default": "" } });
  root.append(doneBtn, panelsBtn);

  const ok = focusTarget(null, {
    container: root as unknown as Element,
    preferTabStops: true,
  });
  check("preferTabStops lands on first tabStop (Done) despite data-nav-skip", ok && calls.length === 1 && calls[0].id === "viewer-done", JSON.stringify(calls));
}

// ---- 4. Non-focusable wrapper selector (CareerLadderView [data-series-id]) resolves to inner button
console.log("focusTarget: wrapper selector resolves to inner button");
{
  const calls: FocusCall[] = [];
  const graph = new FakeElement("div", "graph", calls);
  const wrapper = new FakeElement("div", "series-wrap", calls, { attrs: { "data-series-id": "clubCup_americas" } });
  const tileBtn = new FakeElement("button", "series-tile-btn", calls);
  wrapper.append(tileBtn);
  graph.append(wrapper);

  const ok = focusTarget('[data-series-id="clubCup_americas"]', {
    container: graph as unknown as Element,
  });
  check("focuses inner button of matched [data-series-id] wrapper", ok && calls.length === 1 && calls[0].id === "series-tile-btn", JSON.stringify(calls));
}

// ---- 5. Container fallback when tabIndex={-1} and no focusables/tabStops exist
console.log("focusTarget: container tabIndex={-1} fallback");
{
  const calls: FocusCall[] = [];
  const panel = new FakeElement("div", "empty-panel", calls, { tabIndex: -1, attrs: { tabindex: "-1" } });

  const ok = focusTarget(null, {
    container: panel as unknown as Element,
  });
  check("falls back to container itself when tabIndex={-1}", ok && calls.length === 1 && calls[0].id === "empty-panel", JSON.stringify(calls));
}

// ---- 6. Disconnected element reference falls back to container / fallbackZone
console.log("focusTarget: disconnected element falls back cleanly");
{
  const calls: FocusCall[] = [];
  const root = new FakeElement("div", "root", calls);
  const staleBtn = new FakeElement("button", "stale-trigger", calls);
  staleBtn.isConnected = false;
  const fallbackBtn = new FakeElement("button", "fallback-btn", calls, { attrs: { "data-nav-default": "" } });
  root.append(fallbackBtn);

  const ok = focusTarget(staleBtn as unknown as HTMLElement, {
    container: root as unknown as Element,
  });
  check("skips disconnected element and focuses container fallback", ok && calls.length === 1 && calls[0].id === "fallback-btn", JSON.stringify(calls));
}

// ---- 7. Pad/keyboard mode sets focusVisible: true
console.log("focusTarget: pad mode sets focusVisible: true");
{
  notePadInput("Xbox Wireless Controller");
  const calls: FocusCall[] = [];
  const root = new FakeElement("div", "root", calls);
  const btn = new FakeElement("button", "picker-item", calls, { attrs: { "data-nav-default": "" } });
  root.append(btn);

  const ok = focusTarget(null, { container: root as unknown as Element });
  check("pad mode passes focusVisible: true", ok && calls[0]?.options?.focusVisible === true, JSON.stringify(calls[0]?.options));
}

console.log(failures ? `\n${failures} check(s) failed, ${passed} passed` : `\nall ${passed} checks passed`);
if (failures) process.exit(1);
