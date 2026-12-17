/**
 * Shared keyboard eligibility guards, bound-Ctrl MFD tracking, session-mode action allowlists,
 * and direct execution tests for DriveSession's onKeyDown handler (`createSessionKeyDownHandler`).
 *
 * Usage: npx tsx scripts/verify/verify-keyboard-guards.ts
 */
import assert from "node:assert/strict";
import { buildKeyLookup, DEFAULT_KEY_BINDINGS, KEY_ACTIONS, type KeyAction, type KeyBindings, type MfdDialKey } from "../../src/lib/input/bindings";
import { isTextInputTarget, PhysicalKeys, type HeldKeyAction } from "../../src/lib/input/held-keys";
import {
  BLOCKING_OVERLAY_SELECTOR,
  BoundCtrlTracker,
  hasBlockingOverlay,
  isKeyboardShortcutEligible,
  isSessionActionAllowed,
  REPLAY_ALLOWED_ACTIONS,
  resolveMfdKeyPress,
  WATCHING_ALLOWED_ACTIONS,
  type KeyboardGuardDocumentLike,
  type KeyboardGuardEventLike,
} from "../../src/lib/input/keyboard-guards";
import { createSessionKeyDownHandler, type SessionKeyDownEventLike } from "../../src/lib/input/session-keydown";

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

const makeGuardEvent = (over: Partial<KeyboardGuardEventLike & { key: string; altKey: boolean }> = {}) => ({
  defaultPrevented: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  target: null as EventTarget | null,
  key: "c",
  ...over,
});

const makeElement = (
  tagName: string,
  extra: { type?: string; isContentEditable?: boolean; closestMatch?: boolean } = {}
) =>
  ({
    tagName,
    type: extra.type,
    isContentEditable: extra.isContentEditable,
    closest: (_selector: string) => (extra.closestMatch ? {} : null),
  }) as unknown as EventTarget;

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

interface TestSessionHarness {
  state: {
    seatPanel: boolean;
    appPhase: string;
    paused: boolean;
    gpuLost: boolean;
    podiumPlaying: boolean;
    preRacePlaying: boolean;
    freeCamInteractive: boolean;
    replayActive: boolean;
    coolDownActive: boolean;
    watching: boolean;
    keyLookup: ReadonlyMap<string, KeyAction>;
  };
  physicalKeys: PhysicalKeys;
  calls: {
    held: HeldKeyAction[];
    actions: KeyAction[];
    gearUpHeld: number;
    togglePause: number;
    cycleCamera: number;
    startCameraHold: number;
    slashBoost: number;
    towKeys: string[];
    mfdDials: MfdDialKey[];
    unlockAudio: number;
  };
  dispatch(over: Partial<SessionKeyDownEventLike> & { code: string; key?: string }): { prevented: boolean };
}

