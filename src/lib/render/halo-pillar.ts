import * as THREE from "three";
import { SHADOW_PROXY_LAYER } from "./layers";

/**
 * The upright in front of the driver that carries an F1 car's halo, as a mesh of its own, so the player can leave it
 * out of the onboard views (`hud.haloPillar`). The LC25's model has it as a node; the LC26's halo is one piece, cut
 * here once per model as it loads.
 */
export const HALO_PILLAR_NODE = "HALO_PILLAR";

/** One cut through a paint zone's surface that takes a part of the pillar off it (model space, metres) */
interface PillarCut {
  /** The paint zone's material */
  zone: string;
  /** Holds the whole of the part, and nothing else past the cut: from here to there along each axis (x both ways) */
  box: { absX: number; y: readonly [number, number]; z: readonly [number, number] };
  /** How far past the cut a point is, on the pillar's side (behind it: negative) */
  past: (x: number, y: number, z: number) => number;
  /** The way the surface that closes the cut faces, and the plane it is laid out in (turning anticlockwise as seen from there) */
  facing: (x: number, z: number) => readonly [number, number, number];
  plane: readonly [0 | 1 | 2, 0 | 1 | 2];
  /** The closing surface's baked shading; without it, it is shaded as rounded into what is round it */
  shade?: (z: number) => number;
}

/**
 * The LC26's nose along the pillar's foot: distance ahead, height, how far its surface leans back or ahead, and its
 * baked shading (`_occlusion`), so what closes the foot's hole matches the paint beside it
 */
const LC26_DECK = [
  [0.55, 0.6555, -0.2, 0.7],
  [0.58, 0.6625, -0.19, 0.57],
  [0.61, 0.669, -0.16, 0.55],
  [0.64, 0.671, -0.07, 0.56],
  [0.664, 0.6716, -0.01, 0.57],
  [0.705, 0.6725, -0.01, 0.72],
  [0.76, 0.6705, 0.01, 0.92],
] as const;

function deckAt(z: number): { height: number; lean: number; shade: number } {
  let i = 1;
  while (i < LC26_DECK.length - 1 && z > LC26_DECK[i][0]) i++;
  const [a, b] = [LC26_DECK[i - 1], LC26_DECK[i]];
  const t = (z - a[0]) / (b[0] - a[0]);
  const at = (k: 1 | 2 | 3) => a[k] + (b[k] - a[k]) * t;
  return { height: at(1), lean: at(2), shade: at(3) };
}

/**
 * The LC26's two cuts: under the hoop, along its front edge carried on across the pillar's web (a parabola ahead of the
 * driver); and at the nose, where the pillar's foot is part of the body
 */
export const LC26_HALO_CUTS: readonly PillarCut[] = [
  {
    zone: "EXT_PAINT_SECONDARY",
    box: { absX: 0.2, y: [0.69, 0.9], z: [0.3, 0.72] },
    past: (x, _y, z) => z - (0.425 - 1.6 * x * x),
    facing: (x) => [3.2 * x, 0, 1],
    plane: [0, 1],
  },
  {
    zone: "EXT_PAINT_PRIMARY",
    box: { absX: 0.026, y: [0.65, 0.8], z: [0.551, 0.76] },
    past: (_x, y, z) => y - deckAt(z).height,
    facing: (_x, z) => [0, 1, deckAt(z).lean],
    plane: [2, 0],
    shade: (z) => deckAt(z).shade,
  },
];

