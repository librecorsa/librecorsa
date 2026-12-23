/**
 * The road's textures of the free-roam city, laid flat on the ground: one tile a metre, east and south.
 *
 * That is what the city's own model has, too, but counted from the far corner of its map: at 2,000 and more, compressing
 * the model rounds the coordinates to whole tiles. A ninth of the asphalt and most of the road markings drew as streaks.
 * Made here from where the road is, they cost no download and are exact.
 */
import * as THREE from "three";

/** The materials that lie flat on the road; a kerb's or a pavement's texture runs round its edge */
const FLAT = /^(Asphalt|LaneMarking)\d+_/;

const lay = (geometry: THREE.BufferGeometry, world: THREE.Matrix4): void => {
  const position = geometry.getAttribute("position");
  const uv = new Float32Array(position.count * 2);
  const p = new THREE.Vector3();
  let fromU = 0;
  let fromV = 0;
  for (let i = 0; i < position.count; i++) {
    p.fromBufferAttribute(position, i).applyMatrix4(world);
    // Whole tiles off, near this piece of road: the numbers stay small, and it meets the next one without a seam
    if (i === 0) {
      fromU = Math.floor(p.x);
      fromV = Math.floor(p.z);
    }
    uv[2 * i] = p.x - fromU;
    uv[2 * i + 1] = p.z - fromV;
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
};

/** Every flat road surface under the circuit's root; how many it laid */
export function layRoadTextures(trackRoot: THREE.Object3D): number {
  trackRoot.updateMatrixWorld(true);
  const done = new Set<THREE.BufferGeometry>();
  trackRoot.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || !FLAT.test(mesh.material.name) || done.has(mesh.geometry)) return;
    done.add(mesh.geometry);
    lay(mesh.geometry, mesh.matrixWorld);
  });
  return done.size;
}
