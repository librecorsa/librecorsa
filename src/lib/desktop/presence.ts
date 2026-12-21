/**
 * Discord presence from the page's side: whether the player wants it (Settings, on by default, kept on this device),
 * and the words for what they are doing, in their language. The desktop app (presence.rs) shows them on the player's
 * Discord profile. Only the circuit, the car, the session and the lap and place are said: never a name, an account or
 * a room code.
 */
import type { PresenceUpdate } from "./desktop-api";

/** "off" when the player turned presence off; anything else (nothing) is on */
export const PRESENCE_SETTING_KEY = "librecorsa.discordPresence";

const listeners = new Set<() => void>();

export function presenceWanted(): boolean {
  try {
    return localStorage.getItem(PRESENCE_SETTING_KEY) !== "off";
  } catch {
    return true;
  }
}

export function setPresenceWanted(on: boolean): void {
  try {
    if (on) localStorage.removeItem(PRESENCE_SETTING_KEY);
    else localStorage.setItem(PRESENCE_SETTING_KEY, "off");
  } catch {
    // Storage unavailable: it holds for this page only
  }
  for (const l of listeners) l();
}

/** For useSyncExternalStore: this page's changes (and another tab's, through the storage event) */
export function subscribePresenceWanted(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PRESENCE_SETTING_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** The title menu's open panel (TitleMenu.tsx tells it), so the garage can be told from the other menus */
let titlePanel: string | null = null;
const panelListeners = new Set<() => void>();

export function setTitlePanel(panel: string | null): void {
  if (panel === titlePanel) return;
  titlePanel = panel;
  for (const l of panelListeners) l();
}

export const getTitlePanel = (): string | null => titlePanel;

export function subscribeTitlePanel(onChange: () => void): () => void {
  panelListeners.add(onChange);
  return () => {
    panelListeners.delete(onChange);
  };
}

/** What the game knows of what the player is doing */
export interface PresenceInput {
  phase: "loading" | "title" | "wizard" | "driving";
  /** The title menu's open panel ("garage" …), null on the title screen */
  titlePanel: string | null;
  raceKind: "practice" | "ai" | "mp";
  qualifying: boolean;
  replay: boolean;
  career: boolean;
  circuit: string;
  car: string;
  /** A race's lap, its laps, the player's place and the cars in it (absent outside a race) */
  lap?: number;
  totalLaps?: number;
  position?: number;
  field?: number;
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** A text's parts joined, the empty ones left out */
const join = (...parts: (string | null | undefined)[]) => parts.filter((p): p is string => Boolean(p)).join(" · ");

/** The presence for what the player is doing, its words from `t` (keys under game.desktop.presence) */
export function presenceFor(input: PresenceInput, t: Translate): Omit<PresenceUpdate, "startedAt"> {
  const at = { circuit: input.circuit };
  if (input.phase !== "driving") {
    if (input.titlePanel === "garage") return { activity: "garage", details: t("garage"), state: input.car };
    return { activity: "menu", details: t("menu") };
  }
  if (input.replay) return { activity: "replay", details: t("replay", at), state: input.car };
  if (input.raceKind === "practice") return { activity: "practice", details: t("practice", at), state: input.car };
  const lap =
    input.lap && input.lap > 0
      ? input.totalLaps && input.totalLaps > 0
        ? t("lapOf", { lap: Math.min(input.lap, input.totalLaps), total: input.totalLaps })
        : t("lap", { lap: input.lap })
      : null;
  const place = input.position && input.position > 0 && input.field && input.field > 1 ? t("position", { position: input.position, field: input.field }) : null;
  if (input.qualifying) return { activity: "qualifying", details: t("qualifying", at), state: join(input.car, place) };
  if (input.raceKind === "mp") return { activity: "online", details: t("onlineRace", at), state: join(input.car, lap, place) };
  return { activity: input.career ? "career" : "race", details: t("race", at), state: join(input.car, lap, place) };
}

/**
 * What starts the clock Discord shows again: a new activity on track or a new circuit (a new lap doesn't); the menus
 * and the garage share one clock
 */
export const presenceSessionKey = (p: Omit<PresenceUpdate, "startedAt">, input: PresenceInput): string =>
  input.phase === "driving" ? `${p.activity}|${input.circuit}` : "menus";
