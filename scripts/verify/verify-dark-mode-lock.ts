/**
 * Headless checks that the site stays locked to its native dark palette under OS dark/light switches, browser auto-dark
 * engines (Chrome/Edge Auto Dark, Opera Force Dark, Samsung Internet, Android WebView, Safari/Noir) and Dark Reader.
 *
 * Checks both the source metadata/HTML pages and what Tailwind v4 (`@tailwindcss/postcss`) actually compiles out of
 * `src/app/globals.css`, so a minifier or refactor cannot drop `color-scheme: dark`, `@supports (color-scheme: only
 * dark)`, the `prefers-color-scheme: dark` stylesheet signal, or the `.dark`-locked Tailwind variant.
 *
 *   node scripts/verify/run-verify.mjs dark-mode-lock
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";

const root = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(join(root, rel), "utf8");

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(76)} ${detail}`);
  if (!ok) failures.push(name);
};

/* ------------------------------------------------------------------------------- Next.js root layout & PWA manifest */

const layout = read("src/app/layout.tsx");
const manifest = read("src/app/manifest.ts");

check(
  "layout declares viewport colorScheme: \"dark\"",
  /export const viewport\b[\s\S]*?\bcolorScheme:\s*"dark"/.test(layout),
);
check(
  "layout declares viewport themeColor: \"#08090D\"",
  /export const viewport\b[\s\S]*?\bthemeColor:\s*"#08090D"/.test(layout),
);

// Next.js's createMetadataElements skips empty strings (`content !== ''`), so `darkreader-lock` must carry a non-empty value
const drMatch = /"darkreader-lock"\s*:\s*"([^"]*)"/.exec(layout);
check(
  "layout sets non-empty darkreader-lock meta in metadata.other",
  Boolean(drMatch && drMatch[1].length > 0),
  drMatch ? `content="${drMatch[1]}"` : "missing",
);

const htmlTag = /<html\b[^>]*>/.exec(layout)?.[0] ?? "";
check(
  "<html> carries dark class and dark surface tokens (bg-lc-void, text-lc-chalk)",
  /\bdark\b/.test(htmlTag) && /\bbg-lc-void\b/.test(htmlTag) && /\btext-lc-chalk\b/.test(htmlTag),
);

check(
  "PWA manifest pins background_color and theme_color to #08090D",
  /background_color:\s*"#08090D"/.test(manifest) && /theme_color:\s*"#08090D"/.test(manifest),
);

/* --------------------------------------------------------------------------- standalone HTML pages & docs-site head */

const worker = read("cloudflare/worker.js");
const migrateHtml = /const html = `<!doctype html>[\s\S]*?<\/html>`/.exec(worker)?.[0] ?? "";
check(
  "worker /__migrate page sets color-scheme, theme-color and darkreader-lock",
  migrateHtml.includes('<meta name="color-scheme" content="dark">') &&
    migrateHtml.includes('<meta name="theme-color" content="#08090D">') &&
    migrateHtml.includes('<meta name="darkreader-lock" content="true">'),
);
check(
  "worker /__migrate page declares CSS color-scheme, @supports only dark, and prefers-color-scheme",
  migrateHtml.includes(":root{color-scheme:dark}") &&
    migrateHtml.includes("@supports (color-scheme:only dark)") &&
    migrateHtml.includes("@media (prefers-color-scheme:dark)"),
);

const redirectHtml = read("cloudflare/old-site-redirect.html");
check(
  "old-site-redirect.html sets color-scheme, theme-color and darkreader-lock",
  redirectHtml.includes('<meta name="color-scheme" content="dark">') &&
    redirectHtml.includes('<meta name="theme-color" content="#08090D">') &&
    redirectHtml.includes('<meta name="darkreader-lock" content="true">'),
);
check(
  "old-site-redirect.html declares CSS color-scheme, @supports only dark, and prefers-color-scheme",
  redirectHtml.includes(":root { color-scheme: dark; }") &&
    redirectHtml.includes("@supports (color-scheme: only dark)") &&
    redirectHtml.includes("@media (prefers-color-scheme: dark)"),
);

