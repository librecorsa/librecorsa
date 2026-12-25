/**
 * The lamps a car's extension lighting gives by its lit materials (car-headlights.ts, no lights.ini): the headlamps stand
 * at the car's front, no beam takes a warning lamp's colour, and no tail lamp an indicator's orange. A mod lists dash lamps, wheel displays and side lights
 * under the same switch, sometimes first (the MX-5 Cup: a red and a yellow dash lamp, a red beam from the dashboard).
 * The 911 RSR's and the 488 GTE's lamps are yellow whatever their lists give (`ownColor`); other cars take their list's.
 * Needs no car files: the cars here are boxes named as such mods name theirs.
 *
 *   node scripts/verify/run-verify.mjs front-lamps
 */
import * as THREE from "three";
import type { WetLamp } from "../../src/lib/render/wet-road-lamps";
import { CarHeadlights } from "../../src/lib/render/car-headlights";
import type { CarId } from "../../src/lib/cars/car-registry";
import type { CarExtFx } from "../../src/lib/render/car-ext-fx-types";
import { CarExtLights } from "../../src/lib/render/car-ext-lights";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) failed++;
};

type Lamp = { name: string; rgb: [number, number, number]; size: [number, number, number]; at: [number, number, number]; role?: "rear" | "brake" };

/** A headlamp pair as one mesh across the nose, and the small lamps further back */
const nose = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [1.3, 0.06, 0.05], at: [0, 0.58, 1.6] });
const dash = (name: string, rgb: Lamp["rgb"], x = 0.35): Lamp => ({ name, rgb, size: [0.02, 0.01, 0.01], at: [x, 0.85, 0.15] });
const side = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [1.7, 0.06, 0.06], at: [0, 0.32, -0.22] });
const mirror = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [0.6, 0.08, 0.16], at: [0.05, 0.77, 0.76] });

/** A tail lamp pair as one mesh across the back */
const tail = (name: string, rgb: Lamp["rgb"], role: Lamp["role"] = "brake"): Lamp => ({ name, rgb, size: [0.96, 0.08, 0.03], at: [0, 0.73, -1.8], role });

function lit(lamps: Lamp[], car: CarId = "mx5-cup", lights: unknown[] = []) {
  const chassis = new THREE.Group();
  for (const l of lamps) {
    const material = new THREE.MeshStandardMaterial({ name: l.name });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...l.size), material);
    mesh.name = `GEO_${l.name}`;
    mesh.position.set(...l.at);
    chassis.add(mesh);
  }
  const headlights = new CarHeadlights(car, { spotCount: 2 });
  headlights.attach(chassis);
  headlights.prepareMaterials();
  headlights.applyExtFx({ version: 1, lights, emissives: lamps.map((l) => ({ role: l.role ?? "front", materials: [l.name], color: l.rgb })) } as unknown as CarExtFx);
  const h = headlights as unknown as { profile: { color: number }; frontFlares: THREE.Object3D[]; frontMat: THREE.SpriteMaterial; rearMat: THREE.SpriteMaterial };
  const color = new THREE.Color(h.profile.color);
  const rear = `#${h.rearMat.color.getHexString()}`;
  const z = h.frontFlares.map((f) => f.position.z);
  const x = h.frontFlares.map((f) => Math.abs(f.position.x));
  // What is seen lit: the headlamp's lens (the last lamp listed here, which the name rules light), the flares and the
  // beams; and what the far level lights that lens with
  headlights.setEnabled(true);
  const lens = (chassis.getObjectByName(`GEO_${lamps[lamps.length - 1].name}`) as THREE.Mesh).material as THREE.MeshStandardMaterial;
  const shown = [lens.emissive, h.frontMat.color, ...headlights.spotLights.map((spot) => spot.color)].map((c) => `#${c.getHexString()}`);
  const far = typeof lens.userData.__lampLit === "number" ? `#${new THREE.Color(lens.userData.__lampLit).getHexString()}` : "none";
  headlights.dispose();
  return { hex: `#${color.getHexString()}`, rear, r: color.r, g: color.g, b: color.b, z, x, shown, far };
}

