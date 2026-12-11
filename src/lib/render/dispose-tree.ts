import * as THREE from "three";

/** Active reference counts for shared cached textures currently bound to live player or opponent rigs */
const retainedTextures = new Map<THREE.Texture, number>();

/** Marks a cached texture as bound to an active rig so LRU eviction and cache clears will not dispose it */
export function retainTexture(tex: THREE.Texture | null | undefined): void {
  if (!tex) return;
  retainedTextures.set(tex, (retainedTextures.get(tex) ?? 0) + 1);
}

/** Releases one active rig reference to a cached texture */
export function releaseTexture(tex: THREE.Texture | null | undefined): void {
  if (!tex) return;
  const next = (retainedTextures.get(tex) ?? 0) - 1;
  if (next > 0) retainedTextures.set(tex, next);
  else retainedTextures.delete(tex);
}

/** True while at least one live player or opponent rig holds a reference to `tex` */
export function isTextureRetained(tex: THREE.Texture | null | undefined): boolean {
  return tex != null && (retainedTextures.get(tex) ?? 0) > 0;
}

/** Evicts least-recently-used non-retained textures from a Map until `cache.size <= maxEntries` */
export function evictTextureLru<T extends THREE.Texture>(cache: Map<string, T>, maxEntries: number): void {
  if (cache.size <= maxEntries) return;
  for (const [key, tex] of cache) {
    if (cache.size <= maxEntries) break;
    if (isTextureRetained(tex)) continue;
    cache.delete(key);
    disposeTexture(tex);
  }
}

/** Disposes and removes all non-retained textures from a Map */
export function clearTextureCache<T extends THREE.Texture>(cache: Map<string, T>): void {
  for (const [key, tex] of [...cache.entries()]) {
    if (isTextureRetained(tex)) continue;
    cache.delete(key);
    disposeTexture(tex);
  }
}

/**
 * Fully disposes an evicted or cleared texture: frees its GPU handle (`tex.dispose()`), closes any decoded
 * `ImageBitmap` backing store, and zeroes any `HTMLCanvasElement` atlas backing store so CPU/GPU memory is released.
 * Leaves render-target textures untouched.
 */
export function disposeTexture(tex: THREE.Texture | null | undefined): void {
  if (!tex) return;
  if ((tex as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) return;
  tex.dispose();
  const img = tex.image as unknown;
  if (!img || typeof img !== "object") return;
  if (typeof (img as ImageBitmap).close === "function") {
    try {
      (img as ImageBitmap).close();
    } catch {
      // Already closed or detached
    }
    return;
  }
  const isCanvas =
    (typeof HTMLCanvasElement !== "undefined" && img instanceof HTMLCanvasElement) ||
    (typeof (img as HTMLCanvasElement).getContext === "function" &&
      typeof (img as HTMLCanvasElement).width === "number" &&
      typeof (img as HTMLCanvasElement).height === "number");
  if (isCanvas) {
    (img as HTMLCanvasElement).width = 0;
    (img as HTMLCanvasElement).height = 0;
  }
}

/**
 * Disposes an evicted or cleared GLB template scene: frees all unique geometries, non-`lcKeep` materials,
 * and every texture (including `ImageBitmap.close()` and canvas zeroing via `disposeTexture`).
 */
export function disposeTemplate(
  root: THREE.Object3D,
  extraTextures?: Iterable<THREE.Texture | null | undefined>
): void {
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => materials.add(m));
    else if (mat) materials.add(mat);
    if (mesh.customDepthMaterial) materials.add(mesh.customDepthMaterial);
    if (mesh.customDistanceMaterial) materials.add(mesh.customDistanceMaterial);
  });
  const textures = new Set<THREE.Texture>();
  for (const m of materials) {
    if (m.userData?.lcKeep) continue;
    for (const value of Object.values(m)) if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture);
    m.dispose();
  }
  for (const g of geometries) g.dispose();
  if (extraTextures) {
    for (const t of extraTextures) if (t) textures.add(t);
  }
  for (const t of textures) disposeTexture(t);
}

/**
 * Frees the GPU side of everything under `root`: geometries, materials and their textures. Safe for objects that
 * share cached geometry or materials with a later copy, since three.js uploads them again on the next draw.
 */
export function disposeTree(root: THREE.Object3D): void {
  const materials = new Set<THREE.Material>();
  const geometries = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mat = mesh.material;
    if (Array.isArray(mat)) mat.forEach((m) => materials.add(m));
    else if (mat) materials.add(mat);
    if (mesh.customDepthMaterial) materials.add(mesh.customDepthMaterial);
    if (mesh.customDistanceMaterial) materials.add(mesh.customDistanceMaterial);
  });
  const textures = new Set<THREE.Texture>();
  for (const m of materials) {
    // A material shared for good (placeholder-material.ts): disposing it would drop its program for the next user
    if (m.userData?.lcKeep) continue;
    for (const value of Object.values(m)) if ((value as THREE.Texture | null)?.isTexture) textures.add(value as THREE.Texture);
    m.dispose();
  }
  for (const g of geometries) g.dispose();
  // A render target's own texture (the cars' live reflection map) belongs to its target: disposing it here would
  // delete the GL texture the target keeps rendering into
  for (const t of textures) if (!(t as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) t.dispose();
}