function createTestSession(bindings: KeyBindings = DEFAULT_KEY_BINDINGS): TestSessionHarness {
  const state = {
    seatPanel: false,
    appPhase: "driving",
    paused: false,
    gpuLost: false,
    podiumPlaying: false,
    preRacePlaying: false,
    freeCamInteractive: false,
    replayActive: false,
    coolDownActive: false,
    watching: false,
    keyLookup: buildKeyLookup(bindings),
  };
  const physicalKeys = new PhysicalKeys();
  const calls = {
    held: [] as HeldKeyAction[],
    actions: [] as KeyAction[],
    gearUpHeld: 0,
    togglePause: 0,
    cycleCamera: 0,
    startCameraHold: 0,
    slashBoost: 0,
    towKeys: [] as string[],
    mfdDials: [] as MfdDialKey[],
    unlockAudio: 0,
  };
  const onKeyDown = createSessionKeyDownHandler({
    physicalKeys,
    freeCamMoveCodes: new Set(["KeyW", "KeyS", "KeyA", "KeyD", "Space"]),
    freeCamKeys: new Set<string>(),
    cameraNudgeCodes: new Set<string>(),
    boundAltsHeld: new Set<string>(),
    getSeatPanel: () => state.seatPanel,
    getAppPhase: () => state.appPhase,
    getPaused: () => state.paused,
    getGpuLost: () => state.gpuLost,
    getPodiumPlaying: () => state.podiumPlaying,
    getPreRacePlaying: () => state.preRacePlaying,
    getFreeCamInteractive: () => state.freeCamInteractive,
    getReplayActive: () => state.replayActive,
    getCoolDownActive: () => state.coolDownActive,
    getWatching: () => state.watching,
    getKeyLookup: () => state.keyLookup,
    unlockAudio: () => {
      calls.unlockAudio++;
    },
    skipPodium: () => {},
    preRaceStartNow: () => {},
    preRacePress: () => {},
    togglePause: () => {
      calls.togglePause++;
    },
    toggleFreeCamera: () => {},
    resetFreeCamera: () => {},
    adjustFreeCameraFov: () => {},
    applyCameraNudge: () => {},
    adjustOnboardFov: () => {},
    activateSlashBoost: () => {
      calls.slashBoost++;
    },
    addTowKey: (code) => {
      calls.towKeys.push(code);
    },
    dispatchMfdDial: (action) => {
      calls.mfdDials.push(action);
    },
    cycleCamera: () => {
      calls.cycleCamera++;
    },
    startCameraHold: () => {
      calls.startCameraHold++;
    },
    holdKey: (action) => {
      calls.held.push(action);
    },
    setGearUpHeld: () => {
      calls.gearUpHeld++;
    },
    runAction: (action) => {
      calls.actions.push(action);
    },
  });

  return {
    state,
    physicalKeys,
    calls,
    dispatch(over) {
      let prevented = false;
      const event: SessionKeyDownEventLike = {
        code: over.code,
        key: over.key ?? "",
        repeat: over.repeat ?? false,
        altKey: over.altKey ?? false,
        ctrlKey: over.ctrlKey ?? false,
        metaKey: over.metaKey ?? false,
        defaultPrevented: over.defaultPrevented ?? false,
        target: over.target ?? null,
        preventDefault() {
          prevented = true;
        },
      };
      onKeyDown(event);
      return { prevented };
    },
  };
}

console.log("Shared keyboard eligibility helper");
check("rejects prevented events, Meta combos, and unbound Ctrl combos while allowing bound Ctrl and Alt", () => {
  const cleanDoc = makeDoc();
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent(), cleanDoc), true);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ defaultPrevented: true }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ ctrlKey: true }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ ctrlKey: true }), cleanDoc, { boundCtrlHeld: true }), true);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ metaKey: true }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ metaKey: true }), cleanDoc, { boundCtrlHeld: true }), false);
  // Alt must stay allowed so rebound Alt controls and Alt cockpit view nudges keep working
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ altKey: true }), cleanDoc), true);
});

check("reuses isTextInputTarget to reject editable controls while allowing range inputs", () => {
  const cleanDoc = makeDoc();
  assert.equal(isTextInputTarget(makeElement("INPUT", { type: "text" })), true);
  assert.equal(isTextInputTarget(makeElement("INPUT", { type: "number" })), true);
  assert.equal(isTextInputTarget(makeElement("INPUT", { type: "range" })), false);
  assert.equal(isTextInputTarget(makeElement("TEXTAREA")), true);
  assert.equal(isTextInputTarget(makeElement("SELECT")), true);
  assert.equal(isTextInputTarget(makeElement("DIV", { isContentEditable: true })), true);
  assert.equal(isTextInputTarget(makeElement("BUTTON")), false);

  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ target: makeElement("INPUT", { type: "text" }) }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ target: makeElement("INPUT", { type: "range" }) }), cleanDoc), true);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ target: makeElement("TEXTAREA") }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ target: makeElement("SELECT") }), cleanDoc), false);
  assert.equal(isKeyboardShortcutEligible(makeGuardEvent({ target: makeElement("DIV", { isContentEditable: true }) }), cleanDoc), false);
  assert.equal(
    isKeyboardShortcutEligible(makeGuardEvent(), makeDoc({ activeElement: makeElement("SELECT") })),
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

  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="dialog"][aria-modal="false"]'] })), false);
  assert.equal(hasBlockingOverlay(makeDoc({ overlays: ['[role="dialog"]'] })), false);
  assert.equal(
    isKeyboardShortcutEligible(makeGuardEvent(), makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] })),
    false
  );
  assert.equal(
    isKeyboardShortcutEligible(makeGuardEvent(), makeDoc({ overlays: ['[role="dialog"][aria-modal="false"]'] })),
    true
  );
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="dialog"][aria-modal="true"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="alertdialog"][aria-modal="true"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="listbox"]'));
  assert.ok(BLOCKING_OVERLAY_SELECTOR.includes('[role="menu"]'));
});

