/**
 * Prepares circuits' roads ahead of time (src/lib/road-bakes.ts): runs the game's own two steps, laying the drawn road
 * on the colliders and filling the gaps along its edges, and writes what they changed next to the circuit's model.
 *
 *   node --import tsx scripts/tracks/bake-road.ts monaco las_vegas
 *   node --import tsx scripts/tracks/bake-road.ts --all                    # every circuit in public/tracks/index.json
 *   node --import tsx scripts/tracks/bake-road.ts --public <dir> --all     # another copy's public folder
 *
 * Writes `<public>/tracks/<id>/<id>.road.<build>.glb` and prints the line for `ROAD_BAKES`. Before it writes one, it puts
 * the road into every model of the circuit this copy has (WebP, KTX2, 4K, a venue's pair) and compares the result with the
 * game's own, number for number; a circuit whose main model differs gets no file. The circuit's files are not changed.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isTrackModelsBaked } from "../../src/lib/scene-builder";
import { applyRoadBake } from "../../src/lib/render/road-bake";
import { activate, buildRoadFile, circuitModels, firstDifference, loadCircuit, prepareRoad, readRoadFile } from "../lib/road-bake";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf("--public");
  const publicDir = path.resolve(at >= 0 ? args.splice(at, 2)[1] : "public");
  const all = args.includes("--all");
  const ids = all
    ? (JSON.parse(readFileSync(path.join(publicDir, "tracks/index.json"), "utf8")) as { id: string }[]).map((t) => t.id)
    : args.filter((a) => !a.startsWith("--"));
  if (!ids.length) throw new Error("usage: node --import tsx scripts/tracks/bake-road.ts [--public <dir>] <circuit ...> | --all");

  for (const id of ids) {
    if (!existsSync(path.join(publicDir, "tracks", id, "track_data.json"))) {
      console.log(`${id}: no track data in this copy`);
      continue;
    }
    const { modelUrl } = activate(publicDir, id);
    const models = circuitModels(publicDir, id, modelUrl);
    if (!models.length) {
      console.log(`${id}: no model in this copy`);
      continue;
    }
    const first = await loadCircuit(models[0]);
    if (!first) {
      console.log(`${id}: its road isn't fitted, nothing to prepare`);
      continue;
    }
    if (isTrackModelsBaked(first.root, "roadFitted")) {
      console.log(`${id}: its model has its road prepared already`);
      continue;
    }
    const road = await buildRoadFile(id, first);
    const data = road.bytes.buffer.slice(road.bytes.byteOffset, road.bytes.byteOffset + road.bytes.byteLength) as ArrayBuffer;
    const notes: string[] = [];
    let failed = false;
    for (const [i, model] of models.entries()) {
      const fromFile = await loadCircuit(model);
      if (!fromFile) throw new Error(`${id}: ${model.label} has no ground`);
      if (!applyRoadBake(fromFile.root, await readRoadFile(data.slice(0)), id)) {
        notes.push(`${model.label}: other geometry, the game prepares it itself`);
        // Only what a player gets when a file is missing may differ
        failed ||= i === 0 || model.label.includes("KTX2");
        continue;
      }
      // The first model's own steps ran above
      const game = i === 0 ? first : (await loadCircuit(model))!;
      if (i > 0) prepareRoad(game.root, game.ground);
      const difference = firstDifference(game.root, fromFile.root);
      notes.push(`${model.label}: ${difference ?? "the same"}`);
      failed ||= difference !== null;
    }
    const build = createHash("sha256").update(road.bytes).digest("hex").slice(0, 8);
    const size = `${(road.bytes.length / 1e6).toFixed(2)} MB`;
    console.log(`${id}: ${size}, ${road.moved} meshes moved (${road.vertices} vertices, ${road.wide} meshes as floats), ${road.strips} strips (${road.stripVertices} vertices); ${notes.join("; ")}`);
    if (failed) {
      console.error(`${id}: NOT written`);
      process.exitCode = 1;
      continue;
    }
    writeFileSync(path.join(publicDir, "tracks", id, `${id}.road.${build}.glb`), road.bytes);
    console.log(`  ${id}: "${build}",`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
