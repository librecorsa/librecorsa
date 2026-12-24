/**
 * Controllers on an Android tablet in "Desktop site" mode (menu-gamepad.ts isAndroidBrowser). Chrome's default on large
 * tablets calls itself "X11; Linux x86_64", which read as desktop Linux: a pad without the standard mapping was taken
 * for a wheel, and a D-pad was looked for as two axes. `window.orientation`, built for Android only, tells them apart.
 * Desktop Linux, with a touch screen or without, reads exactly as before.
 *
 *   npx tsx scripts/verify/verify-desktop-site-pads.ts
 */
import assert from 'node:assert/strict';
import { browserLaysOutPads, browserSplitsHats, isAndroidBrowser, withBrowserLayout, type PadLike } from '../../src/lib/input/menu-gamepad';

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures.push(name);
    console.log(`FAIL  ${name}\n      ${(err as Error).message}`);
  }
}

const LINUX_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const LINUX_FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0';
const CHROME_OS = 'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36';

/** A window as these checks read it: an Android build has `orientation`, a touch screen counts its points */
const page = (android: boolean, maxTouchPoints: number) => ({ ...(android ? { orientation: 0 } : {}), navigator: { maxTouchPoints } });
const TABLET = page(true, 10);
const LINUX_TOUCH = page(false, 10);
const LINUX_MOUSE = page(false, 0);

check('a tablet in desktop-site mode is Android: its pads are laid out, its D-pad is buttons', () => {
  for (const ua of [LINUX_CHROME, LINUX_FIREFOX]) {
    assert.equal(isAndroidBrowser(ua, TABLET), true);
    assert.equal(browserLaysOutPads(ua, TABLET), true);
    assert.equal(browserSplitsHats(ua, TABLET), false);
  }
});

check('desktop Linux reads as before, with a touch screen or without, and so does Node with no window', () => {
  for (const ua of [LINUX_CHROME, LINUX_FIREFOX]) {
    for (const win of [LINUX_TOUCH, LINUX_MOUSE, undefined]) {
      assert.equal(browserLaysOutPads(ua, win), false);
      assert.equal(browserSplitsHats(ua, win), true);
    }
  }
});

check('ChromeOS, Windows and Android by name read as before whatever the window has', () => {
  for (const win of [TABLET, LINUX_TOUCH, undefined]) {
    assert.deepEqual([browserLaysOutPads(CHROME_OS, win), browserSplitsHats(CHROME_OS, win)], [false, true], 'ChromeOS');
    assert.deepEqual([browserLaysOutPads(WINDOWS, win), browserSplitsHats(WINDOWS, win)], [false, false], 'Windows');
    assert.deepEqual([browserLaysOutPads(ANDROID, win), browserSplitsHats(ANDROID, win)], [true, false], 'Android');
  }
});

check("the game's own reading, from the page's name and window: a tablet's unmapped pad is a standard pad", () => {
  const set = (key: 'window' | 'navigator', value: unknown) => Object.defineProperty(globalThis, key, { value, configurable: true });
  const before = { window: Object.getOwnPropertyDescriptor(globalThis, 'window'), navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') };
  const pad: PadLike = {
    id: 'Odin Controller (Vendor: 2020 Product: 0111)',
    index: 0,
    mapping: '',
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
  } as unknown as PadLike;
  try {
    set('window', TABLET);
    set('navigator', { userAgent: LINUX_CHROME });
    assert.equal(withBrowserLayout(pad).mapping, 'standard');
    set('window', LINUX_TOUCH);
    assert.equal(withBrowserLayout(pad), pad, 'on desktop Linux the pad is as the browser reports it');
  } finally {
    for (const key of ['window', 'navigator'] as const) {
      const d = before[key];
      if (d) Object.defineProperty(globalThis, key, d);
      else delete (globalThis as Record<string, unknown>)[key];
    }
  }
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
