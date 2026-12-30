/**
 * The ground of a circuit with no 3D model (the Test Pad, test-content/tracks/test_pad): the colliders a circuit's GLB
 * carries, made from its samples, so V4 has a road to drive on and the session takes the circuit on as any other.
 * Hidden: what is drawn is the scene's procedural stand-in (scene-builder.ts). No hosted circuit comes without a model.
 */
import * as THREE from "three";
import type { BuiltTrackData } from "./track-data";

/** The road collider reaches this far past each edge of the road (m), as a converted circuit's does */
const ROAD_MARGIN_M = 1.6;
/** Grass this far round the circuit (m), this much under the road (m), in squares of about this size (m) */
const GRASS_REACH_M = 120;
const GRASS_DROP_M = 0.02;
const GRASS_CELL_M = 20;

type Samples = Pick<BuiltTrackData, "samples">["samples"];

const hiddenMesh = (name: string, geometry: THREE.BufferGeometry, userData: Record<string, unknown>): THREE.Mesh => {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ visible: false }));
  mesh.name = name;
  mesh.userData = { hidden: true, ...userData };
  mesh.visible = false;
  return mesh;
};

/** A closed band along the lap, `marginM` past each edge of the road, facing up */
function band(samples: Samples, marginM: number): THREE.BufferGeometry {
  const n = samples.length;
  const at = new Float32Array(n * 6);
  const index: number[] = [];
  const p = new THREE.Vector3();
  samples.forEach((s, i) => {
    const half = s.width / 2 + marginM;
    p.copy(s.position).addScaledVector(s.binormal, -half).toArray(at, i * 6);
    p.copy(s.position).addScaledVector(s.binormal, half).toArray(at, i * 6 + 3);
    const a = i * 2;
    const b = ((i + 1) % n) * 2;
    index.push(a, a + 1, b, a + 1, b + 1, b);
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(at, 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** The track root of a circuit without a model: its road collider, the road's surface on it and the grass round it */
export function modellessTrackRoot(track: { samples: Samples }): THREE.Group {
  const { samples } = track;
  const root = new THREE.Group();
  root.name = "Modelless_Circuit_Colliders";
  const collider = band(samples, ROAD_MARGIN_M);
  root.add(hiddenMesh("Track_Collider_Road", collider, { collider: "road", surface: "road" }));
  // (what names the ground: without it the grass under the road does, and the lap is driven on its grip)
  root.add(hiddenMesh("Track_Surface_Road", band(samples, 0), { surface: "road" }));

  collider.computeBoundingBox();
  const box = collider.boundingBox!.clone().expandByScalar(GRASS_REACH_M);
  const width = box.max.x - box.min.x;
  const depth = box.max.z - box.min.z;
  const grass = new THREE.PlaneGeometry(width, depth, Math.ceil(width / GRASS_CELL_M), Math.ceil(depth / GRASS_CELL_M));
  grass.rotateX(-Math.PI / 2);
  grass.translate((box.min.x + box.max.x) / 2, box.min.y + GRASS_REACH_M - GRASS_DROP_M, (box.min.z + box.max.z) / 2);
  root.add(hiddenMesh("Track_Surface_Grass", grass, { surface: "grass" }));
  root.updateMatrixWorld(true);
  return root;
}