const CARS: { car: string; lamps: Lamp[]; hex?: string }[] = [
  {
    car: "dash warning lamps listed first (MX-5 Cup)",
    lamps: [dash("LED_5", [75, 0, 0]), dash("LED_10", [75, 75, 0], 0.26), nose("LIGHT_0", [450, 350, 350]), nose("LIGHT_1", [80, 80, 80])],
    hex: "#ffffff",
  },
  { car: "a green side light listed first", lamps: [side("Pos_Led", [34, 139, 34]), dash("LED_3", [0, 0, 60]), nose("FrontLight", [16, 16, 14])] },
  { car: "an orange position light at the nose listed first", lamps: [nose("LIGHT_F", [0.78, 0.31, 0]), dash("LED_LIGHTS", [3, 10, 0]), nose("DRL", [330, 330, 330])], hex: "#ffffff" },
  { car: "a mirror among them", lamps: [mirror("Mirror_Glass", [5, 5, 5]), nose("Headlights", [500, 500, 500])], hex: "#ffffff" },
  // A lamp's own colour stays: white first with yellow endurance lamps after it, and a blue lens
  { car: "white first, yellow after", lamps: [nose("Endurance", [350, 350, 350]), nose("Phares", [650, 450, 20])], hex: "#ffffff" },
  { car: "a blue lens", lamps: [nose("LIGHTS_FRONT", [50, 50, 150])], hex: "#9c9cff" },
];

for (const { car, lamps, hex } of CARS) {
  const got = lit(lamps);
  check(`${car}: the lamps stand at the front`, got.z.length >= 2 && got.z.every((z) => z > 1.4), `z ${got.z.map((z) => z.toFixed(2))}`);
  check(`${car}: ...a pair as wide as the headlamps`, got.x.every((x) => x > 0.45), `x ±${got.x[0]?.toFixed(2)}`);
  const warning = (got.r > 2 * got.g && got.r > 2 * got.b) || (got.g > 1.5 * got.r && got.g > 1.5 * got.b);
  check(`${car}: ...and no warning colour in the beam`, !warning && (!hex || got.hex === hex), got.hex);
}

// A GTE car's yellow is its own (`ownColor`): the 911 RSR's list gave a green position LED, the 488's gives an amber
// position light and white main beams; neither is what the lamps show
const isYellow = (hex: string) => {
  const { r, g, b } = new THREE.Color(hex);
  return r > 0.9 && g > 0.6 && b < 0.4;
};
const OTHER_COLOURS: { what: string; lamps: Lamp[]; lights?: unknown[] }[] = [
  { what: "a green position LED listed first", lamps: [nose("Pos_Led", [34, 139, 34]), nose("FrontLight", [420, 420, 400])] },
  { what: "an amber position light listed first", lamps: [nose("LIGHT_F_light", [0.78, 0.31, 0]), nose("LIGHT_FRONT", [350, 350, 350])] },
  { what: "white main beams only", lamps: [nose("LIGHT_FRONT", [350, 350, 350])] },
  { what: "a white headlight entry", lamps: [nose("LIGHT_FRONT", [350, 350, 350])], lights: [{ kind: "headlight", position: [0.6, 0.6, 1.9], color: [1, 1, 1] }] },
];
for (const car of ["porsche-911-rsr", "ferrari-488-gte"] as const) {
  for (const { what, lamps, lights } of OTHER_COLOURS) {
    const got = lit(lamps, car, lights);
    const all = [...got.shown, got.far];
    check(`${car}, ${what}: lenses, flares, beams and the far level are yellow`, got.shown.length === 4 && all.every((c) => c !== "none" && isYellow(c)), all.join(" "));
  }
}
// ...and a car without `ownColor` still takes its list's colour, from the lit materials or from a headlight entry
for (const { what, lamps, lights, hex } of [
  { what: "white main beams", lamps: [nose("LIGHT_FRONT", [350, 350, 350])], hex: "#ffffff" },
  { what: "a blue lens", lamps: [nose("LIGHT_FRONT", [50, 50, 150])], hex: "#9c9cff" },
  { what: "a blue headlight entry", lamps: [nose("LIGHT_FRONT", [350, 350, 350])], lights: [{ kind: "headlight", position: [0.6, 0.6, 1.9], color: [50, 50, 150] }], hex: "#9c9cff" },
]) {
  const got = lit(lamps, "aston-vantage-gte", lights);
  check(`aston-vantage-gte, ${what}: the list's colour`, got.hex === hex && got.shown.every((c) => c === hex), `${got.hex} shown ${got.shown.join(" ")}`);
}

