/**
 * The Very Low graphics preset (render/graphics-preset.ts): Low drawn straight to the screen. Everything Low has off is
 * off, it draws straight only with one view (three screens and a headset keep Low's chain), an older reader falls back,
 * and the choice survives the save, the Save-all file and account sync.
 *
 * Run: node --import tsx scripts/verify/verify-very-low.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { GRAPHICS_QUALITIES, presetName, renderQuality, straightToScreen } from "../../src/lib/render/graphics-preset";
import { ladderFor, pixelRatioCap, planAt, presetPlan, spatialUpscaleFor, weakGpuStartLevel } from "../../src/lib/render/adaptive-quality";
import { drawnGraphics } from "../../src/lib/render/drawn-graphics";
import { headlightSpotCountFor } from "../../src/lib/render/car-headlights";
import { MAX_BEAMS } from "../../src/lib/render/opponent-beams";
import { WET_BEAMS_BY_QUALITY, WET_LAMPS_BY_QUALITY } from "../../src/lib/render/wet-road-lamps";
import { rainStreakCountFor, RAIN_STREAK_BUDGET } from "../../src/lib/render/rain-fx";
import { WINDSCREEN_DROP_BUDGET } from "../../src/lib/render/windscreen-water";
import { autoMaxVisibleCars } from "../../src/lib/render/visible-cars";
import { chaseOutsideMirrors } from "../../src/lib/render/camera-modes";
import { createStraightPostFx } from "../../src/lib/render/straight-post";
import {
  carMirrorsOn,
  DEFAULT_PLAYER_SETTINGS,
  loadPlayerSettings,
  parsePlayerSettings,
  savePlayerSettings,
} from "../../src/lib/settings/player-settings";
import { SETTINGS_KEY, SETTINGS_SPLIT } from "../../src/lib/account/save-model";
import { applyProfileEntries, collectProfileEntries, profileFileBody, readProfileEntries } from "../../src/lib/net/profile-file";
import { USAGE_EXTRAS } from "../../src/lib/net/usage-modes";

let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `  ${detail}`}`);
  if (!ok) failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** The same fields and values, in any order */
const alike = (a: object, b: object) => same(Object.entries(a).sort(), Object.entries(b).sort());
/** What Very Low draws less of than Low, and the automatic quality's rungs that do the same */
const LESS = { leanCars: true, leanTrackside: true, halfMirrors: true, farCars: true, shortScenery: true };
const TAKEN = ["mirrors", "farCars", "scenery"];

// ---- the helpers
check("five presets, Very Low first", same(GRAPHICS_QUALITIES, ["verylow", "low", "medium", "high", "ultra"]));
check("Very Low draws Low, Ultra draws High, the rest themselves", same(GRAPHICS_QUALITIES.map(renderQuality), ["low", "low", "medium", "high", "high"]));
check("reports name it Very Low", presetName("verylow") === "Very Low" && presetName("low") === "Low");
check("only Very Low draws straight to the screen", GRAPHICS_QUALITIES.filter((q) => straightToScreen(q)).join() === "verylow");
check("with three screens it keeps Low's chain", !straightToScreen("verylow", { triple: true }));
check("in a headset it keeps Low's chain", !straightToScreen("verylow", { headset: true }));

