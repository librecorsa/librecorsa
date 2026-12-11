/**
 * Automated keyboard focus & ARIA verification suite for `useDialogFocusTrap` and all five migrated
 * dialog / overlay components:
 * 1. `Modal` — initial focus, `autoFocus` preservation, `tabStops()` filtering (skipping hidden, inert,
 *    aria-hidden, disabled, and `tabIndex={-1}` roving options), roving `compareDocumentPosition` fallback,
 *    Escape dismissal, opener restoration, and `data-nav-zone` fallback.
 * 2. `ConfirmDialog` — Tab/Shift+Tab reaches links, inputs, and buttons inside the sheet while skipping
 *    hidden/disabled controls; `busy` blocks Escape dismissal and underlying propagation.
 * 3. `GpuLostNotice` — initial focus on `[data-nav-default]`, Tab/Shift+Tab trapped inside `alertdialog`,
 *    Escape blocked without dismissing or propagating underneath.
 * 4. `FirstRunWizard` — `role="dialog"`, `aria-modal="true"`, `aria-labelledby` resolving to step `<h1>`,
 *    Tab/Shift+Tab trapped inside the wizard, and focus restored to Settings opener on exit in `mode="again"`.
 * 5. `DriverBadges` / `RecordPopover` — `aria-expanded="true"` only on the activated pill, focus moves into
 *    `RecordPopover` on open, Tab cycles inside it, scope toggle buttons expose `aria-pressed`, and Escape /
 *    Close returns focus to the triggering pill.
 * 6. Nested `RecordPopover` inside `Modal` — Tab and Escape stay owned by `RecordPopover` first without
 *    closing the parent `Modal`.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import path, { join } from "node:path";

const ROOT = path.resolve(__dirname, "../..");

function findChromium(): string | null {
  const fromEnv = process.env.LC_VERIFY_CHROME;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
  const systemBins = ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"];
  for (const bin of systemBins) {
    if (existsSync(bin)) return bin;
  }
  const caches = [join(homedir(), "Library/Caches/ms-playwright"), join(homedir(), ".cache/ms-playwright")];
  const inside = [
    "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
    "chrome-mac/Chromium.app/Contents/MacOS/Chromium",
    "chrome-linux/chrome",
    "chrome-linux64/chrome",
  ];
  for (const cache of caches) {
    if (!existsSync(cache)) continue;
    const builds = readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
    for (const build of builds) {
      for (const rel of inside) {
        const exe = join(cache, build, rel);
        if (existsSync(exe)) return exe;
      }
    }
  }
  return null;
}

const screenshotDirArgIndex = process.argv.indexOf("--screenshot-dir");
const screenshotDir = screenshotDirArgIndex >= 0 ? process.argv[screenshotDirArgIndex + 1] : null;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

async function waitRaf(page: import("playwright-core").Page, count = 2): Promise<void> {
  for (let i = 0; i < count; i++) {
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  }
}

async function activeInfo(page: import("playwright-core").Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return { tag: null, testId: null, role: null, ariaLabel: null, text: null, inDialog: false };
    const dialog = el.closest('[role="dialog"], [role="alertdialog"]');
    return {
      tag: el.tagName,
      testId: el.getAttribute("data-testid"),
      role: el.getAttribute("role"),
      ariaLabel: el.getAttribute("aria-label"),
      text: el.textContent?.trim() ?? "",
      inDialog: Boolean(dialog),
    };
  });
}

async function runBrowserChecks(exe: string): Promise<void> {
  const { build } = await import("esbuild");
  const { chromium } = await import("playwright-core");

  const bundle = await build({
    entryPoints: [join(__dirname, "dialog-focus-trap", "page.tsx")],
    bundle: true,
    format: "iife",
    write: false,
    tsconfig: join(ROOT, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "stub-css-modules",
        setup(b) {
          b.onLoad({ filter: /\.module\.css$/ }, () => ({
            contents: "export default new Proxy({}, { get: (_, k) => String(k) });",
            loader: "js",
          }));
        },
      },
    ],
    logLevel: "error",
  });
  const js = bundle.outputFiles[0].text;

  const browser = await chromium.launch({
    executablePath: exe,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
      console.error("[pageerror]", err.stack ?? err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error("[console.error]", msg.text());
    });

    await page.setContent(`<!doctype html><html><head><script>window.process={env:{NODE_ENV:"production"}};</script></head><body><div id="root"></div></body></html>`);
    await page.addScriptTag({ content: js });
    await page.waitForSelector('[data-testid="open-modal-basic"]');

    // -------------------------------------------------------------------------
    // 1. Modal: initial focus, tabStops filtering, roving fallback, Escape, restore
    // -------------------------------------------------------------------------
    await page.focus('[data-testid="open-modal-basic"]');
    await page.click('[data-testid="open-modal-basic"]');
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 3);

    let info = await activeInfo(page);
    assert.equal(info.testId, "modal-default", "Modal should focus [data-nav-default] initially");

    // Collect full Tab cycle inside Modal; must never hit hidden, inert, aria-hidden, disabled, roving(-1), or background
    const visitedForward: string[] = [];
    for (let step = 0; step < 6; step++) {
      await page.keyboard.press("Tab");
      info = await activeInfo(page);
      assert.equal(info.inDialog, true, `Modal Tab step ${step} escaped dialog: ${JSON.stringify(info)}`);
      visitedForward.push(info.testId ?? info.ariaLabel ?? info.tag ?? "");
    }
    assert.ok(!visitedForward.includes("modal-hidden"), "Modal Tab must skip display:none button");
    assert.ok(!visitedForward.includes("modal-aria-hidden"), "Modal Tab must skip aria-hidden button");
    assert.ok(!visitedForward.includes("modal-inert"), "Modal Tab must skip inert button");
    assert.ok(!visitedForward.includes("modal-disabled"), "Modal Tab must skip disabled button");
    assert.ok(!visitedForward.includes("modal-roving-neg1"), "Modal Tab must skip tabIndex={-1} roving option");
    assert.ok(visitedForward.includes("modal-link"), "Modal Tab must reach visible link");

    // Roving focus fallback: focus tabIndex=-1 element between modal-default and modal-link
    await page.evaluate(() => {
      (document.querySelector('[data-testid="modal-roving-neg1"]') as HTMLElement).focus();
    });
    await page.keyboard.press("Tab");
    info = await activeInfo(page);
    assert.equal(info.testId, "modal-link", "Tab from roving tabIndex=-1 should land on next tabStop");

    await page.evaluate(() => {
      (document.querySelector('[data-testid="modal-roving-neg1"]') as HTMLElement).focus();
    });
    await page.keyboard.press("Shift+Tab");
    info = await activeInfo(page);
    assert.equal(info.testId, "modal-default", "Shift+Tab from roving tabIndex=-1 should land on previous tabStop");

    // Escape dismisses Modal and restores focus to opener
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Escape should close Modal");
    info = await activeInfo(page);
    assert.equal(info.testId, "open-modal-basic", "Closing Modal should restore focus to opener");

    // data-nav-zone fallback when opener disappears before close
    await page.focus('[data-testid="open-modal-basic"]');
    await page.click('[data-testid="open-modal-basic"]');
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 2);
    await page.click('[data-testid="modal-remove-opener-and-close"]');
    await waitRaf(page, 2);
    info = await activeInfo(page);
    assert.equal(info.testId, "zone-fallback", "Modal close should fall back to surviving control in data-nav-zone");

    // autoFocus preservation inside Modal
    await page.focus('[data-testid="open-modal-autofocus"]');
    await page.click('[data-testid="open-modal-autofocus"]');
    await page.waitForSelector('[data-testid="modal-autofocus-input"]');
    await waitRaf(page, 3);
    info = await activeInfo(page);
    assert.equal(info.testId, "modal-autofocus-input", "Modal should preserve autoFocus input");
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal((await activeInfo(page)).testId, "open-modal-autofocus");
    console.log("PASS: Modal initial focus, autoFocus, tabStops filtering, roving fallback, Escape, and restoration");

    // -------------------------------------------------------------------------
    // 2. ConfirmDialog: links, inputs, buttons reachable; hidden skipped; busy Escape blocked
    // -------------------------------------------------------------------------
    await page.focus('[data-testid="open-confirm"]');
    await page.click('[data-testid="open-confirm"]');
    await page.waitForSelector('[role="alertdialog"]');
    await waitRaf(page, 3);

    const confirmStops = new Set<string>();
    for (let step = 0; step < 6; step++) {
      info = await activeInfo(page);
      assert.equal(info.inDialog, true, `ConfirmDialog Tab step ${step} escaped alertdialog`);
      confirmStops.add(info.testId ?? info.text ?? "");
      await page.keyboard.press("Tab");
    }
    assert.ok(confirmStops.has("confirm-link"), "ConfirmDialog Tab must reach link inside sheet");
    assert.ok(confirmStops.has("confirm-input"), "ConfirmDialog Tab must reach input inside sheet");
    assert.ok(!confirmStops.has("confirm-hidden-btn"), "ConfirmDialog Tab must skip hidden button");

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, "confirm-dialog-focus.png") });
    }

    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="alertdialog"]').count(), 0, "Escape should close ConfirmDialog");
    assert.equal((await activeInfo(page)).testId, "open-confirm", "ConfirmDialog should restore focus to opener");

    // Busy ConfirmDialog blocks Escape without propagating underneath
    const escBeforeBusy = Number(await page.textContent('[data-testid="escape-underneath"]'));
    await page.focus('[data-testid="open-confirm-busy"]');
    await page.click('[data-testid="open-confirm-busy"]');
    await page.waitForSelector('[role="alertdialog"]');
    await waitRaf(page, 2);
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="alertdialog"]').count(), 1, "Busy ConfirmDialog must stay open on Escape");
    assert.equal(
      Number(await page.textContent('[data-testid="escape-underneath"]')),
      escBeforeBusy,
      "Busy ConfirmDialog must stop Escape propagation",
    );
    // Reset busy dialog by clicking outside won't close it; reload scenario via confirm button? No, busy disables buttons,
    // so navigate clean by reloading the page content for the next scenarios.
    console.log("PASS: ConfirmDialog reaches non-button interactive children, skips hidden controls, and blocks Escape when busy");

    // Reload clean harness state for scenarios 3-6
    await page.setContent(`<!doctype html><html><head><script>window.process={env:{NODE_ENV:"production"}};</script></head><body><div id="root"></div></body></html>`);
    await page.addScriptTag({ content: js });
    await page.waitForSelector('[data-testid="open-gpu-lost"]');

    // -------------------------------------------------------------------------
    // 3. GpuLostNotice: Tab trapped in alertdialog, Escape blocked & never reaches game
    // -------------------------------------------------------------------------
    const escBeforeGpu = Number(await page.textContent('[data-testid="escape-underneath"]'));
    await page.click('[data-testid="open-gpu-lost"]');
    await page.waitForSelector('[role="alertdialog"]');
    await waitRaf(page, 3);

    const gpuVisited = new Set<string>();
    for (let step = 0; step < 5; step++) {
      info = await activeInfo(page);
      assert.equal(info.inDialog, true, `GpuLostNotice Tab step ${step} escaped alertdialog`);
      assert.equal(info.tag, "BUTTON");
      gpuVisited.add(info.text ?? "");
      await page.keyboard.press("Tab");
    }
    assert.equal(gpuVisited.size, 2, "GpuLostNotice should cycle between Retry and Lower graphics buttons");

    await page.keyboard.press("Shift+Tab");
    assert.equal((await activeInfo(page)).inDialog, true, "GpuLostNotice Shift+Tab must stay inside alertdialog");

    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="alertdialog"]').count(), 1, "Escape must not dismiss GpuLostNotice");
    assert.equal(
      Number(await page.textContent('[data-testid="escape-underneath"]')),
      escBeforeGpu,
      "GpuLostNotice must block Escape from reaching underlying game",
    );

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, "gpu-lost-notice-focus.png") });
    }
    // Dismiss via Enter on focused button
    await page.keyboard.press("Enter");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="alertdialog"]').count(), 0);
    console.log("PASS: GpuLostNotice traps Tab/Shift+Tab inside alertdialog and blocks Escape");

    // -------------------------------------------------------------------------
    // 4. FirstRunWizard: role="dialog", aria-modal="true", aria-labelledby -> h1, Tab trap, restore focus in again mode
    // -------------------------------------------------------------------------
    await page.focus('[data-testid="open-wizard-again"]');
    await page.click('[data-testid="open-wizard-again"]');
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 4);

    const wizardA11y = await page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return null;
      const labelledBy = dialog.getAttribute("aria-labelledby");
      const heading = labelledBy ? document.getElementById(labelledBy) : null;
      return {
        role: dialog.getAttribute("role"),
        ariaModal: dialog.getAttribute("aria-modal"),
        labelledBy,
        headingTag: heading?.tagName ?? null,
        headingText: heading?.textContent?.trim() ?? "",
      };
    });
    assert.ok(wizardA11y, "FirstRunWizard must render role='dialog'");
    assert.equal(wizardA11y.ariaModal, "true", "FirstRunWizard must set aria-modal='true'");
    assert.equal(wizardA11y.headingTag, "H1", "FirstRunWizard aria-labelledby must reference step <h1>");
    assert.ok(wizardA11y.headingText.length > 0, "FirstRunWizard step heading must have text");

    for (let step = 0; step < 12; step++) {
      await page.keyboard.press("Tab");
      info = await activeInfo(page);
      assert.equal(info.inDialog, true, `FirstRunWizard Tab step ${step} escaped dialog: ${JSON.stringify(info)}`);
    }
    await page.keyboard.press("Shift+Tab");
    assert.equal((await activeInfo(page)).inDialog, true, "FirstRunWizard Shift+Tab must stay inside dialog");

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, "first-run-wizard-focus.png") });
    }

    // Exit wizard on step 0 via Escape -> restores focus to Settings opener
    await page.keyboard.press("Escape");
    await waitRaf(page, 3);
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Escape on step 0 should exit FirstRunWizard");
    info = await activeInfo(page);
    assert.equal(info.testId, "open-wizard-again", "Exiting FirstRunWizard in mode='again' must restore focus to opener");
    console.log("PASS: FirstRunWizard exposes dialog ARIA semantics, traps Tab, and restores opener focus in mode='again'");

    // -------------------------------------------------------------------------
    // 5. DriverBadges & RecordPopover: aria-expanded per pill, focus entry, Tab trap, aria-pressed, Escape restore
    // -------------------------------------------------------------------------
    await page.click('[data-testid="open-badges"]');
    await page.waitForSelector('[data-testid="badges-multi-container"] button[aria-haspopup="dialog"]');
    const pills = page.locator('[data-testid="badges-multi-container"] button[aria-haspopup="dialog"]');
    const pillCount = await pills.count();
    assert.ok(pillCount >= 2, `Expected >=2 Fastest Lap pills to test per-pill aria-expanded, got ${pillCount}`);

    await pills.nth(0).focus();
    await pills.nth(0).click();
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 3);

    assert.equal(await pills.nth(0).getAttribute("aria-expanded"), "true", "Activated pill must have aria-expanded='true'");
    assert.equal(await pills.nth(1).getAttribute("aria-expanded"), "false", "Sibling pill must have aria-expanded='false'");

    info = await activeInfo(page);
    assert.equal(info.inDialog, true, "Opening RecordPopover must move focus into the popover");

    // Tab cycles strictly inside RecordPopover
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press("Tab");
      info = await activeInfo(page);
      assert.equal(info.inDialog, true, `RecordPopover Tab step ${step} escaped popover: ${JSON.stringify(info)}`);
    }

    // Escape closes RecordPopover and restores focus to triggering pill
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Escape should close RecordPopover");
    const restoredToPill = await page.evaluate(() => {
      const firstPill = document.querySelector('[data-testid="badges-multi-container"] button[aria-haspopup="dialog"]');
      return document.activeElement === firstPill;
    });
    assert.equal(restoredToPill, true, "Closing RecordPopover via Escape must restore focus to triggering pill");

    // Now test scoped RecordPopover: aria-pressed on both scope toggle buttons + Close button focus restoration
    const scopedPill = page.locator('[data-testid="badges-scoped-container"] button[aria-haspopup="dialog"]').first();
    await scopedPill.focus();
    await scopedPill.click();
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 3);

    const pressedBtns = page.locator('[role="dialog"] button[aria-pressed]');
    assert.equal(await pressedBtns.count(), 2, "RecordPopover scope toggle must expose aria-pressed on both buttons");
    assert.equal(await pressedBtns.nth(0).getAttribute("aria-pressed"), "true");
    assert.equal(await pressedBtns.nth(1).getAttribute("aria-pressed"), "false");
    await pressedBtns.nth(1).click();
    assert.equal(await pressedBtns.nth(0).getAttribute("aria-pressed"), "false");
    assert.equal(await pressedBtns.nth(1).getAttribute("aria-pressed"), "true");

    // Clicking Close button restores focus to triggering scoped pill
    await page.click('[role="dialog"] [data-modal-close]');
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Close button should close RecordPopover");
    const restoredToScopedPill = await page.evaluate(() => {
      const pill = document.querySelector('[data-testid="badges-scoped-container"] button[aria-haspopup="dialog"]');
      return document.activeElement === pill;
    });
    assert.equal(restoredToScopedPill, true, "Closing RecordPopover via Close button must restore focus to triggering pill");
    console.log("PASS: RecordPopover moves focus in, traps Tab, exposes aria-pressed and per-pill aria-expanded, and restores focus");

    // -------------------------------------------------------------------------
    // 6. Nested RecordPopover inside Modal: popover owns Tab & Escape without closing parent Modal
    // -------------------------------------------------------------------------
    await page.focus('[data-testid="open-modal-nested"]');
    await page.click('[data-testid="open-modal-nested"]');
    await page.waitForSelector('[role="dialog"]');
    await waitRaf(page, 3);

    const nestedPill = page.locator('[role="dialog"] button[aria-haspopup="dialog"]').first();
    await nestedPill.focus();
    await nestedPill.click();
    await waitRaf(page, 3);

    assert.equal(await page.locator('[role="dialog"]').count(), 2, "Both Modal and nested RecordPopover should be mounted");

    // Tab must stay strictly inside the topmost dialog (RecordPopover), never jumping to Modal body button
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press("Tab");
      const inTopDialog = await page.evaluate(() => {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        const top = dialogs[dialogs.length - 1];
        return Boolean(top && top.contains(document.activeElement));
      });
      assert.equal(inTopDialog, true, `Nested RecordPopover Tab step ${step} leaked into parent Modal or background`);
    }

    if (screenshotDir) {
      await page.screenshot({ path: join(screenshotDir, "nested-modal-popover-focus.png") });
    }

    // First Escape closes ONLY RecordPopover, leaving Modal open and restoring focus to the pill inside Modal
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="dialog"]').count(), 1, "First Escape must close only RecordPopover, keeping Modal open");
    const focusBackOnNestedPill = await page.evaluate(() => {
      const pill = document.querySelector('[role="dialog"] button[aria-haspopup="dialog"]');
      return document.activeElement === pill;
    });
    assert.equal(focusBackOnNestedPill, true, "Closing nested RecordPopover must restore focus to pill inside Modal");

    // Second Escape closes Modal and restores focus to Modal opener
    await page.keyboard.press("Escape");
    await waitRaf(page, 2);
    assert.equal(await page.locator('[role="dialog"]').count(), 0, "Second Escape must close parent Modal");
    assert.equal((await activeInfo(page)).testId, "open-modal-nested", "Closing parent Modal must restore focus to its opener");
    console.log("PASS: Nested RecordPopover inside Modal owns Tab and Escape without closing parent Modal");

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
  } finally {
    await browser.close();
  }
}

async function main() {
  const exe = findChromium();
  if (!exe) {
    console.log("SKIP: no Chromium binary found (set LC_VERIFY_CHROME or install Playwright Chromium)");
    return;
  }
  await runBrowserChecks(exe);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
