// With npm ci and npm run fetch-dev-content in this checkout, and Chrome installed:
// node scripts/online/bench-peer-rigs.mjs ../baseline . . ../baseline
// Builds the same harness against each checkout's src. Both checkouts need dependencies.
// The page steps the LC26, ingests 30 Hz states for 23 opponents, poses the field and updates
// render matrices. Set LC_BENCH_DRAW=1 to include one 960x540 WebGL view and wait for the GPU.
// Both modes use local packets. Neither includes network transit, the race HUD or the full circuit scene.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
const project = resolve(here, '../..');
const publicDir = join(project, 'public');
const source = readFileSync(join(here, 'bench-peer-rigs.ts'), 'utf8');
const browser = await chromium.launch(process.env.LC_VERIFY_CHROME
  ? { executablePath: process.env.LC_VERIFY_CHROME }
  : { channel: 'chrome' });
try {
  console.log('Chromium', browser.version(), '4x CPU throttle, 400 timed frames');
  const versions = process.argv.slice(2);
  for (const version of versions.length ? versions : ['.']) {
    const root = resolve(version);
    const bundle = await build({
      stdin: { contents: source, loader: 'ts', resolveDir: root },
      absWorkingDir: root, bundle: true, write: false, globalName: 'fieldBench',
      alias: { '@': join(root, 'src') }, define: { 'process.env': '{}' },
    });
    const page = await browser.newPage();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== 'http://field.test') return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<script src="/bundle.js"></script>' });
      if (url.pathname === '/bundle.js') return route.fulfill({ contentType: 'application/javascript', body: bundle.outputFiles[0].text });
      if (url.pathname === '/test.json') return route.fulfill({ path: join(project, 'test-content/tracks/test_pad/track_data.json') });
      const file = resolve(publicDir, '.' + url.pathname);
      if (file.startsWith(publicDir + sep) && existsSync(file)) return route.fulfill({ path: file });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto('http://field.test');
    const report = await page.evaluate((draw) => fieldBench.measure(draw), process.env.LC_BENCH_DRAW === '1');
    console.log(version, JSON.stringify(report));
    await page.close();
  }
} finally {
  await browser.close();
}
