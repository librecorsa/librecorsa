/**
 * What of a headlight glows (car-headlights.ts): a lamp texture's near-white texels and not its amber, red or grey ones
 * (lamp-lens-mask.ts); the UV islands a car names, whole, both sides at once, and nothing else (lamp-island-mask.ts);
 * and each car's named island lies on its model's front lamp (checked when the model is on disk: hosted models are
 * not in a clone).
 *
 *   node scripts/verify/run-verify.mjs lamp-masks
 */
import { existsSync } from "node:fs";
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { headlightProfileFor } from "../../src/lib/render/car-headlights";
import { islandGlowPerTriangle } from "../../src/lib/render/lamp-island-mask";
import { lensTexelGlow } from "../../src/lib/render/lamp-lens-mask";
import type { CarId } from "../../src/lib/cars/car-registry";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};

// A lamp texture's texels
check("a white LED texel glows fully", lensTexelGlow(1, 1, 1) > 0.99, lensTexelGlow(1, 1, 1).toFixed(3));
check("a mid-grey housing texel stays dark", lensTexelGlow(0.5, 0.5, 0.5) === 0);
check("an amber indicator texel stays dark", lensTexelGlow(1, 0.6, 0.05) === 0);
check("a red tail-lamp texel stays dark", lensTexelGlow(0.9, 0.1, 0.08) === 0);
check("a transparent white texel stays dark", lensTexelGlow(1, 1, 1, 0) === 0);
check("a cool white lens (slightly blue) still glows", lensTexelGlow(0.85, 0.9, 1) > 0.8, lensTexelGlow(0.85, 0.9, 1).toFixed(3));

// Islands: A is a quad (two triangles sharing an edge), B a quad elsewhere, C a triangle with A's UVs mirrored to
// the other side of the car (the same UVs, its own vertices)
const tris: [number, number][][] = [
  [[0, 0], [0.2, 0], [0.2, 0.2]],
  [[0, 0], [0.2, 0.2], [0, 0.2]],
  [[0.5, 0.5], [0.7, 0.5], [0.7, 0.7]],
  [[0.5, 0.5], [0.7, 0.7], [0.5, 0.7]],
  [[0, 0], [0.2, 0], [0.2, 0.2]],
];
const us = tris.flatMap((t) => t.map((p) => p[0]));
const vs = tris.flatMap((t) => t.map((p) => p[1]));
const a = islandGlowPerTriangle(us, vs, [[0.05, 0.15, 0.6]]);
check("a point in one triangle lights its whole island at its glow", a[0] === a[1] && Math.abs(a[0] - 0.6) < 1e-6, [...a].join(","));
check("the island's mirrored copy (same UVs) lights with it", Math.abs(a[4] - 0.6) < 1e-6);
check("another island stays dark", a[2] === -1 && a[3] === -1);
const b = islandGlowPerTriangle(us, vs, [[0.6, 0.55]]);
check("an island named with no glow glows fully", b[2] === 1 && b[3] === 1 && b[0] === -1, [...b].join(","));
const c = islandGlowPerTriangle(us, vs, [[0.9, 0.9]]);
check("a point on no island lights nothing", [...c].every((g) => g === -1));
const d = islandGlowPerTriangle(us, vs, [
  [0.05, 0.15, 0.3],
  [0.15, 0.05, 0.8],
]);
check("an island named twice takes the stronger glow", Math.abs(d[0] - 0.8) < 1e-6 && Math.abs(d[1] - 0.8) < 1e-6);

// Each car's named islands lie on its model's front lamp
const MODELS: Partial<Record<CarId, { file: string; material: string }>> = {
  "amg-gt3": { file: "public/cars/amg-gt3-evo/model/amg-gt3-evo.glb", material: "MI_Mercedes_AMG_GT3_Evo_Lights" },
  "bmw-m4-gt3": { file: "public/cars/bmw-m4-gt3/model/bmw-m4-gt3.glb", material: "BMWMAT_Lights1" },
};

async function main() {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
  for (const [carId, model] of Object.entries(MODELS) as [CarId, { file: string; material: string }][]) {
    const islands = headlightProfileFor(carId).lensIslands ?? [];
    check(`${carId}: names its lit lamp parts`, islands.length > 0, `${islands.length}`);
    if (!existsSync(model.file)) {
      console.log(`SKIP  ${carId}: ${model.file} is not on disk (a hosted model)`);
      continue;
    }
    const doc = await io.read(model.file);
    const fu: number[] = [];
    const fv: number[] = [];
    for (const node of doc.getRoot().listNodes()) {
      const mesh = node.getMesh();
      if (!mesh) continue;
      const wm = node.getWorldMatrix();
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMaterial()?.getName() !== model.material) continue;
        const pos = prim.getAttribute("POSITION");
        const uv = prim.getAttribute("TEXCOORD_0");
        const idx = prim.getIndices();
        if (!pos || !uv) continue;
        // The front lamp only: its vertices ahead of the middle of the car
        const p = [0, 0, 0];
        pos.getElement(0, p);
        if (wm[2] * p[0] + wm[6] * p[1] + wm[10] * p[2] + wm[14] < 0.5) continue;
        const t = [0, 0];
        const n = idx ? idx.getCount() : pos.getCount();
        for (let i = 0; i < n; i++) {
          uv.getElement(idx ? idx.getScalar(i) : i, t);
          fu.push(t[0]);
          fv.push(t[1]);
        }
      }
    }
    check(`${carId}: its front lamp is in the model`, fu.length > 0, `${fu.length / 3} triangles`);
    for (const isl of islands) {
      const g = islandGlowPerTriangle(fu, fv, [isl]);
      const lit = [...g].filter((x) => x >= 0).length;
      check(`${carId}: island at (${isl[0]}, ${isl[1]}) lies on the front lamp`, lit > 0, `${lit} triangles`);
    }
  }
  if (failures.length > 0) {
    console.log(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll lamp mask checks passed.");
}

void main();
