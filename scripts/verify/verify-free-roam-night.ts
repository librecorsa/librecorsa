/**
 * The free-roam city at night (src/lib/render/city-night.ts, city-windows.ts, city-signals.ts): its lamps are found
 * among the scenery's models and light the ground under them, a wall is lit up to the lamps and not above, every
 * building's floors and rooms are where the table says, the traffic lights take turns, and over a circuit nothing of it
 * is there.
 *
 * Runs on a small city made here (no map files):
 *   npx tsx scripts/verify/verify-free-roam-night.ts
 */
import { readFileSync } from "node:fs";
import * as THREE from "three";
import { attachCityScenery, citySets, resetCityScenery } from "../../src/lib/render/city-scenery";
import { buildCityLightMap, CITY_NIGHT_LOOK, cityLamps, cityLightShare, createCityNight, type CityLightMap } from "../../src/lib/render/city-night";
import { signalAspect } from "../../src/lib/render/city-signals";
import { buildingSeeds, roomTable, ROOM_LOOK, shopLight } from "../../src/lib/render/city-windows";
import ROOMS from "../../src/lib/render/city-windows.json";
import { NIGHT_CLOUD_GLOW, NIGHT_SKY_TOWN, nightSkyGlsl } from "../../src/lib/render/night-sky";
import { skyLookFor } from "../../src/lib/render/physical-sky-look";
import { sunPosition, TIME_OF_DAY_HOURS } from "../../src/lib/sim/weather";
import { parseStreets } from "../../src/lib/streets";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(96)} ${detail}`);
  if (!ok) failed++;
}
const warnings: string[] = [];
const warn = console.warn;
console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));

// --- A small city: two streets of lamps that cross, one building of a known model ----------------------------------
const GROUND_Y = 12;
const HEAD_Y = 7.7;
/** One model's placements, as the scenery file has them: `centre` is the box's, in metres */
function model(name: string, size: THREE.Vector3Tuple, centre: THREE.Vector3Tuple, places: { x: number; z: number; turn?: number }[], material: THREE.MeshStandardMaterial, id: number) {
  const geometry = new THREE.BoxGeometry(...size).translate(...centre);
  const mesh = new THREE.InstancedMesh(geometry, material, places.length);
  places.forEach((p, i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeRotationY(p.turn ?? 0).setPosition(p.x, GROUND_Y, p.z)));
  mesh.name = `City_${name}_${id}`;
  mesh.userData = { citySet: String(id), level: 0, from: 0 };
  return mesh;
}
const named = (name: string, more: THREE.MeshStandardMaterialParameters = {}) => Object.assign(new THREE.MeshStandardMaterial(more), { name });
const xs = Array.from({ length: 12 }, (_, i) => ({ x: -220 + 40 * i, z: 6 }));
const zs = Array.from({ length: 12 }, (_, i) => ({ x: 306, z: -220 + 40 * i, turn: Math.PI / 2 }));
const places = [...xs, ...zs];
const glass = named("MI_Glass", { transparent: true, opacity: 0.4 });
const lampGlass = named("M_Lamp_Glass", { transparent: true, opacity: 0.4 });
const post = named("M_Lamp");
const facade = named("MI_Skysc14_A");
const road = named("Asphalt1_Road");
const scenery = new THREE.Group();
scenery.add(
  model("SM_StreetLight06_A", [0.3, 8, 0.3], [0, 4, 0], places, post, 1),
  model("SM_StreetLight06_A_GlassExt", [0.4, 0.1, 0.4], [0, HEAD_Y, -2.4], places, lampGlass, 2),
  model("SM_Skysc14_A", [40, 80, 30], [0, 40, 0], [{ x: 0, z: 40 }], facade, 3)
);
const root = new THREE.Group();
root.add(new THREE.Mesh(new THREE.PlaneGeometry(1000, 1000), road));
resetCityScenery();
attachCityScenery(root, scenery);
root.updateMatrixWorld(true);
const line = (a: number[], b: number[]) => [...a, ...b];
const streets = parseStreets({
  version: 1,
  bounds: [-500, -500, 500, 500],
  junctions: [[300, GROUND_Y, 0]],
  streets: [
    { a: -1, b: 0, widthM: 11, lanes: [1, 1], points: line([-300, GROUND_Y, 0], [300, GROUND_Y, 0]) },
    { a: 0, b: -1, widthM: 11, lanes: [1, 1], points: line([300, GROUND_Y, 0], [300, GROUND_Y, 300]) },
    { a: 0, b: -1, widthM: 11, lanes: [1, 1], points: line([300, GROUND_Y, 0], [300, GROUND_Y, -300]) },
  ],
});

console.log("The lamps");
check("a model's name comes out of its node's", citySets().map((s) => s.name).join() === "SM_StreetLight06_A,SM_StreetLight06_A_GlassExt,SM_Skysc14_A", citySets().map((s) => s.name).join());
const lamps = cityLamps(citySets(), streets);
check("one for each lamp's glass, at its head", lamps.length === places.length && lamps.every((l) => Math.abs(l.y - GROUND_Y - HEAD_Y) < 0.01), `${lamps.length}`);
check("the ground under it is its post's foot", lamps.every((l) => Math.abs(l.groundY - GROUND_Y) < 0.01));
check("it lights along its street", lamps.slice(0, 11).every((l) => Math.abs(l.alongX) > 0.99) && lamps.slice(12, 17).every((l) => Math.abs(l.alongZ) > 0.99));
check("the same lamps every night", JSON.stringify(cityLamps(citySets(), streets)) === JSON.stringify(lamps));
check("without the streets (an older map file) they are found too", cityLamps(citySets(), null).length === lamps.length);

console.log("The light on the ground");
const at = (map: CityLightMap, x: number, z: number): number[] => {
  const px = Math.floor((x - map.box.x) * map.box.z * map.size);
  const pz = Math.floor((z - map.box.y) * map.box.w * map.size);
  return Array.from(map.data.subarray((pz * map.size + px) * 4, (pz * map.size + px) * 4 + 4));
};
const lit = lamps.map((l) => ({ ...l, strength: 1 }));
const map = buildCityLightMap(lit, [], 1024);
const under = at(map, lit[5].x, lit[5].z);
const between = at(map, (lit[5].x + lit[6].x) / 2, lit[5].z);
const yard = at(map, lit[5].x, lit[5].z + 120);
check("bright under a lamp, darker between two, dark in a yard", under[0] > 1.25 * between[0] && between[0] > 3 * yard[0] && yard[0] < 40, `${under[0]} / ${between[0]} / ${yard[0]} of 255`);
check("the height it keeps is the ground's", Math.abs(map.lowY + (under[3] / 255) * map.spanY - GROUND_Y) < 0.05);
const dead = buildCityLightMap(lit.map((l, i) => (i === 5 ? { ...l, strength: 0 } : l)), [], 1024);
check("a lamp that is out leaves a gap", at(dead, lit[5].x, lit[5].z)[0] < 0.75 * under[0]);
check("no lamps: an empty map, not a crash", buildCityLightMap([], [], 16).data.length === 16 * 16 * 4);
const shop = { place: { x: 0, y: GROUND_Y, z: 40, halfX: 20, halfZ: 15, axisX: 1, axisZ: 0 }, color: [1, 1, 1] as const };
const shops = buildCityLightMap(lit, [shop], 1024);
check("a shop lights the pavement in front of it, not the yard behind", at(shops, 0, 23)[0] > at(map, 0, 23)[0] + 4 && at(shops, 0, 58)[0] <= at(map, 0, 58)[0] + 4, `${at(map, 0, 23)[0]} -> ${at(shops, 0, 23)[0]}; ${at(map, 0, 58)[0]} -> ${at(shops, 0, 58)[0]}`);

console.log("The night, set up on the city");
const before = new Map([road, facade, glass, post, lampGlass].map((m) => [m, m.customProgramCacheKey()]));
const night = createCityNight(root, { streets });
if (!night) throw new Error("no night");
night.setQuality("medium");
const c = new THREE.Color();
night.setNight(0);
check("by day nothing is lit", night.lightAt(lamps[5].x, lamps[5].z, c).getHex() === 0);
const alight = lamps.find((l) => l.strength > 0.8)!;
night.setNight(1);
check("at night the cars are lit under a lamp, in its hue", night.lightAt(alight.x, alight.z, c).r > 1 && c.b < c.r, c.toArray().map((v) => v.toFixed(2)).join(" "));
check("a lamp that is out gives no light to a car or a wet road", night.lampLights.length === lamps.filter((l) => l.strength > 0).length && night.wetLamps.length === night.lampLights.length);
check("the moon stays the key light, and the look is the city's", night.mode === "lamps" && night.look === CITY_NIGHT_LOOK);
check("the road, the lamps and the buildings take the light", [road, facade, post, lampGlass].every((m) => m.customProgramCacheKey() !== before.get(m) && /city-light/.test(m.customProgramCacheKey())));
check("the facade has rooms behind its windows, the road has none", /city-rooms/.test(facade.customProgramCacheKey()) && !/city-rooms/.test(road.customProgramCacheKey()));
for (const m of [road, facade, lampGlass]) {
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader } as unknown as THREE.WebGLProgramParametersWithUniforms;
  m.onBeforeCompile(shader, null as unknown as THREE.WebGLRenderer);
  const u = shader.uniforms as Record<string, unknown>;
  const declared = [...`${shader.vertexShader}\n${shader.fragmentShader}`.matchAll(/uniform (?:highp )?\w+ (uLc\w+);/g)].map((q) => q[1]);
  check(`${m.name}: three's shader takes every patch, and has every uniform it names`, warnings.length === 0 && declared.length > 0 && declared.every((d) => d in u), [...new Set(declared)].join(" ") + warnings.join(" "));
}
night.dispose();

