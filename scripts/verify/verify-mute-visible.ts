/**
 * The mute can be seen, and undone where it is seen (a player's "no audio in the app": Cmd + M on a Mac minimised the
 * window and muted the game too, and the mute is saved with nothing but Settings > Audio showing it).
 *   - the title's music line, drawn here in every language: muted, it says so in place of the track, its one switch
 *     turns the sound back on, and it stands before the footer's links; not muted, it is the music's line as before
 *   - the pause menu's rail has a row for it right under Resume, only while muted; the HUD says it as the key is pressed
 *   - both read the saved setting (the session's copy is not told of a mute that was saved before it began)
 *   - the drive asks whether a key is a browser's or the system's shortcut before the key does anything; so do the MFD
 *     and the seat panel, which listen on their own. The rule itself is checked in verify-input.ts
 * The pause menu, the HUD and the key handler are read from the sources: they need a browser to run.
 *
 *   npx tsx scripts/verify/verify-mute-visible.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "use-intl/react";
import { TitleMusic, type TitleMusicProps } from "../../src/components/menu/TitleMusic";
import { flatten, readLocale, SOURCE, translatedLocales } from "../i18n/catalog";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(100)} ${detail}`);
  if (!ok) failed++;
}
const root = join(__dirname, "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

// The title's line
const TRACK = { id: "air", title: "Air on the G String", composer: "J.S. Bach", performer: "Strings", pool: "menu", seq: 1 };
const nothing = () => {};
const escaped = (s: string) => renderToStaticMarkup(React.createElement(React.Fragment, null, s));
for (const locale of [SOURCE, ...translatedLocales()]) {
  const trees = readLocale(locale);
  const words = flatten(trees);
  const muted = escaped(words.get("common.mute.muted") ?? "?");
  const turnOn = escaped(words.get("common.mute.turnOn") ?? "?");
  const draw = (props: Partial<TitleMusicProps> & { muted?: boolean; onUnmute?: () => void }) =>
    renderToStaticMarkup(
      React.createElement(
        IntlProvider,
        { locale, messages: trees as never, timeZone: "UTC", onError: () => {}, children: null },
        React.createElement(TitleMusic, { nowPlaying: TRACK as never, musicMuted: false, onSkip: nothing, onToggleMute: nothing, ...props }),
      ),
    );
  const silent = draw({ muted: true, onUnmute: nothing });
  check(
    `${locale}: muted, the title says so in place of the track, with one switch: the sound back on`,
    silent.includes(`>${muted}<`) && !silent.includes(TRACK.title) && (silent.match(/<button/g) ?? []).length === 1 && silent.includes(`aria-label="${turnOn}"`),
    `${muted} / ${turnOn}`,
  );
  check(`${locale}: ... before a track has played too, and with the music switched off`, [draw({ muted: true, onUnmute: nothing, nowPlaying: null }), draw({ muted: true, onUnmute: nothing, musicMuted: true })].every((h) => h.includes(`>${muted}<`)));
  const plain = draw({ muted: false, onUnmute: nothing });
  check(`${locale}: not muted, the track with its skip and the music's own switch`, plain.includes(TRACK.title) && !plain.includes(`>${muted}<`) && (plain.match(/<button/g) ?? []).length === 2);
}

const title = read("src/components/menu/TitleMenu.tsx");
check("the title draws the line while muted, whatever the music does", /const musicShown = [^;]*props\.isMuted\);/.test(title) && /muted=\{props\.isMuted\}\s*onUnmute=\{props\.onToggleMute\}/.test(title));
check("... before the footer's links, whose second row can be below the window's edge", /<div className=\{styles\.footerLinks\} style=\{props\.isMuted \? \{ order: 1 \} : undefined\}>/.test(title));

// The pause menu
const pause = read("src/components/hud/PauseMenu.tsx");
const actions = pause.slice(pause.indexOf("const actions:"), pause.indexOf("...(canRestart"));
check("the pause menu's first row under Resume, while muted, turns the sound back on", /\.\.\.\(isMuted\s*\? \[/.test(actions) && /label: tmute\("turnOn"\)/.test(actions) && /detail: tmute\("muted"\)/.test(actions) && /onToggleMute\(\);/.test(actions));

// The HUD
const hud = read("src/components/F1TelemetryHud.tsx");
const toast = (() => {
  try {
    return read("src/components/hud/MuteToast.tsx");
  } catch {
    return "";
  }
})();
check("the HUD says it as it changes, with the Mute key's own name", /<MuteToast\s+muted=\{props\.isMuted\}[\s\S]{0,120}muteKey=\{props\.keyNames\?\.mute\}/.test(hud) && /tx\("undo", \{ key: muteKey \}\)/.test(toast) && /driving: true/.test(toast));
const shell = read("src/components/LibreCorsaSimulator.tsx");
check("the menus and the HUD read the saved mute", /isMuted: settings\.audio\.muted,/.test(shell));
check("an unbound Mute key is not named", /mute: k\.mute\[0\] \? keyLabel\(k\.mute\[0\]\) : undefined/.test(shell));

// The keys
const drive = read("src/lib/drive-session.ts");
const onKeyDown = drive.slice(drive.indexOf("const onKeyDown = (e: KeyboardEvent)"), drive.indexOf("const holdKey ="));
const asks = onKeyDown.indexOf("if (physicalKeys.isShortcut(e, keyLookup)) return;");
const acts = ["podium.skip()", "preRaceShow.startNow()", "this.togglePause()", "cameraRig.freeCamera.reset()", "setSettings(", "keyLookup.get(code)", "runAction(action)", "holdKey(action)", "e.preventDefault()"];
check("the drive notes the key, then asks whether it is a shortcut", asks > onKeyDown.indexOf("physicalKeys.keyDown(") && asks > 0);
const before = acts.filter((a) => !onKeyDown.includes(a) || onKeyDown.indexOf(a) < asks);
check("... before a key does anything", asks > 0 && before.length === 0, before.join(", "));
check("the MFD, which reads − = , . itself, asks too (Cmd and Ctrl with − or = zoom the page)", /if \(isShortcutPress\(e, keysRef\.current\)\) return;\s*const dial = dialForCharacter/.test(read("src/components/hud/MultiPageMfd.tsx")));
check("... and the seat panel (Cmd + R reset the view and kept the page)", /if \(isShortcutPress\(e, loadPlayerSettings\(\)\.keys\) && !cameraKeys\.includes\(code\)\) return;/.test(read("src/components/hud/SeatPanel.tsx")));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall mute checks passed");
