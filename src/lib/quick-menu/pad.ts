/**
 * The pad's side of free roam's quick menu (hud/FreeRoamQuickMenu.tsx): which button opens it, the presses it takes,
 * and the buttons held back from the car meanwhile. The triggers and the sticks are never touched: the car is driven
 * under the menu as without it. No DOM.
 */
import { PAD_ACTIONS, pedalOnButton, type PadAction, type PadButtonBindings, type PadPedalSources } from "@/lib/input/bindings";
import type { PadLike } from "@/lib/input/menu-gamepad";

export type QuickMenuKey = "toggle" | "confirm" | "back" | "up" | "down" | "left" | "right" | "zoomIn" | "zoomOut";

/** A direction held repeats after this pause, then this often (ms) */
export const QUICK_MENU_REPEAT_DELAY_MS = 350;
export const QUICK_MENU_REPEAT_MS = 110;

const BUTTON_KEYS: readonly (readonly [number, QuickMenuKey])[] = [
  [0, "confirm"],
  [1, "back"],
  [4, "zoomOut"],
  [5, "zoomIn"],
  [12, "up"],
  [13, "down"],
  [14, "left"],
  [15, "right"],
];
const REPEATS: ReadonlySet<QuickMenuKey> = new Set(["up", "down", "left", "right"]);
/** A wheel, and any device without the standard layout, works it with the buttons the player bound */
const ACTION_KEYS: readonly (readonly [PadAction, QuickMenuKey])[] = [
  ["quickMenu", "toggle"],
  ["mfdPage", "confirm"],
  ["mfd", "back"],
  ["mfdUp", "up"],
  ["mfdDown", "down"],
  ["mfdPrev", "left"],
  ["mfdNext", "right"],
];

/**
 * The controller button that opens the menu. The player's own where they bound one. Else the one whose own action does
 * nothing in a city: DRS / the aero mode (Y on GT style, X with the gears on the bumpers), else the MFD's, never A or B
 * (they choose inside), the D-pad (it moves inside), a stick's click or a pedal
 */
export function quickMenuButton(buttons: PadButtonBindings, pedals: PadPedalSources): number | null {
  if (buttons.quickMenu !== null) return buttons.quickMenu;
  const fits = (b: number | null): b is number => b !== null && b >= 2 && b <= 5 && pedalOnButton(pedals, b) === null;
  const own = [buttons.aero, buttons.mfdPage, buttons.mfd].find(fits);
  if (own !== undefined) return own;
  return [3, 2, 4, 5].find((b) => fits(b) && !PAD_ACTIONS.some(({ id }) => buttons[id] === b)) ?? null;
}

/** What fires of the keys down now: a press once, and a direction held again and again */
class Presses {
  private down: ReadonlySet<QuickMenuKey> = new Set();
  private readonly againMs = new Map<QuickMenuKey, number>();

  step(now: ReadonlySet<QuickMenuKey>, open: boolean, nowMs: number): QuickMenuKey[] {
    const fired: QuickMenuKey[] = [];
    for (const key of now) {
      const again = this.againMs.get(key);
      if (!this.down.has(key)) {
        fired.push(key);
        if (REPEATS.has(key)) this.againMs.set(key, nowMs + QUICK_MENU_REPEAT_DELAY_MS);
      } else if (again !== undefined && nowMs >= again) {
        fired.push(key);
        this.againMs.set(key, nowMs + QUICK_MENU_REPEAT_MS);
      }
    }
    // (a direction already held as the menu opens does not start repeating in it)
    for (const key of this.againMs.keys()) if (!open || !now.has(key)) this.againMs.delete(key);
    this.down = now;
    return fired;
  }
}

export interface QuickMenuPadState {
  open: boolean;
  /** The map is up: LB and RB zoom it */
  zoom: boolean;
  /** The button that opens it ({@link quickMenuButton}) */
  opener: number | null;
  pedals: PadPedalSources;
}

const isDown = (pad: PadLike, b: number) => {
  const button = pad.buttons[b];
  return Boolean(button && (button.pressed || button.value > 0.5));
};

/** The buttons the menu has for itself now */
function claimed({ open, zoom, opener }: QuickMenuPadState): number[] {
  const buttons = open ? [0, 1, 12, 13, 14, 15] : [];
  if (open && zoom) buttons.push(4, 5);
  // Its own button is the menu's in a city, open or not
  if (opener !== null) buttons.push(opener);
  return buttons;
}

const RELEASED = { pressed: false, touched: false, value: 0 };

/** A standard-layout controller: its buttons as the menu's keys, and the pad the game reads while the menu has some */
export class QuickMenuPad {
  private readonly presses = new Presses();
  /** Taken by the menu and still held: the car sees them again once they were let go */
  private readonly swallowed = new Set<number>();

  /** The frame's menu keys. Call with `open` as it was before they are acted on */
  read(pad: PadLike | null, state: QuickMenuPadState, nowMs: number): QuickMenuKey[] {
    if (!pad) {
      this.swallowed.clear();
      return this.presses.step(new Set(), state.open, nowMs);
    }
    const { opener, pedals, open, zoom } = state;
    const used = (b: number) => isDown(pad, b) && pedalOnButton(pedals, b) === null;
    const now = new Set<QuickMenuKey>();
    if (opener !== null && used(opener)) now.add("toggle");
    for (const [b, key] of BUTTON_KEYS) if (b !== opener && used(b)) now.add(key);
    for (const b of claimed(state)) if (used(b)) this.swallowed.add(b);
    return this.presses
      .step(now, open, nowMs)
      .filter((key) => key === "toggle" || (open && (zoom || (key !== "zoomIn" && key !== "zoomOut"))));
  }

  /** The pad without the menu's buttons (the same object while none of them is down). Call after the keys were acted on */
  mask(pad: PadLike, state: QuickMenuPadState): PadLike {
    for (const b of this.swallowed) if (!isDown(pad, b)) this.swallowed.delete(b);
    const held = new Set([...this.swallowed, ...claimed(state)]);
    let any = false;
    for (const b of held) if (pedalOnButton(state.pedals, b) !== null) held.delete(b);
    else if (isDown(pad, b)) any = true;
    if (!any) return pad;
    const source = pad as PadLike & { timestamp?: number; vibrationActuator?: unknown };
    return {
      id: source.id,
      index: source.index,
      mapping: source.mapping,
      connected: source.connected,
      axes: source.axes,
      buttons: Array.from(source.buttons, (button, i) => (held.has(i) ? RELEASED : button)),
      ...{ timestamp: source.timestamp, vibrationActuator: source.vibrationActuator },
    };
  }
}

/** A wheel: the actions bound on it, as the menu's keys, and the actions taken out of the frame */
export class QuickMenuActions {
  private readonly presses = new Presses();
  private readonly swallowed = new Set<PadAction>();

  read(held: ReadonlySet<PadAction>, open: boolean, nowMs: number): QuickMenuKey[] {
    const now = new Set<QuickMenuKey>();
    for (const [action, key] of ACTION_KEYS) {
      if (!held.has(action)) continue;
      now.add(key);
      if (open || action === "quickMenu") this.swallowed.add(action);
    }
    return this.presses.step(now, open, nowMs).filter((key) => key === "toggle" || open);
  }

  /** The actions the game must not see this frame */
  taken(held: ReadonlySet<PadAction>, open: boolean): ReadonlySet<PadAction> {
    for (const action of this.swallowed) if (!held.has(action)) this.swallowed.delete(action);
    const out = new Set(this.swallowed);
    out.add("quickMenu");
    if (open) for (const [action] of ACTION_KEYS) out.add(action);
    return out;
  }
}