// ---- everything Low has off is off
for (const touch of [false, true]) {
  for (const extra of [{}, { sharpLow: true }, { sharpen: true }, { weakGpu: true }]) {
    for (const scale of [0.5, 1, 1.3]) {
      const opts = { touch, ...extra };
      const tag = `${touch ? "touch" : "desktop"} ${JSON.stringify(extra)} x${scale}`;
      const low = presetPlan("low", scale, opts);
      const very = presetPlan("verylow", scale, opts);
      // Low's plan with the levers that leave less on screen, and a ladder without the rungs it has taken already
      check(`plan as Low's but for what it draws less of: ${tag}`, alike(very, { ...low, ...LESS }), JSON.stringify(very));
      const rungs = ladderFor("low", scale, opts).map((r) => r.id).filter((id) => !TAKEN.includes(id));
      check(`automatic quality's ladder as Low's without those rungs: ${tag}`, same(ladderFor("verylow", scale, opts).map((r) => r.id), rungs), ladderFor("verylow", scale, opts).map((r) => r.id).join());
      check(`a weak GPU's start as Low's: ${tag}`, weakGpuStartLevel("verylow", scale, opts) === weakGpuStartLevel("low", scale, opts));
    }
  }
}
const plan = presetPlan("verylow", 1, { touch: false });
check("no reflections, MSAA target, bloom, shadows, occlusion or soft shadows", !plan.reflections && !plan.msaa && !plan.bloom && plan.shadows === "off" && !plan.ao && !plan.softShadows);
check("1x pixel ratio and no EASU", pixelRatioCap(plan) === 1 && !spatialUpscaleFor(plan, false));
check("car mirrors off by default, a player's On kept", !carMirrorsOn({ quality: "verylow", carMirrors: null }) && carMirrorsOn({ quality: "verylow", carMirrors: true }));
const rainNight = { timeOfDay: "night", weather: "rain" } as unknown as Parameters<typeof headlightSpotCountFor>[0];
check("headlights as Low's", headlightSpotCountFor(rainNight, "verylow") === headlightSpotCountFor(rainNight, "low"));
check("the other cars' beams and the wet road's lamps as Low's", MAX_BEAMS.verylow === MAX_BEAMS.low && WET_LAMPS_BY_QUALITY.verylow === WET_LAMPS_BY_QUALITY.low && WET_BEAMS_BY_QUALITY.verylow === WET_BEAMS_BY_QUALITY.low);
check("rain streaks and drops on the glass as Low's", RAIN_STREAK_BUDGET.verylow === RAIN_STREAK_BUDGET.low && rainStreakCountFor(1, "verylow") === rainStreakCountFor(1, "low") && WINDSCREEN_DROP_BUDGET.verylow === WINDSCREEN_DROP_BUDGET.low);
check("max visible cars as Low's", autoMaxVisibleCars("verylow", false) === autoMaxVisibleCars("low", false) && autoMaxVisibleCars("verylow", true) === autoMaxVisibleCars("low", true));
check("no outside mirrors in chase", !chaseOutsideMirrors("verylow"));

// The session's copy of the settings calls Very Low "low": it says the rest through the plan's options
check("Low with `lowest` plans as Very Low", alike(presetPlan("low", 1, { lowest: true }), presetPlan("verylow", 1)) && alike(presetPlan("low", 1, { lowest: false }), presetPlan("low", 1)));
check("its ladder too", same(ladderFor("low", 1, { lowest: true }).map((r) => r.id), ladderFor("verylow", 1).map((r) => r.id)));

// ---- one object says what is drawn (drawn-graphics.ts)
const features = (q: (typeof GRAPHICS_QUALITIES)[number], touch = false, level = 0) =>
  drawnGraphics(q, level ? planAt(q, 1, level, { touch }) : presetPlan(q, 1, { touch }), { touch, straight: straightToScreen(q) });
for (const touch of [false, true]) {
  const { straight: veryStraight, ...very } = features("verylow", touch);
  const { straight: lowStraight, ...low } = features("low", touch);
  check(`Very Low draws Low's features with less of them (${touch ? "touch" : "desktop"})`, alike(very, { ...low, ...LESS }) && veryStraight && !lowStraight);
}
const table = GRAPHICS_QUALITIES.map((q) => {
  const f = features(q);
  return `${q}: ${f.lightLevel} ${f.crowdTier} ${f.reflectionLevel} ${f.coveredPlaces} ${f.trackState} ${f.chaseMirrors} ${f.shadowTwins}`;
});
check(
  "each preset's features are what its name drew",
  same(table, [
    "verylow: low off off off off false false",
    "low: low off off off off false false",
    "medium: medium medium medium on high false true",
    "high: high high high on high true true",
    "ultra: ultra ultra high on ultra true true",
  ]),
  table.join(" | ")
);
const floor = features("high", false, 99);
check("what automatic quality lowers is gone from the object too", floor.reflectionLevel === "off" && floor.crowdTier === "off" && floor.shadows === "half");

