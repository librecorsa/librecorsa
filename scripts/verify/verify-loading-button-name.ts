/**
 * Loading Button accessible names (src/components/ui/Button.tsx): when `loading` is true, the label wrapper uses
 * `opacity-0` instead of `invisible` (`visibility: hidden`) so the button keeps its accessible name in the
 * accessibility tree (WCAG 2.2 SC 4.1.2 / Technique G108) while preserving pill width, `aria-busy="true"`,
 * decorative `aria-hidden` dots, and `inert` click blocking.
 *
 * - SSR checks (run everywhere, including CI without a browser): `Button` renders `opacity-0` (never `invisible`)
 *   on the label wrapper when `loading` is true, sets `aria-busy="true"`, keeps `aria-hidden` on `Dots`, and also
 *   preserves the label wrapper class for `href` link variants.
 * - Headless Chromium checks via `playwright-core` (runs when Playwright Chromium, `LC_VERIFY_CHROME`, or system
 *   Chrome is present; skipped otherwise): mounts `Button` in a real page with `opacity-0` / `invisible` CSS and
 *   asserts `getByRole("button", { name: ... })` and `getByRole("link", { name: ... })` match while `loading` is true
 *   with `aria-busy="true"`, custom `aria-label` is honored, clicks are blocked, and pill width is preserved.
 *
 *   npx tsx scripts/verify/verify-loading-button-name.ts
 */
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Button } from "../../src/components/ui/Button";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ` (${detail})` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
}

const root = join(__dirname, "..", "..");

// --- SSR checks (run everywhere) ---------------------------------------------------------------------------------
const loadingHtml = renderToStaticMarkup(
  React.createElement(Button, { variant: "danger", loading: true, children: "Delete ghost" }),
);
check("loading button sets aria-busy=\"true\"", loadingHtml.includes('aria-busy="true"'));
check("loading button uses opacity-0 on label wrapper", loadingHtml.includes("opacity-0"));
check("loading button does not use invisible on label wrapper", !/\binvisible\b/.test(loadingHtml));
check("loading button keeps label text in DOM", loadingHtml.includes("Delete ghost"));
check("loading button marks loading dots aria-hidden", loadingHtml.includes('aria-hidden="true"') && loadingHtml.includes("lc-dot"));

const idleHtml = renderToStaticMarkup(
  React.createElement(Button, { variant: "danger", children: "Delete ghost" }),
);
check("idle button does not set aria-busy", !idleHtml.includes("aria-busy"));
check("idle button does not apply opacity-0", !idleHtml.includes("opacity-0"));

const loadingLinkHtml = renderToStaticMarkup(
  React.createElement(Button, { variant: "secondary", href: "https://example.com", loading: true, children: "Open docs" }),
);
check("loading link variant uses opacity-0 and not invisible", loadingLinkHtml.includes("opacity-0") && !/\binvisible\b/.test(loadingLinkHtml));

// --- Headless browser check via playwright-core ------------------------------------------------------------------
function findChromium(): string | null {
  const fromEnv = process.env.LC_VERIFY_CHROME;
  if (fromEnv) return existsSync(fromEnv) ? fromEnv : null;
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
  for (const sys of ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"]) {
    if (existsSync(sys)) return sys;
  }
  return null;
}

