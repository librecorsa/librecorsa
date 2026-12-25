/**
 * The rays under a wheel's texts (src/lib/render/digital-item-fit.ts) look at the few triangles they can meet and find
 * what they found among all of the wheel's: the same depth to the last bit, or the same nothing.
 *   npx tsx scripts/verify/verify-wheel-text-rays.ts
 *
 * On wheels made here, as heavy as the Vanwall's (1.2 s in the frame that first drew it, 25 Dec 2026).
 */
import assert from "node:assert/strict";
import * as THREE from "three";
import { nearColumn, surfaceCaster, surfaceMeshes } from "../../src/lib/render/digital-item-fit";

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const triangles = (meshes: readonly THREE.Mesh[]) => meshes.reduce((n, m) => n + (m.geometry.getIndex()?.count ?? m.geometry.getAttribute("position").count) / 3, 0);

/** The rays as they were: every triangle of every mesh looked at */
function fullCast(host: THREE.Object3D, frame: THREE.Matrix4, meshes: THREE.Mesh[], x: number, z: number) {
  const world = new THREE.Matrix4().multiplyMatrices(host.matrixWorld, frame);
  // (the file's REACH_FRONT_M and REACH_BEHIND_M)
  const front = 0.004;
  const behind = 0.015;
  return (y: number) => {
    const from = new THREE.Vector3(x, y, z - front).applyMatrix4(world);
    const dir = new THREE.Vector3(x, y, z + behind).applyMatrix4(world).sub(from);
    const length = dir.length();
    const reach = front + behind;
    const ray = new THREE.Raycaster(from, dir.divideScalar(length), 0, length);
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit ? (hit.distance / length) * reach - front : null;
  };
}

/** A wheel of `rings` x 2 x 160 bumpy triangles about the texts' screen, turned and moved as a car's is */
function wheel(rings: number, how: "indexed" | "plain" | "quantized") {
  const car = new THREE.Group();
  car.position.set(3, 0.2, -7);
  car.rotation.set(0.02, 1.1, -0.01);
  const steer = new THREE.Group();
  steer.position.set(0.3, 0.9, 0.4);
  steer.rotation.set(0.35, 0, 0.2);
  car.add(steer);
  const add = (geometry: THREE.BufferGeometry, scale = 1, z = 0) => {
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    mesh.rotation.y = Math.PI;
    mesh.position.z = z;
    mesh.scale.setScalar(scale);
    steer.add(mesh);
    return mesh;
  };
  let face: THREE.BufferGeometry = new THREE.PlaneGeometry(0.3, 0.2, 160, rings);
  const pos = face.getAttribute("position");
  for (let i = 0; i < pos.count; i++) pos.setZ(i, 0.004 * Math.sin(pos.getX(i) * 310) * Math.cos(pos.getY(i) * 270) + (i % 7) * 0.0002);
  if (how === "plain") face = face.toNonIndexed();
  if (how === "quantized") {
    const q = new Int16Array(pos.count * 3);
    for (let i = 0; i < pos.count * 3; i++) q[i] = Math.round((pos.array[i] / 0.2) * 32767);
    face.setAttribute("position", new THREE.BufferAttribute(q, 3, true));
  }
  add(face, how === "quantized" ? 0.2 : 1, 0.004);
  // A rim through the picture, buttons standing towards the driver, and a screen that ends in the middle of it
  add(new THREE.TorusGeometry(0.14, 0.015, 24, 200));
  for (let i = 0; i < 12; i++) add(new THREE.SphereGeometry(0.008, 24, 16), 1, -0.004).position.set(-0.11 + i * 0.02, 0.03 * Math.sin(i), -0.004);
  add(new THREE.PlaneGeometry(0.06, 0.014), 1, -0.006);
  car.updateMatrixWorld(true);
  return steer;
}

console.log("== The same depths");
for (const how of ["indexed", "plain", "quantized"] as const) {
  check(`a wheel of ${how} triangles: every ray of 24 texts finds the same depth to the last bit`, () => {
    const steer = wheel(60, how);
    const meshes = surfaceMeshes(steer);
    let hits = 0;
    let misses = 0;
    for (let i = 0; i < 24; i++) {
      const x = -0.16 + i * 0.0139;
      const z = (i % 3) * 0.002 - 0.002;
      const frame = new THREE.Matrix4().makeRotationZ((i % 5) * 0.1).setPosition(0, 0.002 * i - 0.02, 0);
      const cast = surfaceCaster(steer, frame, meshes, x, z);
      const full = fullCast(steer, frame, meshes, x, z);
      for (let y = -0.13; y <= 0.13; y += 0.0101) {
        const d = cast(y);
        assert.equal(d, full(y), `text ${i} at ${y}`);
        if (d === null) misses++;
        else hits++;
      }
    }
    assert.ok(hits > 200 && misses > 20, `${hits} hits, ${misses} misses: both looked at`);
  });
}
check("a node that is mirrored or carries a scale: the same", () => {
  const steer = wheel(40, "indexed");
  const meshes = surfaceMeshes(steer);
  for (const s of [new THREE.Vector3(-1, 1, 1), new THREE.Vector3(3.7, 3.7, 1), new THREE.Vector3(1, 1, 1.5)]) {
    const frame = new THREE.Matrix4().makeScale(s.x, s.y, s.z);
    for (const x of [-0.021, 0, 0.0133]) {
      const cast = surfaceCaster(steer, frame, meshes, x, 0.001);
      const full = fullCast(steer, frame, meshes, x, 0.001);
      for (let y = -0.05; y <= 0.05; y += 0.003) assert.equal(cast(y), full(y), `scale ${s.toArray()}, x ${x}, y ${y}`);
    }
  }
});
check("a ray along the seam of two triangles meets one of them", () => {
  const steer = new THREE.Group();
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.1, 2, 2), new THREE.MeshBasicMaterial());
  plate.rotation.y = Math.PI;
  plate.position.z = 0.002;
  steer.add(plate);
  steer.updateMatrixWorld(true);
  const cast = surfaceCaster(steer, new THREE.Matrix4(), surfaceMeshes(steer), 0, 0);
  for (const y of [-0.05, -0.02, 0, 0.02, 0.05]) {
    const d = cast(y);
    assert.ok(d !== null && Math.abs(d - 0.002) < 1e-9, `${y}: ${d}`);
  }
});

console.log("== Far fewer triangles");
check("a text's rays look at a small part of a heavy wheel, once per text and not once per ray", () => {
  const steer = wheel(700, "indexed");
  const meshes = surfaceMeshes(steer);
  const all = triangles(meshes);
  assert.ok(all > 220_000, `${all}`);
  const near = triangles(nearColumn(meshes, steer.matrixWorld, 0.01, 0));
  assert.ok(near > 0 && near < all / 40, `${near} of ${all}`);
  console.log(`      ${near} of ${all} triangles`);
});
check("a mesh that is more than its triangles stays whole; one out of reach is left out", () => {
  const steer = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(0.1, 0.1);
  const several = new THREE.Mesh(geometry, [new THREE.MeshBasicMaterial()]);
  const instanced = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial(), 2);
  const part = new THREE.Mesh(geometry.clone(), new THREE.MeshBasicMaterial());
  part.geometry.setDrawRange(0, 3);
  const away = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  away.position.x = 1;
  const behind = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  behind.position.z = 1;
  steer.add(several, instanced, part, away, behind);
  steer.updateMatrixWorld(true);
  const near = nearColumn([several, instanced, part, away, behind], steer.matrixWorld, 0, 0);
  assert.deepEqual(near, [several, instanced, part]);
});

console.log(`\n${passed} checks passed`);