// ---- reading, saving, sync
const parsed = (quality: unknown) => parsePlayerSettings({ ...structuredClone(DEFAULT_PLAYER_SETTINGS), graphics: { ...DEFAULT_PLAYER_SETTINGS.graphics, quality } }).graphics.quality;
check("the save's verylow is read", parsed("verylow") === "verylow");
// An older copy reads the preset with the same rule over its own list: a name it doesn't know is its device's default
check("a preset a reader doesn't know falls back to the default, quietly", parsed("ultralow") === DEFAULT_PLAYER_SETTINGS.graphics.quality);

const memory = () => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
  };
};
const store = memory();
Object.assign(globalThis, { localStorage: store });
savePlayerSettings({ ...DEFAULT_PLAYER_SETTINGS, graphics: { ...DEFAULT_PLAYER_SETTINGS.graphics, quality: "verylow" } });
check("the choice survives save and load", loadPlayerSettings().graphics.quality === "verylow");
const file = profileFileBody(collectProfileEntries(store), "driver", undefined, null);
const other = memory();
const entries = readProfileEntries(JSON.parse(JSON.stringify(file)).entries);
check("the Save-all file carries it", entries !== null && applyProfileEntries(other, entries) && JSON.parse(other.getItem(SETTINGS_KEY) ?? "{}").graphics?.quality === "verylow");
check("account sync leaves graphics with the device", SETTINGS_SPLIT.graphics === "device");

check("usage counts it", (USAGE_EXTRAS.quality as readonly string[]).includes("verylow") && (USAGE_EXTRAS.fps_quality as readonly string[]).includes("verylow_60_90"));

