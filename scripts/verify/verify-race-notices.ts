/**
 * Checks the two HUD settings for race control's notices at the top centre (`hud.noticeSize`, `hud.raceMessages`):
 * their defaults (compact on a phone-sized screen, full elsewhere; every message), how a save is read (an older save
 * takes this device's default, a junk value too, a saved choice is kept), and what "Penalties only" hides
 * (`src/components/hud/race-messages.ts`): the flags' and race control's notes, "Track clear", the plain off-track
 * state; never a penalty, a warning, a blue flag, a disqualification or a place still owed. The banners read the same
 * functions, and the ACC-Like layout's own banner path is left alone.
 * Run: npx tsx scripts/verify/verify-race-notices.ts
 */
import { readFileSync } from "node:fs";
import type { RaceControlFeedMessage } from "../../src/types/f1";
import { DEFAULT_HUD_SETTINGS, defaultHudSettings, defaultPlayerSettings, parsePlayerSettings } from "../../src/lib/settings/player-settings";
import { PHONE_SCREEN_QUERY } from "../../src/lib/settings/hud-layouts";
import { feedMessageShown, firstFeedMessage, flagChipShown, noticesCompact, OFF_TRACK_NOTE_HOLD_MS, OffTrackNoteHold, offTrackNoteShown, trackLimitsCallShown } from "../../src/components/hud/race-messages";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}`);
}

/** A browser window of a phone's size, or a desktop's, for the code that asks the screen */
function screen(phone: boolean | null): void {
  const g = globalThis as { window?: unknown };
  if (phone === null) delete g.window;
  else g.window = { matchMedia: (q: string) => ({ matches: phone && q === PHONE_SCREEN_QUERY }) };
}

console.log("defaults");
{
  screen(null);
  check("prerendered (no screen to ask): full notices, every message", DEFAULT_HUD_SETTINGS.noticeSize === "full" && DEFAULT_HUD_SETTINGS.raceMessages === "all" && defaultHudSettings().noticeSize === "full");
  screen(false);
  check("a desktop: full", defaultHudSettings().noticeSize === "full" && defaultPlayerSettings().hud.noticeSize === "full");
  screen(true);
  check("a phone: compact", defaultHudSettings().noticeSize === "compact" && defaultPlayerSettings().hud.noticeSize === "compact");
  check("…and every message still", defaultHudSettings().raceMessages === "all");
  check("the shared defaults are not written to", DEFAULT_HUD_SETTINGS.noticeSize === "full");
}

console.log("reading a save");
{
  const hudOf = (hud: Record<string, unknown>) => parsePlayerSettings({ hud }).hud;
  screen(false);
  check("an older save on a desktop: full, all", hudOf({ deltaBar: false }).noticeSize === "full" && hudOf({ deltaBar: false }).raceMessages === "all");
  check("…its other choices kept", hudOf({ deltaBar: false }).deltaBar === false);
  check("a saved choice is kept", hudOf({ noticeSize: "compact", raceMessages: "penalties" }).noticeSize === "compact" && hudOf({ noticeSize: "compact", raceMessages: "penalties" }).raceMessages === "penalties");
  check("junk reads as the default", hudOf({ noticeSize: "tiny", raceMessages: 3 }).noticeSize === "full" && hudOf({ noticeSize: "tiny", raceMessages: 3 }).raceMessages === "all");
  screen(true);
  check("an older save on a phone: compact", hudOf({ deltaBar: false }).noticeSize === "compact");
  check("…a phone player's own Full is kept", hudOf({ noticeSize: "full" }).noticeSize === "full");
  check("no save at all on a phone: compact", parsePlayerSettings(null).hud.noticeSize === "compact");
  screen(null);
}

console.log("compact");
{
  check("the setting decides", noticesCompact({ noticeSize: "compact" }, false) && !noticesCompact({ noticeSize: "full" }, true));
  check("without settings (the HUD test page): the screen does", noticesCompact(undefined, true) && !noticesCompact(undefined, false));
}

console.log("Penalties only");
{
  const kinds: RaceControlFeedMessage["kind"][] = ["yellow", "green", "investigation", "penalty", "warning", "nfa", "retired", "info"];
  check("All: every call", kinds.every((k) => feedMessageShown(k, "all")));
  const kept = kinds.filter((k) => feedMessageShown(k, "penalties")).join(",");
  check("Penalties only: penalties, warnings, investigations, retirements and race control's word to the player (a director's message)", kept === "investigation,penalty,warning,retired,info", kept);
  const msg = (id: number, kind: RaceControlFeedMessage["kind"]): RaceControlFeedMessage => ({ id, kind, text: kind });
  const feed = [msg(3, "green"), msg(2, "penalty"), msg(1, "yellow")];
  check("All: the newest call", firstFeedMessage(feed, "all")?.id === 3);
  check("Penalties only: a Track clear on top does not hide the penalty under it", firstFeedMessage(feed, "penalties")?.id === 2);
  check("…and nothing when only notes are on the feed", firstFeedMessage([msg(2, "green"), msg(1, "yellow")], "penalties") === undefined && firstFeedMessage(undefined, "penalties") === undefined);

  check("the blue flag always shows", flagChipShown("blue", "penalties") && flagChipShown("blue", "all"));
  check("yellow, double yellow and the lapped car ahead: with All only", ["yellow", "doubleYellow", "lappedAhead"].every((f) => flagChipShown(f as "yellow", "all") && !flagChipShown(f as "yellow", "penalties")));

  const calls = ["warning", "final_warning", "penalty", "disqualified", "lap_invalid", "cleared", "no_advantage"] as const;
  check("All: every track-limits call", calls.every((k) => trackLimitsCallShown(k, "all")));
  const keptCalls = calls.filter((k) => trackLimitsCallShown(k, "penalties")).join(",");
  check("Penalties only: strikes, penalties, a deleted lap and a disqualification; not 'cleared' or 'no advantage'", keptCalls === "warning,final_warning,penalty,disqualified,lap_invalid", keptCalls);
  check("the plain off-track state and an excursion under review: with All only", offTrackNoteShown("all") && !offTrackNoteShown("penalties"));
}

console.log("the off-track note's hold");
{
  const hold = new OffTrackNoteHold();
  check("off the track: the note is up", hold.at(true, 1000, 1));
  check("back on: held for a moment, then gone", hold.at(false, 999 + OFF_TRACK_NOTE_HOLD_MS, 1) && !hold.at(false, 1000 + OFF_TRACK_NOTE_HOLD_MS, 1));
  hold.at(true, 3000, 1);
  check("a restart ends it at once (a countdown holds the car, so no later reading would)", !hold.at(false, 3010, 2));
  check("…and the new run has its own", hold.at(true, 3020, 2) && hold.at(false, 3030, 2));
  check("the HUD gives it the run", readFileSync("src/components/F1TelemetryHud.tsx", "utf8").includes("performance.now(), t.runId)"));
}

console.log("the banners use them");
{
  const feed = readFileSync("src/components/hud/RaceIncidentFeed.tsx", "utf8");
  const banner = readFileSync("src/components/hud/RaceControlBanner.tsx", "utf8");
  const hudSrc = readFileSync("src/components/F1TelemetryHud.tsx", "utf8");
  check("the feed filters before it takes the newest call", feed.includes("firstFeedMessage(messages, show)") && !feed.includes("messages?.[0]"));
  check("the feed's flag chips ask too", feed.includes("flagChipShown("));
  check("the banner filters its calls and the off-track note", banner.includes("trackLimitsCallShown(") && banner.includes("offTrackNoteShown("));
  check("a place still owed is never filtered", banner.indexOf('pending.stage === "give_back"') < banner.indexOf("trackLimitsCallShown("));
  check("the HUD passes both settings to both banners", (hudSrc.match(/compact=\{compactNotices\}/g) ?? []).length >= 2 && (hudSrc.match(/show=\{raceMessages\}/g) ?? []).length >= 2);
  check("the ACC-Like layout's own notices are still its own", hudSrc.includes("ownsNotices(style?.ownRaceControl, hud)") && readFileSync("src/components/hud/styles/GtSimHud.tsx", "utf8").includes("ownRaceControl: gtSimOwnsNotices"));
  const pane = readFileSync("src/components/settings/panes/DisplayPane.tsx", "utf8");
  const sections = readFileSync("src/components/settings/sections.tsx", "utf8");
  check("the HUD messages page exposes notice size, filters and event cards",
    pane.includes("NOTICE_ROWS = [noticeSize, raceMessages, raceEventCards]") &&
    pane.includes("rows={NOTICE_ROWS}") && sections.includes("page: <display.HudMessagesTab />"));

}

console.log(`\n${passed} checks passed`);
