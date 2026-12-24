/**
 * Custom graphics (render/custom-graphics.ts): the rows follow the preset until moved, change what their name says, are
 * saved beside the preset, and automatic quality still lowers them.
 *
 *   npx tsx scripts/verify/verify-custom-graphics.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CUSTOM_CHOICES, CUSTOM_ROWS, customInUse, presetRows, rowChoices, sanitizeCustom, withRow, type CustomGraphics } from "../../src/lib/render/custom-graphics";
import { ladderFor, planAt, presetPlan, type PlanOptions } from "../../src/lib/render/adaptive-quality";
import { drawnGraphics } from "../../src/lib/render/drawn-graphics";
import { graphicsLadderRestarts } from "../../src/lib/render/graphics-change";
import { GRAPHICS_QUALITIES, straightToScreen, type GraphicsQuality } from "../../src/lib/render/graphics-preset";
import { DEFAULT_PLAYER_SETTINGS, parsePlayerSettings } from "../../src/lib/settings/player-settings";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed++;
};
/** The same fields and values, in any order; an unset field is a false one */
const flat = (o: object) => JSON.stringify(Object.entries(o).filter(([, v]) => v !== undefined && v !== false).sort());

const drawn = (quality: GraphicsQuality, custom: CustomGraphics | null, touch = false, level = 0) => {
  const opts: PlanOptions = { touch, custom };
  const plan = level ? planAt(quality, 1, level, opts) : presetPlan(quality, 1, opts);
  return drawnGraphics(quality, plan, { touch, straight: straightToScreen(quality, {}, custom?.screenEffects), custom });
};

// ---- following the preset
for (const touch of [false, true]) {
  for (const quality of GRAPHICS_QUALITIES) {
    const tag = `${quality}, ${touch ? "touch" : "desktop"}`;
    const empty: CustomGraphics = { base: quality };
    check(`no row moved draws the preset: ${tag}`, flat(drawn(quality, empty, touch)) === flat(drawn(quality, null, touch)));
    const rows = presetRows(quality, touch);
    check(`each row's preset value is one the device offers: ${tag}`, CUSTOM_ROWS.every((r) => (rowChoices(r, touch) as readonly unknown[]).includes(rows[r])), JSON.stringify(rows));
    // Setting every row to what the preset has keeps what is drawn, row by row (trackside names a level, not a preset's levers)
    let custom: CustomGraphics = empty;
    for (const row of CUSTOM_ROWS) custom = withRow(custom, row, rows[row] as never, touch);
    check(`a row set to the preset's own value is not kept: ${tag}`, JSON.stringify(custom) === JSON.stringify(empty), JSON.stringify(custom));
  }
}

// ---- each row does what it says
const on = (rows: Partial<CustomGraphics>, base: GraphicsQuality = "medium", touch = false) => drawn(base, { base, ...rows }, touch);
check("screen effects off draws straight, with no smoothing, detailed sky or glow", (() => { const d = on({ screenEffects: false }, "high"); return d.straight && !d.msaa && !d.bloom && !d.ao && d.sky === "low"; })());
check("screen effects on gives Very Low the post chain", !on({ screenEffects: true }, "verylow").straight && straightToScreen("verylow"));
check("smoothing: 2x and 4x are MSAA, basic is not", on({ smoothing: "2x" }).msaa && on({ smoothing: "2x" }).samples === 2 && on({ smoothing: "4x" }, "low").samples === 4 && !on({ smoothing: "basic" }, "high").msaa);
check("no MSAA on a touch screen", !on({ smoothing: "4x" }, "medium", true).msaa);
check("shadows: off, hard, soft", on({ shadows: "off" }).shadows === "off" && on({ shadows: "hard" }, "low").shadows === "full" && !on({ shadows: "hard" }, "high").softShadows && on({ shadows: "soft" }, "low").softShadows === true);
check("cars cast their own shadow shapes wherever there are shadows", on({ shadows: "hard" }, "low").shadowTwins && !on({ shadows: "off" }).shadowTwins);
check("sky: the three levels", on({ sky: "simple" }, "high").sky === "low" && on({ sky: "real" }, "low").sky === "medium" && on({ sky: "clouds" }, "low").sky === "high");
check("reflections: off, medium, high", on({ reflections: "off" }).reflectionLevel === "off" && on({ reflections: "medium" }, "low").reflectionLevel === "medium" && on({ reflections: "high" }, "low").reflectionLevel === "high");
check("glow: nothing, shading alone, both", (() => { const [o, s, b] = (["off", "shading", "on"] as const).map((glow) => on({ glow }, "low")); return !o.ao && !o.bloom && s.ao === true && !s.bloom && b.ao === true && b.bloom; })());
check("crowds: off and on, on any preset", on({ crowds: false }, "high").crowdTier === "off" && on({ crowds: true }, "low").crowdTier !== "off");
check("trackside minimum leans the circuit, the others set their own level", (() => {
  const min = on({ trackside: "minimum" }, "high");
  const high = on({ trackside: "high" }, "low");
  return min.leanTrackside === true && min.shortScenery === true && min.surfaceLevel === "low" && !high.leanTrackside && high.surfaceLevel === "high" && high.sceneryLevel === "high";
})());
check("Very Low with a trackside of its own keeps its slower mirrors", (() => { const d = on({ trackside: "high" }, "verylow"); return d.halfMirrors === true && !d.leanTrackside; })());

