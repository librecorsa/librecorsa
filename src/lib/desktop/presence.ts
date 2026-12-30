/**
 * Discord presence from the page's side: whether the player wants it (Settings, on by default, kept on this device),
 * and the words for what they are doing, in their language. The desktop app (presence.rs) shows them on the player's
 * Discord profile. Only the circuit, the car, the session and the lap and place are said: never a name or an account.
 *
 * A room's code is said only for the Join button, which the player turns on themselves (off by default), and only
 * while the room is one anyone may join with its code (`joinableRoom`). The page sends the code alone; the desktop app
 * builds the link.
 */
import { CUSTOM_ROOM_CODE_RE } from "../net/room-key";
import type { SoloSession } from "../session-name";
import type { PresenceUpdate } from "./desktop-api";

/** "off" when the player turned presence off; anything else (nothing) is on */
export const PRESENCE_SETTING_KEY = "librecorsa.discordPresence";
/** "on" when the player wants the Join button on their Discord profile; anything else (nothing) is off */
export const JOIN_BUTTON_SETTING_KEY = "librecorsa.discordJoinButton";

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

/** The Join button on the player's Discord profile: off until they turn it on */
export function joinButtonWanted(): boolean {
  try {
    return localStorage.getItem(JOIN_BUTTON_SETTING_KEY) === "on";
  } catch {
    return false;
  }
}

export function setJoinButtonWanted(on: boolean): void {
  try {
    if (on) localStorage.setItem(JOIN_BUTTON_SETTING_KEY, "on");
    else localStorage.removeItem(JOIN_BUTTON_SETTING_KEY);
  } catch {
    // Storage unavailable: it holds for this page only
  }
  for (const l of listeners) l();
}

/**
 * For useSyncExternalStore: this page's changes to presence or the Join button (and another tab's, through the storage
 * event)
 */
export function subscribePresenceWanted(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === PRESENCE_SETTING_KEY || e.key === JOIN_BUTTON_SETTING_KEY) onChange();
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
  /** What a drive outside a race is (session-name.ts) */
  solo: SoloSession;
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
  // (the app's activity stays "practice": only the words say which drive it is)
  if (input.raceKind === "practice") return { activity: "practice", details: t(input.solo, at), state: input.car };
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

/** What decides whether the player's room is offered on their Discord profile */
export interface JoinRoomView {
  /** Discord presence is on (the player's setting, and the desktop app has it) */
  presence: boolean;
  /** The player turned the Join button on (and the desktop app can show it: its "presence-join" feature) */
  joinButton: boolean;
  /** Streamer mode (invite-room.ts loadStreamerMode) */
  streamer: boolean;
  /** This page is a league's broadcast feed (broadcast-feed.ts) */
  broadcast: boolean;
  /** The player watches the room rather than drives in it: a spectator, or a host running it from outside */
  watching: boolean;
  /** A scheduled race (the race server pairs it, no code) */
  scheduled: boolean;
  /** The room connection (multiplayer-sync.ts P2PConnectionStatus) */
  connection: { mode: string; state: string; roomCode: string };
  /** A host's room is up under its code now (multiplayer-sync.ts hostRoomOpen): a host waits there for its first guest */
  hostRoomOpen: boolean;
  /** The room has a password (multiplayer-sync.ts hasRoomPassword) */
  password: boolean;
}

/**
 * The room code a friend who sees the player's Discord profile may join, or null. Only a room anyone could join with
 * its code: one the player hosts while it is up under its code (alone in it or not), or is in as a driver, connected;
 * under a room code as the room server takes it, with no password; never a scheduled race, a broadcast feed or a
 * spectator's place, never in streamer mode, and only while presence and the Join button are both on. Anything else,
 * or anything unknown, is no room.
 */
export function joinableRoom(v: JoinRoomView): string | null {
  if (!v.presence || !v.joinButton || v.streamer || v.broadcast || v.watching || v.scheduled || v.password) return null;
  const { mode, state, roomCode } = v.connection;
  // A host alone in its open room is still "signaling" (waiting for a guest); one whose last peer failed says "error"
  const open = mode === "room_host" ? v.hostRoomOpen && (state === "signaling" || state === "connected") : mode === "room_guest" && state === "connected";
  if (!open) return null;
  return CUSTOM_ROOM_CODE_RE.test(roomCode) ? roomCode : null;
}

/**
 * What starts the clock Discord shows again: a new activity on track or a new circuit (a new lap doesn't); the menus
 * and the garage share one clock
 */
export const presenceSessionKey = (p: Omit<PresenceUpdate, "startedAt">, input: PresenceInput): string =>
  input.phase === "driving" ? `${p.activity}|${input.circuit}` : "menus";
