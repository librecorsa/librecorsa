/**
 * Ground paint a scan stacks on itself (src/lib/scenery-cuts.ts dropPaintCopies, track-data.ts TRACK_DOUBLED_PAINT).
 *
 * Las Vegas's grid boxes are in its model four times over on the same corners: each piece facing up and facing down,
 * with its normals up and into the ground. The copies drawn last have theirs into the ground, and as a two-sided cut-out
 * the paint was shaded as a leaf card, which keeps such a normal: the white and yellow boxes were black, by day and in
 * the headlights. One copy, facing up, is kept.
 *
 *   node scripts/verify/run-verify.mjs doubled-paint
 */
import * as THREE from "three";
import { NodeIO, type Primitive } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";
import "../lib/needs-rise";
import { cleanScanMaterial } from "../../src/lib/render/scan-materials";
import { dropPaintCopies } from "../../src/lib/scenery-cuts";
import { getActiveTrackData, getActiveTrackSource, setActiveTrack } from "../../src/lib/track-data";
import { hasFile, noteSkip } from "../lib/hosted-files";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

type Copy = "Uu" | "Ud" | "Du" | "Dd";

/** A strip of quads on the ground, each triangle drawn once for each of `copies` (face Up/Down, normal up/down) */
function strip(quads: number, copies: readonly Copy[]): THREE.Mesh {
  const pos: number[] = [];
  const nor: number[] = [];
  const idx: number[] = [];
  for (let q = 0; q < quads; q++) {
    for (const ny of [1, -1]) {
      for (const [x, z] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        pos.push(x + q, 0, z);
        nor.push(0, ny, 0);
      }
    }
    // (anticlockwise from above: x to z turns the face's normal down, z to x up)
    for (const tri of [[0, 2, 1], [0, 3, 2]]) {
      for (const c of copies) {
        const base = q * 8 + (c[1] === "u" ? 0 : 4);
        const [i, j, k] = c[0] === "U" ? tri : [tri[0], tri[2], tri[1]];
        idx.push(base + i, base + j, base + k);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return new THREE.Mesh(g, new THREE.MeshStandardMaterial());
}

/** Triangles left, and how many of them face up with their normals up */
function count(mesh: THREE.Mesh): { tris: number; upright: number } {
  const { index, attributes } = mesh.geometry;
  const pos = attributes.position as THREE.BufferAttribute;
  const nor = attributes.normal as THREE.BufferAttribute;
  const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  let upright = 0;
  const tris = index!.count / 3;
  for (let t = 0; t < tris; t++) {
    const [i, j, k] = [index!.getX(3 * t), index!.getX(3 * t + 1), index!.getX(3 * t + 2)];
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, j).sub(a);
    c.fromBufferAttribute(pos, k).sub(a);
    if (b.cross(c).y > 0 && nor.getY(i) > 0) upright++;
  }
  return { tris, upright };
}

{
  // The four orders Las Vegas's boxes have them in
  const orders: Copy[][] = [["Uu", "Du", "Dd", "Ud"], ["Du", "Uu", "Ud", "Dd"], ["Du", "Uu", "Dd", "Ud"], ["Uu", "Du", "Ud", "Dd"]];
  for (const order of orders) {
    const mesh = strip(5, order);
    const removed = dropPaintCopies(mesh);
    const left = count(mesh);
    check(`four copies (${order.join(" ")}): one is kept, facing up, its normal up`, removed === 30 && left.tris === 10 && left.upright === 10, `${left.upright} of ${left.tris} left, ${removed} removed`);
    check("...and nothing more goes the second time", dropPaintCopies(mesh) === 0);
  }
  const once = strip(5, ["Uu"]);
  check("paint drawn once is left as it is", dropPaintCopies(once) === 0 && count(once).tris === 10);
  const under = strip(5, ["Du", "Dd"]);
  check("a piece with no copy facing up keeps them all", dropPaintCopies(under) === 0 && count(under).tris === 20);
  // A mesh whose node turns it upside down: up is the world's
  const turned = strip(5, ["Uu", "Dd"]);
  turned.rotation.x = Math.PI;
  dropPaintCopies(turned);
  const left = count(turned);
  check("up is the world's, not the mesh's own", left.tris === 10 && left.upright === 0, `${left.tris} left, ${left.upright} facing the mesh's own up`);
}

{
  const raw = getActiveTrackSource().raw;
  setActiveTrack("las_vegas", raw);
  const names = getActiveTrackData(200).doubledPaint ?? [];
  check("Las Vegas names its grid boxes' paint", names.includes("decal3") && names.includes("decal5"), names.join(", "));
  setActiveTrack("okayama", raw);
  check("a circuit without any names none", (getActiveTrackData(200).doubledPaint ?? []).length === 0);
}

{
  // As scene-builder.ts sets the boxes' material up: paint on the ground, so no leaf shading
  const paint = () => new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.5, side: THREE.DoubleSide, name: "decal3" });
  const asLeaf = paint();
  cleanScanMaterial(asLeaf);
  const asPaint = paint();
  asPaint.userData.depthOffset = -2;
  cleanScanMaterial(asPaint);
  check("a two-sided cut-out is shaded as a leaf card, ground paint is not", asLeaf.userData.leafShading === true && !asPaint.userData.leafShading);
}

/** A primitive of the real model as the game's loader gives it */
function meshOf(p: Primitive): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  for (const [semantic, name] of [["POSITION", "position"], ["NORMAL", "normal"]] as const) {
    const a = p.getAttribute(semantic)!;
    g.setAttribute(name, new THREE.BufferAttribute(a.getArray()! as THREE.TypedArray, 3, a.getNormalized()));
  }
  g.setIndex(new THREE.BufferAttribute(p.getIndices()!.getArray()! as THREE.TypedArray, 1));
  return new THREE.Mesh(g);
}

async function realModel(): Promise<void> {
  const file = "public/tracks/las_vegas/las_vegas.glb";
  if (!hasFile(file)) {
    noteSkip("Las Vegas's own grid boxes", file);
    return;
  }
  await MeshoptDecoder.ready;
  const doc = await new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder }).read(file);
  for (const name of ["decal3", "decal5"]) {
    let before = 0;
    let left = { tris: 0, upright: 0 };
    for (const m of doc.getRoot().listMeshes()) {
      for (const p of m.listPrimitives()) {
        if (p.getMaterial()?.getName() !== name) continue;
        const mesh = meshOf(p);
        before += mesh.geometry.index!.count / 3;
        dropPaintCopies(mesh);
        const c = count(mesh);
        left = { tris: left.tris + c.tris, upright: left.upright + c.upright };
      }
    }
    check(`Las Vegas's ${name}: a quarter is left, all of it facing up`, before > 0 && left.tris === before / 4 && left.upright === left.tris, `${before} triangles before, ${left.tris} left, ${left.upright} upright`);
  }
}

void realModel().then(() => {
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nGround paint stacked on itself is drawn once, facing up.");
});
