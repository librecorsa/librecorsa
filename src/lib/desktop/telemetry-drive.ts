/**
 * What the desktop app's telemetry export is told about the drive (lc-desktop's "telemetry" feature, Settings >
 * Display > Desktop app > Telemetry): whether one runs, and the names for the MoTeC log's head.
 *
 * Only a drive with the player's own car counts: not the menus, the loading screen or a replay. The session's word is
 * written into the file in English whatever the game's language, as a log is read by other tools. The player's name goes
 * in only when they chose it (it is the name the leaderboards already show); a name the game made up for them, and any
 * account id, never does.
 */
import type { SoloSession } from "../session-name";
import type { TelemetryDrive } from "./desktop-api";

export interface TelemetryDriveInput {
  phase: "loading" | "title" | "wizard" | "driving";
  replay: boolean;
  raceKind: "practice" | "ai" | "mp";
  qualifying: boolean;
  career: boolean;
  /** What a drive outside a race is (session-name.ts) */
  solo: SoloSession;
  circuit: string;
  car: string;
  /** The player's profile name, and whether the game made it up */
  driverName: string;
  driverNameGenerated: boolean;
  /** `Date.prototype.getTimezoneOffset()` now: minutes west of UTC */
  timezoneOffsetMin: number;
}

const SOLO_WORDS: Record<SoloSession, string> = { hotLap: "Hot lap", hillClimb: "Hill climb", practice: "Practice", testDay: "Test day", freeRoam: "Free roam" };

/** The session's word in the log */
export function telemetrySession(input: Pick<TelemetryDriveInput, "raceKind" | "qualifying" | "career" | "solo">): string {
  if (input.career) return "Career";
  if (input.raceKind === "mp") return "Online";
  if (input.qualifying) return "Qualifying";
  return input.raceKind === "ai" ? "Race" : SOLO_WORDS[input.solo];
}

/** What to tell the app now */
export function telemetryDriveFor(input: TelemetryDriveInput): TelemetryDrive {
  if (input.phase !== "driving" || input.replay) return { driving: false };
  const name = input.driverName.trim();
  const offset = -Math.round(input.timezoneOffsetMin);
  return {
    driving: true,
    car: input.car,
    circuit: input.circuit,
    session: telemetrySession(input),
    driver: !input.driverNameGenerated && name ? name : null,
    ...(Number.isFinite(offset) && Math.abs(offset) <= 14 * 60 ? { utcOffsetMin: offset } : {}),
  };
}