const OWN = "#ff1e12";
const TAILS: { car: string; lamps: Lamp[]; rear: string }[] = [
  { car: "an orange brake lens listed first (MX-5 Cup)", lamps: [tail("Position", [15, 15, 15], "rear"), tail("REARLIGHT_0", [250, 80, 0]), tail("REARLIGHT_1", [150, 0, 0])], rear: "#ff0000" },
  { car: "only an orange fog lamp (Legends)", lamps: [tail("FOG_LED", [90, 30, 0.4], "rear")], rear: OWN },
  { car: "a red brake lamp first, an orange one after", lamps: [tail("Brake", [550, 0, 0]), tail("Indicator", [250, 80, 0])], rear: "#ff0000" },
];
for (const { car, lamps, rear } of TAILS) {
  const got = lit(lamps).rear;
  check(`${car}: the tail lamps are red`, got === rear, got);
}

// The lit lenses themselves: the MX-5 Cup's share one material, so an orange running light tints them all
for (const brake of [0, 1]) {
  const body = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ name: "light_052" });
  const lenses = ([["REARLIGHT_0", [250, 80, 0], [120, 50, 0]], ["REARLIGHT_1", [150, 0, 0], [10, 0, 0]]] as const).map(([name, color, offColor]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.08, 0.03), material);
    mesh.name = name;
    body.add(mesh);
    return { nodes: [name], role: "brake", source: "brake", color, offColor };
  });
  const lights = new CarExtLights(body, { version: 1, emissives: lenses } as unknown as CarExtFx);
  lights.update({ brake, gear: 3, rpm: 4000, speedKmh: 100 } as never, { dtS: 0.1, nowS: 1, sunElevationDeg: -20, headlightsOn: true } as never);
  const lit = (body.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
  const { r, g } = lit.emissive;
  check(`MX-5 Cup lenses, brake ${brake ? "on" : "off"}: they glow red`, r > 0.5 && g < 0.05 && lit.emissiveIntensity > 1, `emissive ${r.toFixed(2)},${g.toFixed(2)} x ${lit.emissiveIntensity.toFixed(1)}`);
}

// The wet road mirrors the tail lamps only towards where they shine: behind the car, however it is turned
for (const yaw of [0, 2]) {
  const headlights = new CarHeadlights("mx5-cup", { spotCount: 2 });
  headlights.group.rotation.y = yaw;
  headlights.setEnabled(true, false);
  const lamps: WetLamp[] = [];
  const n = headlights.wetRoadLamps(lamps, 0);
  const forward = new THREE.Vector3(0, 0, 1).applyEuler(headlights.group.rotation);
  const back = lamps.slice(0, n).every((l) => l.dir !== null && l.dir.dot(forward) < -0.99 && l.coneCos > -1);
  check(`wet road, car turned ${yaw} rad: the tail lamps are mirrored behind the car only`, n > 0 && back, `${n} lamps`);
  headlights.dispose();
}

// An AI car has no extension lighting: its glows stand where the table puts them (CAR_PROFILE_OVERRIDES), and the class's
// places float in front of and behind a car as short as an MX-5. Nose and tail: the model's own ends, in chassis space
for (const [id, nose, tail] of [["mx5-cup", 1.82, -2.09], ["mx5-gt4", 1.96, -2.1]] as const) {
  const lamps = new CarHeadlights(id, { lightsOnly: true, pooledFlares: true });
  const h = lamps as unknown as { frontFlares: THREE.Object3D[]; rearFlares: THREE.Object3D[] };
  const front = h.frontFlares.map((f) => f.position.z);
  const rear = h.rearFlares.map((f) => f.position.z);
  check(`${id}, an AI car: the glows stand on the car`, front.every((z) => z > 1.2 && z < nose) && rear.every((z) => z < 0 && z > tail), `front ${front.map((z) => z.toFixed(2))}, rear ${rear.map((z) => z.toFixed(2))}`);
  lamps.dispose();
}

console.log(failed ? `\n${failed} lamp check(s) FAILED` : "\nall lamp checks passed");
process.exit(failed ? 1 : 0);
