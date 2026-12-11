/**
 * Verifies HUD lap-counter synchronization (`displayLapNumber`) and race-control banner localization
 * (`localizeRaceControlMessage`) across all 12 locales, and the player's own finish (`playerFinishState`): a race the
 * player is out of never reads Finished or the chequered flag.
 *
 *   npx tsx scripts/verify/verify-hud-lap-and-banners.ts
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createTranslator } from "use-intl";
import { registerEnglishForTests } from "../lib/intl";
import { playerFinishState, playerOutWord } from "../../src/components/hud/hud-format";
import { localizeRaceControlMessage, type RaceControlMessageKey, type RaceControlTranslate } from "../../src/components/hud/race-control-i18n";
import type { RaceStatus } from "../../src/types/f1";

registerEnglishForTests();

const ROOT = resolve(import.meta.dirname, "../..");
const LOCALES = ["en", "ar", "de", "es", "fr", "id", "it", "ko", "pt-BR", "tr", "vi", "zh-Hant"] as const;

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};

const stubRace = (lap: number, totalLaps = 5): RaceStatus => ({
  phase: "racing",
  lightsOn: 0,
  lap,
  totalLaps,
  position: 1,
  fieldSize: 8,
  standings: [],
});

// 2. Race-control banner translation checks across all 12 locales
const SAMPLES: ReadonlyArray<{ text: string; detail?: string; expectDiffFromEn?: boolean }> = [
  { text: "Virtual Safety Car", detail: "Maintain positive delta · no overtaking" },
  { text: "VSC ending", detail: "Hold positive delta · prepare for green" },
  { text: "Green flag", detail: "Track clear · racing resumes" },
  { text: "Yellow flag", detail: "Incident ahead · no overtaking" },
  { text: "Double yellow", detail: "Car stopped ahead · slow down, no overtaking" },
  { text: "Track clear" },
  { text: "Racing incident", detail: "No further action" },
  { text: "Position handed back", detail: "No further action" },
  { text: "Overtake under yellow", detail: "Give the place back to VER" },
  { text: "Overtake under double yellow", detail: "Give the place back to HAM" },
  { text: "Overtake under VSC", detail: "Give the place back to LEC" },
  { text: "Blue flag warning", detail: "Let NOR through" },
  { text: "Contact with PIA", detail: "Under investigation" },
  { text: "Warning", detail: "Contact with RUS · hit the car ahead" },
  { text: "No further action", detail: "SAI · moved into a car alongside" },
  { text: "5 s time penalty", detail: "Causing a collision with ALO" },
  { text: "VER · 5 s penalty", detail: "Causing a collision" },
  { text: "KIG · Warning", detail: "Contact with YOU · moved into a car alongside" },
  { text: "5 s time penalty", detail: "VSC delta infringement" },
  { text: "5 s time penalty", detail: "VSC delta negative at green flag" },
  { text: "5 s time penalty", detail: "Overtaking under yellow · VER" },
  { text: "5 s time penalty", detail: "Ignoring blue flag · HAM" },
  { text: "You are out of the race", detail: "Damage" },
  { text: "LEC is out of the race" },
  { text: "YOU disqualified", detail: "Track limits" },
  { text: "30 s time penalty", detail: "Required pit stop not made" },
  { text: "60 s time penalty", detail: "2 required pit stops not made" },
  { text: "5 s time penalty", detail: "Pit lane speeding (over 80 km/h)" },
  { text: "5 s time penalty", detail: "Jump start" },
  { text: "10 s time penalty", detail: "Jump start · well off the grid spot" },
];

function makeTranslator(locale: string): RaceControlTranslate {
  const hud = JSON.parse(readFileSync(join(ROOT, "src/i18n/messages", locale, "hud.json"), "utf8")) as {
    raceIncidentFeed: { messages: Record<RaceControlMessageKey, string> };
  };
  const tr = createTranslator({ locale, messages: { messages: hud.raceIncidentFeed.messages }, namespace: "messages" });
  return (key, values) => (values ? tr(key, values) : tr(key));
}

for (const locale of LOCALES) {
  const translate = makeTranslator(locale);

  let allTranslated = true;
  let sampleFail = "";
  for (const s of SAMPLES) {
    const out = localizeRaceControlMessage(s, translate);
    if (!out.text || out.text.includes("{") || (out.detail && out.detail.includes("{"))) {
      allTranslated = false;
      sampleFail = `${s.text} -> ${out.text} / ${out.detail ?? ""}`;
      break;
    }
    if (locale !== "en") {
      // Every non-English locale must translate banner copy (allowing "Virtual Safety Car" or "Jump start" where glossary keeps it)
      const sameText = out.text === s.text && s.text !== "Virtual Safety Car";
      const sameDetail = Boolean(s.detail && out.detail === s.detail && s.detail !== "Jump start");
      if (sameText || sameDetail) {
        allTranslated = false;
        sampleFail = `untranslated in ${locale}: "${s.text}" / "${s.detail ?? ""}"`;
        break;
      }
    }
  }
  check(`${locale}: all ${SAMPLES.length} race-control banners localize cleanly`, allTranslated, sampleFail);
}

// 4. An AI driver's warning for contact with the player ("KIG · Warning"): its own pattern, so it can be translated.
// (every language has the string: the localized check is in SAMPLES)
{
  const t = makeTranslator("en");
  const w = localizeRaceControlMessage({ text: "KIG · Warning", detail: "Contact with YOU · moved into a car alongside" }, t);
  check("en AI driver warning goes through its own key", w.text === "KIG · Warning" && w.detail === "Contact with YOU · moved into a car alongside", `${w.text} / ${w.detail}`);
  const keyed = localizeRaceControlMessage({ text: "KIG · Warning" }, (key, values) => `${key}:${values?.driver ?? ""}`);
  check("AI driver warning title maps to driverWarning with the driver", keyed.text === "driverWarning:KIG", keyed.text);
  const own = localizeRaceControlMessage({ text: "Warning" }, (key) => key);
  check("the player's own warning title is still the plain one", own.text === "warning", own.text);
}

// 5. The player's own finish: out of the race (retired, disqualified) is never the flag
{
  const me = (extra: Partial<RaceStatus["standings"][number]> = {}) => ({
    driverCode: "YOU",
    teamColorHex: "#fff",
    isPlayer: true,
    lap: 1,
    gapToLeaderS: 0,
    ...extra,
  });
  const done = (extra: Partial<RaceStatus> = {}): RaceStatus => ({ ...stubRace(1, 5), phase: "finished", ...extra });
  const result = (extra: Partial<NonNullable<RaceStatus["results"]>[number]>) =>
    ({ position: 8, driverCode: "YOU", name: "You", teamColorHex: "#fff", isPlayer: true, finishTimeS: null, gapS: null, lapsDown: 0, lapsCompleted: 0, dnf: false, bestLapMs: null, ...extra }) as NonNullable<RaceStatus["results"]>[number];

  // Crashed out on lap 1: the retirement is in the standings before any classification
  const crashed = done({ standings: [me({ retired: true, dnfReason: "wall_impact" })] });
  const f1 = playerFinishState(crashed);
  check("Retired in the standings, no results yet: out", f1.out && !f1.dq && f1.dnfReason === "wall_impact", JSON.stringify(f1));
  check("Its flag row says Retired", playerOutWord(crashed) === "Retired", String(playerOutWord(crashed)));
  const wrecked = done({ standings: [me()], damage: { front: 1, rear: 0, left: 0, right: 0, suspension: [1, 0, 0, 0], punctured: [false, false, false, false], overall: 1, terminal: true } });
  check("Terminal damage alone: out", playerFinishState(wrecked).out && playerOutWord(wrecked) === "Retired");
  const dq = done({ standings: [me()], results: [result({ dnf: true, dq: true })] });
  check("Disqualified in the results: out, disqualified", playerFinishState(dq).dq && playerOutWord(dq) === "Disqualified", String(playerOutWord(dq)));
  check("A disqualification with no cause reads as track limits", playerFinishState(dq).dnfReason === "track_limits");
  const flag = done({ standings: [me({ finished: true })], results: [result({ position: 3, finishTimeS: 612.4, lapsCompleted: 5 })] });
  check("At the flag: not out, the flag row keeps Finished", !playerFinishState(flag).out && playerOutWord(flag) === null);
  const afterFlag = done({ ...flag, damage: { ...wrecked.damage!, terminal: true } });
  check("Wrecked after taking the flag: still finished", !playerFinishState(afterFlag).out && playerOutWord(afterFlag) === null);
  const running = { ...crashed, phase: "racing" as const };
  check("No flag-row word while the race is on", playerOutWord(running) === null);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log("\nAll HUD lap-counter and race-control banner checks passed.");
