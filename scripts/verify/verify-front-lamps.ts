/**
 * The headlamps a car's extension lighting gives by its lit materials (car-headlights.ts, no lights.ini): they stand at
 * the car's front, and no beam takes a warning lamp's colour. A mod lists dash lamps, wheel displays and side lights
 * under the same switch, sometimes first (the MX-5 Cup: a red and a yellow dash lamp, a red beam from the dashboard).
 * Needs no car files: the cars here are boxes named as such mods name theirs.
 *
 *   node scripts/verify/run-verify.mjs front-lamps
 */
import * as THREE from "three";
import { CarHeadlights } from "../../src/lib/render/car-headlights";
import type { CarExtFx } from "../../src/lib/render/car-ext-fx-types";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  ${detail}` : ""}`);
  if (!ok) failed++;
};

type Lamp = { name: string; rgb: [number, number, number]; size: [number, number, number]; at: [number, number, number] };

/** A headlamp pair as one mesh across the nose, and the small lamps further back */
const nose = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [1.3, 0.06, 0.05], at: [0, 0.58, 1.6] });
const dash = (name: string, rgb: Lamp["rgb"], x = 0.35): Lamp => ({ name, rgb, size: [0.02, 0.01, 0.01], at: [x, 0.85, 0.15] });
const side = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [1.7, 0.06, 0.06], at: [0, 0.32, -0.22] });
const mirror = (name: string, rgb: Lamp["rgb"]): Lamp => ({ name, rgb, size: [0.6, 0.08, 0.16], at: [0.05, 0.77, 0.76] });

function lit(lamps: Lamp[]) {
  const chassis = new THREE.Group();
  for (const l of lamps) {
    const material = new THREE.MeshStandardMaterial({ name: l.name });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...l.size), material);
    mesh.name = `GEO_${l.name}`;
    mesh.position.set(...l.at);
    chassis.add(mesh);
  }
  const headlights = new CarHeadlights("mx5-cup", { spotCount: 2 });
  headlights.attach(chassis);
  headlights.prepareMaterials();
  headlights.applyExtFx({ version: 1, emissives: lamps.map((l) => ({ role: "front", materials: [l.name], color: l.rgb })) } as unknown as CarExtFx);
  const h = headlights as unknown as { profile: { color: number }; frontFlares: THREE.Object3D[] };
  const color = new THREE.Color(h.profile.color);
  const z = h.frontFlares.map((f) => f.position.z);
  const x = h.frontFlares.map((f) => Math.abs(f.position.x));
  headlights.dispose();
  return { hex: `#${color.getHexString()}`, r: color.r, g: color.g, b: color.b, z, x };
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

console.log(failed ? `\n${failed} front lamp check(s) FAILED` : "\nall front lamp checks passed");
process.exit(failed ? 1 : 0);
