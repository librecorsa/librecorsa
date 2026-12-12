/**
 * Verifies the shared LiveRegion and StatusBanner UI primitives and the eight migrated status/error components
 * (WCAG 2.2 SC 4.1.3 Status Messages, Level AA; F103 avoidance):
 * - LiveRegion mounts without `display: none` / `hidden`, pairs role="status"+aria-live="polite" and
 *   role="alert"+aria-live="assertive", and sets aria-atomic="true" by default.
 * - StatusBanner wraps Well inside a persistent LiveRegion, auto-selects role by tone, and omits aria-atomic="true"
 *   when action controls are supplied.
 * - SettingRow keeps static hints non-live by default and renders a persistent LiveRegion when hintLive is set.
 * - ErrorLine, AccountPanel, AccountPageBody, SupporterCodeBox, LoadingScreen, DataTab (ProfilePane), ModsPanel,
 *   and ModCatalogue render persistent live containers with expected roles and text updates.
 *
 *   node scripts/verify/run-verify.mjs live-regions
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nProvider } from "../../src/i18n/I18nProvider";
import { Button, LiveRegion, SettingRow, StatusBanner } from "../../src/components/ui";
import { ErrorLine } from "../../src/components/account/AccountDialog";
import { AccountPageBody } from "../../src/components/account/AccountPage";
import { SupporterCodeBox } from "../../src/components/support/support-parts";
import { LoadingScreen } from "../../src/components/menu/LoadingScreen";
import { DataTab } from "../../src/components/settings/panes/ProfilePane";
import { SettingsEnvProvider, type SettingsEnv } from "../../src/components/settings/env";
import { ModsPanel } from "../../src/components/menu/ModsPanel";
import { DEFAULT_PLAYER_SETTINGS } from "../../src/lib/settings/player-settings";
import type { BuiltTrackData } from "../../src/lib/track-data";

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`PASS  ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
    failed++;
  }
}

const draw = (node: React.ReactNode): string =>
  renderToStaticMarkup(React.createElement(I18nProvider, null, node));

const liveRegionTags = (html: string): string[] =>
  html.match(/<[^>]+(?:\baria-live=|\brole="(?:status|alert)")[^>]*>/g) ?? [];

const hasHiddenLiveRegion = (html: string): boolean =>
  liveRegionTags(html).some(
    (tag) =>
      /\bclass="[^"]*(?:^|\s)hidden(?:\s|")/.test(tag) ||
      /display\s*:\s*none/i.test(tag) ||
      /visibility\s*:\s*hidden/i.test(tag),
  );

// 1. LiveRegion primitive
check("LiveRegion polite defaults to role=status, aria-live=polite, aria-atomic=true and mounts empty without hidden", () => {
  const html = draw(React.createElement(LiveRegion, null));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /aria-atomic="true"/);
  assert.equal(hasHiddenLiveRegion(html), false, `empty LiveRegion must not hide itself: ${html}`);
});

check("LiveRegion assertive pairs role=alert with aria-live=assertive and renders updated text", () => {
  const html = draw(React.createElement(LiveRegion, { politeness: "assertive" }, "Something went wrong"));
  assert.match(html, /role="alert"/);
  assert.match(html, /aria-live="assertive"/);
  assert.match(html, /aria-atomic="true"/);
  assert.match(html, /Something went wrong/);
});

check("LiveRegion supports as=span, visuallyHidden (sr-only), and atomic=false", () => {
  const html = draw(
    React.createElement(LiveRegion, { as: "span", politeness: "polite", atomic: false, visuallyHidden: true }, "Copied"),
  );
  assert.match(html, /^<span\b/);
  assert.match(html, /class="[^"]*\bsr-only\b/);
  assert.doesNotMatch(html, /aria-atomic="true"/);
  assert.equal(hasHiddenLiveRegion(html), false);
});

// 2. StatusBanner primitive
check("StatusBanner mounts persistent LiveRegion when empty without Well or hidden", () => {
  const html = draw(React.createElement(StatusBanner, { tone: "info", emptyClassName: "-mt-4" }, null));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /class="-mt-4"/);
  assert.doesNotMatch(html, /bg-lc-well/);
  assert.equal(hasHiddenLiveRegion(html), false);
});

check("StatusBanner auto-selects role=alert for tone=bad and role=status for info/good/warn", () => {
  const badHtml = draw(React.createElement(StatusBanner, { tone: "bad" }, "Catalogue offline"));
  assert.match(badHtml, /role="alert"/);
  assert.match(badHtml, /aria-live="assertive"/);
  assert.match(badHtml, /text-lc-loss/);
  assert.match(badHtml, /bg-lc-well/);

  const warnHtml = draw(React.createElement(StatusBanner, { tone: "warn" }, "Restart required"));
  assert.match(warnHtml, /role="status"/);
  assert.match(warnHtml, /aria-live="polite"/);
  assert.match(warnHtml, /text-lc-caution/);

  const goodHtml = draw(React.createElement(StatusBanner, { tone: "good" }, "Saved"));
  assert.match(goodHtml, /role="status"/);
  assert.match(goodHtml, /text-lc-gain/);
});

check("StatusBanner with action button omits aria-atomic=true to avoid double-reading controls", () => {
  const html = draw(
    React.createElement(
      StatusBanner,
      {
        tone: "warn",
        politeness: "assertive",
        action: React.createElement(Button, { size: "sm", variant: "secondary", children: "Retry" }),
      },
      "Unreachable",
    ),
  );
  assert.match(html, /role="alert"/);
  assert.match(html, /aria-live="assertive"/);
  assert.doesNotMatch(html, /aria-atomic="true"/);
  assert.match(html, /Unreachable/);
  assert.match(html, /Retry/);
});

// 3. SettingRow hintLive
check("SettingRow keeps static hints non-live by default", () => {
  const html = draw(
    React.createElement(SettingRow, {
      label: "Volume",
      hint: "Static help text",
      children: React.createElement("input", { type: "checkbox" }),
    }),
  );
  assert.match(html, /Static help text/);
  assert.doesNotMatch(html, /role="status"/);
  assert.doesNotMatch(html, /aria-live=/);
});

check("SettingRow with hintLive=polite renders a persistent polite LiveRegion for dynamic hints", () => {
  const html = draw(
    React.createElement(SettingRow, {
      label: "Driver key",
      hint: "Key saved",
      hintLive: "polite",
      children: React.createElement(Button, { size: "sm", children: "Save" }),
    }),
  );
  assert.match(html, /<span[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"[^>]*>Key saved<\/span>/);
});

// 4. ErrorLine (AccountDialog / AccountPanel / ShowCodeRow)
check("ErrorLine stays mounted when empty without hidden class and announces assertively when set", () => {
  const emptyHtml = draw(React.createElement(ErrorLine, { error: null, className: "pt-1" }));
  assert.match(emptyHtml, /role="alert"/);
  assert.match(emptyHtml, /aria-live="assertive"/);
  assert.match(emptyHtml, /aria-atomic="true"/);
  assert.equal(hasHiddenLiveRegion(emptyHtml), false, `empty ErrorLine must not use hidden: ${emptyHtml}`);
  assert.doesNotMatch(emptyHtml, /\bpt-1\b/, "empty ErrorLine must not apply non-empty spacing class");

  const errHtml = draw(React.createElement(ErrorLine, { error: "Could not sign in", className: "pt-1" }));
  assert.match(errHtml, /role="alert"/);
  assert.match(errHtml, /aria-live="assertive"/);
  assert.match(errHtml, /Could not sign in/);
  assert.match(errHtml, /\bpt-1\b/);
});

// 5. AccountPageBody
check("AccountPageBody renders availability status inside a persistent polite LiveRegion", () => {
  const html = draw(React.createElement(AccountPageBody));
  assert.match(html, /role="status"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /aria-atomic="true"/);
  assert.equal(hasHiddenLiveRegion(html), false);
});

// 6. SupporterCodeBox
check("SupporterCodeBox mounts a persistent assertive LiveRegion for fetch failures without hidden", () => {
  const html = draw(React.createElement(SupporterCodeBox));
  assert.match(html, /role="alert"/);
  assert.match(html, /aria-live="assertive"/);
  assert.equal(hasHiddenLiveRegion(html), false);
});

// 7. LoadingScreen
check("LoadingScreen mounts persistent assertive and polite LiveRegions for warnings and notes", () => {
  const dummyTrack = {
    id: "rwanda_official_short",
    totalLengthM: 3200,
    samples: [
      { s: 0, position: { x: 0, y: 0, z: 0 } },
      { s: 100, position: { x: 10, y: 0, z: 0 } },
      { s: 200, position: { x: 10, y: 0, z: 10 } },
      { s: 300, position: { x: 0, y: 0, z: 10 } },
    ],
  } as unknown as BuiltTrackData;
  const html = draw(
    React.createElement(LoadingScreen, {
      track: dummyTrack,
      carId: "lc26",
      ready: false,
      onStart: () => {},
      onDone: () => {},
    }),
  );
  assert.match(html, /role="alert"[^>]*aria-live="assertive"/);
  const politeMatches = html.match(/role="status"[^>]*aria-live="polite"/g) ?? [];
  assert.ok(politeMatches.length >= 2, `expected >= 2 polite live regions in LoadingScreen, found ${politeMatches.length}`);
  assert.equal(hasHiddenLiveRegion(html), false);
});

// 8. DataTab (ProfilePane)
check("ProfilePane DataTab renders driver key notice in a polite live SettingRow hint and updates text", () => {
  const makeEnv = (notice: string | null): SettingsEnv => ({
    settings: DEFAULT_PLAYER_SETTINGS,
    update: () => {},
    rumble: false,
    onToggleRumble: () => {},
    carId: "lc26",
    vehicleModel: "lc26",
    driverKey: { onExport: () => {}, onImport: () => {}, notice },
  });
  const initialHtml = draw(
    React.createElement(SettingsEnvProvider, { value: makeEnv(null), children: React.createElement(DataTab) }),
  );
  assert.match(initialHtml, /role="status"[^>]*aria-live="polite"/);

  const updatedHtml = draw(
    React.createElement(
      SettingsEnvProvider,
      { value: makeEnv("Driver key imported"), children: React.createElement(DataTab) },
    ),
  );
  assert.match(updatedHtml, /role="status"[^>]*aria-live="polite"[^>]*>Driver key imported</);
});

// 9. ModsPanel
check("ModsPanel mounts a persistent polite StatusBanner for restart notices without hidden", () => {
  const html = draw(React.createElement(ModsPanel));
  assert.match(html, /role="status"[^>]*aria-live="polite"/);
  assert.equal(hasHiddenLiveRegion(html), false);
});

// 10. Source verification for AccountPanel, SupporterCodeBox copy region, and ModCatalogue unreachable banner
check("AccountPanel, SupporterCodeBox, and ModCatalogue wire persistent LiveRegion and StatusBanner", () => {
  const root = path.resolve(__dirname, "../..");
  const accountPanel = readFileSync(path.join(root, "src/components/account/AccountPanel.tsx"), "utf8");
  assert.match(accountPanel, /<LiveRegion politeness="polite"/);

  const supportParts = readFileSync(path.join(root, "src/components/support/support-parts.tsx"), "utf8");
  assert.match(supportParts, /<LiveRegion as="span" politeness="polite" visuallyHidden>/);
  assert.match(supportParts, /<LiveRegion as="span" politeness="assertive"/);

  const modCatalogue = readFileSync(path.join(root, "src/components/menu/ModCatalogue.tsx"), "utf8");
  assert.match(modCatalogue, /<StatusBanner[\s\S]*politeness="assertive"[\s\S]*listing\?\.unreachable/);
});

console.log(failed ? `\n${failed} of ${passed + failed} check(s) failed` : `\nAll ${passed} live-region checks passed.`);
process.exit(failed ? 1 : 0);