console.log("MultiPageMfd keyboard guard & BoundCtrlTracker");
check("allows MFD , . - = while a bound ControlLeft/ControlRight is held and blocks unbound Ctrl/Meta", () => {
  const cleanDoc = makeDoc();
  const lookup = buildKeyLookup({ ...DEFAULT_KEY_BINDINGS, clutch: ["ControlLeft"] });
  const tracker = new BoundCtrlTracker();

  // Unbound ControlRight does not enable boundCtrlHeld
  tracker.keyDown("ControlRight", lookup);
  assert.equal(tracker.held, false);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ",", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "=", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), null);
  tracker.keyUp("ControlRight");

  // Bound ControlLeft enables MFD shortcuts while held
  tracker.keyDown("ControlLeft", lookup);
  assert.equal(tracker.held, true);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ",", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), "left");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ".", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), "right");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "-", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), "down");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "=", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), "up");
  // Meta combos remain blocked even when a bound Ctrl is held
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ".", ctrlKey: true, metaKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), null);

  // Releasing ControlLeft blocks Ctrl combos again
  tracker.keyUp("ControlLeft");
  assert.equal(tracker.held, false);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ",", ctrlKey: true }), "live", cleanDoc, { boundCtrlHeld: tracker.held }), null);

  // Rebinding clutch away from ControlLeft while held clears it
  tracker.keyDown("ControlLeft", lookup);
  assert.equal(tracker.held, true);
  tracker.syncBindings(buildKeyLookup(DEFAULT_KEY_BINDINGS));
  assert.equal(tracker.held, false);

  // Blur / Meta release clears held state
  tracker.keyDown("ControlLeft", lookup);
  tracker.clear();
  assert.equal(tracker.held, false);
  tracker.keyDown("ControlLeft", lookup);
  tracker.keyUp("MetaLeft");
  assert.equal(tracker.held, false);
});

check("maps MFD keys only when HUD is live and keyboard guard passes", () => {
  const cleanDoc = makeDoc();
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "," }), "live", cleanDoc), "left");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "<" }), "live", cleanDoc), "left");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "." }), "live", cleanDoc), "right");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ">" }), "live", cleanDoc), "right");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "-" }), "live", cleanDoc), "down");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "_" }), "live", cleanDoc), "down");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "=" }), "live", cleanDoc), "up");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "+" }), "live", cleanDoc), "up");
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "a" }), "live", cleanDoc), null);

  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "," }), "hidden", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "." }), "results", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "-", altKey: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: "=", defaultPrevented: true }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ",", target: makeElement("SELECT") }), "live", cleanDoc), null);
  assert.equal(resolveMfdKeyPress(makeGuardEvent({ key: ".", target: makeElement("DIV", { isContentEditable: true }) }), "live", cleanDoc), null);
  assert.equal(
    resolveMfdKeyPress(makeGuardEvent({ key: "=" }), "live", makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] })),
    null
  );
  assert.equal(
    resolveMfdKeyPress(makeGuardEvent({ key: "-" }), "live", makeDoc({ overlays: ['[role="alertdialog"][aria-modal="true"]'] })),
    null
  );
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