const lightsAt = (time: keyof typeof TIME_OF_DAY_HOURS) => cityLightShare(sunPosition(TIME_OF_DAY_HOURS[time]).elevationDeg);
check("the lights are on at dusk, all of them at night", lightsAt("dusk") > 0.8 && lightsAt("night") === 1, `${lightsAt("dusk").toFixed(2)}, ${lightsAt("night")}`);
check("and off by day, the golden hour included", lightsAt("morning") === 0 && lightsAt("midday") === 0 && lightsAt("golden_hour") === 0);
console.log("The rooms");
const models = Object.entries(ROOMS as Record<string, Record<string, number[]>>);
const bad = models.filter(([, faces]) => Object.values(faces).some((cuts) => cuts.length < 2 || cuts.some((v, i) => i > 0 && v <= cuts[i - 1])));
check("every model's floors and walls are in order", models.length > 60 && bad.length === 0, `${models.length} models ${bad.map(([n]) => n).join()}`);
const table = roomTable();
const data = table.image.data as Uint16Array;
const names = models.map(([n]) => n).sort();
let wrong = 0, seen = 0;
for (const [name, faces] of models) {
  Object.entries(faces).forEach(([face, cuts]) => {
    const f = ["y", "px", "nx", "pz", "nz"].indexOf(face);
    const perM = face === "y" ? ROOM_LOOK.texelsPerMUp : ROOM_LOOK.texelsPerMAlong;
    const from = face === "y" ? 0 : ROOM_LOOK.table / 2;
    for (let k = 0; k + 1 < cuts.length; k++) {
      const x = Math.floor(((cuts[k] + cuts[k + 1]) / 20) * perM + from);
      if (x < 0 || x >= ROOM_LOOK.table) continue;
      const o = ((names.indexOf(name) * ROOM_LOOK.rows + f) * ROOM_LOOK.table + x) * 4;
      const [index, lo, hi] = [0, 1, 2].map((q) => THREE.DataUtils.fromHalfFloat(data[o + q]));
      seen++;
      if (index !== k || Math.abs(lo - cuts[k] / 10) > 0.05 || Math.abs(hi - cuts[k + 1] / 10) > 0.05) wrong++;
    }
  });
}
check("the shader's table says the same, in the middle of each room", seen > 1500 && wrong === 0, `${seen} rooms, ${wrong} wrong`);
let open = 0;
for (let i = 0; i < 2000; i++) if (shopLight(buildingSeeds((i % 50) * 31.7, Math.floor(i / 50) * 27.3)[0])) open++;
check("about three ground floors in four are lit", open > 1300 && open < 1650, `${open} of 2000`);