async function browserCheck(exe: string): Promise<void> {
  const { build } = await import("esbuild");
  const { chromium } = await import("playwright-core");

  const entrySource = `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { Button } from "${join(root, "src/components/ui/Button.tsx").replace(/\\/g, "/")}";

    window.__clicks = 0;
    function Harness() {
      return React.createElement(
        "div",
        { style: { display: "flex", gap: "12px", padding: "16px" } },
        React.createElement(
          Button,
          { id: "idle-btn", variant: "danger", onClick: () => { window.__clicks++; } },
          "Delete ghost",
        ),
        React.createElement(
          Button,
          { id: "loading-btn", variant: "danger", loading: true, onClick: () => { window.__clicks++; } },
          "Delete ghost",
        ),
        React.createElement(
          Button,
          { id: "loading-aria-btn", variant: "primary", loading: true, "aria-label": "Deleting ghost" },
          "Delete",
        ),
        React.createElement(
          Button,
          { id: "loading-link", variant: "secondary", href: "#settings", loading: true },
          "Settings screen",
        ),
        React.createElement(
          "button",
          { id: "control-invisible", type: "button", "aria-busy": "true" },
          React.createElement("span", { className: "invisible" }, "Hidden label"),
        ),
      );
    }

    createRoot(document.getElementById("root")).render(React.createElement(Harness));
  `;

  const bundle = await build({
    stdin: {
      contents: entrySource,
      resolveDir: root,
      loader: "tsx",
    },
    bundle: true,
    format: "iife",
    write: false,
    tsconfig: join(root, "tsconfig.json"),
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "stub-next-link",
        setup(b) {
          b.onResolve({ filter: /^next\/link$/ }, () => ({ path: "next/link", namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: `import React from "react"; export default function Link({ href, children, ...rest }) { return React.createElement("a", { href, ...rest }, children); }`,
            loader: "jsx",
            resolveDir: root,
          }));
        },
      },
    ],
    logLevel: "warning",
  });

  const browser = await chromium.launch({
    executablePath: exe,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  });
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.setContent(`<!doctype html>
      <html>
        <head>
          <style>
            .relative { position: relative; }
            .absolute { position: absolute; }
            .inset-0 { inset: 0; }
            .inline-flex { display: inline-flex; }
            .flex { display: flex; }
            .items-center { align-items: center; }
            .justify-center { justify-content: center; }
            .opacity-0 { opacity: 0; }
            .invisible { visibility: hidden; }
            .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
          </style>
        </head>
        <body><div id="root"></div></body>
      </html>`);
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.waitForSelector("#loading-btn");

    check("browser harness mounted without page errors", errors.length === 0, errors.join(" | "));

    // Control: visibility: hidden removes the accessible name
    const hiddenControlCount = await page.getByRole("button", { name: "Hidden label" }).count();
    check("control: visibility:hidden removes button accessible name", hiddenControlCount === 0, `count=${hiddenControlCount}`);

    // Loading button keeps its accessible name and aria-busy="true"
    const matchingButtons = page.getByRole("button", { name: "Delete ghost" });
    const matchCount = await matchingButtons.count();
    check("getByRole matches both idle and loading buttons by label", matchCount === 2, `count=${matchCount}`);

    const loadingBtn = page.locator("#loading-btn");
    const busyAttr = await loadingBtn.getAttribute("aria-busy");
    check("loading button has aria-busy=\"true\"", busyAttr === "true", `aria-busy=${busyAttr}`);

    const loadingRoleMatch = await page.getByRole("button", { name: "Delete ghost" }).locator("xpath=self::button[@id='loading-btn']").count();
    check("loading button itself matches getByRole(\"button\", { name: \"Delete ghost\" })", loadingRoleMatch === 1);

    // Custom aria-label is honored while loading
    const customLabelCount = await page.getByRole("button", { name: "Deleting ghost" }).count();
    check("custom aria-label is honored during loading", customLabelCount === 1, `count=${customLabelCount}`);

    // Link variant preserves accessible name during loading
    const loadingLinkCount = await page.getByRole("link", { name: "Settings screen" }).count();
    check("loading link variant keeps accessible name", loadingLinkCount === 1, `count=${loadingLinkCount}`);

    // Click blocking while loading
    await loadingBtn.click();
    const clicksAfterLoading = await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
    check("loading button blocks onClick", clicksAfterLoading === 0, `clicks=${clicksAfterLoading}`);

    await page.locator("#idle-btn").click();
    const clicksAfterIdle = await page.evaluate(() => (window as unknown as { __clicks: number }).__clicks);
    check("idle button invokes onClick", clicksAfterIdle === 1, `clicks=${clicksAfterIdle}`);

    // Width preservation
    const [idleBox, loadingBox] = await Promise.all([
      page.locator("#idle-btn").boundingBox(),
      loadingBtn.boundingBox(),
    ]);
    assert.ok(idleBox && loadingBox, "both buttons have bounding boxes");
    check(
      "loading button preserves rendered pill width",
      Math.abs(idleBox.width - loadingBox.width) < 0.5,
      `idle=${idleBox.width.toFixed(1)}px loading=${loadingBox.width.toFixed(1)}px`,
    );
  } finally {
    await browser.close();
  }
}

async function main(): Promise<void> {
  const exe = findChromium();
  if (exe) await browserCheck(exe);
  else console.log("SKIP  browser check: no Chromium found (LC_VERIFY_CHROME names one)");
  console.log(`\nverify-loading-button-name: ${passed} checks passed`);
}

main().catch((e: unknown) => {
  console.error(`FAIL ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  process.exit(1);
});