const docsConfig = read("docs-site/astro.config.mjs");
check(
  "docs-site declares darkreader-lock and color-scheme (dark light for its switcher)",
  /name:\s*"darkreader-lock",\s*content:\s*"true"/.test(docsConfig) &&
    /name:\s*"color-scheme",\s*content:\s*"dark light"/.test(docsConfig),
);

/* ------------------------------------------------------------------ compiled globals.css via Tailwind v4 / PostCSS */

type RuleInfo = { selector: string; around: string[]; decls: string[] };

async function compileGlobalsProbe(): Promise<RuleInfo[]> {
  const globals = read("src/app/globals.css");
  // Compile globals.css without scanning the whole repo, injecting a dark: utility probe to verify @custom-variant dark
  const probe = globals.replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source inline("dark:bg-lc-void");',
  );
  const out = await postcss([tailwind({ base: root })]).process(probe, {
    from: join(root, "src/app/globals.css"),
  });
  const rules: RuleInfo[] = [];
  out.root.walkRules((rule) => {
    const around: string[] = [];
    for (let p = rule.parent; p && p.type !== "root"; p = p.parent) {
      const at = p.type === "atrule" ? (p as postcss.AtRule) : null;
      if (at && at.name !== "layer") around.unshift(`@${at.name} ${at.params}`.trim());
    }
    const decls: string[] = [];
    rule.walkDecls((d) => {
      decls.push(`${d.prop}: ${d.value}`);
    });
    rules.push({ selector: rule.selector, around, decls });
  });
  return rules;
}

async function main(): Promise<void> {
  const rules = await compileGlobalsProbe();
  const has = (pred: (r: RuleInfo) => boolean) => rules.some(pred);

  const darkUtil = rules.filter((r) => r.selector.includes("dark\\:bg-lc-void"));
  check(
    "Tailwind dark: variant locks to .dark instead of prefers-color-scheme",
    darkUtil.length === 1 &&
      darkUtil[0].around.length === 0 &&
      darkUtil[0].selector.includes(":where(.dark, .dark *)"),
    darkUtil[0]?.selector ?? "missing",
  );

  check(
    "compiled CSS sets :root { color-scheme: dark } unconditionally",
    has((r) => r.selector === ":root" && r.around.length === 0 && r.decls.includes("color-scheme: dark")),
  );

  check(
    "compiled CSS layers :root { color-scheme: only dark } behind @supports",
    has(
      (r) =>
        r.selector === ":root" &&
        r.around.length === 1 &&
        r.around[0] === "@supports (color-scheme: only dark)" &&
        r.decls.includes("color-scheme: only dark"),
    ),
  );

  check(
    "compiled CSS gives both html and body the dark background and text tokens",
    has(
      (r) =>
        r.around.length === 0 &&
        /\bhtml\b/.test(r.selector) &&
        /\bbody\b/.test(r.selector) &&
        r.decls.includes("background-color: var(--color-lc-void)") &&
        r.decls.includes("color: var(--color-lc-chalk)"),
    ),
  );

  check(
    "compiled CSS includes @media (prefers-color-scheme: dark) rule for :root and html, body",
    has(
      (r) =>
        r.selector === ":root" &&
        r.around.includes("@media (prefers-color-scheme: dark)") &&
        r.decls.includes("color-scheme: dark"),
    ) &&
      has(
        (r) =>
          /\bhtml\b/.test(r.selector) &&
          /\bbody\b/.test(r.selector) &&
          r.around.includes("@media (prefers-color-scheme: dark)") &&
          r.decls.includes("background-color: var(--color-lc-void)"),
      ),
  );

  check(
    "compiled CSS protects <canvas> with forced-color-adjust: none without disabling it globally",
    has((r) => r.selector === "canvas" && r.decls.includes("forced-color-adjust: none")) &&
      !has((r) => /^(html|:root|\*|body)$/.test(r.selector.trim()) && r.decls.includes("forced-color-adjust: none")),
  );

  if (failures.length) {
    console.error(`\n${failures.length} dark-mode-lock check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nAll dark-mode-lock checks passed.");
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
