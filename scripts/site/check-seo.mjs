// What search engines and share cards read, for every address in sitemap.xml: one <title>, one meta description, a
// canonical that is the page's own address, an og:image, one <h1> and JSON-LD that parses. No two pages share a title
// or a description. The pages with approved copy also keep their description within 170 characters, have no em dash
// and no doubled brand, and give the same title and description to Open Graph and Twitter; on other pages those are
// listed as notes.
//
//   node scripts/site/check-seo.mjs [out]                      a static export (npm run build)
//   node scripts/site/check-seo.mjs http://localhost:3000      a running server
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const APPROVED = new Set(["/", "/play", "/download", "/cars", "/circuits", "/about", "/browser-racing-simulator", "/f1-browser-game"]);
const source = process.argv[2] ?? "out";
const served = source.startsWith("http");

async function read(path) {
  if (served) {
    // A crawler's user agent: the server then puts the metadata in <head> instead of streaming it in after
    const res = await fetch(new URL(path, source), { headers: { "User-Agent": "Twitterbot" } });
    if (!res.ok) throw new Error(`${path}: ${res.status}`);
    return res.text();
  }
  const files = path === "/" ? ["index.html"] : path.includes(".") ? [path] : [`${path}.html`, `${path}/index.html`];
  const file = files.map((f) => join(source, f)).find((f) => existsSync(f));
  if (!file) throw new Error(`${path}: not in ${source}`);
  return readFileSync(file, "utf8");
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  s.replace(/&(#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, _, hex, dec, name) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : (ENTITIES[name] ?? all),
  );
/** The `value` attribute of every tag that has `key="name"` */
const tags = (html, tag, key, name, value) =>
  [...html.matchAll(new RegExp(`<${tag}\\b[^>]*>`, "g"))]
    .map((m) => m[0])
    .filter((t) => t.includes(`${key}="${name}"`))
    .map((t) => decode(new RegExp(`\\s${value}="([^"]*)"`).exec(t)?.[1] ?? ""));
const address = (url) => url.replace(/\/+$/, "");

const paths = [...(await read("/sitemap.xml")).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => [new URL(m[1]).pathname, m[1]]);
const failures = [];
const notes = [];
const seen = { title: new Map(), description: new Map() };

for (const [path, loc] of paths) {
  const html = await read(path);
  const head = html.slice(0, html.indexOf("</head>"));
  const fail = (what) => failures.push(`${path}: ${what}`);
  const soft = (what) => (APPROVED.has(path) ? fail : (w) => notes.push(`${path}: ${w}`))(what);

  const titles = [...head.matchAll(/<title>([^<]*)<\/title>/g)].map((m) => decode(m[1]));
  const descriptions = tags(head, "meta", "name", "description", "content");
  const canonicals = tags(head, "link", "rel", "canonical", "href");
  if (titles.length !== 1) fail(`${titles.length} titles`);
  if (descriptions.length !== 1) fail(`${descriptions.length} descriptions`);
  if (canonicals.length !== 1 || address(canonicals[0]) !== address(loc)) fail(`canonical ${canonicals.join(", ") || "missing"}`);
  if (!tags(head, "meta", "property", "og:image", "content").length) fail("no og:image");
  const [title = "", description = ""] = [titles[0], descriptions[0]];
  for (const [kind, text] of [["title", title], ["description", description]]) {
    if (seen[kind].has(text)) fail(`same ${kind} as ${seen[kind].get(text)}`);
    else seen[kind].set(text, path);
  }
  if (description.length > 170) soft(`description of ${description.length} characters`);
  if (/LibreCorsa.*\| LibreCorsa$/.test(title)) soft(`the brand twice in the title "${title}"`);
  if (`${title} ${description}`.includes("—")) soft("an em dash in the title or description");
  if (APPROVED.has(path)) {
    for (const [key, name, want] of [
      ["property", "og:title", title],
      ["property", "og:description", description],
      ["name", "twitter:title", title],
      ["name", "twitter:description", description],
    ]) {
      const got = tags(head, "meta", key, name, "content");
      if (got.length !== 1 || got[0] !== want) fail(`${name} is ${JSON.stringify(got[0])}`);
    }
  }

  const body = html.replace(/<script\b[\s\S]*?<\/script>/g, "");
  const h1 = (body.match(/<h1[\s>]/g) ?? []).length;
  if (h1 !== 1) fail(`${h1} h1`);
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const data = JSON.parse(m[1]);
      if (data["@context"] !== "https://schema.org") fail("JSON-LD without the schema.org context");
    } catch (err) {
      fail(`JSON-LD doesn't parse: ${err.message}`);
    }
  }
}

for (const note of notes) console.log(`NOTE  ${note}`);
for (const failure of failures) console.log(`FAIL  ${failure}`);
console.log(`\n${paths.length} pages, ${failures.length} failures, ${notes.length} notes`);
process.exit(failures.length ? 1 : 0);
