#!/usr/bin/env node
/**
 * The page checks of the Very Low preset that a headless suite can't make, each on Low and on Very Low, in a running
 * copy of the game:
 *
 *   node scripts/render/very-low-checks.mjs http://localhost:3000 [check ...]
 *
 *   mirror     the virtual mirror is drawn
 *   replay     the replay draws and moves, on each of its cameras
 *   clip       a clip exports, saves and has a picture
 *   still      the still the Feedback form saves (`captureFrame`), driving, paused and in the replay. The game has no
 *              photo mode besides this and the replay's free camera
 *   race       an AI race: the start lights, the racing line with other cars, then another car followed in the
 *              replay for its brake lights (pictures to look at)
 *   lamps      the car from behind, coasting and braking (pictures only, for its brake lamps)
 *   fps-keys   the custom frame limit set by keyboard, then held while driving
 *   fps-pad    the same by gamepad (a stand-in `navigator.getGamepads`)
 *   fps-touch  the same by touch, on a phone-sized page
 *
 * With no check named, all of them. Pictures go to OUT (default: the system's temporary folder, lc-very-low), one
 * folder per check, for a person to compare: a pass says the view is not black and nothing threw, not that it looks right.
 * Env: PRESETS (default low,verylow), OUT, and very-low-harness.mjs's CHROME, HEADLESS, CAR, TRACK.
 */
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch, openGame, settled, drive, button, pictureStats, sleep } from "./very-low-harness.mjs";

const [base, ...named] = process.argv.slice(2);
if (!base) {
  console.error("usage: node scripts/render/very-low-checks.mjs <base url> [check ...]");
  process.exit(2);
}
const OUT = process.env.OUT ?? join(tmpdir(), "lc-very-low");
const PRESETS = (process.env.PRESETS ?? "low,verylow").split(",");
/** The limit each frame-limit check sets: under any screen's rate, and none of the named ones */
const LIMIT = 48;