check("replay allowlist permits camera, freeCamera, tvCamera, racingLine, mute, nextTrack, replay, restart, and flyingLap", () => {
  const expected = new Set<KeyAction>([
    "camera",
    "freeCamera",
    "tvCamera",
    "racingLine",
    "mute",
    "nextTrack",
    "replay",
    "restart",
    "flyingLap",
  ]);
  assert.deepEqual(REPLAY_ALLOWED_ACTIONS, expected);
  for (const action of allActions) {
    assert.equal(
      isSessionActionAllowed(action, { replayActive: true, watching: false }),
      expected.has(action),
      `replay gating mismatch for ${action}`
    );
  }
});

check("watching allowlist permits camera, freeCamera, tvCamera, racingLine, mute, nextTrack, hud, board, mfd, mfdPage, mfd dials, and gtSimList", () => {
  const expected = new Set<KeyAction>([
    "camera",
    "freeCamera",
    "tvCamera",
    "racingLine",
    "mute",
    "nextTrack",
    "hud",
    "board",
    "mfd",
    "mfdPage",
    "mfdUp",
    "mfdDown",
    "mfdPrev",
    "mfdNext",
    "gtSimList",
  ]);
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

console.log("DriveSession onKeyDown runtime behavior");
check("bound ControlLeft/ControlRight and driving keys pressed while Ctrl is held all fire", () => {
  const session = createTestSession({
    ...DEFAULT_KEY_BINDINGS,
    clutch: ["ControlLeft"],
    shiftDown: ["ControlRight"],
  });

  session.dispatch({ code: "ControlLeft", key: "Control", ctrlKey: true });
  session.dispatch({ code: "KeyW", key: "w", ctrlKey: true });
  session.dispatch({ code: "KeyE", key: "e", ctrlKey: true });
  session.dispatch({ code: "ControlRight", key: "Control", ctrlKey: true });

  assert.deepEqual(session.calls.held, ["clutch", "throttle"]);
  assert.equal(session.calls.gearUpHeld, 1);
  assert.deepEqual(session.calls.actions, ["shiftUp", "shiftDown"]);
});

check("replay allows restart, flyingLap, racingLine, nextTrack, and immediate camera cycle while blocking driving keys and keeping ReplayBar keys unprevented", () => {
  const session = createTestSession();
  session.state.replayActive = true;

  session.dispatch({ code: "Backspace", key: "Backspace" });
  session.dispatch({ code: "KeyL", key: "l" });
  session.dispatch({ code: "KeyR", key: "r" });
  session.dispatch({ code: "KeyK", key: "k" });
  session.dispatch({ code: "KeyC", key: "c" });

  // Blocked driving/car actions during replay
  const spaceRes = session.dispatch({ code: "Space", key: " " });
  const tabRes = session.dispatch({ code: "Tab", key: "Tab" });
  const arrowRes = session.dispatch({ code: "ArrowLeft", key: "ArrowLeft" });
  session.dispatch({ code: "KeyW", key: "w" });
  session.dispatch({ code: "KeyN", key: "n" });
  session.dispatch({ code: "Period", key: "." });

  // Slash command blocked during replay (note: 't' in "/boost" is KeyT = "replay", which is allowed in replay)
  const slashCodes = ["Slash", "KeyB", "KeyO", "KeyO", "KeyS", "KeyT"];
  const slashChars = ["/", "b", "o", "o", "s", "t"];
  for (let i = 0; i < slashChars.length; i++) session.dispatch({ code: slashCodes[i], key: slashChars[i] });

  assert.deepEqual(session.calls.actions, ["restart", "flyingLap", "racingLine", "nextTrack", "replay"]);
  assert.equal(session.calls.cycleCamera, 1);
  assert.equal(session.calls.startCameraHold, 0);
  assert.deepEqual(session.calls.held, []);
  assert.equal(session.calls.slashBoost, 0);
  // ReplayBar timeline seek / Space pause must not be preventDefaulted during replay
  assert.equal(spaceRes.prevented, false);
  assert.equal(tabRes.prevented, false);
  assert.equal(arrowRes.prevented, false);
});

check("driving keys and Escape keep working while RaceResults (aria-modal=true) is up", () => {
  const prevDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = makeDoc({ overlays: ['[role="dialog"][aria-modal="true"]'] });
  try {
    const session = createTestSession();
    // Outside target while RaceResults modal is mounted in the DOM
    session.dispatch({ code: "KeyW", key: "w", target: makeElement("CANVAS") });
    session.dispatch({ code: "KeyE", key: "e", target: makeElement("CANVAS") });
    // Target inside RaceResults dialog: driving keys still work, while Space is not preventDefaulted for dialog nav
    const spaceInDialog = session.dispatch({
      code: "Space",
      key: " ",
      target: makeElement("BUTTON", { closestMatch: true }),
    });
    const escRes = session.dispatch({ code: "Escape", key: "Escape", target: makeElement("BUTTON", { closestMatch: true }) });

    assert.deepEqual(session.calls.held, ["throttle", "boostHold"]);
    assert.deepEqual(session.calls.actions, ["shiftUp"]);
    assert.equal(spaceInDialog.prevented, false);
    assert.equal(escRes.prevented, true);
    assert.equal(session.calls.togglePause, 1);
  } finally {
    if (prevDoc === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = prevDoc;
  }
});

check("spectator mode suppresses browser defaults on blocked Space/Tab/arrows and allows HUD/MFD/gtSimList/camera toggles", () => {
  const session = createTestSession();
  session.state.watching = true;

  // Blocked driving keys must still call preventDefault so Space doesn't activate HUD buttons and Tab doesn't move focus
  const spaceRes = session.dispatch({ code: "Space", key: " ", target: makeElement("BUTTON") });
  const tabRes = session.dispatch({ code: "Tab", key: "Tab", target: makeElement("BUTTON") });
  const upRes = session.dispatch({ code: "ArrowUp", key: "ArrowUp", target: makeElement("BODY") });
  const leftRes = session.dispatch({ code: "ArrowLeft", key: "ArrowLeft", target: makeElement("BODY") });
  assert.equal(spaceRes.prevented, true);
  assert.equal(tabRes.prevented, true);
  assert.equal(upRes.prevented, true);
  assert.equal(leftRes.prevented, true);
  assert.deepEqual(session.calls.held, []);
  assert.deepEqual(session.calls.mfdDials, ["mfdUp", "mfdPrev"]);

  // towToPit is blocked while spectating (still suppresses browser default)
  const towRes = session.dispatch({ code: "Home", key: "Home" });
  assert.equal(towRes.prevented, true);
  assert.deepEqual(session.calls.towKeys, []);

  // Allowed spectator actions including mfd, mfdPage, gtSimList, hud, board, racingLine, mute, nextTrack, tvCamera, freeCamera, camera
  session.dispatch({ code: "KeyH", key: "h" });
  session.dispatch({ code: "KeyJ", key: "j" });
  session.dispatch({ code: "KeyO", key: "o" });
  session.dispatch({ code: "KeyI", key: "i" });
  session.dispatch({ code: "Quote", key: "'" });
  session.dispatch({ code: "KeyR", key: "r" });
  session.dispatch({ code: "KeyM", key: "m" });
  session.dispatch({ code: "KeyK", key: "k" });
  session.dispatch({ code: "F7", key: "F7" });
  session.dispatch({ code: "F8", key: "F8" });
  session.dispatch({ code: "KeyC", key: "c" });

  // Slash command blocked while spectating (note: 'o' in "/boost" is KeyO = "mfd", which is allowed while spectating)
  const slashCodes = ["Slash", "KeyB", "KeyO", "KeyO", "KeyS", "KeyT"];
  const slashChars = ["/", "b", "o", "o", "s", "t"];
  for (let i = 0; i < slashChars.length; i++) session.dispatch({ code: slashCodes[i], key: slashChars[i] });

  assert.deepEqual(session.calls.actions, [
    "hud",
    "board",
    "mfd",
    "mfdPage",
    "gtSimList",
    "racingLine",
    "mute",
    "nextTrack",
    "freeCamera",
    "tvCamera",
    "mfd",
    "mfd",
  ]);
  assert.equal(session.calls.cycleCamera, 1);
  assert.equal(session.calls.startCameraHold, 0);
  assert.equal(session.calls.slashBoost, 0);
});

check("gpuLost blocks all shortcuts and records menu ownership; text inputs block while range inputs and defaultPrevented allow driving", () => {
  const session = createTestSession();

  // gpuLost blocks all shortcuts and marks Space spent under menu ownership
  session.state.gpuLost = true;
  session.dispatch({ code: "Space", key: " " });
  session.dispatch({ code: "KeyW", key: "w" });
  session.dispatch({ code: "Escape", key: "Escape" });
  assert.deepEqual(session.calls.held, []);
  assert.equal(session.calls.togglePause, 0);
  assert.equal(session.calls.unlockAudio, 0);
  assert.deepEqual(session.physicalKeys.restorable(session.state.keyLookup), ["KeyW", "Escape"]);
  session.physicalKeys.clear();
  session.state.gpuLost = false;

  // Text input targets return early; range sliders keep driving
  session.dispatch({ code: "KeyW", key: "w", target: makeElement("INPUT", { type: "text" }) });
  session.dispatch({ code: "KeyW", key: "w", target: makeElement("TEXTAREA") });
  session.dispatch({ code: "KeyW", key: "w", target: makeElement("SELECT") });
  session.dispatch({ code: "KeyW", key: "w", target: makeElement("DIV", { isContentEditable: true }) });
  assert.deepEqual(session.calls.held, []);

  session.dispatch({ code: "KeyW", key: "w", target: makeElement("INPUT", { type: "range" }) });
  assert.deepEqual(session.calls.held, ["throttle"]);

  // defaultPrevented does not block driving keys or Escape in onKeyDown
  session.dispatch({ code: "KeyS", key: "s", defaultPrevented: true });
  session.dispatch({ code: "Escape", key: "Escape", defaultPrevented: true });
  assert.deepEqual(session.calls.held, ["throttle", "brake"]);
  assert.equal(session.calls.togglePause, 1);

  // /boost works during normal driving
  const codes = ["Slash", "KeyB", "KeyO", "KeyO", "KeyS", "KeyT"];
  const chars = ["/", "b", "o", "o", "s", "t"];
  for (let i = 0; i < chars.length; i++) session.dispatch({ code: codes[i], key: chars[i] });
  assert.equal(session.calls.slashBoost, 1);

  // towToPit works during normal driving
  const towRes = session.dispatch({ code: "Home", key: "Home" });
  assert.equal(towRes.prevented, true);
  assert.deepEqual(session.calls.towKeys, ["Home"]);
});

check("resolveMfdKeyPress respects dialForCharacter when KeyBindings are passed", () => {
  const doc = makeDoc();
  // Default bindings put MFD dials on Arrow keys (not original Comma/Period/Minus/Equal), so character fallback returns null
  assert.equal(
    resolveMfdKeyPress(makeGuardEvent({ key: "," }), "live", doc, { keys: DEFAULT_KEY_BINDINGS }),
    null
  );
  // When original dial codes are bound, characters resolve to MFD presses (and respect guard rules)
  const legacyKeys: KeyBindings = {
    ...DEFAULT_KEY_BINDINGS,
    mfdUp: ["Equal"],
    mfdDown: ["Minus"],
    mfdPrev: ["Comma"],
    mfdNext: ["Period"],
  };
  assert.equal(
    resolveMfdKeyPress({ ...makeGuardEvent({ key: "," }), code: "Comma" }, "live", doc, { keys: legacyKeys }),
    "left"
  );
  assert.equal(
    resolveMfdKeyPress({ ...makeGuardEvent({ key: ",", ctrlKey: true }), code: "Comma" }, "live", doc, {
      keys: legacyKeys,
      boundCtrlHeld: false,
    }),
    null
  );
  assert.equal(
    resolveMfdKeyPress({ ...makeGuardEvent({ key: ",", ctrlKey: true }), code: "Comma" }, "live", doc, {
      keys: legacyKeys,
      boundCtrlHeld: true,
    }),
    "left"
  );
});

console.log(`\n${passed} passed, ${failures.length} failed.`);
if (failures.length > 0) {
  process.exit(1);
}
