/**
 * The docs site's pages (docs-site/pages.mjs) against the repository: every published page exists and has a title,
 * every link in one resolves to a page, a file or a path on GitHub, every generated JSON-LD block parses cleanly,
 * FAQ Q&A extraction succeeds, and sitemap.xml/robots.txt/llms.txt are valid. When docs-site/dist/ is present, it
 * also verifies the built HTML pages' embedded `<script type="application/ld+json">` tags and static discovery files.
 * The docs deploy only runs for docs changes, so without this a push that moves a linked file would pass and the next
 * docs edit would fail to deploy.
 *
 *   npx tsx scripts/verify/verify-docs-site.ts
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

let failed = false;
function report(ok: boolean, label: string, detail = '') {
  if (!ok) failed = true;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(64)} ${detail}`);
}

const run = spawnSync(process.execPath, ['docs-site/scripts/sync-docs.mjs', '--check'], { encoding: 'utf8' });
const syncOk = run.status === 0;
const syncDetail = (syncOk ? run.stdout : run.stderr).trim().split('\n').find((line) => /^(docs:|Error)/.test(line)) ?? '';
report(syncOk, 'every docs page builds, links resolve, JSON-LD & sitemap valid', syncDetail);
if (!syncOk) console.error(run.stderr);

const astroConfig = readFileSync('docs-site/astro.config.mjs', 'utf8');
report(/lastUpdated:\s*true/.test(astroConfig), 'astro.config.mjs enables Starlight lastUpdated', '');

const distDir = 'docs-site/dist';
if (existsSync(distDir)) {
  const samplePages = [
    { file: 'index.html', requireTypes: ['WebSite', 'TechArticle'] },
    { file: 'faq/index.html', requireTypes: ['TechArticle', 'FAQPage'] },
    { file: 'playing/controls/index.html', requireTypes: ['TechArticle'] },
  ];
  for (const { file, requireTypes } of samplePages) {
    const fullPath = join(distDir, file);
    if (!existsSync(fullPath)) {
      report(false, `built ${file} JSON-LD & freshness tags`, 'missing file');
      continue;
    }
    const html = readFileSync(fullPath, 'utf8');
    const scripts = [...html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
    if (scripts.length === 0) {
      report(false, `built ${file} JSON-LD & freshness tags`, 'no application/ld+json script');
      continue;
    }
    const foundTypes = new Set<string>();
    let parseErr = '';
    for (const [, raw] of scripts) {
      try {
        const parsed = JSON.parse(raw);
        if (typeof parsed['@type'] === 'string') foundTypes.add(parsed['@type']);
        if (Array.isArray(parsed['@graph'])) {
          for (const node of parsed['@graph']) {
            if (typeof node?.['@type'] === 'string') foundTypes.add(node['@type']);
          }
        }
      } catch (err) {
        parseErr = err instanceof Error ? err.message : String(err);
      }
    }
    const hasModifiedMeta = /<meta\b[^>]*property=["']article:modified_time["'][^>]*content=["'][^"']+["']/i.test(html);
    const missingTypes = requireTypes.filter((t) => !foundTypes.has(t));
    const ok = !parseErr && missingTypes.length === 0 && hasModifiedMeta;
    const detail = parseErr
      ? `JSON error: ${parseErr}`
      : missingTypes.length
        ? `missing @type: ${missingTypes.join(', ')}`
        : !hasModifiedMeta
          ? 'missing article:modified_time'
          : `${scripts.length} script(s), types: ${[...foundTypes].join(', ')}`;
    report(ok, `built ${file} JSON-LD & freshness tags`, detail);
  }

  for (const staticFile of ['sitemap.xml', 'robots.txt', 'llms.txt']) {
    const p = join(distDir, staticFile);
    report(existsSync(p) && readFileSync(p, 'utf8').trim().length > 0, `built dist/${staticFile} exists and is non-empty`);
  }
}

if (failed) process.exit(1);
