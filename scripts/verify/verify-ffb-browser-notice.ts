/**
 * Telling wheel players when their browser can't give force feedback (src/lib/input/ffb-browser.ts): by feature
 * (WebHID, a secure page, the bridge), the browser named from its user agent only for the words, and the notice kept
 * to wheels, never pads.
 *   npx tsx scripts/verify/verify-ffb-browser-notice.ts
 */
import assert from 'node:assert/strict';
import { ffbBrowserName, isWheelForNotice } from '../../src/lib/input/ffb-browser';

const failures: string[] = [];
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}: ${(e as Error).message}`);
    failures.push(name);
  }
}

const UA = {
  firefoxMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:133.0) Gecko/20100101 Firefox/133.0',
  firefoxIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15',
  safariMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  chrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  edge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  chromeIos: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
};
check('the browser is named only for Firefox and Apple Safari', () => {
  assert.equal(ffbBrowserName(UA.firefoxMac), 'Firefox');
  assert.equal(ffbBrowserName(UA.firefoxIos), 'Firefox');
  assert.equal(ffbBrowserName(UA.safariMac), 'Safari');
  for (const ua of [UA.chrome, UA.edge, UA.chromeIos, UA.samsung, '']) assert.equal(ffbBrowserName(ua), null, ua);
});

check('wheels get the notice, pads never do', () => {
  const wheels = [
    { id: '046d-c24f-Logitech G29 Driving Force Racing Wheel', mapping: '' },
    { id: 'Thrustmaster T300RS Racing wheel (Vendor: 044f Product: b66e)', mapping: '' },
    { id: 'FANATEC CSL Elite Wheel Base', mapping: '' },
    { id: 'MOZA R9 Base (Vendor: 346e Product: 0002)', mapping: '' },
  ];
  const pads = [
    { id: 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)', mapping: 'standard' },
    { id: '054c-0ce6-DualSense Wireless Controller', mapping: '' },
    { id: '045e-02ea-Microsoft X-Box One S pad', mapping: '' },
    { id: '2dc8-6001-8BitDo SN30 Pro', mapping: '' },
    { id: '0079-0006-Generic USB Joystick Gamepad', mapping: '' },
    { id: 'Some Controller (STANDARD GAMEPAD)', mapping: 'standard' },
  ];
  for (const w of wheels) assert.ok(isWheelForNotice(w), w.id);
  for (const p of pads) assert.ok(!isWheelForNotice(p), p.id);
});

if (failures.length) {
  console.error(`\n${failures.length} failed`);
  process.exit(1);
}
console.log('\nall passed');
