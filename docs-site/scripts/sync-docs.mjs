// Builds the site's pages from the Markdown in ../docs, which stays the one copy: GitHub shows the same files, and
// README, CONTRIBUTING and code comments link to them there. Only the pages in ../pages.mjs are published; the rest
// of docs/ (apps.md, DESIGN.md) are maintainer notes.
//
// Each page's first `# Heading` becomes its title, links to another published page go to that page on the site,
// files a page shows or links next to it (charts, CSVs) are copied beside it, and any other repository path goes to
// GitHub. It also adds freshness metadata (`lastUpdated` and `article:modified_time`), JSON-LD structured data, and
// generates `public/sitemap.xml`, `public/robots.txt`, and `public/llms.txt`. Everything written here is generated.
//
// `--check` reads every page, resolves every link, and validates JSON-LD, FAQ extraction, sitemap XML, robots.txt, and
// llms.txt without writing anything: scripts/verify/verify-docs-site.ts runs it with the game's checks, so a push that
// moves a file a page links to fails there, not at the next docs deploy.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PAGES } from "../pages.mjs";

const SITE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(SITE, "..");
const REPO_URL = "https://github.com/librecorsa/librecorsa";
const SITE_URL = "https://docs.librecorsa.org";
const MAIN_SITE_URL = "https://librecorsa.org/";

const CONTENT = join(SITE, "src/content/docs");
const PUBLIC = join(SITE, "public");
const PUBLIC_FILES = join(PUBLIC, "files");
const BRAND = join(SITE, "src/assets/brand");

const bySource = new Map(PAGES.map((p) => [p.source, p]));

/**
 * The anchors of a Markdown file's headings, as GitHub and the site (github-slugger) make them: the heading's text
 * without its Markdown, in lower case, punctuation dropped, spaces as hyphens, a repeat numbered -1, -2...
 */
