/**
 * The photographs on the menu's choice tiles (public/menu/): the driving assists, the starting cameras, the weathers and
 * the hours of the day, taken in the game itself. One car, and one place for each set where the light allows, so two
 * tiles differ by what the choice changes. Take them again when the look of the game changes.
 *
 * They ship with the repository, so they show only what may be shared from it: the LC-GT3 on the Nürburgring
 * Nordschleife, from librecorsa/lc-gt3 and librecorsa/nordschleife (CREDITS.md, "Menu pictures").
 * To run it, put those repositories' files in public/cars/lc-gt3-r3/ and public/tracks/nordschleife/ (gitignored, for the
 * capture only) and start the game with NEXT_PUBLIC_HOSTED_CONTENT=1 NEXT_PUBLIC_HOSTED_ALLOW=lc-gt3,nordschleife.
 *
 * Usage: node scripts/render/menu-shots.mjs [name ...]     (`weather` takes them all, `time-dusk` one)
 *
 * Env:
 *   BASE      a running copy of the game that has both (default http://localhost:3000)
 *   QUALITY   the graphics preset (default ultra)
 *   FRAMES    frames drawn before each picture, for the clouds and the anti-aliasing to settle (default 60)
 *   SCALE     device pixels per pixel of the 960 x 540 page (default 1.5)
 *   ARGS      more browser arguments, space separated
 *   CHROME, HEADLESS   as in very-low-harness.mjs
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

process.env.CAR = "lc-gt3";
process.env.TRACK = "nordschleife";
const { launch, openGame } = await import("./very-low-harness.mjs");

const BASE = process.env.BASE ?? "http://localhost:3000";
const QUALITY = process.env.QUALITY ?? "ultra";
const FRAMES = Number(process.env.FRAMES ?? 60);
const OUT = "public/menu";
/** What a tile shows at most, twice over (OptionTile's `lg` picture) */
const SIZE = { width: 720, height: 405 };

/**
 * The weathers: the car coming towards the camera under open sky, the camera in its headlights' beams (a wet road mirrors
 * only those)
 */
const TOWARDS = { s: 13300, from: [10, -1.7, 0.75], to: [-3, 0.4, 1.1] };
/** The hours: the same place from above and behind, for the shadows on the road and the light the headlights throw */
const BEHIND = { s: 13300, from: [-9.5, 1.2, 4.2], to: [16, 0, 0.6] };
/** Golden hour alone is on the long straight: there the low sun is behind the camera, at the other place behind the trees */
const LOW_SUN = { s: 17700 };
const CLEAR = { weather: "clear", timeOfDay: "afternoon" };

/**
 * `side`: the car, metres right of the middle. `from` and `to`: the camera and what it looks at, as [metres along the
 * circuit from the car, metres right of the middle, metres up]
 */
const SHOTS = [
  // Beginner and Intermediate have the racing line, Sim has the road alone
  { name: "assist-beginner", s: 14395, side: -2.8, from: [-10, -1.2, 4.6], to: [16, -0.5, 0], racingLine: true, conditions: CLEAR },
  { name: "assist-intermediate", s: 14395, side: -2.8, from: [-6.6, -1.4, 1.9], to: [14, -0.8, 0.6], racingLine: true, conditions: CLEAR },
  { name: "assist-sim", s: 14395, from: [8, -2.6, 0.7], to: [-3, 0, 0.8], conditions: CLEAR },
  ...["cockpit", "tv_pod", "chase"].map((camera) => ({ name: `camera-${camera}`, s: 13300, camera, conditions: CLEAR })),
  ...["clear", "overcast", "light_rain", "heavy_rain", "drying"].map((weather) => ({ name: `weather-${weather}`, ...TOWARDS, conditions: { weather, timeOfDay: "midday" } })),
  ...["dawn", "morning", "noon", "midday", "afternoon", "golden_hour", "dusk", "night"].map((timeOfDay) => ({ name: `time-${timeOfDay}`, ...BEHIND, ...(timeOfDay === "golden_hour" ? LOW_SUN : {}), conditions: { weather: "clear", timeOfDay } })),
];

/** Weather that changes: its picture is two of the others, side by side */
const DYNAMIC = { name: "weather-dynamic", left: "weather-clear", right: "weather-heavy_rain" };

const wanted = process.argv.slice(2);
const isWanted = ({ name }) => !wanted.length || wanted.some((w) => name === w || name.startsWith(`${w}-`));
// The split picture needs its two halves
const shots = SHOTS.filter((shot) => isWanted(shot) || (isWanted(DYNAMIC) && [DYNAMIC.left, DYNAMIC.right].includes(shot.name)));
if (!shots.length) throw new Error(`no such picture: ${wanted.join(" ")}`);
mkdirSync(OUT, { recursive: true });

