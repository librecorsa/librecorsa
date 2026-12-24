/**
 * The moving suspension arms (`src/lib/render/suspension-arms.ts`): over a wheel's travel and its steering, with the
 * body heaved, pitched and rolled, each kind of arm keeps its outer end on the wheel and its root where the car holds
 * it, and the kinds that must keep their length do. No car model is needed: the arms here are bare nodes.
 *
 *   npx tsx scripts/verify/verify-suspension-arms.ts
 */
import * as THREE from "three";
import { createSuspensionArms, type ArmHub, type ArmKind } from "../../src/lib/render/suspension-arms";

let passed = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (!cond) {
    console.error(`FAIL ${name}${detail ? ` (${detail})` : ""}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ""}`);
}

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const CENTRE = v(0.8, 0.34, 1.375);

interface Case {
  kind: ArmKind;
  steers?: boolean;
  root: THREE.Vector3;
  tip: THREE.Vector3;
  /** A wishbone's hinge line */
  hinge?: THREE.Vector3;
}

// A front left corner of the RS 5 DTM's size
const CASES: Case[] = [
  { kind: "wishbone", root: v(0.37, 0.36, 1.33), tip: v(0.635, 0.42, 1.353), hinge: v(0.1, 0.03, 1).normalize() },
  { kind: "wishbone", steers: true, root: v(0.27, 0.15, 1.38), tip: v(0.703, 0.175, 1.386), hinge: v(-0.2, -0.05, 1).normalize() },
  { kind: "trackrod", root: v(0.315, 0.372, 1.551), tip: v(0.685, 0.454, 1.505) },
  { kind: "pushrod", root: v(0.33, 0.512, 1.26), tip: v(0.655, 0.218, 1.38) },
  { kind: "pushrod", steers: true, root: v(0.33, 0.512, 1.26), tip: v(0.655, 0.218, 1.38) },
  { kind: "link", root: v(0.171, 0.34, 1.13), tip: v(0.689, 0.362, 1.24) },
];

for (const c of CASES) {
  const label = `${c.kind}${c.steers ? " that steers" : ""}`;
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  const body = new THREE.Group();
  const steer = new THREE.Group();
  steer.position.copy(CENTRE);
  root.add(chassis, steer);
  chassis.add(body);
  const arm = new THREE.Object3D();
  arm.name = "ARM_LF_1";
  arm.userData.arm = { kind: c.kind, tip: c.tip.toArray(), ...(c.steers ? { steers: true } : {}) };
  arm.position.copy(c.root);
  // The node's frame: local z along a rod or a wishbone's hinge, a wishbone's x across the hinge
  const reach = c.tip.clone().sub(c.root);
  const z = c.hinge?.clone() ?? reach.clone().normalize();
  const x = (c.hinge ? reach.clone() : v(0, 1, 0)).addScaledVector(z, -(c.hinge ? reach.dot(z) : z.y)).normalize();
  arm.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, new THREE.Vector3().crossVectors(z, x), z));
  body.add(arm);
  root.updateMatrixWorld(true);
  const tipLocal = arm.worldToLocal(c.tip.clone());
  const arms = createSuspensionArms(body, root, new Map<string, ArmHub>([["LF", { steer, centre: CENTRE.clone() }]]), new THREE.Matrix4());
  check(`${label}: found`, arms !== null);
  const follows = c.steers || c.kind === "trackrod";

  let worst = 0;
  let stretch = 0;
  let slip = 0;
  let sideways = 0;
  for (const travel of [-0.06, -0.03, 0, 0.03, 0.055]) {
    for (const lock of [-0.42, -0.1, 0, 0.1, 0.42]) {
      for (const [heave, pitch, roll] of [[0, 0, 0], [-0.02, 0.012, 0.02], [0.015, -0.01, -0.03]]) {
        steer.position.y = CENTRE.y + travel;
        steer.rotation.y = lock;
        chassis.position.y = heave;
        chassis.rotation.set(pitch, 0, roll);
        arms!.update();
        root.updateMatrixWorld(true);
        const tip = arm.localToWorld(tipLocal.clone());
        const want = c.tip.clone().sub(CENTRE);
        if (follows) want.applyAxisAngle(v(0, 1, 0), lock);
        worst = Math.max(worst, tip.distanceTo(want.add(steer.position)));
        const at = arm.getWorldPosition(v(0, 0, 0));
        const held = body.localToWorld(c.root.clone());
        stretch = Math.max(stretch, Math.abs(at.distanceTo(tip) - reach.length()));
        const moved = at.clone().sub(held);
        slip = Math.max(slip, moved.length());
        // A pushrod's root gives way along the rod and nowhere else
        const along = tip.clone().sub(at).normalize();
        sideways = Math.max(sideways, moved.addScaledVector(along, -moved.dot(along)).length());
      }
    }
  }
  const mm = (m: number) => `${(m * 1000).toFixed(3)} mm`;
  check(`${label}: its outer end stays on the wheel`, worst < 1e-5, mm(worst));
  if (c.kind === "trackrod" || c.kind === "pushrod") check(`${label}: it keeps its length`, stretch < 1e-5, mm(stretch));
  else check(`${label}: its root stays on the chassis`, slip < 1e-5, mm(slip));
  if (c.kind === "pushrod") check(`${label}: its root moves along the rod only`, sideways < 1e-5 && slip > 0.01, `${mm(sideways)} across, ${mm(slip)} along`);
}

console.log(`\nAll ${passed} suspension arm checks passed`);