// ---- the straight drawing
const calls: string[] = [];
const fake = {
  autoClear: true,
  setRenderTarget: (t: unknown) => void calls.push(`target ${t}`),
  clear: () => void calls.push("clear"),
  render: () => void calls.push("render"),
  setSize: () => {},
  getDrawingBufferSize: (v: THREE.Vector2) => v.set(640, 360),
  getContextAttributes: () => ({ antialias: true }),
};
const threes = () => [THREE.ShaderChunk.opaque_fragment, THREE.ShaderChunk.tonemapping_fragment, THREE.ShaderChunk.fog_fragment];
const asThreeHasThem = threes();
const straight = createStraightPostFx(fake as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.PerspectiveCamera());
let passSize = "";
straight.addScenePass({ renderOnScreen: () => void calls.push("glass"), setSize: (w: number, h: number) => (passSize = `${w}x${h}`) } as never);
straight.render(0.016);
check("one draw to the canvas, the rain on the glass over it", calls.join() === "target null,clear,render,glass", calls.join());
straight.setSize(320, 180);
check("the glass pass takes the canvas's size", passSize === "640x360", passSize);
check("the canvas's anti-aliasing stands in for the chain's", straight.multisampled === true);
check("no target for the loading's compiles to stand in for", straight.composer.inputBuffer === null);
// As the composer's addPass: without the renderer the water never drew its drop map, and the windscreen stayed dry
const given: { renderer?: unknown; renderOnScreen(): void; setSize(): void } = { renderOnScreen: () => {}, setSize: () => {} };
straight.addScenePass(given as never);
check("a pass drawn on the screen is handed the renderer", given.renderer === fake);
// Tinted glass blends in the canvas's encoded values: the car's glass is marked for its own alpha, nothing else
const car = new THREE.Group();
const material = (name: string, opacity: number) => Object.assign(new THREE.MeshPhysicalMaterial({ transparent: true, opacity }), { name });
const glasses = [material("car_windows_Glass_In", 0.35), material("EXT_Glass", 0.3), material("Glass_Sticker_banner", 0.5), material("smoke", 0.5), material("EXT_Glass_clear", 0)];
for (const m of glasses) car.add(new THREE.Mesh(new THREE.BufferGeometry(), m));
straight.setCarRoot?.(car);
straight.render(0.016);
check("the car's tinted glass is marked, stickers and the rest are not", glasses.map((m) => m.defines?.LC_STRAIGHT_GLASS === "").join() === "true,true,false,false,false", glasses.map((m) => String(m.defines?.LC_STRAIGHT_GLASS)).join());
const chunks = THREE.ShaderChunk;
check("on the canvas the fog goes in ahead of the tone mapping, in linear light", /#define LC_FOGGED[\s\S]*sRGBTransferEOTF\( vec4\( fogColor[\s\S]*toneMapping\( gl_FragColor\.rgb \)/.test(chunks.tonemapping_fragment));
check("...and three's own fog stands aside there only", /#ifndef LC_FOGGED\s+#ifdef USE_FOG[\s\S]*#endif/.test(chunks.fog_fragment));
check("the glass's alpha is eased only where the material tone maps", /#if defined\( TONE_MAPPING \) && defined\( LC_STRAIGHT_GLASS \)/.test(THREE.ShaderChunk.opaque_fragment));
// Nothing of Very Low outlives it (a headset after a switch drew with the patch)
const patched = threes().join();
const second = createStraightPostFx(fake as unknown as THREE.WebGLRenderer, new THREE.Scene(), new THREE.PerspectiveCamera());
check("a second view patches nothing twice", threes().join() === patched);
straight.dispose();
straight.dispose();
check("still patched while the other view lives", threes().join() === patched);
check("the car's glass goes back to plain with its view", glasses.every((m) => m.defines?.LC_STRAIGHT_GLASS === undefined));
second.dispose();
check("the chunks are back as three had them with the last view", threes().every((c, i) => c === asThreeHasThem[i]));

// ---- the wiring
const read = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");
const session = read("src/lib/drive-session.ts");
check("the session draws a copy that says Low", /s\.graphics\.quality === "verylow" \? "low"/.test(session));
check("and tells the plan it is Very Low", /lowest: presetChoice === "verylow",/.test(session));
// The context settings in order: a headset's own context, the low-latency canvas, the renderer
const antialias = [...session.matchAll(/^\s*antialias: (.*),$/gm)].map((m) => m[1]).join();
check("Very Low's canvas has no anti-aliasing, as Low's", antialias === "true,false,headset", antialias);
check("?bare's has none either, on WebGL or WebGPU", !/antialias: [^,\n]*(direct|straight|bare)/i.test(session) && /antialias: false,/.test(read("src/lib/render/webgpu-renderer.ts")));
check("a headset keeps its anti-aliasing", /antialias: true,[^}]*xrCompatible: true/.test(session) && /antialias: headset,/.test(session));
check("no physical sky or depth prepass when straight", /&& !direct && !gentle/.test(session) && /!bare && !direct && !tightMemory/.test(session));
check("the virtual mirror still works (only ?bare strips the off-screen views)", /const offscreenBare = bareRequested\(\);/.test(session));
const sim = read("src/components/LibreCorsaSimulator.tsx");
check("a change to or from it rebuilds the session, held while in the car", /straightWanted\(next\) !== s\.straight/.test(sim) && /straight: straightChoice,/.test(sim));
for (const shader of ["src/lib/render/headlight-cones.ts", "src/lib/render/tyre-spray.ts", "src/lib/render/rain-fx.ts", "src/lib/sim/visual-fx.ts", "src/lib/render/windscreen-water.ts"]) {
  check(`tone mapped and sRGB on the canvas: ${shader.split("/").pop()}`, /#include <tonemapping_fragment>\s*\n\s*#include <colorspace_fragment>/.test(read(shader)));
}
// Rain, spray and smoke blend after tone mapping on the canvas: they take more alpha there, or Very Low sees through them
for (const shader of ["src/lib/render/rain-fx.ts", "src/lib/render/tyre-spray.ts", "src/lib/sim/visual-fx.ts"]) {
  check(`no thinner straight to the screen: ${shader.split("/").pop()}`, /#ifdef TONE_MAPPING\s+a = 1\.0 - pow\(1\.0 - a, [12]\.5\);\s+#endif/.test(read(shader)));
}

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall Very Low checks passed");