/** In the page: the settings the picture is about, and the car put at its place */
function setUp({ s, side = 0, camera, racingLine = false, conditions }) {
  const sim = window.__lcSim;
  sim.patchSettings((p) => ({ ...p, racingLine, camera: camera ?? p.camera, conditions: { ...p.conditions, timeScale: 0, ...conditions } }));
  window.__lcTeleport(s, side);
  if (camera) sim.session.setCameraOverride(null);
}

/** In the page: the free camera at `from`, looking at `to`, both along the circuit from where the car stands */
function lookFrom({ from, to }) {
  const track = window.__lcTrackSamples();
  const car = window.__lcV4.drawn();
  const near = track.reduce((best, p, i) => (Math.hypot(p[0] - car.x, p[2] - car.z) < Math.hypot(track[best][0] - car.x, track[best][2] - car.z) ? i : best), 0);
  const at = ([along, side, up]) => {
    // On from sample to sample until the metres are used up, then the rest of the way to the next one
    const step = Math.sign(along) || 1;
    const next = (i) => (i + step + track.length) % track.length;
    let i = near;
    let left = Math.abs(along);
    let gap = Math.hypot(track[next(i)][0] - track[i][0], track[next(i)][2] - track[i][2]);
    while (left > gap) {
      left -= gap;
      i = next(i);
      gap = Math.hypot(track[next(i)][0] - track[i][0], track[next(i)][2] - track[i][2]);
    }
    const [a, b, t] = [track[i], track[next(i)], left / gap];
    const mix = (k) => a[k] + (b[k] - a[k]) * t;
    const [x, z] = [mix(0) + mix(3) * side, mix(2) + mix(4) * side];
    return [x, (window.__lcGroundAt(x, z)?.height ?? mix(1)) + up, z];
  };
  window.__lcPlaceCamera(...at(from), ...at(to));
}

/** In the page: `n` more frames drawn */
const drawn = (page, n) => page.evaluate((left) => new Promise((done) => {
  const frame = () => (left-- > 0 ? requestAnimationFrame(frame) : done());
  frame();
}), n);

const browser = await launch(BASE, (process.env.ARGS ?? "").split(" ").filter(Boolean));
try {
  const { page, errors } = await openGame(browser, BASE, QUALITY, { context: { viewport: { width: 960, height: 540 }, deviceScaleFactor: Number(process.env.SCALE ?? 1.5) } });
  await page.getByRole("button", { name: /^drive\b/i }).first().click({ timeout: 60000 });
  await page.waitForFunction(() => window.__lcV4?.reads?.() && window.__lcSim.state().assetsReady, null, { timeout: 900000, polling: 1000 });
  // The picture alone: no HUD, no notices
  await page.addStyleTag({ content: "body * { visibility: hidden !important } canvas.menu-shot { visibility: visible !important }" });
  await page.evaluate(() => window.__lcRenderer.domElement.classList.add("menu-shot"));
  for (const shot of shots) {
    await page.evaluate(setUp, shot);
    await drawn(page, 4);
    // New weather or light: the drive stands still, with nothing drawn, until the lights' shaders are made
    await page.waitForFunction(() => {
      const { paused, preparingLights } = window.__lcSim.session.getSnapshot();
      return !paused && !preparingLights;
    }, null, { timeout: 600000, polling: 500 });
    // The game takes its own camera back as a drive begins, which can be after the first picture's was placed
    for (let tries = 0; ; tries++) {
      if (shot.from) await page.evaluate(lookFrom, shot);
      await drawn(page, FRAMES);
      const view = await page.evaluate(() => window.__lcSim.session.getSnapshot().cameraOverride);
      if (view === (shot.from ? "free" : null)) break;
      if (tries === 2) throw new Error(`${shot.name}: the camera didn't stay where it was put (${view})`);
    }
    const png = await page.screenshot({ timeout: 300000 });
    const { size } = await sharp(png).resize(SIZE).webp({ quality: 74, effort: 6 }).toFile(join(OUT, `${shot.name}.webp`));
    console.log(`${shot.name}: ${(size / 1024).toFixed(0)} KB (${QUALITY}, ${await page.evaluate(() => (window.__lcSim.state().webgpu ? "WebGPU" : "WebGL"))})`);
  }
  if (errors.length) console.warn(errors.join("\n"));
  if (isWanted(DYNAMIC)) {
    const { width, height } = SIZE;
    const slant = 40;
    const half = Buffer.from(`<svg width="${width}" height="${height}"><path d="M${width / 2 + slant} 0H${width}V${height}H${width / 2 - slant}Z"/></svg>`);
    const right = await sharp(join(OUT, `${DYNAMIC.right}.webp`)).ensureAlpha().composite([{ input: half, blend: "dest-in" }]).png().toBuffer();
    await sharp(join(OUT, `${DYNAMIC.left}.webp`)).composite([{ input: right }]).webp({ quality: 80, effort: 6 }).toFile(join(OUT, `${DYNAMIC.name}.webp`));
    console.log(DYNAMIC.name);
  }
} finally {
  await browser.close();
}