const anchorCache = new Map();
function anchorsOf(repoPath) {
  let anchors = anchorCache.get(repoPath);
  if (anchors) return anchors;
  anchors = new Set();
  const seen = new Map();
  let fenced = false;
  for (const line of readFileSync(join(REPO, repoPath), "utf8").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const m = !fenced && /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = m[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
      .replace(/ /g, "-");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    anchors.add(n ? `${base}-${n}` : base);
  }
  anchorCache.set(repoPath, anchors);
  return anchors;
}

/** Throws when `hash` ("#section") names no heading of the Markdown file at `repoPath` */
function checkAnchor(hash, repoPath, source, target) {
  if (!hash || !repoPath.endsWith(".md")) return;
  const id = decodeURIComponent(hash.slice(1));
  if (!anchorsOf(repoPath).has(id)) throw new Error(`${source}: link ${target} names no heading of ${repoPath}`);
}
const routeOf = (slug) => (slug ? `/${slug}/` : "/");
const urlOf = (slug) => `${SITE_URL}${routeOf(slug)}`;

/** ISO 8601 last-modified timestamp from git commit history, falling back to file mtime */
const mtimeCache = new Map();
function lastModifiedOf(source) {
  if (mtimeCache.has(source)) return mtimeCache.get(source);
  let iso = "";
  try {
    iso = execFileSync("git", ["log", "-1", "--format=%cI", "--", source], {
      cwd: REPO,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    iso = "";
  }
  if (!iso || Number.isNaN(Date.parse(iso))) {
    iso = statSync(join(REPO, source)).mtime.toISOString();
  }
  mtimeCache.set(source, iso);
  return iso;
}

/** Where a link written in `source` goes on the site, or null to leave it as written */
function rewrite(target, source, copied) {
  if (target.startsWith("#")) {
    checkAnchor(target, source, source, target);
    return null;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//")) return null;
  const [path, hash = ""] = target.split(/(?=#)/);
  const repoPath = posix.normalize(posix.join(posix.dirname(source), decodeURI(path)));
  if (repoPath.startsWith("..")) throw new Error(`${source}: link ${target} leaves the repository`);
  const page = bySource.get(repoPath);
  if (page) {
    checkAnchor(hash, repoPath, source, target);
    return routeOf(page.slug) + hash;
  }
  const file = join(REPO, repoPath);
  if (!existsSync(file)) throw new Error(`${source}: link ${target} points at ${repoPath}, which does not exist`);
  // Charts and data next to a published page are served from the site; anything else lives on GitHub
  if (repoPath.startsWith("docs/") && /\.(svg|png|jpe?g|webp|gif|csv)$/i.test(repoPath)) {
    copied.add(repoPath);
    return `/files/${repoPath.slice("docs/".length)}${hash}`;
  }
  const kind = statSync(file).isDirectory() ? "tree" : "blob";
  if (kind === "blob") checkAnchor(hash, repoPath, source, target);
  return `${REPO_URL}/${kind}/main/${repoPath}${hash}`;
}

/** The page body with every link and image target outside code rewritten */
function rewriteLinks(body, source, copied) {
  let fenced = false;
  return body
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
      if (fenced) return line;
      // Inline code spans keep their text; only ](target) outside them changes
      return line
        .split(/(`[^`]*`)/)
        .map((part, i) =>
          i % 2
            ? part
            : part.replace(/\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g, (all, target, title) => {
                const to = rewrite(target, source, copied);
                return to === null ? all : `](${to}${title})`;
              }),
        )
        .join("");
    })
    .join("\n");
}

/** Strip Markdown formatting down to clean plain text for structured data */
function stripMarkdown(md) {
  let fenced = false;
  const lines = [];
  for (const rawLine of md.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(rawLine)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    let line = rawLine.trim();
    if (!line) {
      lines.push("");
      continue;
    }
    line = line
      .replace(/^>\s?/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/__([^_]+)__/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2")
      .replace(/<[^>]+>/g, "");
    lines.push(line);
  }
  return lines
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Extract `### Question` + answer body pairs from docs/FAQ.md */
function extractFaqEntries(body) {
  const entries = [];
  let fenced = false;
  let currentQuestion = null;
  let answerLines = [];
  const flush = () => {
    if (!currentQuestion) return;
    const question = stripMarkdown(currentQuestion);
    const answer = stripMarkdown(answerLines.join("\n"));
    if (question && answer) {
      entries.push({ question, answer });
    }
    currentQuestion = null;
    answerLines = [];
  };
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      if (currentQuestion) answerLines.push(line);
      continue;
    }
    if (!fenced) {
      const h3 = /^###\s+(.*?)\s*#*\s*$/.exec(line);
      if (h3) {
        flush();
        currentQuestion = h3[1];
        continue;
      }
      if (/^#{1,2}\s+/.test(line)) {
        flush();
        continue;
      }
    }
    if (currentQuestion) answerLines.push(line);
  }
  flush();
  return entries;
}

/** Build validated JSON-LD structured data for a docs page */
function buildJsonLd({ slug, title, description, lastModified, body }) {
  const url = urlOf(slug);
  const article = {
    "@type": "TechArticle",
    "@id": `${url}#article`,
    headline: title,
    ...(description ? { description } : {}),
    url,
    dateModified: lastModified,
    inLanguage: "en",
    author: {
      "@type": "Person",
      name: "Alp Yalay",
    },
    publisher: {
      "@type": "Organization",
      name: "LibreCorsa",
      url: MAIN_SITE_URL,
    },
    mainEntityOfPage: {
      "@type": "WebPage",
      "@id": url,
    },
  };

  let ld;
  let faqEntries = [];
  if (slug === "faq") {
    faqEntries = extractFaqEntries(body);
    if (faqEntries.length === 0) {
      throw new Error("docs/FAQ.md produced no FAQPage Q&A entries");
    }
    const faqPage = {
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      url,
      name: title,
      ...(description ? { description } : {}),
      dateModified: lastModified,
      inLanguage: "en",
      mainEntity: faqEntries.map(({ question, answer }) => ({
        "@type": "Question",
        name: question,
        acceptedAnswer: {
          "@type": "Answer",
          text: answer,
        },
      })),
    };
    ld = {
      "@context": "https://schema.org",
      "@graph": [article, faqPage],
    };
  } else if (slug === "") {
    const webSite = {
      "@type": "WebSite",
      "@id": `${SITE_URL}/#website`,
      name: "LibreCorsa docs",
      url: `${SITE_URL}/`,
      ...(description ? { description } : {}),
      inLanguage: "en",
      publisher: {
        "@type": "Organization",
        name: "LibreCorsa",
        url: MAIN_SITE_URL,
      },
    };
    ld = {
      "@context": "https://schema.org",
      "@graph": [webSite, article],
    };
  } else {
    ld = {
      "@context": "https://schema.org",
      ...article,
    };
  }

  // Escape `<` so embedded JSON can never close a surrounding <script> tag prematurely.
  const json = JSON.stringify(ld).replace(/</g, "\\u003c");
  const parsed = JSON.parse(json);
  if (parsed["@context"] !== "https://schema.org") {
    throw new Error(`${slug || "/"}: invalid JSON-LD @context`);
  }
  return { json, faqEntries };
}

/** Serialize Starlight `head` frontmatter entries cleanly under a single `head:` key */
function formatHeadYaml(entries) {
  const lines = ["head:"];
  for (const entry of entries) {
    lines.push(`  - tag: ${entry.tag}`);
    if (entry.attrs) {
      lines.push("    attrs:");
      for (const [k, v] of Object.entries(entry.attrs)) {
        lines.push(`      ${k}: ${JSON.stringify(v)}`);
      }
    }
    if (entry.content !== undefined) {
      lines.push(`    content: ${JSON.stringify(entry.content)}`);
    }
  }
  return lines;
}

/** XML escaping for sitemap.xml text nodes */
function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildSitemap(entries) {
  const urls = entries.map(({ url, lastModified }) =>
    ["  <url>", `    <loc>${escapeXml(url)}</loc>`, `    <lastmod>${escapeXml(lastModified)}</lastmod>`, "  </url>"].join(
      "\n",
    ),
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

function validateSitemapXml(xml, expectedCount) {
  if (!xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')) {
    throw new Error("sitemap.xml missing XML declaration");
  }
  if (!xml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')) {
    throw new Error("sitemap.xml missing sitemaps.org namespace");
  }
  if (!xml.trimEnd().endsWith("</urlset>")) {
    throw new Error("sitemap.xml missing closing </urlset>");
  }
  const urlMatches = [...xml.matchAll(/<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>\s*<\/url>/g)];
  if (urlMatches.length !== expectedCount) {
    throw new Error(`sitemap.xml expected ${expectedCount} <url> entries, found ${urlMatches.length}`);
  }
  for (const [, loc, lastmod] of urlMatches) {
    if (!loc.startsWith(`${SITE_URL}/`)) {
      throw new Error(`sitemap.xml invalid canonical URL: ${loc}`);
    }
    if (Number.isNaN(Date.parse(lastmod))) {
      throw new Error(`sitemap.xml invalid <lastmod> date: ${lastmod}`);
    }
    if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(loc)) {
      throw new Error(`sitemap.xml unescaped ampersand in URL: ${loc}`);
    }
  }
}

function buildRobotsTxt() {
  return ["User-agent: *", "Allow: /", "", `Sitemap: ${SITE_URL}/sitemap.xml`, ""].join("\n");
}

function buildLlmsTxt(entries) {
  const lines = [
    "# LibreCorsa Documentation",
    "",
    "> Official documentation for LibreCorsa, a free, open-source 500 Hz racing simulator running in the browser and in desktop/Android apps. Covers controls and wheel force feedback, driving and setups, online racing, telemetry, downloads, modding, liveries, porting, translating, physics validation, and FAQ.",
    "",
    "## When to use LibreCorsa docs",
    "",
    "- **Controls, gamepads, and wheel FFB**: Look up keybinds, DualSense adaptive triggers, supported steering wheel bases, force feedback bridges, and calibration in Playing > Controls and Porting > Wheel hardware reference.",
    "- **Physics, driving, and setups**: Answer questions about 2026 active aero/hybrid rules, tyres, weather, setups, driving assists, telemetry/UDP export, and the validation charts of the earlier physics (V3).",
    "- **Downloads, platforms, and offline play**: Check system requirements, desktop (Windows/macOS/Linux) offline caching, Android app requirements, triple screens, WebXR VR setup, and troubleshooting slow or blank screens.",
    "- **Modding, liveries, and porting**: Guide creators through custom livery templates, placing local mods, converting assets they made or have permission to use, and opening pull requests.",
    "- **FAQ and official-site safety**: Verify that librecorsa.org is the only official site (no ads, no pop-ups, optional accounts), warn against unofficial copycat domains, and check licensing (AGPL-3.0 code vs modder-credited cars and circuits).",
    "",
  ];

  const ungrouped = entries.filter((e) => !e.group);
  const groups = [...new Set(entries.flatMap((e) => (e.group ? [e.group] : [])))];

  const formatEntry = (e) => `- [${e.title}](${e.url})${e.description ? `: ${e.description}` : ""}`;

  if (ungrouped.length) {
    lines.push("## Overview", "", ...ungrouped.map(formatEntry), "");
  }
  for (const group of groups) {
    lines.push(`## ${group}`, "", ...entries.filter((e) => e.group === group).map(formatEntry), "");
  }

  lines.push(
    "## Related",
    "",
    "- [LibreCorsa main site llms.txt](https://librecorsa.org/llms.txt): Game overview, direct /play links, and official site pages",
    "- [LibreCorsa OpenAPI specification](https://librecorsa.org/openapi.json): Public read-only API schema for leaderboards, stats, races, and driver profiles",
    `- [LibreCorsa](${MAIN_SITE_URL}): Play the free, open-source browser racing simulator`,
    `- [Docs sitemap](${SITE_URL}/sitemap.xml): XML sitemap of all documentation pages`,
    "",
  );

  return lines.join("\n");
}

/** Title from the first `# Heading` outside code, removed from the body (the site prints it), and a description */
function splitTitle(text, source) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let fenced = false;
  const at = lines.findIndex((line) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    return !fenced && /^# /.test(line);
  });
  if (at < 0) throw new Error(`${source} has no # heading for its title`);
  const title = lines[at].slice(2).trim();
  const body = lines.slice(at + 1).join("\n").replace(/^\n+/, "");
  const firstParagraph = body.split(/\n\s*\n/).find((p) => p.trim() && !/^\s*[#>|`!-]/.test(p)) ?? "";
  const plain = firstParagraph
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*]/g, "")
    .replace(/(^|[^\w])_([^_]+)_(?=[^\w]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .replace(/:\s*$/, ".")
    .trim();
  const cut = plain.lastIndexOf(" ", 157);
  const description = plain.length > 160 ? `${plain.slice(0, cut > 0 ? cut : 157)}...` : plain;
  return { title, body, description };
}

const SITE_ASSETS = [
  ["public/branding/librecorsa-logo.svg", join(BRAND, "librecorsa-logo.svg")],
  ["public/branding/librecorsa-logo-on-light.svg", join(BRAND, "librecorsa-logo-on-light.svg")],
  ["public/branding/librecorsa-mark.svg", join(SITE, "public/favicon.svg")],
  ["public/branding/apple-touch-icon.png", join(SITE, "public/apple-touch-icon.png")],
  ["src/app/opengraph-image.jpg", join(SITE, "public/opengraph-image.jpg")],
];

function validatePages() {
  const seenSources = new Set();
  const seenSlugs = new Set();
  for (const { source, slug } of PAGES) {
    if (seenSources.has(source)) throw new Error(`pages.mjs: duplicate source ${source}`);
    if (seenSlugs.has(slug)) throw new Error(`pages.mjs: duplicate slug ${JSON.stringify(slug)}`);
    seenSources.add(source);
    seenSlugs.add(slug);
  }
}

function collectPages() {
  validatePages();
  const copied = new Set();
  const pages = [];
  let faqCount = 0;

  for (const { source, slug, group } of PAGES) {
    const { title, body, description } = splitTitle(readFileSync(join(REPO, source), "utf8"), source);
    const rewrittenBody = rewriteLinks(body, source, copied);
    const lastModified = lastModifiedOf(source);
    if (Number.isNaN(Date.parse(lastModified))) {
      throw new Error(`${source}: invalid lastModified timestamp ${JSON.stringify(lastModified)}`);
    }
    const { json: jsonLd, faqEntries } = buildJsonLd({ slug, title, description, lastModified, body });
    if (slug === "faq") faqCount = faqEntries.length;
    pages.push({
      source,
      slug,
      group,
      url: urlOf(slug),
      title,
      description,
      lastModified,
      jsonLd,
      rewrittenBody,
    });
  }

  return { pages, copied, faqCount };
}

function check() {
  const { pages, copied, faqCount } = collectPages();
  if (faqCount === 0) throw new Error("FAQ extraction returned zero Q&A entries");
  for (const [repoPath] of SITE_ASSETS) {
    if (!existsSync(join(REPO, repoPath))) throw new Error(`${repoPath} is missing`);
  }
  const sitemapXml = buildSitemap(pages);
  validateSitemapXml(sitemapXml, pages.length);
  const robotsTxt = buildRobotsTxt();
  if (!robotsTxt.includes("Allow: /") || !robotsTxt.includes(`Sitemap: ${SITE_URL}/sitemap.xml`)) {
    throw new Error("robots.txt missing Allow or Sitemap directive");
  }
  const llmsTxt = buildLlmsTxt(pages);
  if (
    !llmsTxt.startsWith("# LibreCorsa Documentation\n") ||
    !llmsTxt.includes("## When to use LibreCorsa docs") ||
    !llmsTxt.includes("https://librecorsa.org/llms.txt") ||
    !llmsTxt.includes("https://librecorsa.org/openapi.json")
  ) {
    throw new Error("llms.txt missing required sections or back-links");
  }
  for (const page of pages) {
    if (!llmsTxt.includes(page.url)) {
      throw new Error(`llms.txt missing link for ${page.url}`);
    }
  }
  console.log(
    `docs: ${pages.length} pages, ${copied.size} files, ${faqCount} FAQ entries, valid JSON-LD & sitemap, every link resolves`,
  );
}

function main() {
  const { pages, copied, faqCount } = collectPages();
  const sitemapXml = buildSitemap(pages);
  validateSitemapXml(sitemapXml, pages.length);
  const robotsTxt = buildRobotsTxt();
  const llmsTxt = buildLlmsTxt(pages);

  rmSync(CONTENT, { recursive: true, force: true });
  rmSync(PUBLIC_FILES, { recursive: true, force: true });

  for (const { source, slug, title, description, lastModified, jsonLd, rewrittenBody } of pages) {
    const headEntries = [
      // Starlight titles a page "<page> | <site>", which reads "LibreCorsa docs | LibreCorsa docs" on the front page
      ...(slug ? [] : [{ tag: "title", content: title }]),
      { tag: "meta", attrs: { property: "article:modified_time", content: lastModified } },
      { tag: "script", attrs: { type: "application/ld+json" }, content: jsonLd },
    ];
    const frontmatter = [
      "---",
      `title: ${JSON.stringify(title)}`,
      ...(description ? [`description: ${JSON.stringify(description)}`] : []),
      `lastUpdated: ${lastModified}`,
      ...(slug ? [] : ["prev: false"]),
      ...formatHeadYaml(headEntries),
      `editUrl: ${JSON.stringify(`${REPO_URL}/edit/main/${source}`)}`,
      "---",
      "",
    ].join("\n");
    const out = join(CONTENT, `${slug || "index"}.md`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, frontmatter + rewrittenBody);
  }

  for (const repoPath of copied) {
    const out = join(PUBLIC_FILES, repoPath.slice("docs/".length));
    mkdirSync(dirname(out), { recursive: true });
    cpSync(join(REPO, repoPath), out);
  }

  mkdirSync(PUBLIC, { recursive: true });
  writeFileSync(join(PUBLIC, "sitemap.xml"), sitemapXml);
  writeFileSync(join(PUBLIC, "robots.txt"), robotsTxt);
  writeFileSync(join(PUBLIC, "llms.txt"), llmsTxt);

  // The game's own logo, icons and social card, so the two sites can't drift apart
  for (const [repoPath, dest] of SITE_ASSETS) {
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(REPO, repoPath), dest);
  }
  console.log(
    `docs: ${pages.length} pages, ${copied.size} files, ${faqCount} FAQ entries, sitemap/robots/llms (${relative(REPO, CONTENT)})`,
  );
}

if (process.argv.includes("--check")) check();
else main();
