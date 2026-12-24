import * as THREE from "three";
import { BONE_COUNT, bakeClips, FRAMES, strideOf } from "./people-gait";

/**
 * The figures of a free-roam city's people from their file (a node a figure and level of detail, `extras.personFigure`
 * and `level`), put as the drawing wants them: every corner of every figure in one texture, their walks and stands
 * (people-gait.ts) in another, and a level's geometry that only says which corner is which. So one instanced draw a
 * level shows all the figures.
 */

export const PEOPLE_LEVELS = 3;
/** The corner texture's width (texels) */
export const MESH_WIDTH = 1024;
/** Texels of a corner: [place, part + half its brightness] [normal, bone] [uv, the first bone's weight, bone] */
const CORNER = 3;

export interface PeopleModels {
  figures: number;
  /** How far one cycle of the walk and of the run brings each figure (m) */
  stride: { walk: number; run: number }[];
  mesh: THREE.DataTexture;
  anim: THREE.DataTexture;
  /** The picture all figures share */
  map: THREE.Texture | null;
  /** A level's: a vertex a corner, `aSlot` = [the corner's first texel in figure 0, the texels a figure takes] */
  levels: THREE.BufferGeometry[];
}

interface Part {
  geometry: THREE.BufferGeometry;
  joints: number[];
  lum: number[];
}

function data(array: Float32Array, width: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(array, width, array.length / 4 / width, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Null when the file has no whole figures in it */
export function readPeopleModels(root: THREE.Object3D): PeopleModels | null {
  const found: Part[][] = [];
  let map: THREE.Texture | null = null;
  root.traverse((o) => {
    const { personFigure, level, joints, lum } = o.userData as { personFigure?: number; level?: number; joints?: number[]; lum?: number[] };
    const mesh = o as THREE.Mesh;
    if (personFigure === undefined || level === undefined || !joints || !lum || !mesh.isMesh) return;
    (found[personFigure] ??= [])[level] = { geometry: mesh.geometry, joints, lum };
    map ??= (mesh.material as THREE.MeshStandardMaterial).map;
  });
  const figures = found.filter((f) => f && f.length === PEOPLE_LEVELS && f.every((p) => p?.geometry.index && p.geometry.getAttribute("_skin")));
  if (!figures.length) return null;

  const corners = Array.from({ length: PEOPLE_LEVELS }, (_, l) => Math.max(...figures.map((f) => f[l].geometry.index!.count)));
  const texels = corners.reduce((sum, n) => sum + n * CORNER * figures.length, 0);
  const mesh = new Float32Array(Math.ceil(texels / MESH_WIDTH) * MESH_WIDTH * 4);
  const levels: THREE.BufferGeometry[] = [];
  let base = 0;
  for (let l = 0; l < PEOPLE_LEVELS; l++) {
    const stride = corners[l] * CORNER;
    for (const [f, figure] of figures.entries()) {
      const { geometry, lum } = figure[l];
      const [position, normal, uv, skin] = ["position", "normal", "uv", "_skin"].map((name) => geometry.getAttribute(name));
      const index = geometry.index!;
      // (a figure with fewer corners leaves the rest at nothing: a triangle with no size)
      for (let c = 0; c < index.count; c++) {
        const v = index.getX(c);
        const part = skin.getW(v);
        mesh.set(
          [
            position.getX(v), position.getY(v), position.getZ(v), part + Math.min(lum[part] ?? 1, 1) / 2,
            normal.getX(v), normal.getY(v), normal.getZ(v), skin.getX(v),
            uv.getX(v), uv.getY(v), skin.getZ(v) / 255, skin.getY(v),
          ],
          (base + f * stride + c * CORNER) * 4,
        );
      }
    }
    const slot = new Float32Array(corners[l] * 2);
    for (let c = 0; c < corners[l]; c++) slot.set([base + c * CORNER, stride], c * 2);
    const level = new THREE.BufferGeometry();
    // (three counts the vertices by the places; the shader takes them from the texture)
    level.setAttribute("position", new THREE.BufferAttribute(new Float32Array(corners[l] * 3), 3));
    level.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(corners[l] * 3), 3));
    level.setAttribute("aSlot", new THREE.BufferAttribute(slot, 2));
    levels.push(level);
    base += stride * figures.length;
  }

  const rows = BONE_COUNT * 12;
  const anim = new Float32Array(figures.length * FRAMES * rows);
  const stride = figures.map((figure, f) => {
    const { joints } = figure[0];
    bakeClips({ joints }, anim.subarray(f * FRAMES * rows, (f + 1) * FRAMES * rows));
    return { walk: strideOf({ joints }, "walk"), run: strideOf({ joints }, "run") };
  });
  for (const figure of figures) for (const part of figure) part.geometry.dispose();
  return { figures: figures.length, stride, mesh: data(mesh, MESH_WIDTH), anim: data(anim, BONE_COUNT * 3), map, levels };
}