// ---- automatic quality still lowers what the rows fill
const rich: CustomGraphics = { base: "low", shadows: "soft", reflections: "high", glow: "on" };
const rungs = ladderFor("low", 1, { touch: false, custom: rich });
check("the ladder has the rungs the rows call for", ["reflections", "msaa", "shadows"].every((id) => rungs.some((r) => r.id === id)), rungs.map((r) => r.id).join());
const lowest = drawn("low", rich, false, rungs.length);
check("at its lowest the rows' extras are gone", lowest.reflectionLevel === "off" && !lowest.bloom && !lowest.ao && lowest.shadows !== "full", JSON.stringify(lowest));

// ---- a running session takes a moved row on at once
const played = { quality: "medium", renderScale: 1, upscale: "balanced", autoQuality: true, sharpLow: false, autoQualityMinScale: 0.6 };
check("a moved row applies the plan again", graphicsLadderRestarts({ ...played, custom: null }, { ...played, custom: { base: "medium", shadows: "off" } }));
check("the same rows saved again do not", !graphicsLadderRestarts({ ...played, custom: { base: "medium" } }, { ...played, custom: { base: "medium" } }));

const sim = readFileSync(join(__dirname, "..", "..", "src/components/LibreCorsaSimulator.tsx"), "utf8");
check("moving Screen effects looks at rebuilding the session", /\[settingsHydrated, quality, screensMode, screenEffects, /.test(sim));

// ---- saving
const saved = { base: "medium", shadows: "off", crowds: false, sky: "purple", nonsense: 1 };
check("unknown rows and values are dropped", JSON.stringify(sanitizeCustom(saved, GRAPHICS_QUALITIES)) === JSON.stringify({ base: "medium", shadows: "off", crowds: false }));
check("no preset to stand on, no custom", sanitizeCustom({ base: "best", shadows: "off" }, GRAPHICS_QUALITIES) === null && sanitizeCustom(null, GRAPHICS_QUALITIES) === null);
const stored = parsePlayerSettings({ graphics: { quality: "medium", custom: { base: "medium", trackside: "minimum" } } });
check("saved beside the preset and read back", stored.graphics.quality === "medium" && stored.graphics.custom?.trackside === "minimum" && customInUse(stored.graphics) !== null);
check("an older save has none", parsePlayerSettings({ graphics: { quality: "high" } }).graphics.custom === null && DEFAULT_PLAYER_SETTINGS.graphics.custom === null);
check("another preset picked leaves the rows behind", customInUse({ quality: "low", custom: stored.graphics.custom }) === null);
check("every row has at least two values", CUSTOM_ROWS.every((r) => CUSTOM_CHOICES[r].length >= 2) && CUSTOM_ROWS.length === 8);

console.log(failed ? `\n${failed} custom graphics check(s) FAILED` : "\nall custom graphics checks passed");
process.exit(failed ? 1 : 0);