let failed = 0;
function expect(run, ok, what) {
  if (!ok) failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${run.check} ${run.preset}: ${what}`);
}
async function shot(run, name, rect) {
  const png = await run.page.screenshot(rect ? { clip: rect } : undefined);
  writeFileSync(join(run.dir, `${run.preset}-${name}.png`), png);
  return png;
}
async function lit(run, name) {
  const s = await pictureStats(run.page, await shot(run, name));
  expect(run, s.mean > 12 && s.spread > 5, `${name} is not black (mean ${s.mean}, spread ${s.spread})`);
}
const settingsSaved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("bugesera.settings.v1") ?? "{}"));

async function throttle(page, ms) {
  await page.keyboard.down("KeyW");
  await sleep(ms);
  await page.keyboard.up("KeyW");
}
async function pause(page) {
  await page.keyboard.press("Escape");
  await sleep(1500);
}
async function openReplay(run) {
  const { page } = run;
  await drive(page);
  await throttle(page, 8000);
  await pause(page);
  await button(page, /watch replay/i).click({ timeout: 15000 });
  await sleep(5000);
}

/** The still `captureFrame` hands the Feedback form, saved and looked at */
async function still(run, name) {
  const b64 = await run.page.evaluate(async () => {
    const blob = await window.__lcSim.session.captureFrame();
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  });
  if (!b64) return expect(run, false, `${name}: no still`);
  const png = Buffer.from(b64, "base64");
  writeFileSync(join(run.dir, `${run.preset}-${name}.png`), png);
  const s = await pictureStats(run.page, png);
  expect(run, s.mean > 12 && s.spread > 5, `${name} has a picture (mean ${s.mean}, spread ${s.spread})`);
}

// ---- the custom frame limit: one set of steps, three kinds of input ----

/** The setting row the focused control is in */
const focusedRow = (page) => page.evaluate(() => document.activeElement?.closest("[data-setting-row]")?.getAttribute("data-setting-row") ?? null);
const limitSlider = (page) => page.locator('[data-setting-row="fpsCapCustom"] input[type="range"]');
const limitValue = async (page) => Number(await limitSlider(page).inputValue());

async function openDisplaySettings(page) {
  await button(page, /^settings/i).click({ timeout: 15000 });
  await page.getByRole("tab", { name: /display/i }).first().waitFor({ timeout: 15000 });
}
const settingsDialog = (page) => page.getByRole("dialog", { name: "Settings" });
/** Back until Settings has closed (a pane, then the screen) */
async function backOut(page, press) {
  for (let i = 0; i < 4 && (await settingsDialog(page).count()); i++) {
    await press("back");
    await sleep(600);
  }
}
/** Moves down with `press` until the focus is in `row` */
async function walkTo(run, press, row) {
  for (let i = 0; i < 40; i++) {
    if ((await focusedRow(run.page)) === row) return true;
    await press("down");
    await sleep(120);
  }
  expect(run, false, `the focus reaches the ${row} row`);
  return false;
}
/** Keyboard and pad: into the Display pane, Custom picked, the slider moved singly, held, and to LIMIT */
async function limitByNav(run, press, hold, heldAtLeast) {
  const { page } = run;
  await openDisplaySettings(page);
  await page.getByRole("tab", { name: /display/i }).first().focus();
  await press("ok");
  await sleep(800);
  if (!(await walkTo(run, press, "fpsCap"))) return false;
  await press("ok");
  await sleep(500);
  for (let i = 0; i < 12; i++) {
    const text = await page.evaluate(() => (document.activeElement?.getAttribute("role") === "option" ? document.activeElement.textContent : ""));
    if (/custom/i.test(text ?? "")) break;
    await press("down");
    await sleep(120);
  }
  await press("ok");
  await sleep(800);
  const shown = await limitSlider(page).count();
  expect(run, shown === 1, "picking Custom shows the Custom limit slider");
  if (!shown || !(await walkTo(run, press, "fpsCapCustom"))) return false;
  const start = await limitValue(page);
  await press("right");
  await sleep(200);
  expect(run, (await limitValue(page)) === start + 1, `one step right is 1 fps (${start} to ${await limitValue(page)})`);
  const before = await limitValue(page);
  await hold("right", 1500);
  await sleep(300);
  const held = await limitValue(page);
  expect(run, held - before >= heldAtLeast, `holding right for 1.5 s moves at least ${heldAtLeast} (${before} to ${held})`);
  for (let i = 0; i < 80; i++) {
    const v = await limitValue(page);
    if (v === LIMIT) break;
    const far = Math.abs(v - LIMIT) > 20;
    if (far) await hold(v > LIMIT ? "left" : "right", 500);
    else await press(v > LIMIT ? "left" : "right");
    await sleep(150);
  }
  await shot(run, "settings");
  expect(run, (await limitValue(page)) === LIMIT, `the slider reaches ${LIMIT} (at ${await limitValue(page)})`);
  return true;
}
/** Out of Settings, onto the track, and the frame rate the game itself reports there */
async function limitHeld(run, close, limit) {
  const { page } = run;
  const saved = (await settingsSaved(page)).graphics?.fpsCap;
  expect(run, saved === limit, `the limit is saved (${saved})`);
  await close();
  await sleep(1500);
  await drive(page);
  // Two of the report's 10 s lines: the last one is all driving
  await sleep(22000);
  const fps = await page.evaluate(() => window.__lcPerfReport?.rows.at(-1)?.fps ?? null);
  expect(run, fps !== null && Math.abs(fps - limit) <= 3, `driving draws ${fps === null ? "?" : fps.toFixed(1)} fps under a limit of ${limit}`);
  await shot(run, "driving");
}

const KEY = { up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", ok: "Enter", back: "Escape" };
const BUTTON = { ok: 0, back: 1, up: 12, down: 13, left: 14, right: 15 };
/** A standard pad the page reads as plugged in; `__padSet(button, down)` presses it */
function fakePad() {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false }));
  const pad = { id: "Xbox 360 Controller (XInput STANDARD GAMEPAD)", index: 0, connected: true, mapping: "standard", axes: [0, 0, 0, 0], buttons, timestamp: 0 };
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => [pad, null, null, null] });
  window.__padSet = (i, down) => {
    buttons[i] = { pressed: down, value: down ? 1 : 0, touched: down };
    pad.timestamp = performance.now();
  };
  addEventListener("load", () => {
    const e = new Event("gamepadconnected");
    Object.defineProperty(e, "gamepad", { value: pad });
    dispatchEvent(e);
  });
}

const PERF = { query: "&perf=1&gputimer=off" };
const PHONE = {
  viewport: { width: 844, height: 390 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
  userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
};

const CHECKS = {
  mirror: {
    open: { settings: { hud: { virtualMirror: "always" } } },
    async run(run) {
      const { page } = run;
      await drive(page);
      await throttle(page, 4000);
      await sleep(1500);
      // virtualMirrorRect (src/lib/render/virtual-mirror.ts), its middle part, clear of the frame
      const w = Math.round(Math.min(460, Math.max(260, 1280 * 0.26)));
      const rect = { x: Math.round((1280 - w) / 2) + 20, y: 22, width: w - 40, height: 40 };
      await shot(run, "on-whole");
      const on = await pictureStats(page, await shot(run, "on", rect));
      await page.evaluate(() => window.__lcSim.patchSettings((p) => ({ ...p, hud: { ...p.hud, virtualMirror: "off" } })));
      await sleep(1500);
      const off = await pictureStats(page, await shot(run, "off", rect));
      expect(run, on.mean > 8 && on.spread > 3, `the mirror has a picture (mean ${on.mean}, spread ${on.spread})`);
      expect(run, Math.abs(on.mean - off.mean) + Math.abs(on.spread - off.spread) > 4, `turning it off changes that place (off: mean ${off.mean}, spread ${off.spread})`);
    },
  },
  replay: {
    async run(run) {
      const { page } = run;
      await openReplay(run);
      await lit(run, "1");
      // It opens paused
      await page.keyboard.press("Space");
      await sleep(500);
      const a = await shot(run, "moving-a");
      await sleep(1500);
      const b = await shot(run, "moving-b");
      expect(run, !a.equals(b), "the picture changes while it plays");
      const camera = button(page, /replay camera angle/i);
      await camera.click({ timeout: 15000 });
      const cameras = await page.getByRole("option").count();
      expect(run, cameras > 1, `${cameras} cameras offered`);
      await camera.click();
      for (let i = 0; i < cameras; i++) {
        await camera.click({ timeout: 15000 });
        await page.getByRole("option").nth(i).click({ timeout: 15000 });
        await sleep(2000);
        await lit(run, `camera-${i + 1}`);
      }
      await button(page, /\bexit$/i).click({ timeout: 15000 });
      await sleep(3000);
      await lit(run, "after-exit");
    },
  },
  clip: {
    async run(run) {
      const { page } = run;
      await openReplay(run);
      await sleep(3000);
      await button(page, /export clip|save replay up to this point/i).click({ timeout: 15000 });
      await sleep(1500);
      await shot(run, "dialog");
      await page.getByRole("button", { name: "Export", exact: true }).click({ timeout: 30000 });
      await page.getByText(/clip ready/i).waitFor({ timeout: 300000 });
      const download = page.waitForEvent("download", { timeout: 60000 });
      await page.getByRole("button", { name: "Save", exact: true }).click();
      const file = await download;
      const path = join(run.dir, `${run.preset}-${file.suggestedFilename()}`);
      await file.saveAs(path);
      const bytes = readFileSync(path).length;
      expect(run, bytes > 100_000, `a clip is saved (${(bytes / 1048576).toFixed(1)} MB)`);
      // A frame from its middle, where ffmpeg is installed
      try {
        const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]).toString().trim());
        const frame = join(run.dir, `${run.preset}-frame.png`);
        execFileSync("ffmpeg", ["-v", "error", "-y", "-ss", String(seconds / 2 || 0), "-i", path, "-frames:v", "1", frame]);
        const s = await pictureStats(page, readFileSync(frame));
        expect(run, s.mean > 12 && s.spread > 5, `its middle frame has a picture (${seconds.toFixed(1)} s, mean ${s.mean}, spread ${s.spread})`);
      } catch (e) {
        console.log(`  note ${run.check} ${run.preset}: no frame read from the clip (${String(e.message).split("\n")[0]})`);
      }
    },
  },
  still: {
    async run(run) {
      const { page } = run;
      await drive(page);
      await throttle(page, 5000);
      await still(run, "driving");
      await pause(page);
      await still(run, "paused");
      await button(page, /watch replay/i).click({ timeout: 15000 });
      await sleep(5000);
      await still(run, "replay");
    },
  },
  race: {
    async run(run) {
      const { page } = run;
      await drive(page);
      await pause(page);
      await button(page, /race the ai/i).click({ timeout: 15000 });
      await sleep(1500);
      // Not "Restart race"
      await button(page, /^start race$/i).click({ timeout: 15000 });
      const phase = () => page.evaluate(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase ?? null);
      await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase === "lights", null, { timeout: 120000, polling: 250 });
      // Where Start race left the menu open (it closes it since fix/start-race-closes-menu)
      await sleep(500);
      const resume = page.getByRole("button", { name: /^resume/i });
      if (await resume.count()) await resume.first().click({ timeout: 15000 });
      for (let i = 0; i < 12; i++) {
        await sleep(800);
        await shot(run, `start-${String(i).padStart(2, "0")}`);
      }
      await page.waitForFunction(() => window.__lcSim.session.getSnapshot().telemetry?.race?.phase !== "lights", null, { timeout: 60000, polling: 250 }).catch(() => {});
      expect(run, (await phase()) !== "lights", `the lights go out (race phase ${await phase()})`);
      await page.keyboard.down("KeyW");
      for (let i = 0; i < 18; i++) {
        await sleep(800);
        await shot(run, `away-${String(i).padStart(2, "0")}`);
      }
      await page.keyboard.up("KeyW");
      await lit(run, "end");
      // Brake lights: another car followed from behind in the replay, from the start (its BRK bar says when it brakes)
      await pause(page);
      await button(page, /watch replay/i).click({ timeout: 15000 });
      await sleep(3000);
      for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowLeft");
      await button(page, /next car/i).click({ timeout: 15000 });
      await button(page, /replay camera angle/i).click({ timeout: 15000 });
      await page.getByRole("option", { name: /chase/i }).first().click({ timeout: 15000 });
      // The controls lie over the car's lamps
      await button(page, /hide replay controls/i).click({ timeout: 15000 });
      await page.keyboard.press("Space");
      for (let i = 0; i < 36; i++) {
        await sleep(700);
        await shot(run, `followed-${String(i).padStart(2, "0")}`);
      }
      await lit(run, "followed-end");
    },
  },
  lamps: {
    // The player's own car from behind, coasting and then braking
    open: { settings: { camera: "chase" } },
    async run(run) {
      const { page } = run;
      await drive(page);
      await throttle(page, 5000);
      await sleep(500);
      await shot(run, "coasting");
      await page.keyboard.down("KeyS");
      await sleep(400);
      await shot(run, "braking");
      await page.keyboard.up("KeyS");
      await lit(run, "after");
    },
  },
  "fps-keys": {
    open: PERF,
    async run(run) {
      const { page } = run;
      const press = (k) => page.keyboard.press(KEY[k]);
      // Repeated keydowns are what a held key sends (the second and later carry `repeat`)
      const hold = async (k, ms) => {
        for (let t = 0; t < ms; t += 60) {
          await page.keyboard.down(KEY[k]);
          await sleep(60);
        }
        await page.keyboard.up(KEY[k]);
      };
      // A held key speeds up
      if (!(await limitByNav(run, press, hold, 15))) return;
      await limitHeld(run, () => backOut(page, press), LIMIT);
    },
  },
  "fps-pad": {
    open: { ...PERF, init: fakePad },
    async run(run) {
      const { page } = run;
      const set = (k, down) => page.evaluate(([i, d]) => window.__padSet(i, d), [BUTTON[k], down]);
      const hold = async (k, ms) => {
        await set(k, true);
        await sleep(ms);
        await set(k, false);
      };
      const press = (k) => hold(k, 90).then(() => sleep(90));
      // A held direction speeds up, as a held key does
      if (!(await limitByNav(run, press, hold, 15))) return;
      await limitHeld(run, () => backOut(page, press), LIMIT);
    },
  },
  "fps-touch": {
    open: { ...PERF, context: PHONE },
    async run(run) {
      const { page } = run;
      await button(page, /^settings/i).tap({ timeout: 15000 });
      await page.getByRole("tab", { name: /display/i }).first().tap({ timeout: 15000 });
      await sleep(800);
      await page.locator('[data-setting-row="fpsCap"] [aria-haspopup="listbox"]').tap({ timeout: 15000 });
      await page.getByRole("option", { name: /custom/i }).tap({ timeout: 15000 });
      await sleep(800);
      const slider = limitSlider(page);
      expect(run, (await slider.count()) === 1, "picking Custom shows the Custom limit slider");
      await slider.scrollIntoViewIfNeeded();
      const box = await slider.boundingBox();
      const [min, max] = [Number(await slider.getAttribute("min")), Number(await slider.getAttribute("max"))];
      const at = (v) => ({ x: box.x + 10 + (box.width - 20) * ((v - min) / (max - min)), y: box.y + box.height / 2 });
      const tap = at(120);
      await page.touchscreen.tap(tap.x, tap.y);
      await sleep(600);
      const tapped = await limitValue(page);
      expect(run, Math.abs(tapped - 120) <= 8, `a tap on the track sets about 120 (${tapped})`);
      // The track must not have moved with that first change
      const after = await slider.boundingBox();
      expect(run, Math.abs(after.x - box.x) < 2 && Math.abs(after.y - box.y) < 2 && Math.abs(after.width - box.width) < 16, `the track stays put (${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)} px to ${Math.round(after.x)},${Math.round(after.y)} ${Math.round(after.width)} px)`);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, p) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: p ? [p] : [] });
      const [from, to] = [at(tapped), at(LIMIT)];
      await touch("touchStart", from);
      for (let i = 1; i <= 20; i++) {
        await touch("touchMove", { x: from.x + ((to.x - from.x) * i) / 20, y: from.y });
        await sleep(30);
      }
      await touch("touchEnd");
      await sleep(600);
      const dragged = await limitValue(page);
      expect(run, Math.abs(dragged - LIMIT) <= 8, `a drag sets about ${LIMIT} (${dragged})`);
      await shot(run, "settings");
      // The finger lands within a few fps: the game has to hold whatever the slider says
      await limitHeld(run, () => settingsDialog(page).getByRole("button", { name: /^close/i }).first().tap(), dragged);
    },
  },
};

const picked = named.length ? named : Object.keys(CHECKS);
for (const check of picked) {
  if (!CHECKS[check]) {
    console.error(`unknown check ${check}: ${Object.keys(CHECKS).join(" ")}`);
    process.exit(2);
  }
}
for (const check of picked) {
  const dir = join(OUT, check);
  mkdirSync(dir, { recursive: true });
  for (const preset of PRESETS) {
    const browser = await launch(base);
    const run = { check, preset, dir };
    let errors = [];
    try {
      const game = await openGame(browser, base, preset, CHECKS[check].open);
      errors = game.errors;
      run.page = game.page;
      await CHECKS[check].run(run);
    } catch (e) {
      expect(run, false, String(e.message ?? e).split("\n")[0]);
      if (run.page) await shot(run, "failed").catch(() => {});
    }
    if (run.page) expect(run, errors.length === 0, errors.length ? `${errors.length} console errors, first: ${errors[0]}` : "no console errors");
    await browser.close();
  }
}
console.log(`${failed ? `${failed} FAILED` : "all passed"}; pictures in ${OUT}`);
process.exit(failed ? 1 : 0);
