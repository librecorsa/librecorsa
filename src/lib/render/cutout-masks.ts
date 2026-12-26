/**
 * Where the leaves, wire and banners of a circuit are holes: a cut-out texture lives on the GPU, compressed, so its
 * transparency is drawn small into one target and read back. The TV cameras' sight lines go through the holes, as the
 * picture does (segment-occluder.ts); a leaf card taken for a wall hides the road from every camera in a wood.
 */
import * as THREE from "three";
import type { GpuReadback } from "./grass-edge";
import { queueCompile } from "./compile-queue";
import type { Cutout } from "./segment-occluder";

/** A texture's holes are kept this fine (texels a side) */
const SIZE = 128;
const PER_ROW = 16;
/** No circuit comes near it, and every GPU takes a target this tall (4096): the textures past it count as solid */
const MAX_TILES = 512;
/** What covers less than this of what is behind it lets the eye through */
const COVERS = 0.45;

const materialsOf = (mesh: THREE.Mesh) => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);

/** The texture that may cut holes in what this material covers */
function holeMap(m: THREE.Material): THREE.Texture | null {
  if (!(m.alphaTest > 0 || m.alphaToCoverage || m.alphaHash || m.transparent)) return null;
  const { map } = m as THREE.MeshBasicMaterial;
  return map?.image ? map : null;
}

/** A tile's square of the target, over 0..1 of the texture, however the material moves its texture about */
function tile(k: number, rows: number, map: THREE.Texture | null, from = 0, to = 1): THREE.BufferGeometry {
  const x = k % PER_ROW;
  const y = Math.floor(k / PER_ROW);
  const pos: number[] = [];
  const uv: number[] = [];
  const back = new THREE.Matrix3();
  if (map) {
    if (map.matrixAutoUpdate) map.updateMatrix();
    back.copy(map.matrix).invert();
  }
  const at = new THREE.Vector2();
  for (const [u, v] of [[0, from], [1, from], [0, to], [1, to]]) {
    pos.push(((x + u) / PER_ROW) * 2 - 1, ((y + v) / rows) * 2 - 1, 0);
    at.set(u, v).applyMatrix3(back);
    uv.push(at.x, at.y);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  for (const name of ["uv", "uv1", "uv2", "uv3"]) g.setAttribute(name, new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex([0, 1, 2, 2, 1, 3]);
  return g;
}

const flat = (map: THREE.Texture | null, opacity = 1) =>
  new THREE.MeshBasicMaterial({ map, opacity, transparent: true, blending: THREE.NoBlending, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });

/** The masks in what was read back, one for each tile after the first: that one is covered in its lower half only, which tells which row came first */
export function masksOf(px: ArrayLike<number>, tiles: number, rows: number): Uint8Array[] {
  const width = PER_ROW * SIZE;
  const height = rows * SIZE;
  const alphaAt = (x: number, y: number) => px[(y * width + x) * 4 + 3];
  const upward = alphaAt(SIZE / 2, SIZE / 4) > 127 && alphaAt(SIZE / 2, (SIZE * 3) / 4) < 128;
  return Array.from({ length: tiles - 1 }, (_, i) => {
    const k = i + 1;
    const x0 = (k % PER_ROW) * SIZE;
    const y0 = Math.floor(k / PER_ROW) * SIZE;
    const out = new Uint8Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) out[y * SIZE + x] = alphaAt(x0 + x, upward ? y0 + y : height - 1 - y0 - y);
    return out;
  });
}

/** Reads the holes of everything these meshes wear. Answers for a material: null where it has none */
export async function readCutouts(renderer: GpuReadback, meshes: readonly THREE.Object3D[]): Promise<(m: THREE.Material) => Cutout | null> {
  const maps = new Set<THREE.Texture>();
  for (const mesh of meshes) for (const m of materialsOf(mesh as THREE.Mesh)) {
    const map = m && holeMap(m);
    if (map) maps.add(map);
  }
  if (maps.size === 0 || !renderer.readRenderTargetPixelsAsync) return () => null;
  const list = [...maps].slice(0, MAX_TILES - 1);
  const tiles = list.length + 1;
  const rows = Math.ceil(tiles / PER_ROW);
  const width = PER_ROW * SIZE;
  const height = rows * SIZE;
  const target = new THREE.WebGLRenderTarget(width, height, { depthBuffer: false });
  const scene = new THREE.Scene();
  const add = (g: THREE.BufferGeometry, m: THREE.Material, order: number) => {
    const quad = new THREE.Mesh(g, m);
    quad.frustumCulled = false;
    quad.renderOrder = order;
    scene.add(quad);
  };
  add(tile(0, rows, null), flat(null, 0), 0);
  add(tile(0, rows, null, 0, 0.5), flat(null), 1);
  list.forEach((map, i) => add(tile(i + 1, rows, map), flat(map), 1));
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 2);
  camera.position.z = 1;
  let px: ArrayLike<number>;
  try {
    // Its turn on the GPU is over once the picture is asked for: what waits behind it needn't wait for it to arrive
    const { arrives } = await queueCompile(
      renderer,
      async () => {
        const prevTarget = renderer.getRenderTarget();
        const prevMrt = renderer.getMRT?.() ?? null;
        try {
          renderer.setMRT?.(null);
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
        } finally {
          renderer.setRenderTarget(prevTarget);
          renderer.setMRT?.(prevMrt);
        }
        // (three's WebGL renderer fills a buffer it is given; its WebGPU one takes none, and makes its own)
        const webgl = (renderer as { isWebGLRenderer?: boolean }).isWebGLRenderer === true;
        const read = renderer.readRenderTargetPixelsAsync! as (...a: unknown[]) => Promise<ArrayLike<number>>;
        return { arrives: read.call(renderer, target, 0, 0, width, height, ...(webgl ? [new Uint8Array(width * height * 4)] : [])) };
      },
      "cut-out masks",
      false
    );
    px = await arrives;
  } finally {
    target.dispose();
    for (const quad of scene.children as THREE.Mesh[]) {
      quad.geometry.dispose();
      (quad.material as THREE.Material).dispose();
    }
  }
  const alphas = new Map(masksOf(px, tiles, rows).map((alpha, i) => [list[i], alpha]));
  const found = new Map<THREE.Material, Cutout | null>();
  return (m) => {
    const known = found.get(m);
    if (known !== undefined) return known;
    const map = holeMap(m);
    const alpha = map && alphas.get(map);
    const cutoff = (255 * COVERS) / Math.max(0.01, m.opacity);
    const cut = map && alpha?.some((a) => a < cutoff) ? { alpha, size: SIZE, cutoff, channel: map.channel, wrapS: map.wrapS, wrapT: map.wrapT } : null;
    found.set(m, cut);
    return cut;
  };
}
