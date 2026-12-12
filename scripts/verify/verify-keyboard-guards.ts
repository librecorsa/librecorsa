/**
 * Shared keyboard eligibility guards, session-mode action allowlists, MFD guard behavior,
 * physical key ownership under blocked overlays, and Escape propagation containment.
 *
 * Usage: npx tsx scripts/verify/verify-keyboard-guards.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_KEY_BINDINGS, KEY_ACTIONS, type KeyAction } from "../../src/lib/input/bindings";
import { PhysicalKeys } from "../../src/lib/input/held-keys";
import {
  BLOCKING_OVERLAY_SELECTOR,
  hasBlockingOverlay,
  isEditableTarget,
  isKeyboardShortcutEligible,
  isSessionActionAllowed,
  REPLAY_ALLOWED_ACTIONS,
  resolveMfdKeyPress,
  WATCHING_ALLOWED_ACTIONS,
  type KeyboardGuardDocumentLike,
  type KeyboardGuardEventLike,
} from "../../src/lib/input/keyboard-guards";

let passed = 0;
const failures: string[] = [];
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${(err as Error).message}`);
  }
};

const makeEvent = (over: Partial<KeyboardGuardEventLike & { key: string; altKey: boolean }> = {}) => ({
  defaultPrevented: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: null as EventTarget | null,
  key: "c",
  ...over,
});

const makeElement = (tagName: string, extra: { type?: string; isContentEditable?: boolean } = {}) =>
  ({ tagName, ...extra }) as unknown as EventTarget;

const makeDoc = (opts: { overlays?: string[]; activeElement?: EventTarget | null } = {}): KeyboardGuardDocumentLike => {
  const overlays = new Set(opts.overlays ?? []);
  return {
    activeElement: opts.activeElement ?? null,
    querySelector(selector: string) {
      for (const part of selector.split(",").map((s) => s.trim())) {
        if (overlays.has(part)) return {} as Element;
      }
      return null;
    },
  };
};

console.log("Shared keyboard eligibility helper");
check("rejects prevented events and Ctrl / Meta combos while allowing Alt", () => {
  const cleanDoc = makeDoc();
  assert.equal(isKeyboardShortcutEligible(makeEvent(), cleanDoc), true);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ defaultPrevented: true }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ ctrlKey: true }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ metaKey: true }), cleanDoc), false);
  // Alt must stay allowed so rebound Alt controls and Alt cockpit view nudges keep working
  assert.equal(isKeyboardShortcutEligible(makeEvent({ altKey: true }), cleanDoc), true);
});

check("rejects editable form controls and contentEditable while allowing range inputs", () => {
  const cleanDoc = makeDoc();
  assert.equal(isEditableTarget(makeElement("INPUT", { type: "text" })), true);
  assert.equal(isEditableTarget(makeElement("INPUT", { type: "number" })), true);
  assert.equal(isEditableTarget(makeElement("INPUT", { type: "range" })), false);
  assert.equal(isEditableTarget(makeElement("TEXTAREA")), true);
  assert.equal(isEditableTarget(makeElement("SELECT")), true);
  assert.equal(isEditableTarget(makeElement("DIV", { isContentEditable: true })), true);
  assert.equal(isEditableTarget(makeElement("BUTTON")), false);

  assert.equal(isKeyboardShortcutEligible(makeEvent({ target: makeElement("INPUT", { type: "text" }) }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ target: makeElement("INPUT", { type: "range" }) }), cleanDoc), true);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ target: makeElement("TEXTAREA") }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ target: makeElement("SELECT") }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeEvent({ target: makeElement("DIV", { isContentEditable: true }) }), cleanDoc), false);
  assert.equal(
    isKeyboardShortcutEligible(makeEvent(), makeDoc({ activeElement: makeElement("SELECT") })),
    false,
    "activeElement editable control also blocks shortcuts"
  );
});

check("rejects active modal dialogs and popup menus while allowing non-modal notices", () => {
  assert.equal(hasBlockingOverlay(makeDoc()), false);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] })), true);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="alertdialog"][aria-modal="true"]'] })), true);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="listbox"]'] })), true);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="menu"]'] })), true);

  // Non-modal notices (BrowserAdviceNotice aria-modal="false", collapsed LapSummary without aria-modal="true")
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="dialog"][aria-modal="false"]'] })), false);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="dialog"]'] })), false);
  assert.equal(
    isKeyboardShortcutEligible(makeEvent(), makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] })),
    false
  );
  assert.equal(
    isKeyboardShortcutEligible(makeEvent(), makeDoc({ overlays: ['[role="dialog"][aria-modal="false"]'] })),
    true
  );
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="dialog"][aria-modal="true"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="alertdialog"][aria-modal="true"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="listbox"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="menu"]'));
});

console.log("Session mode action allowlists");
const allActions: KeyAction[] = KEY_ACTIONS.map((a) => a.id);

check("blocks every action when gpuLost is true", () => {
  for (const action of allActions) {
    assert.equal(
      isSessionActionAllowed(action, { replayActive: false, watching: false, gpuLost: true }),
      false,
      `gpuLost must block ${action}`
    );
  }
});

check("replay allowlist permits only camera, freeCamera, tvCamera, mute, and replay", () => {
  const expected = new Set<KeyAction>(["camera", "freeCamera", "tvCamera", "mute", "replay"]);
  assert.deepEqual(REPLAY_ALLOWED_ACTIONS, expected);
  for (const action of allActions) {
    assert.equal(
      isSessionActionAllowed(action, { replayActive: true, watching: false }),
      expected.has(action),
      `replay gating mismatch for ${action}`
    );
  }
  // Explicitly verify the previously leaking bindings (KeyN, Period, Backspace, KeyL, KeyK)
  for (const blocked of ["neutral", "tearOff", "restart", "flyingLap", "nextTrack", "shiftUp", "shiftDown", "throttle", "brake"] as KeyAction[]) {
    assert.equal(isSessionActionAllowed(blocked, { replayActive: true, watching: false }), false);
  }
  assert.ok(DEFAULT_KEY_BINDINGS.neutral.includes("KeyN"));
  assert.ok(DEFAULT_KEY_BINDINGS.tearOff.includes("Period"));
  assert.ok(DEFAULT_KEY_BINDINGS.restart.includes("Backspace"));
  assert.ok(DEFAULT_KEY_BINDINGS.flyingLap.includes("KeyL"));
  assert.ok(DEFAULT_KEY_BINDINGS.nextTrack.includes("KeyK"));
});

check("watching allowlist permits only camera, freeCamera, tvCamera, mute, hud, and board", () => {
  const expected = new Set<KeyAction>(["camera", "freeCamera", "tvCamera", "mute", "hud", "board"]);
  assert.deepEqual(WATCHING_ALLOWED_ACTIONS, expected);
  for (const action of allActions) {
    assert.equal(
      isSessionActionAllowed(action, { replayActive: false, watching: true }),
      expected.has(action),
      `watching gating mismatch for ${action}`
    );
  }
});

check("normal driving allows all KeyActions", () => {
  for (const action of allActions) {
    assert.equal(isSessionActionAllowed(action, { replayActive: false, watching: false, gpuLost: false }), true);
  }
});

console.log("MultiPageMfd keyboard guard");
check("maps MFD keys only when HUD is live and keyboard guard passes", () => {
  const cleanDoc = makeDoc();
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "," }), "live", cleanDoc), "left");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "<" }), "live", cleanDoc), "left");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "." }), "live", cleanDoc), "right");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: ">" }), "live", cleanDoc), "right");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "-" }), "live", cleanDoc), "down");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "_" }), "live", cleanDoc), "down");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "=" }), "live", cleanDoc), "up");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "+" }), "live", cleanDoc), "up");
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "a" }), "live", cleanDoc), null);

  // Blocked states
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "," }), "hidden", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "." }), "results", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "-", altKey: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: "=", defaultPrevented: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: ",", ctrlKey: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: ".", metaKey: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: ",", target: makeElement("SELECT") }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeEvent({ key: ".", target: makeElement("DIV", { isContentEditable: true }) }), "live", cleanDoc), null);
  assert.equal(
    resolveMfdKeyPress(makeEvent({ key: "=" }), "live", makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] })),
    null
  );
  assert.equal(
    resolveMfdKeyPress(makeEvent({ key: "-" }), "live", makeDoc({ overlays: ['[role="alertdialog"][aria-modal="true"]'] })),
    null
  );
});

console.log("Physical key ownership & Escape containment");
check("PhysicalKeys records menu ownership under blocked overlays and releases cleanly on keyUp", () => {
  const keys = new PhysicalKeys();
  const lookup = new Map<string, KeyAction>([
    ["KeyW", "throttle"],
    ["Space", "boostHold"],
    ["Enter", "shiftUp"],
  ]);
  // Pressing Space / Enter while an overlay owns the keyboard marks them spent so they do not fire on close
  keys.keyDown({ code: "Space", repeat: false, altKey: false, metaKey: false }, "menu");
  keys.keyDown({ code: "Enter", repeat: false, altKey: false, metaKey: false }, "menu");
  keys.keyDown({ code: "KeyW", repeat: false, altKey: false, metaKey: false }, "menu");
  assert.deepEqual(keys.restorable(lookup), ["KeyW"]);
  keys.keyUp("KeyW");
  assert.deepEqual(keys.restorable(lookup), []);
});

check("capture-phase Escape dismissal stops propagation to bubble-phase togglePause", () => {
  let cardClosed = false;
  let pauseToggled = false;
  let propagationStopped = false;
  let defaultPrevented = false;

  const escEvent = {
    key: "Escape",
    code: "Escape",
    get defaultPrevented() {
      return defaultPrevented;
    },
    preventDefault() {
      defaultPrevented = true;
    },
    stopPropagation() {
      propagationStopped = true;
    },
  };

  // Capture-phase card handler (LapSummary / closeable RaceResults)
  const cardCaptureHandler = (e: typeof escEvent) => {
    if (e.defaultPrevented || e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cardClosed = true;
  };
  // Bubble-phase session handler (drive-session)
  const sessionBubbleHandler = (e: typeof escEvent) => {
    if (e.defaultPrevented) return;
    if (e.code === "Escape") pauseToggled = true;
  };

  cardCaptureHandler(escEvent);
  if (!propagationStopped) sessionBubbleHandler(escEvent);

  assert.equal(cardClosed, true);
  assert.equal(defaultPrevented, true);
  assert.equal(propagationStopped, true);
  assert.equal(pauseToggled, false);
});

check("LapSummary, RaceResults, F1TelemetryHud, and LibreCorsaSimulator wire up containment and overlay gating", () => {
  const root = resolve(process.cwd());
  const lapSummary = readFileSync(resolve(root, "src/components/hud/LapSummary.tsx"), "utf8");
  const raceResults = readFileSync(resolve(root, "src/components/hud/RaceResults.tsx"), "utf8");
  const hud = readFileSync(resolve(root, "src/components/F1TelemetryHud.tsx"), "utf8");
  const sim = readFileSync(resolve(root, "src/components/LibreCorsaSimulator.tsx"), "utf8");

  assert.match(lapSummary, /e\.key === "Escape"[\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*setExpanded\(false\);/);
  assert.match(raceResults, /e\.key !== "Escape"[\s\S]*?e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*onClose\(\);/);
  assert.ok(hud.includes("props.analysisOpen") && hud.includes("props.gpuNoticeKind"));
  assert.ok(sim.includes("analysisOpen={") && sim.includes("gpuNoticeKind={gpuNoticeKind}"));
});

console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length > 0) {
  process.exit(1);
}
