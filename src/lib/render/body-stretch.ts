import * as THREE from "three";
import { relativeMatrix, WHEEL_NODES, WHEEL_SIDES } from "./corner-rig";

/** What a ported GLB's `CAR` extras place along the car (ported-car-model.ts `PortedExtras`) */
interface PlacedExtras {
  wheelCentres?: Record<string, [number, number, number]>;
  wheelbaseM?: number;
  steer?: { pivot?: [number, number, number] };
  cameras?: Record<string, { pos: [number, number, number] }>;
  digitalItems?: { attach?: string; frame?: number[] }[];
  extFx?: { exhaustFlames?: { position: [number, number, number] }[]; lights?: { position: [number, number, number] }[] };
}

/** The chase views, behind the car: they keep their distance to its rear axle */
const BEHIND_THE_CAR: ReadonlySet<string> = new Set(["nearChase", "farChase"]);

/**
 * A copy of a ported car's template (`car`: its `CAR` root in it is found by `rootOf`) with its body `length` times as
 * long, about the middle of its axles: for a car whose model is short of the wheelbase its physics runs (V4's GT-R
 * GT1, sim/v4-wheelbase.ts). The wheel arches move with the axles, so the wheels sit in them.
 *
 * Only what is long gets longer: the bodywork, its glass, lamps and plates, and the cabin. What is round or has to
 * keep its angle moves whole to its new place: the wheels and hubs, the steering wheel, and each mirror's glass (a
 * stretched glass would look somewhere else). The dash's display and dials stand across the car, so a longer car
 * leaves them as they are. The cameras, the display's texts and the exhausts' flames move with what they are on.
 *
 * The template itself stays as it was, for the cars that wear the model as it is; the copy shares its materials and
 * its wheels' and steering wheel's geometry. Not for a model with a driver of its own (`DRIVER`, skinned), pivoted
 * parts of the extension (needles, wipers, doors) or animations: no car that stretches has any.
 */
export function stretchPortedCar(template: THREE.Group, length: number, rootOf: (scene: THREE.Object3D) => THREE.Object3D): THREE.Group {
  const scene = template.clone(true);
  scene.animations = template.animations;
  scene.updateMatrixWorld(true);
  const car = rootOf(scene);
  // (three's clone copies the extras too: the template's own are not touched)
  const extras = car.userData as PlacedExtras;
  const front = extras.wheelCentres?.WHEEL_LF?.[2];
  const rear = extras.wheelCentres?.WHEEL_LR?.[2];
  if (front === undefined || rear === undefined) {
    console.warn("Ported car model has no wheelCentres: its body is left at its own length");
    return scene;
  }
  const mid = 0.5 * (front + rear);
  /** How far along the car something at `z` (car frame, m) moves */
  const shift = (z: number) => (length - 1) * (z - mid);

  const stretch = new THREE.Matrix4().makeTranslation(0, 0, mid);
  stretch.multiply(new THREE.Matrix4().makeScale(1, 1, length)).multiply(new THREE.Matrix4().makeTranslation(0, 0, -mid));
  /** `m`, a move in the car's frame, on the mesh's own vertices */
  const bake = (mesh: THREE.Mesh, m: THREE.Matrix4) => {
    const at = relativeMatrix(mesh, car);
    mesh.geometry = mesh.geometry.clone().applyMatrix4(at.clone().invert().multiply(m).multiply(at));
  };
  const meshesOf = (node: THREE.Object3D) => {
    const meshes: THREE.Mesh[] = [];
    node.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });
    return meshes;
  };
  const isMirror = (node: THREE.Object3D) => /^MIRROR_\d+$/.test(node.name);

  // The parts that move whole, by their node
  const whole = new Set<THREE.Object3D>();
  for (const name of ["STEER", ...WHEEL_NODES, ...WHEEL_SIDES.map((side) => `HUB_${side}`)]) {
    const node = scene.getObjectByName(name);
    if (!node) continue;
    whole.add(node);
    // Its pivot's place in the car's frame, moved, and back in its parent's
    const place = new THREE.Vector3().setFromMatrixPosition(relativeMatrix(node, car));
    place.z += shift(place.z);
    node.position.copy(place.applyMatrix4(relativeMatrix(node.parent ?? car, car).invert()));
  }
  const visit = (node: THREE.Object3D) => {
    if (whole.has(node)) return;
    if (isMirror(node)) {
      const meshes = meshesOf(node);
      const box = new THREE.Box3();
      const v = new THREE.Vector3();
      for (const mesh of meshes) {
        const at = relativeMatrix(mesh, car);
        const pos = mesh.geometry.getAttribute("position");
        for (let i = 0; i < pos.count; i++) box.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(at));
      }
      if (box.isEmpty()) return;
      const move = new THREE.Matrix4().makeTranslation(0, 0, shift(0.5 * (box.min.z + box.max.z)));
      for (const mesh of meshes) bake(mesh, move);
      return;
    }
    if ((node as THREE.Mesh).isMesh) bake(node as THREE.Mesh, stretch);
    for (const child of node.children) visit(child);
  };
  const body = scene.getObjectByName("BODY");
  if (body) visit(body);

  const move = (p: number[] | undefined, at = 2) => {
    if (p) p[at] += shift(p[at]);
  };
  for (const centre of Object.values(extras.wheelCentres ?? {})) move(centre);
  if (extras.wheelbaseM !== undefined) extras.wheelbaseM *= length;
  move(extras.steer?.pivot);
  for (const [view, camera] of Object.entries(extras.cameras ?? {})) {
    if (BEHIND_THE_CAR.has(view)) camera.pos[2] += shift(rear);
    else move(camera.pos);
  }
  // (a text on the steering wheel is placed in the wheel's own frame)
  for (const item of extras.digitalItems ?? []) if (item.attach === "BODY") move(item.frame, 14);
  for (const flame of extras.extFx?.exhaustFlames ?? []) move(flame.position);
  for (const light of extras.extFx?.lights ?? []) move(light.position);
  scene.updateMatrixWorld(true);
  return scene;
}