console.log("The traffic lights");
let clash = 0, dark = 0;
const green = [0, 0];
for (let j = 0; j < 40; j++) {
  for (let s = 0; s < 120; s += 0.5) {
    const a = signalAspect(1.8e9 + s, j, 0), b = signalAspect(1.8e9 + s, j, 1);
    if (a !== 0 && b !== 0) clash++;
    if (a === 0 && b === 0) dark++;
    if (a === 2) green[0]++;
    if (b === 2) green[1]++;
  }
}
check("the streets that cross never both go", clash === 0);
check("both get their turn, with a moment between", green[0] > 1000 && green[1] > 1000 && dark > 0 && dark < 1000, `${green.join(" / ")}, all wait ${dark} of 9600`);

console.log("Circuits");
check("no town glows over them", NIGHT_SKY_TOWN.value.lengthSq() === 0 && /nightTown \*/.test(nightSkyGlsl("o", "d", "u", "n", "s", "p")));
const sky = skyLookFor({ cloud: 0.4, rain: 0, sunElevationSin: -0.5, volumetric: false, aerialActive: false } as Parameters<typeof skyLookFor>[0]);
check("a night cloud over one is as it was", sky.cloudsNightGlow.every((v, i) => Math.abs(v - NIGHT_CLOUD_GLOW[i]) < 1e-9), sky.cloudsNightGlow.join(" "));
const session = readFileSync(new URL("../../src/lib/drive-session.ts", import.meta.url), "utf8");
check("the city's night is asked for on a free-roam map only", /freeRoam && lightingOn\("city"\)\s*\? import\("@\/lib\/render\/city-night"\)/.test(session));
check("and its lamps' hours", /cityNight \? cityNight\.cityLightShare\(elevationDeg\) : nightShareOf\(elevationDeg\)/.test(session));
const environment = readFileSync(new URL("../../src/lib/render/golden-hour-environment.ts", import.meta.url), "utf8");
check("and its skyline in the sky's light", session.split("setTown(").length === 2 && /if \(cityCoversSky\(\) && lightingOn\("city"\)\) env\.setTown\(true\)/.test(session) && /let town = false;/.test(environment));
check("the skyline's light follows the streets' probe grid in", /probeGrid\.update\(drawDtS, env\.sunLight\);\s*env\.setTownProbes\(probeGrid\.uniforms\.uLcProbeStrength\.value\);/.test(session) && /setTownProbes\(share\): void \{\s*if \(disposed \|\| !town /.test(environment));
resetCityScenery();
check("and nothing of a city is left for the next one", citySets().length === 0);

console.warn = warn;
console.log(failed ? `\n${failed} free roam night check(s) failed` : "\nall free roam night checks passed");
if (failed) process.exit(1);
