/**
 * The lean circuit (render/lean-circuit.ts), Very Low's lowest trackside detail: what a driver reads stays, decoration
 * goes, meshes of one material merge within a patch of ground, and dense meshes other than the road's are thinned.
 *
 *   npx tsx scripts/verify/verify-lean-circuit.ts
 */
import * as THREE from "three";
import { LEAN_SMALL_TRIS, leanCircuit, leanHides } from "../../src/lib/render/lean-circuit";

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${ok || !detail ? "" : `: ${detail}`}`);
  if (!ok) failed++;
};

// Names from the game's own circuits and from converted ones
const READ = ["Prop_BrakeBoards", "Prop_Dressing_BrakeBoards_100", "BRAKE MARKER", "KERB1", "WHITE-LINE", "ROAD NEW", "ARMCO GREEN", "TYRE01", "TYRE WALL1", "CONCRETE BARRIER", "CONE", "Prop_StartGantry", "Prop_StartLights_0", "startred", "signs", "Prop_Screens", "Prop_MarshalPosts", "Track_Fences_Safety_Mesh Track_Barriers", "Prop_Lights_Masts"];
const hidden = READ.filter((n) => leanHides(n, 100) || leanHides(n, 100000));
check("nothing a driver reads is hidden, whatever its size", hidden.length === 0, hidden.join(", "));
const DECOR = ["WORKERS", "MARSHALLS", "PARKED CARS", "Prop_Village_Cars_North", "SERVICE VEHICLES", "Prop_Vehicles", "RUBBISH BIN", "misc4", "FLAGS", "MARQUEE A"];
const kept = DECOR.filter((n) => !leanHides(n, 100000));
check("decoration is hidden whatever its size", kept.length === 0, kept.join(", "));
check("a small thing that is none of those is hidden", leanHides("BOXES", LEAN_SMALL_TRIS - 1) && !leanHides("BOXES", LEAN_SMALL_TRIS));
const PLACE = ["TERRAIN", "Env_Grandstand_Canopies", "TREE03", "WILLOWOAK1", "lowresbuildings", "Prop_Facades_Doors", "Lake", "Ground_Paddock", "Prop_Bridge_T1", "Prop_Cars_Lake"];
const gone = PLACE.filter((n) => n !== "Prop_Cars_Lake" && leanHides(n, 100));
check("the shape of the place stays however small", gone.length === 0, gone.join(", "));

// ---- a circuit
const steel = new THREE.MeshStandardMaterial({ name: "ARMCO" });
const asphalt = new THREE.MeshStandardMaterial({ name: "ROAD" });
const flags = new THREE.MeshStandardMaterial({ name: "FLAGS" });
const mesh = (name: string, material: THREE.Material, segments: number, x: number) => {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(10, 10, segments, segments), material);
  m.name = name;
  m.position.set(x, 0, 0);
  return m;
};
const root = new THREE.Group();
const rails = [mesh("rail_a", steel, 40, 10), mesh("rail_b", steel, 40, 40), mesh("rail_far", steel, 40, 2000)];
const road = mesh("road", asphalt, 40, 0);
const flag = mesh("flag", flags, 2, 20);
const collider = mesh("Track_Collider_Wall_1", steel, 40, 10);
collider.visible = false;
const building = mesh("Prop_Facades_Metal", new THREE.MeshStandardMaterial({ name: "Facade" }), 40, 60);
root.add(...rails, road, flag, collider, building);

const asked: number[] = [];
const result = leanCircuit(root, async (_positions, indices) => {
  asked.push(indices.length / 3);
  return new Uint16Array(indices.subarray(0, 300));
});
const meshes = () => root.children.filter((c): c is THREE.Mesh => (c as THREE.Mesh).isMesh && c.visible);

check("the flag is hidden and counted", !flag.visible && result.hidden === 1, `${result.hidden}`);
check("two rails of one patch are one draw, the far one its own", result.merged === 1 && meshes().filter((m) => m.material === steel).length === 2, `${result.merged}`);
check("a hidden collider is left as it is", collider.parent === root && !collider.visible);
check("the mirrors leave out what the view alone needs", rails.every((r) => r.layers.isEnabled(0)) && road.layers.isEnabled(0) && !building.layers.isEnabled(0), building.layers.mask.toString(2));
void result.thinned.then((saved) => {
  check("dense meshes are thinned, the road never", asked.length === 3 && road.geometry.index!.count === 40 * 40 * 6 && saved > 0, `${asked.join()} saved ${saved}`);
  check("a thinned mesh draws its new indices", meshes().filter((m) => m.material === steel).every((m) => m.geometry.index!.count === 300));
  console.log(failed ? `\n${failed} lean circuit check(s) FAILED` : "\nall lean circuit checks passed");
  process.exit(failed ? 1 : 0);
});
