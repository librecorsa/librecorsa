/**
 * The lean circuit (render/lean-circuit.ts), Very Low's lowest trackside detail: only loose props are hidden, meshes of
 * one material merge within a patch of ground, and dense meshes other than the road's and the boards' are thinned.
 *
 *   npx tsx scripts/verify/verify-lean-circuit.ts
 */
import * as THREE from "three";
import { leanCircuit, leanHides } from "../../src/lib/render/lean-circuit";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed++;
};

// Names from the game's own circuits and from converted ones
const READ = ["Prop_BrakeBoards", "Prop_Dressing_BrakeBoards_100", "BRAKE MARKER", "Prop_Dressing_Hoardings_Kigali", "SIGN COCA-COLA", "Prop_Banners", "KERB1", "WHITE-LINE", "ROAD NEW", "ARMCO GREEN", "TYRE01", "CONCRETE BARRIER", "CONE", "Prop_StartGantry", "startred", "Prop_Screens", "Prop_MarshalPosts", "Prop_Dressing_MarshalPosts_Roof", "Prop_Lights_Masts"];
const hidden = READ.filter((n) => leanHides(n));
check("nothing a driver reads is hidden", hidden.length === 0, hidden.join(", "));
const LOOSE = ["WORKERS", "MARSHALLS", "PARKED CARS", "Prop_Village_Cars_North", "SERVICE VEHICLES", "Prop_Vehicles", "RUBBISH BIN", "Env_Balloons"];
const kept = LOOSE.filter((n) => !leanHides(n));
check("loose props are hidden", kept.length === 0, kept.join(", "));
// A name that says nothing may be a window, a door or a roof: a converted circuit splits its buildings by material
const UNSURE = ["misc4", "02 - Default", "WOOD PLAIN", "BOXES", "MARQUEE A", "PORTACABIN", "FLAGS", "alpha", "woodstand", "Prop_Facades_Doors", "Prop_Village_W_Glaze", "Env_Village_N_PalmFrond", "Ground_Village_IN_Paving", "Env_Lakeside_Riprap_0"];
const gone = UNSURE.filter((n) => leanHides(n));
check("nothing else is, whatever its size", gone.length === 0, gone.join(", "));

// ---- a circuit
const steel = new THREE.MeshStandardMaterial({ name: "ARMCO" });
const asphalt = new THREE.MeshStandardMaterial({ name: "ROAD" });
const workers = new THREE.MeshStandardMaterial({ name: "WORKERS" });
const mesh = (name: string, material: THREE.Material, segments: number, x: number) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, segments, segments), material);
  m.name = name;
  m.position.set(x, 0, 0);
  return m;
};
const root = new THREE.Group();
const rails = [mesh("rail_a", steel, 40, 10), mesh("rail_b", steel, 40, 40), mesh("rail_far", steel, 40, 2000)];
const road = mesh("road", asphalt, 40, 0);
const worker = mesh("worker", workers, 2, 20);
const collider = mesh("Track_Collider_Wall_1", steel, 40, 10);
collider.visible = false;
const door = mesh("Prop_Facades_Doors", new THREE.MeshStandardMaterial({ name: "Door" }), 2, 60);
const board = mesh("Prop_BrakeBoards", new THREE.MeshStandardMaterial({ name: "Board_100" }), 40, 80);
root.add(...rails, road, worker, collider, door, board);

const asked: number[] = [];
const result = leanCircuit(root, async (_positions, indices) => {
  asked.push(indices.length / 3);
  return new Uint16Array(indices.subarray(0, 300));
});
const meshes = () => root.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && c.visible);

check("the worker is hidden and counted, a small door stays", !worker.visible && door.visible && result.hidden === 1, `${result.hidden}`);
check("two rails of one patch are one draw, the far one its own", result.merged === 1 && meshes().filter((m) => m.material === steel).length === 2, `${result.merged}`);
check("a hidden collider is left as it is", collider.parent === root && !collider.visible);
check("the mirrors draw what the view draws", [...rails, road, door, board].every((m) => m.layers.isEnabled(0)), door.layers.mask.toString(2));
void result.thinned.then((saved) => {
  check("dense meshes are thinned, never the road or a board", asked.length === 2 && road.geometry.index!.count === 40 * 40 * 6 && board.geometry.index!.count === 40 * 40 * 6 && saved > 0, `${asked.join()} saved ${saved}`);
  check("a thinned mesh draws its new indices", meshes().filter((m) => m.material === steel).every((m) => m.geometry.index!.count === 300));
  console.log(failed ? `\n${failed} lean circuit check(s) FAILED` : "\nall lean circuit checks passed");
  process.exit(failed ? 1 : 0);
});
