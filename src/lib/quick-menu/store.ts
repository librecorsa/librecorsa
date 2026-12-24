/**
 * Whether free roam's quick menu is up, and the line between the drive (which reads the pad and moves the car) and the
 * menu on the HUD (hud/FreeRoamQuickMenu.tsx, which knows what is in it). No DOM.
 */
import type { QuickMenuKey } from "./pad";

/** What the drive session does for the menu */
export interface QuickMenuDrive {
  backOnRoad(): boolean;
  /** The car put before a sprint's start line, facing along it; false when it can't be */
  startSprint(id: string): boolean;
  giveUpSprint(): void;
}

let open = false;
let zoom = false;
let hosts = 0;
let onKey: ((key: QuickMenuKey) => void) | null = null;
let drive: QuickMenuDrive | null = null;
const listeners = new Set<() => void>();

function set(next: boolean): void {
  if (next === open) return;
  open = next;
  if (!next) zoom = false;
  for (const listener of listeners) listener();
}

export const quickMenu = {
  isOpen: (): boolean => open,
  /** The map is up: the pad's LB and RB are the menu's too */
  isZooming: (): boolean => zoom,
  setZooming: (next: boolean): void => void (zoom = next && open),
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  close: (): void => set(false),
  /** A press of the pad's, the wheel's or the keyboard's: "toggle" opens and closes it, the rest work it while open */
  send(key: QuickMenuKey): void {
    if (key !== "toggle") {
      if (open) onKey?.(key);
    } else if (open) set(false);
    // (with no menu on the HUD to show, nothing opens: it would take the D-pad unseen)
    else if (hosts > 0) set(true);
  },
  /** The HUD has the menu; returns how to take it back */
  host(): () => void {
    hosts++;
    return () => {
      if (--hosts === 0) set(false);
    };
  },
  /** The open menu takes the keys; returns how to stop */
  listen(listener: (key: QuickMenuKey) => void): () => void {
    onKey = listener;
    return () => {
      if (onKey === listener) onKey = null;
    };
  },
  drive: (): QuickMenuDrive | null => drive,
  /** The drive session's side; returns how to take it back, for that session's end */
  setDrive(next: QuickMenuDrive): () => void {
    drive = next;
    return () => {
      if (drive !== next) return;
      drive = null;
      set(false);
    };
  },
};
