/**
 * What the Very Low page checks share (very-low-checks.mjs, very-low-frames.mjs): a Chrome on the real GPU and a fresh
 * page of a running copy, opened with `?profile` on a preset of the player's.
 *
 * Env:
 *   CHROME    a Chromium executable (default: the installed Google Chrome)
 *   HEADLESS  1: no window (default: a window placed off the screen)
 *   CAR       the car (default amg-gt3)
 *   TRACK     the track (default: the page's)
 */
import { chromium } from "playwright-core";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const CAR = process.env.CAR ?? "amg-gt3";

/** `base`: the copy under test, the only host its pages may reach (nothing is asked of any outside server) */
export async function launch(base, extraArgs = []) {
  return chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }),
    headless: process.env.HEADLESS === "1",
    args: [
      "--use-angle=metal",
      "--enable-gpu",
      "--ignore-gpu-blocklist",
      "--ignore-certificate-errors",
      "--mute-audio",
      "--window-position=-3000,-3000",
      "--window-size=1300,860",
      "--disable-features=CalculateNativeWinOcclusion",
      "--disable-background-timer-throttling",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--use-mock-keychain",
      "--password-store=basic",
      `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${new URL(base).hostname}, EXCLUDE localhost`,
      ...extraArgs,
    ],
  });
}

/**
 * A new page on `preset`, past the loading screen to the title menu.
 * `settings` is merged over the saved settings by section ({ hud: {...} }); `context` goes to the browser context.
 */
export async function openGame(browser, base, preset, { settings = {}, query = "", context = {}, init, initArg } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true, acceptDownloads: true, ...context });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror ${String(e.stack ?? e).slice(0, 400)}`));
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 300));
  });
  const saved = { ...settings, graphics: { quality: preset, autoQuality: false, ...settings.graphics } };
  await page.addInitScript(
    ({ saved, car, track }) => {
      // Once: a reload keeps what the page itself saved
      if (localStorage.getItem("lc-very-low-check")) return;
      localStorage.setItem("lc-very-low-check", "1");
      localStorage.setItem("bugesera.onboarded", "1");
      // Without this an older save's "automatic quality off" is turned on again (player-settings.ts), and a slow
      // moment would step one preset down under the comparison
      localStorage.setItem("bugesera.auto_quality_on_v2", "1");
      localStorage.setItem("bugesera.vehicle", car);
      if (track) localStorage.setItem("bugesera.track", track);
      localStorage.setItem("bugesera.settings.v1", JSON.stringify(saved));
    },
    { saved, car: CAR, track: process.env.TRACK ?? "" },
  );
  if (init) await page.addInitScript(init, initArg);
  await page.goto(`${base}/play?profile${query}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await settled(page);
  return { page, ctx, errors };
}

const loadingText = (page) =>
  page.evaluate(() => (document.body.innerText.match(/Queued[^\n]*|Loading[^\n]*|Preparing[^\n]*|SIMULATOR STOPPED[^\n]*/gi) ?? []).join(" / "));

export async function settled(page) {
  await page.waitForFunction(() => window.__lcSim?.session?.getSnapshot?.().menuReady ?? false, null, { timeout: 240000, polling: 500 });
  let text = await loadingText(page);
  for (let i = 0; i < 45 && text; i++) {
    await sleep(2000);
    text = await loadingText(page);
  }
  if (text) throw new Error(`still loading: ${text}`);
  await sleep(4000);
}

/** From the title menu onto the track */
export async function drive(page) {
  // By name: coming back from a title screen's page, Enter would open it again
  await page.getByRole("button", { name: /^drive\b/i }).first().click({ timeout: 30000 });
  await page.waitForFunction(() => window.__lcV4?.reads?.() ?? false, null, { timeout: 180000, polling: 500 });
  await sleep(5000);
}

export const button = (page, name) => page.getByRole("button", { name }).first();

/** Mean and spread of the green channel of a PNG (a black view: mean near 0, spread near 0), or of a part of it */
export async function pictureStats(page, png, rect = null) {
  return page.evaluate(
    async ({ b64, rect }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      const r = rect ?? { x: 0, y: 0, width: bmp.width, height: bmp.height };
      const canvas = new OffscreenCanvas(r.width, r.height);
      const g = canvas.getContext("2d");
      g.drawImage(bmp, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
      const d = g.getImageData(0, 0, r.width, r.height).data;
      let sum = 0;
      let sq = 0;
      for (let i = 1; i < d.length; i += 4) {
        sum += d[i];
        sq += d[i] * d[i];
      }
      const n = d.length / 4;
      const mean = sum / n;
      return { mean: Math.round(mean), spread: Math.round(Math.sqrt(Math.max(0, sq / n - mean * mean))) };
    },
    { b64: png.toString("base64"), rect },
  );
}
