/**
 * Other sites' frames (src/lib/embed.ts): which frames count as someone else's, the card /play shows in one
 * (OfficialSiteGate), and public/_headers refusing frames everywhere except "/" and /play. Also the API's answers
 * staying out of search results when other sites link to them.
 *
 *   npx tsx scripts/verify/verify-embed.ts
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isForeignEmbed, type EmbedContext } from '../../src/lib/embed';
import { json } from '../../cloudflare/api/index';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(64)} ${detail}`);
  if (!ok) failures.push(name);
};
const root = join(__dirname, '..', '..');

// Which frames are someone else's
const ORG = 'https://librecorsa.org';
const live = (framed: boolean, ancestorOrigins: string[] | null): EmbedContext => ({ framed, origin: ORG, hostname: 'librecorsa.org', ancestorOrigins });
const dev = (hostname: string): EmbedContext => ({ framed: true, origin: `http://${hostname}:3000`, hostname, ancestorOrigins: ['https://example.com'] });

check('a top-level page is not embedded', !isForeignEmbed(live(false, null)));
check('a frame on another site is', isForeignEmbed(live(true, ['https://librecorsa.com'])));
check('a frame inside librecorsa.org itself is not', !isForeignEmbed(live(true, [ORG])));
check('our frame inside another site is', isForeignEmbed(live(true, [ORG, 'https://librecorsa.com'])));
check('an opaque (sandboxed) outer page is', isForeignEmbed(live(true, ['null'])));
check('a frame with no ancestor list (Firefox) is', isForeignEmbed(live(true, null)));
check('a subdomain is another origin', isForeignEmbed(live(true, ['https://docs.librecorsa.org'])));
for (const host of ['localhost', '127.0.0.1', '192.168.1.20', '10.0.0.5', '172.20.1.1', '[::1]', 'mac.local']) {
  check(`a dev server on ${host} may be framed`, !isForeignEmbed(dev(host)));
}
for (const host of ['172.32.0.1', '8.8.8.8', 'librecorsa.com']) {
  check(`${host} is not a dev server`, isForeignEmbed(dev(host)));
}

// public/_headers: rules apply in file order, a "! Name" removes what earlier rules added, "/*" matches every path
type Rule = { path: string; lines: string[] };
const rules: Rule[] = [];
for (const line of readFileSync(join(root, 'public/_headers'), 'utf8').split('\n')) {
  if (!line.trim() || line.startsWith('#')) continue;
  if (/^\s/.test(line)) rules.at(-1)?.lines.push(line.trim());
  else rules.push({ path: line.trim(), lines: [] });
}
const matches = (pattern: string, path: string) => (pattern.endsWith('*') ? path.startsWith(pattern.slice(0, -1)) : pattern === path);
function headersFor(path: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules.filter((r) => matches(r.path, path))) {
    for (const line of rule.lines) {
      if (line.startsWith('! ')) out.delete(line.slice(2).toLowerCase());
      else {
        const at = line.indexOf(':');
        const name = line.slice(0, at).trim().toLowerCase();
        const value = line.slice(at + 1).trim();
        out.set(name, out.has(name) ? `${out.get(name)}, ${value}` : value);
      }
    }
  }
  return out;
}
for (const path of ['/about', '/account', '/admin', '/download', '/press', '/stats', '/privacy', '/support']) {
  const h = headersFor(path);
  check(`${path} refuses other sites' frames`, h.get('content-security-policy') === "frame-ancestors 'self'" && h.get('x-frame-options') === 'SAMEORIGIN', JSON.stringify([...h]));
}
for (const path of ['/', '/play']) {
  const h = headersFor(path);
  check(`${path} leaves frames to the card`, !h.has('content-security-policy') && !h.has('x-frame-options'), JSON.stringify([...h]));
}
for (const [what, res] of [['a shared answer', json({ ok: true }, 200, null, 30)], ['an error', json({ ok: false }, 404, 'https://librecorsa.org')]] as const) {
  check(`the API marks ${what} noindex`, res.headers.get('X-Robots-Tag') === 'noindex');
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll embed checks passed.');