function toFloats(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number[] {
  const out: number[] = [];
  for (let i = 0; i < attr.count; i++) for (let k = 0; k < attr.itemSize; k++) out.push(attr.getComponent(i, k));
  return out;
}

/**
 * Takes a cut's part of the pillar off a paint zone's geometry. `rest` keeps everything else, the cut closed so the car
 * shows no hole with the pillar gone; null when there is nothing past the cut (another model's file)
 */
export function splitHaloPillar(source: THREE.BufferGeometry, cut: PillarCut): { rest: THREE.BufferGeometry; pillar: THREE.BufferGeometry } | null {
  if (!source.index || !source.attributes.position || !source.attributes.normal) return null;
  const names = Object.keys(source.attributes);
  const data = new Map(names.map((n) => [n, toFloats(source.attributes[n])]));
  const size = (n: string) => source.attributes[n].itemSize;
  const pos = data.get("position")!;
  const normal = data.get("normal")!;
  const { absX, y: ys, z: zs } = cut.box;
  const past = (i: number): number => {
    const [x, y, z] = [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
    const d = cut.past(x, y, z) || -1e-9;
    return Math.abs(x) < absX && y > ys[0] && y < ys[1] && z > zs[0] && z < zs[1] ? d : Math.min(d, -1e-9);
  };

  const rest: number[] = [];
  const pillar: number[] = [];
  /** The cut's edges, as pairs of new corners, in the direction the cap goes round them */
  const edges: [number, number][] = [];
  const mid = (a: number, b: number, t: number): number => {
    for (const [n, values] of data) {
      const s = size(n);
      for (let k = 0; k < s; k++) values.push(values[a * s + k] * (1 - t) + values[b * s + k] * t);
    }
    return pos.length / 3 - 1;
  };
  const index = source.index;
  for (let t = 0; t < index.count; t += 3) {
    const tri = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
    const d = tri.map(past);
    const count = d.filter((v) => v > 0).length;
    if (count === 0) {
      rest.push(...tri);
      continue;
    }
    if (count === 3) {
      pillar.push(...tri);
      continue;
    }
    // One corner alone on its side of the cut
    const k = d.findIndex((v) => (count === 1 ? v > 0 : v < 0));
    const [a, b, c] = [tri[k], tri[(k + 1) % 3], tri[(k + 2) % 3]];
    const [da, db, dc] = [d[k], d[(k + 1) % 3], d[(k + 2) % 3]];
    const p = mid(a, b, da / (da - db));
    const q = mid(a, c, da / (da - dc));
    const [alone, pair] = count === 1 ? [pillar, rest] : [rest, pillar];
    alone.push(a, p, q);
    pair.push(p, b, c, p, c, q);
    // The kept side of the cut runs p to q on the pair's triangles and q to p on the lone one's
    edges.push(count === 1 ? [p, q] : [q, p]);
  }
  if (!pillar.length || edges.length < 3) return null;

  // The cap: the cut's edges joined into loops
  const key = (i: number) => [0, 1, 2].map((k) => Math.round(pos[i * 3 + k] * 2e4)).join();
  const from = new Map(edges.map((e) => [key(e[0]), e]));
  while (from.size) {
    const [first] = from.values();
    const loop: number[] = [];
    let at: [number, number] | undefined = first;
    while (at) {
      from.delete(key(at[0]));
      if (key(at[0]) !== key(at[1])) loop.push(at[0]);
      at = from.get(key(at[1]));
    }
    if (loop.length < 3) continue;
    const base = pos.length / 3;
    for (const i of loop) {
      const at = mid(i, i, 0);
      const n = new THREE.Vector3(...cut.facing(pos[i * 3], pos[i * 3 + 2])).normalize();
      if (!cut.shade) n.add(new THREE.Vector3(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2])).normalize();
      n.toArray(normal, at * 3);
      const shading = data.get("_occlusion");
      if (cut.shade && shading) shading[at] = cut.shade(pos[i * 3 + 2]);
    }
    const flat = loop.map((i) => new THREE.Vector2(pos[i * 3 + cut.plane[0]], pos[i * 3 + cut.plane[1]]));
    for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(flat, [])) {
      const turn = (flat[b].x - flat[a].x) * (flat[c].y - flat[a].y) - (flat[c].x - flat[a].x) * (flat[b].y - flat[a].y);
      rest.push(...(turn > 0 ? [a, b, c] : [a, c, b]).map((i) => base + i));
    }
  }

  const build = (tris: number[]): THREE.BufferGeometry => {
    const slot = new Map<number, number>();
    const out = new THREE.BufferGeometry();
    const list = tris.map((i) => {
      if (!slot.has(i)) slot.set(i, slot.size);
      return slot.get(i)!;
    });
    for (const [n, values] of data) {
      const s = size(n);
      const kept = new Float32Array(slot.size * s);
      for (const [i, j] of slot) for (let k = 0; k < s; k++) kept[j * s + k] = values[i * s + k];
      out.setAttribute(n, new THREE.BufferAttribute(kept, s));
    }
    out.setIndex(list);
    return out;
  };
  return { rest: build(rest), pillar: build(pillar) };
}

/** Gives a loaded F1 model a halo pillar of its own when it is part of the body */
export function separateHaloPillar(model: THREE.Object3D, cuts: readonly PillarCut[] = LC26_HALO_CUTS): void {
  const body = model.getObjectByName("BODY");
  if (!body || model.getObjectByName(HALO_PILLAR_NODE)) return;
  const meshes: THREE.Mesh[] = [];
  body.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) meshes.push(obj as THREE.Mesh);
  });
  const found = cuts.map((cut) => {
    for (const mesh of meshes) {
      if (Array.isArray(mesh.material) || mesh.material.name !== cut.zone) continue;
      const parts = splitHaloPillar(mesh.geometry, cut);
      if (parts) return { mesh, parts };
    }
    return null;
  });
  // All of it or none: half a pillar is worse than one that can't be hidden
  if (!found.every((f) => f !== null)) return;
  const pillar = new THREE.Group();
  pillar.name = HALO_PILLAR_NODE;
  for (const { mesh, parts } of found) {
    mesh.geometry.dispose();
    mesh.geometry = parts.rest;
    const part = new THREE.Mesh(parts.pillar, mesh.material);
    part.name = `${HALO_PILLAR_NODE}_${pillar.children.length}`;
    part.castShadow = mesh.castShadow;
    part.receiveShadow = mesh.receiveShadow;
    part.applyMatrix4(new THREE.Matrix4().copy(body.matrixWorld).invert().multiply(mesh.matrixWorld));
    pillar.add(part);
  }
  body.add(pillar);
}

/** Shows the pillar or leaves it out of every view; its shadow stays */
export function showHaloPillar(pillar: THREE.Object3D, shown: boolean): void {
  pillar.traverse((obj) => obj.layers.set(shown ? 0 : SHADOW_PROXY_LAYER));
}
