/**
 * Graphics > Mirrors (#323): the car's own 3D mirrors on or off. The checks:
 *   - off by default on Low, on on Medium, High and Ultra; a headset keeps them unless the player turned them off
 *   - the switch stores a choice only where it differs from the preset's, so the player's choice stays put through
 *     preset changes and a Reset follows the preset again; old saves follow the preset
 *   - a disabled WingMirrors draws no rear view and puts the plain glass back; enabled it draws one
 *   - the AMG GT3 Evo's mirrors are overlays on a placeholder material: with Mirrors off that material is dark glass,
 *     not the export's near-white panel (#535)
 *   - the session gates the car mirrors' pass on the switch, the HUD mirror keeps its own setting, and the row is in
 *     Display > Graphics
 *
 *   npx tsx scripts/verify/verify-car-mirrors-switch.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import {
  carMirrorsByPreset,
  carMirrorsOn,
  DEFAULT_GRAPHICS_SETTINGS,
  DEFAULT_PLAYER_SETTINGS,
  parsePlayerSettings,
  withCarMirrors,
  type GraphicsQuality,
} from "../../src/lib/settings/player-settings";
import * as wingMirrorsModule from "../../src/lib/render/wing-mirrors";
import { WingMirrors } from "../../src/lib/render/wing-mirrors";
import { gt3MirrorPatches } from "../../src/lib/render/gt3-dash-display";
import { cleanPortedCarMaterial } from "../../src/lib/render/ported-car-materials";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}

// ---- The switch and its defaults
const g = (quality: GraphicsQuality, carMirrors: boolean | null = null) => ({ quality, carMirrors });
check("a new player follows the preset (null)", DEFAULT_GRAPHICS_SETTINGS.carMirrors === null && DEFAULT_PLAYER_SETTINGS.graphics.carMirrors === null);
check("Low: off by default", !carMirrorsOn(g("low")) && !carMirrorsByPreset("low"));
check("Medium, High, Ultra: on by default", (["medium", "high", "ultra"] as const).every((q) => carMirrorsOn(g(q)) && carMirrorsByPreset(q)));
check("in a headset Low keeps them (the only rear view)", carMirrorsOn(g("low"), true));
check("a player's Off holds in a headset too", !carMirrorsOn(g("low", false), true) && !carMirrorsOn(g("high", false), true));
check("an explicit choice beats the preset", carMirrorsOn(g("low", true)) && !carMirrorsOn(g("high", false)));

const lowOn = withCarMirrors(g("low"), true);
const highOff = withCarMirrors(g("high"), false);
check("turned on on Low: stored as on", lowOn.carMirrors === true);
check("turned off on High: stored as off", highOff.carMirrors === false);
check("set to the preset's own value: follows the preset (what Reset writes)", withCarMirrors(g("high", false), true).carMirrors === null && withCarMirrors(g("low", true), false).carMirrors === null);
// A preset change keeps the choice: the quality row writes only the quality
const lowOnThenHigh = { ...lowOn, quality: "high" as const };
const highOffThenLow = { ...highOff, quality: "low" as const };
check("a choice survives preset changes (on from Low into High and back)", carMirrorsOn(lowOnThenHigh) && carMirrorsOn({ ...lowOnThenHigh, quality: "low" }));
check("... and off from High down to Low and back up", !carMirrorsOn(highOffThenLow) && !carMirrorsOn({ ...highOffThenLow, quality: "ultra" }));
check("untouched, it follows the preset both ways", !carMirrorsOn({ ...g("high"), quality: "low" }) && carMirrorsOn({ ...g("low"), quality: "medium" }));

check("an old save (no switch) follows the preset", parsePlayerSettings({ graphics: { quality: "low" } }).graphics.carMirrors === null);
check("a saved choice loads", parsePlayerSettings({ graphics: { quality: "low", carMirrors: true } }).graphics.carMirrors === true &&
  parsePlayerSettings({ graphics: { quality: "high", carMirrors: false } }).graphics.carMirrors === false);
check("a broken value follows the preset", parsePlayerSettings({ graphics: { quality: "high", carMirrors: "yes" } }).graphics.carMirrors === null);

// ---- WingMirrors: disabled draws no rear view and shows the plain glass
function fakeRenderer() {
  let bound: THREE.RenderTarget | null = null;
  let renders = 0;
  const renderer = {
    extensions: { has: () => false },
    getRenderTarget: () => bound,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (bound = t),
    compile: () => new Set<THREE.Material>(),
    clear: () => {},
    render: () => void renders++,
    xr: { enabled: false },
    shadowMap: { enabled: false, autoUpdate: true, needsUpdate: false },
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, renders: () => renders };
}

const scene = new THREE.Scene();
const body = new THREE.Group();
body.name = "LC26_BODY";
const glassMaterials: THREE.Material[] = [];
for (const [name, x] of [["mirror_1", 0.6], ["mirror_2", -0.6]] as const) {
  const glass = new THREE.MeshStandardMaterial({ name });
  glassMaterials.push(glass);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.19, 0.053), glass);
  mesh.position.set(x, 0.75, 0.44);
  body.add(mesh);
}
scene.add(body);
const fake = fakeRenderer();
const mirrors = new WingMirrors(fake.renderer, scene, body, {});
const glassShown = () => {
  let plain = 0;
  body.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && glassMaterials.includes((o as THREE.Mesh).material as THREE.Material)) plain++;
  });
  return plain;
};
check("the test body has live mirrors", mirrors.found);
for (let i = 0; i < 6; i++) mirrors.update(true, false, body);
check("disabled (Mirrors off): no rear-view render, frame after frame", fake.renders() === 0, `${fake.renders()} render(s)`);
check("... and the glass is its own plain material", glassShown() === 2);
mirrors.update(true, true, body);
const afterOn = fake.renders();
check("enabled: the rear view renders", afterOn === 1, `${afterOn} render(s)`);
check("... on the live glass", glassShown() === 0);
mirrors.update(true, false, body);
mirrors.update(true, false, body);
check("switched off mid-drive: no more renders, plain glass again (not a frozen picture)", fake.renders() === afterOn && glassShown() === 2);

// ---- Mirrors switched off by the setting, in a view that shows them: dark "off" glass, not the polished glass (playtest:
// on Low the mirrors were flat bright polygons, the silver glass reflecting the stand-in sky)
const worn = () => {
  const out: THREE.Material[] = [];
  body.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push((o as THREE.Mesh).material as THREE.Material);
  });
  return out;
};
const updateOff = mirrors.update.bind(mirrors) as (refresh: boolean, enabled: boolean, chassis: THREE.Object3D, off?: boolean) => void;
updateOff(true, false, body, true);
const offNow = worn();
const off = offNow[0] as THREE.MeshStandardMaterial;
check("off by the setting: neither mirror wears the polished glass", glassShown() === 0);
check("... both wear one shared material", offNow.length === 2 && offNow[0] === offNow[1]);
const lum = off.color ? 0.2126 * off.color.r + 0.7152 * off.color.g + 0.0722 * off.color.b : 1;
check("... dark, not a metal mirror, slightly glossy", lum < 0.03 && off.metalness === 0 && off.roughness >= 0.15 && off.roughness <= 0.5, `luminance ${lum.toFixed(3)}, metalness ${off.metalness}, roughness ${off.roughness}`);
check("... and no rear view is rendered for it", fake.renders() === afterOn);
updateOff(true, false, body, false);
check("out of shot again (a chase view): the polished glass is back", glassShown() === 2);
updateOff(true, false, body, true);
updateOff(true, true, body, false);
check("switched on from off: the live glass", glassShown() === 0 && !worn().includes(off) && fake.renders() === afterOn + 1);
updateOff(true, false, body, true);
const unlive = mirrors.showLiveForWarmUp();
unlive();
check("the warm-up's live frame hands the off glass back", worn().every((m) => m === off));
let offDisposed = false;
off.addEventListener("dispose", () => void (offDisposed = true));
mirrors.dispose();
check("disposed with the mirrors: the car's own glass is back and the off material is freed", glassShown() === 2 && offDisposed);

// ---- A car that gets no live mirrors at all (a ported car with no mirror meshes): its authored mirror finish is
// darkened the same way while the setting is off, and only that finish
const PlainMirrorGlass = (wingMirrorsModule as { PlainMirrorGlass?: typeof import("../../src/lib/render/wing-mirrors").PlainMirrorGlass }).PlainMirrorGlass;
check("a car with no live mirrors has its own switch (PlainMirrorGlass)", typeof PlainMirrorGlass === "function");
if (PlainMirrorGlass) {
  const car = new THREE.Group();
  const chrome = new THREE.MeshStandardMaterial({ name: "EXT_Mirror", metalness: 1, roughness: 0.03, color: 0xcccccc });
  const housing = new THREE.MeshStandardMaterial({ name: "mirror_housing", metalness: 0.2, roughness: 0.5, color: 0x202020 });
  const paint = new THREE.MeshStandardMaterial({ name: "Chrome_trim", metalness: 1, roughness: 0.03 });
  const glassMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.1), chrome);
  const housingMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.1, 0.1), housing);
  const trimMesh = new THREE.Mesh(new THREE.BoxGeometry(1, 0.02, 0.02), paint);
  car.add(glassMesh, housingMesh, trimMesh);
  const plain = new PlainMirrorGlass(car);
  check("it finds the mirror-finish glass", plain.found);
  plain.setOff(true);
  const dark = glassMesh.material as THREE.MeshStandardMaterial;
  check("off: the mirror glass is dark", dark !== chrome && dark.metalness === 0 && dark.color.r < 0.1);
  check("... the housing and the chrome trim are left alone", housingMesh.material === housing && trimMesh.material === paint);
  plain.setOff(false);
  check("on again: the car's own glass", glassMesh.material === chrome);
  plain.setOff(true);
  plain.dispose();
  check("disposed: the car's own glass is back", glassMesh.material === chrome);
  const none = new PlainMirrorGlass(new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), housing)));
  check("a car with no such glass: nothing found, nothing to do", !none.found);
  none.dispose();
}

// ---- The AMG GT3 Evo: its live glass is an overlay, so Mirrors off shows the material underneath (#535)
{
  const evoScene = new THREE.Scene();
  const evoBody = new THREE.Group();
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.05), new THREE.MeshStandardMaterial({ name: "MI_Mercedes_AMG_GT3_Evo_Cockpit_Screen" }));
  // As the hosted GLB has it: near-white, the glTF default metallic 1, roughness 0.05
  const exported = new THREE.MeshStandardMaterial({ name: "WorldGridMaterial", color: new THREE.Color(0.9, 0.92, 0.95), metalness: 1, roughness: 0.05 });
  const base = cleanPortedCarMaterial(exported) as THREE.MeshStandardMaterial;
  // One wing mirror's glass, inside its island's box and turned toward the driver
  const glassGeo = new THREE.PlaneGeometry(0.12, 0.07);
  glassGeo.rotateY(Math.PI + 0.45);
  glassGeo.translate(0.94, 0.905, 0.02);
  const evoGlass = new THREE.Mesh(glassGeo, base);
  evoBody.add(screen, evoGlass);
  evoScene.add(evoBody);
  const patches = gt3MirrorPatches(evoBody);
  const evoFake = fakeRenderer();
  const evoMirrors = new WingMirrors(evoFake.renderer, evoScene, evoBody, { glassPatches: patches });
  check("AMG GT3 Evo: the mirror glass is found as patches", patches.length > 0 && evoMirrors.found, `${patches.length} patch(es)`);
  for (let i = 0; i < 6; i++) evoMirrors.update(true, false, evoBody);
  check("AMG GT3 Evo, Mirrors off: no rear-view render", evoFake.renders() === 0, `${evoFake.renders()} render(s)`);
  const brightest = Math.max(base.color.r, base.color.g, base.color.b);
  check("... and the glass underneath is dark, not the export's white panel", brightest < 0.1 && base.metalness === 0, `colour ${brightest.toFixed(2)}, metalness ${base.metalness}`);
  check("... still on the mesh (the live view is an overlay, not a swap)", evoGlass.material === base);
  evoMirrors.update(true, true, evoBody);
  check("AMG GT3 Evo, Mirrors on: the rear view renders", evoFake.renders() === 1, `${evoFake.renders()} render(s)`);
  evoMirrors.dispose();
}

// ---- The session and the settings screen
const root = join(__dirname, "..", "..");
const session = readFileSync(join(root, "src/lib/drive-session.ts"), "utf8");
const wingActive = session.slice(session.indexOf("const wingActive ="), session.indexOf("const wingActive =") + 200);
check("the session gates the car mirrors' pass on the switch (headset-aware)", /carMirrorsOn\(settingsNow\.graphics, inVr\)\s*&&/.test(wingActive));
check("the HUD mirror's auto mode isn't tied to the switch", !/carMirrorsCoverSides:[^,]*carMirrorsOn/.test(session));
check("the session shows the off glass where the view has the mirrors in shot and the switch is off", /const mirrorsOffInShot = view\.mirrorsInShot && !carMirrorsOn\(settingsNow\.graphics, inVr\);/.test(session) && /wingMirrors\?\.update\(mirrorRefresh, wingActive, carRig\.chassisGroup, mirrorsOffInShot\)/.test(session));
check("... and on a car with no live mirrors", /plainMirrors\?\.setOff\(mirrorsOffInShot\)/.test(session));
const pane = readFileSync(join(root, "src/components/settings/panes/DisplayPane.tsx"), "utf8");
const imageRows = pane.slice(pane.indexOf("export const imageRows"), pane.indexOf("export function GraphicsTab"));
const graphicsTab = pane.slice(pane.indexOf("export function GraphicsTab"), pane.indexOf("function RendererStatusRow"));
check("the Mirrors row is in Display > Graphics", /\bcarMirrors,/.test(imageRows) && graphicsTab.includes("rows={imageRows(env)}"));

// ---- The two mirror settings are told apart by name, and each hint says where the other one is (playtest: both
// were called "Mirror")
const en = JSON.parse(readFileSync(join(root, "src/i18n/messages/en/settings.json"), "utf8")) as {
  rows: Record<string, { label: string; hint?: string }>;
  categories?: unknown;
};
const carRow = en.rows.carMirrors;
const hudRow = en.rows.virtualMirror;
check("the car's mirrors and the HUD mirror have different names", carRow.label === "Car mirrors (3D)" && hudRow.label === "Virtual mirror (HUD)", `${carRow.label} / ${hudRow.label}`);
check("the car mirrors' hint names the HUD mirror and where it is", Boolean(carRow.hint?.includes(hudRow.label) && carRow.hint.includes("HUD > Instruments")));
check("the HUD mirror's hint names the car's mirrors and where they are", Boolean(hudRow.hint?.includes(carRow.label) && hudRow.hint.includes("Display > Graphics")));

if (failed) {
  console.log(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nall car mirrors switch checks passed");
