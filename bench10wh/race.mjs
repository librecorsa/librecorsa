// race.mjs <name> <origin> <opponents> <standing|rolling> <restarts> [shots prefix]: an AI race started from the menus and started again, timed in the page
import { createRequire } from 'node:module';
const require = createRequire(process.env.MODULES ?? '/Users/alpyalay/Documents/GitHub/librecorsa/package.json');
const { chromium } = require('playwright-core');
const [name, origin, opponents = '5', start = 'standing', restarts = '2', shots = ''] = process.argv.slice(2);
const mac = process.platform === 'darwin';
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME ?? `${process.env.HOME}/Library/Caches/ms-playwright/chromium-1208/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`, args: [...(mac ? ['--use-angle=metal', '--enable-gpu'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']), '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
const say = (...a) => console.log(name, opponents, start + ':', ...a);
try {
  const ctx = await browser.newContext({ viewport: mac ? { width: 1280, height: 720 } : { width: 960, height: 540 }, locale: 'en-US' });
  await ctx.addInitScript(([opp, st]) => {
    localStorage.setItem('bugesera.onboarded', '1');
    if (!localStorage.getItem('bugesera.settings.v1')) localStorage.setItem('bugesera.settings.v1', JSON.stringify({ race: { opponents: +opp, startMode: st } }));
    const w = window; w.__long = []; w.__lights = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) w.__long.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ entryTypes: ['longtask'] });
    let was = null;
    const tick = () => { const el = [...document.querySelectorAll('[role="img"][aria-label]')].find((e) => /lights?/i.test(e.getAttribute('aria-label'))); const now = el ? el.getAttribute('aria-label') : null; if (now !== was) { w.__lights.push([Math.round(performance.now()), now]); was = now; } requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }, [opponents, start]);
  const page = await ctx.newPage(); let warm = false;
  page.on('pageerror', (e) => say('PAGEERROR', String(e).slice(0, 200)));
  page.on('console', (m) => { const t = m.text(); if (/background circuit warm-up ready/.test(t)) warm = true; if (/\[sim\]|V4/.test(t)) say(m.type(), t.slice(0, 180)); });
  await page.goto(`${origin}/play?track=rwanda_official_short`, { waitUntil: 'commit' });
  for (let i = 0; i < 400 && !warm; i++) await page.waitForTimeout(500);
  await page.waitForTimeout(mac ? 6000 : 25000);
  const buttons = async () => (await page.getByRole('button').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').slice(0, 40)).join(' | ').slice(0, 900);
  if (shots) { await page.screenshot({ path: `${shots}-menu.png` }); say('warm', warm, 'buttons', await buttons()); }
  const settle = () => page.evaluate(() => (window.__settle ? { ...window.__settle } : null));
  // one start: from the press to the lights going out
  const go = async (what, press) => {
    const before = await settle();
    await page.evaluate(() => { window.__lights.length = 0; window.__long.length = 0; window.addEventListener('click', () => { window.__t0 = performance.now(); }, { capture: true }); });
    await press();
    const lit = await page.waitForFunction(() => window.__lights.some(([, s]) => /Start lights: [1-9] of \d+ lit/.test(s ?? '')), null, { timeout: 90000 }).catch(() => null);
    await page.waitForTimeout(mac ? 9000 : 15000);
    const r = await page.evaluate(() => ({ t0: window.__t0, lights: window.__lights, long: window.__long }));
    const after = await settle(); const d = after && before ? Object.fromEntries(Object.keys(after).map((k) => [k, after[k] - before[k]])) : null;
    const first = r.lights.find(([t, s]) => t > r.t0 && /Start lights: [1-9] of \d+ lit/.test(s ?? '')); const until = first ? first[0] : Infinity;
    // (the page's standstills between the press and the first light)
    const long = r.long.filter(([t, ms]) => t + ms > r.t0 && t < until).map(([, ms]) => ms).sort((a, b) => b - a);
    say(what, JSON.stringify({ firstLight: first ? Math.round(first[0] - r.t0) : null, long: long.slice(0, 6), held: long.reduce((a, b) => a + b, 0), settle: d }), shots ? JSON.stringify(r.lights.slice(0, 8)) : '', lit ? '' : 'NO LIGHT');
  };
  for (let i = 0; i < 4; i++) { const ok = page.getByRole('button', { name: /^Got it$/i }).first(); if (!(await ok.isVisible().catch(() => false))) break; await ok.click({ timeout: 8000 }).catch(() => {}); await page.waitForTimeout(1500); }
  await page.getByRole('button', { name: /Race AI/ }).first().click(); await page.waitForTimeout(mac ? 3000 : 8000);
  await go('first start', () => page.getByRole('button', { name: /^Start race/i }).first().click());
  if (shots) await page.screenshot({ path: `${shots}-race.png` });
  for (let i = 0; i < +restarts; i++) {
    await page.keyboard.press('Escape'); await page.waitForTimeout(1500);
    if (shots && !i) { await page.screenshot({ path: `${shots}-pause.png` }); say('buttons', await buttons()); }
    await page.getByRole('button', { name: /^Restart race/i }).first().click(); await page.waitForTimeout(mac ? 1200 : 4000);
    if (shots && !i) await page.screenshot({ path: `${shots}-ask.png` });
    await go('started again', () => page.getByRole('alertdialog').last().getByRole('button', { name: /^Restart race/i }).last().click());
  }
} finally { await browser.close(); }
