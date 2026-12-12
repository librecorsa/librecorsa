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

check("replay allowlist permits camera, freeCamera, tvCamera, mute, replay, restart, and flyingLap", () => {
  const expected = new Set<KeyAction>(["camera", "freeCamera", "tvCamera", "mute", "replay", "restart", "flyingLap"]);
  assert.deepEqual(REPLAY_ALLOWED_ACTIONS, expected);
  for (const action of allActions) {
    assert.equal(
      isSessionActionAllowed(action, { replayActive: true, watching: false }),
      expected.has(action),
      `replay gating mismatch for ${action}`
    );
  }
  // restartRun / restartFlyingLap are explicitly written to exit replay and reset cleanly
  assert.equal(isSessionActionAllowed("restart", { replayActive: true, watching: false }), true);
  assert.equal(isSessionActionAllowed("flyingLap", { replayActive: true, watching: false }), true);
  // Explicitly verify blocked driving/car-control bindings during replay
  for (const blocked of ["neutral", "tearOff", "nextTrack", "shiftUp", "shiftDown", "throttle", "brake"] as KeyAction[]) {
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

console.log("DriveSession onKeyDown boundaries & HUD overlay gating");
check("PhysicalKeys records menu ownership and releases cleanly on keyUp", () => {
  const keys = new PhysicalKeys();
  const lookup = new Map<string, KeyAction>([
    ["KeyW", "throttle"],
    ["Space", "boostHold"],
    ["Enter", "shiftUp"],
  ]);
  // Pressing Space / Enter while a menu owns the keyboard marks them spent so they do not fire on close
  keys.keyDown({ code: "Space", repeat: false, altKey: false, metaKey: false }, "menu");
  keys.keyDown({ code: "Enter", repeat: false, altKey: false, metaKey: false }, "menu");
  keys.keyDown({ code: "KeyW", repeat: false, altKey: false, metaKey: false }, "menu");
  assert.deepEqual(keys.restorable(lookup), ["KeyW"]);
  keys.keyUp("KeyW");
  assert.deepEqual(keys.restorable(lookup), []);
});

check("drive-session onKeyDown does not block bound Ctrl keys, defaultPrevented, or document-wide overlays", () => {
  const root = resolve(process.cwd());
  const session = readFileSync(resolve(root, "src/lib/drive-session.ts"), "utf8");
  const start = session.indexOf("const onKeyDown = (e: KeyboardEvent) => {");
  const end = session.indexOf("const holdKey = (action: HeldKeyAction) => {", start);
  assert.ok(start > 0 && end > start, "could not locate onKeyDown in drive-session.ts");
  const body = session.slice(start, end);

  assert.ok(!body.includes("hasBlockingOverlay"), "onKeyDown must not block driving keys via document-wide overlay query");
  assert.ok(!body.includes("isKeyboardShortcutEligible"), "onKeyDown must not apply HUD shortcut eligibility guard to driving keys");
  assert.ok(!body.includes("e.defaultPrevented"), "onKeyDown must not gate Escape/driving keys behind defaultPrevented");
  // e.ctrlKey || e.metaKey may only appear inside the preRaceShow guard, never as an early return above Escape/driving keys
  const preRaceIdx = body.indexOf("if (preRaceShow.playing");
  assert.ok(preRaceIdx > 0);
  assert.ok(!body.slice(0, preRaceIdx).includes("e.ctrlKey"), "onKeyDown must not early-return on e.ctrlKey above driving keys");
  assert.ok(!body.slice(0, preRaceIdx).includes("e.metaKey"), "onKeyDown must not early-return on e.metaKey above driving keys");
  assert.ok(body.includes("if (gpuLost) return;"), "onKeyDown must still block driving shortcuts when gpuLost is true");
  assert.ok(body.includes("isSessionActionAllowed("), "onKeyDown must enforce session mode action allowlists");
});

check("F1TelemetryHud and LibreCorsaSimulator wire up overlay HUD mode gating", () => {
  const root = resolve(process.cwd());
  const hud = readFileSync(resolve(root, "src/components/F1TelemetryHud.tsx"), "utf8");
  const sim = readFileSync(resolve(root, "src/components/LibreCorsaSimulator.tsx"), "utf8");

  assert.ok(hud.includes("props.analysisOpen") && hud.includes("props.gpuNoticeKind"));
  assert.ok(sim.includes("analysisOpen={") && sim.includes("gpuNoticeKind={gpuNoticeKind}"));
});

console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length > 0) {
  process.exit(1);
}
