/**
 * Circuits' roads prepared ahead of time (src/lib/road-bakes.ts, render/road-bake.ts, scripts/tracks/bake-road.ts):
 *
 * 1. every listed build is 8 hex digits, belongs to a circuit of the game and names `<id>.road.<build>.glb`;
 * 2. each file this copy has is the one listed (its name matches its sha256);
 * 3. for a few circuits (one with KTX2 models, a venue's layout, one with vertices moved out of their 16-bit box), or the
 *    named ones: the file put into every model of the circuit this copy has gives the scene the game's own two steps
 *    give, number for number: mesh names, order, tags, materials and geometry. A file that no longer does (its model,
 *    track data, colliders or the steps changed) has to be made again: scripts/tracks/bake-road.ts <id>;
 * 4. a road file is refused, and changes nothing, on another circuit and on a model with one vertex elsewhere;
 * 5. a mesh the fit moves out of the box its 16-bit positions reach goes where it is moved, not to the box's other end.
 *
 *   npx tsx scripts/verify/verify-road-bakes.ts [--tracks monaco,vir | --tracks all]
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import * as THREE from "three";
import { applyRoadBake, trackModelMeshes } from "../../src/lib/render/road-bake";
import { fitVisualRoad } from "../../src/lib/render/fit-visual-road";
import { ROAD_BAKES, roadBakeUrl } from "../../src/lib/road-bakes";
import type { GroundQuery } from "../../src/lib/sim/f12026-car/TrackColliderQuery";
import { missingCircuitFile, noteSkip } from "../lib/hosted-files";
import { activate, circuitModels, firstDifference, loadCircuit, prepareRoad, readRoadFile } from "../lib/road-bake";

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passes++;
  else failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

const fileOf = (id: string) => `public${roadBakeUrl(id)}`;
const bytesOf = (file: string): ArrayBuffer => {
  const b = readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
};

function list(): void {
  console.log("The list");
  const known = new Set((JSON.parse(readFileSync("public/tracks/index.json", "utf8")) as { id: string }[]).map((t) => t.id));
  const ids = Object.keys(ROAD_BAKES);
  check(`all ${ids.length} builds are 8 hex digits`, ids.every((id) => /^[0-9a-f]{8}$/.test(ROAD_BAKES[id])));
  const strangers = ids.filter((id) => !known.has(id));
  check("every one is a circuit of the game", strangers.length === 0, strangers.join(", "));
  check("a circuit without one, and no circuit, have no file", roadBakeUrl("nordschleife") === undefined && roadBakeUrl(undefined) === undefined && roadBakeUrl("toString") === undefined);
  const here = ids.filter((id) => existsSync(fileOf(id)));
  const wrong = here.filter((id) => createHash("sha256").update(readFileSync(fileOf(id))).digest("hex").slice(0, 8) !== ROAD_BAKES[id]);
  check(`the ${here.length} files in this copy are the listed ones`, wrong.length === 0, wrong.join(", "));
}

async function circuit(id: string): Promise<void> {
  const missing = missingCircuitFile(id) ?? (existsSync(fileOf(id)) ? null : fileOf(id));
  if (missing) {
    noteSkip(id, missing);
    return;
  }
  const { modelUrl } = activate("public", id);
  for (const model of circuitModels("public", id, modelUrl)) {
    const game = await loadCircuit(model);
    const file = await loadCircuit(model);
    if (!game || !file) {
      check(`${id}, ${model.label}: has a road to fit`, false);
      continue;
    }
    if (!applyRoadBake(file.root, await readRoadFile(bytesOf(fileOf(id))), id)) {
      // An older model the track data still names may be cut up differently: the game then does the work itself
      check(`${id}, ${model.label}: takes the prepared road, or is only a fallback`, model.label === "track data's model");
      continue;
    }
    prepareRoad(game.root, game.ground);
    const difference = firstDifference(game.root, file.root);
    check(`${id}, ${model.label}: the prepared road is the game's own`, difference === null, difference ?? "");
  }
}

async function refusals(id: string, other: string): Promise<void> {
  console.log("\nRefusals");
  const missing = missingCircuitFile(id) ?? [fileOf(id), fileOf(other)].find((f) => !existsSync(f));
  if (missing) {
    noteSkip(id, missing);
    return;
  }
  const { modelUrl } = activate("public", id);
  const [model] = circuitModels("public", id, modelUrl);
  const fresh = (await loadCircuit(model))!;
  const tried = (await loadCircuit(model))!;
  check(`${other}'s road is refused on ${id}`, !applyRoadBake(tried.root, await readRoadFile(bytesOf(fileOf(other))), id));
  check(`${id}'s road is refused under another circuit's name`, !applyRoadBake(tried.root, await readRoadFile(bytesOf(fileOf(id))), other));
  check("nothing changed", firstDifference(fresh.root, tried.root) === null);
  const mesh = trackModelMeshes(tried.root)[0];
  const pos = mesh.geometry.getAttribute("position");
  pos.setY(0, pos.getY(0) - 0.01);
  check("a model with one checked vertex 1% elsewhere is refused", !applyRoadBake(tried.root, await readRoadFile(bytesOf(fileOf(id))), id));
}

/** A post 0.5 m tall in 16-bit positions, its foot 0.2 m over a flat road */
function outOfTheBox(): void {
  console.log("\nOut of the 16-bit box");
  const geometry = new THREE.BufferGeometry();
  const at = (y: number) => Math.round(y * 32767);
  // Two crossed uprights: foot at -1 and top at 1 in the mesh's space
  const corners = [-0.1, -1, 0, 0.1, -1, 0, 0.1, 1, 0, -0.1, 1, 0].map(at);
  geometry.setAttribute("position", new THREE.BufferAttribute(new Int16Array(corners), 3, true));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  const post = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ name: "post" }));
  post.scale.setScalar(0.25);
  post.position.set(0, 0.45, 0);
  const model = new THREE.Group();
  model.name = "Track_Model";
  model.add(post);
  const root = new THREE.Group();
  root.add(model);
  root.updateMatrixWorld(true);
  const flat = {
    query(_x: number, _z: number, _maxY: number, hit: { height: number; surface: string }) {
      hit.height = 0;
      hit.surface = "road";
      return true;
    },
  } as unknown as GroundQuery;
  fitVisualRoad(root, flat);
  const v = new THREE.Vector3();
  const heights = [0, 1, 2, 3].map((i) => v.fromBufferAttribute(geometry.getAttribute("position"), i).applyMatrix4(post.matrixWorld).y);
  check("the post's foot stands on the road", Math.max(Math.abs(heights[0]), Math.abs(heights[1])) < 1e-4, heights.slice(0, 2).join(", "));
  check("its top stays where it was", Math.max(Math.abs(heights[2] - 0.7), Math.abs(heights[3] - 0.7)) < 1e-4, heights.slice(2).join(", "));
}

async function main(): Promise<void> {
  const at = process.argv.indexOf("--tracks");
  const named = at >= 0 ? process.argv[at + 1] : "monaco,okayama_piper,borgloh";
  list();
  console.log("\nAgainst the game's own steps");
  for (const id of named === "all" ? Object.keys(ROAD_BAKES) : named.split(",")) await circuit(id);
  await refusals("monaco", "okayama_piper");
  outOfTheBox();
  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
