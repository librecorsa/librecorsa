/**
 * The drive session's two calls a frame for free roam's quick menu: before the controllers are read (which buttons the
 * game may see) and after (a wheel's bound actions). Circuits never call it. No DOM.
 */
import { findPad, isLikelyWheel, type DeviceFrame, type DeviceInputSettings, type PadLike } from "@/lib/input/device-input";
import { DEFAULT_PAD_PEDAL_SOURCES } from "@/lib/input/bindings";
import { QuickMenuActions, QuickMenuPad, quickMenuButton, type QuickMenuKey, type QuickMenuPadState } from "./pad";
import { quickMenu } from "./store";

export class QuickMenuInput {
  private readonly pad = new QuickMenuPad();
  private readonly actions = new QuickMenuActions();
  /** The controller the menu read last frame; null: none */
  private padId: string | null = null;
  /** This frame's keys came from that controller, not from bound actions */
  private byPad = false;

  private state(settings: DeviceInputSettings): QuickMenuPadState {
    const pedals = settings.padTuning?.pedalSources ?? DEFAULT_PAD_PEDAL_SOURCES;
    return { open: quickMenu.isOpen(), zoom: quickMenu.isZooming(), opener: quickMenuButton(settings.padButtons, pedals), pedals };
  }

  private send(keys: readonly QuickMenuKey[], allowed: boolean): void {
    if (allowed) for (const key of keys) quickMenu.send(key);
  }

  /**
   * The pads the game reads this frame. `allowed`: the player drives, with nothing over the drive; else the menu closes
   * and no press opens it
   */
  before(pads: readonly PadLike[], settings: DeviceInputSettings, nowMs: number, allowed: boolean): readonly PadLike[] {
    if (!allowed) quickMenu.close();
    // The controller unplugged or gone to sleep
    if (this.padId !== null && !findPad(pads, this.padId)) {
      this.padId = null;
      quickMenu.close();
    }
    const steer = settings.wheel.steer;
    const first = steer && findPad(pads, steer.padId) ? undefined : pads.find((p) => p.mapping === "standard");
    const pad = first && !isLikelyWheel(first) ? first : null;
    this.byPad = pad !== null;
    if (pad) this.padId = pad.id;
    this.send(this.pad.read(pad, this.state(settings), nowMs), allowed);
    if (!pad) return pads;
    const masked = this.pad.mask(pad, this.state(settings));
    return masked === pad ? pads : pads.map((p) => (p === pad ? masked : p));
  }

  /** A wheel's bound buttons work the menu; what the menu took is out of the frame the drive acts on */
  after(frame: DeviceFrame, nowMs: number, allowed: boolean): void {
    if (this.byPad) return;
    const held = frame.held;
    if (!held) return;
    this.send(this.actions.read(held, quickMenu.isOpen(), nowMs), allowed);
    const taken = this.actions.taken(held, quickMenu.isOpen());
    for (const action of taken) frame.pressed.delete(action);
    // A copy: the reader measures the next frame's presses against its own set
    if ([...taken].some((action) => held.has(action))) frame.held = new Set([...held].filter((action) => !taken.has(action)));
  }
}
