/**
 * The arch limits (arch-room.ts): the soft hold on a V4 car's drawn hubs, the limit moved for a tyre drawn at V4's
 * size, and the measurement from a model, which reads the bodywork seen from outside and never the inner arch liner.
 *
 * Run: npx tsx src/lib/render/arch-room-test.ts
 */
import * as THREE from "three";
import { ARCH_KNEE_M, ARCH_SINK_MAX_M, drawnHubLimit, measureArchRoom, softArchHub, type ArchCorner } from "./arch-room";
import { ARCH_ROOM, archRoomOf } from "./arch-room-table";

let checks = 0;
let failures = 0;
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${!ok && detail ? `  ${detail}` : ""}`);
}

// The hold
{
  const L = 0.4;
  check("10 mm knee, 8 mm most sink", ARCH_KNEE_M === 0.01 && ARCH_SINK_MAX_M === 0.008);
  check("below the knee: the physics' hub", softArchHub(0.385, L) === 0.385 && softArchHub(L - ARCH_KNEE_M, L) === L - ARCH_KNEE_M);
  check("no limit: the physics' hub", softArchHub(0.5, Number.NaN) === 0.5);
  const e = 1e-6;
  const slope = (softArchHub(L - ARCH_KNEE_M + e, L) - softArchHub(L - ARCH_KNEE_M, L)) / e;
  check("as steep as the hub at the knee (no kink)", Math.abs(slope - 1) < 1e-3, `${slope}`);
  let mono = true;
  let below = true;
  let sinkOk = true;
  for (let y = 0.35; y < 0.5; y += 0.0005) {
    const a = softArchHub(y, L);
    const b = softArchHub(y + 0.0005, L);
    if (b < a - 1e-12) mono = false;
    if (y - a > ARCH_SINK_MAX_M + 1e-12) sinkOk = false;
    if (y < L + ARCH_SINK_MAX_M - ARCH_KNEE_M && a >= L) below = false;
  }
  check("never goes down as the hub goes up", mono);
  check("held under the limit while within the sink cap", below);
  check("never more than 8 mm under the physics' hub", sinkOk);
  check("far past the limit: 8 mm under the physics' (the tyre meets the arch, not the road)", Math.abs(softArchHub(0.45, L) - (0.45 - ARCH_SINK_MAX_M)) < 1e-12);
  check("at the limit: 3.7 mm held (1/e of the knee)", Math.abs(L - softArchHub(L, L) - ARCH_KNEE_M * Math.exp(-1)) < 1e-12);
}

// A tyre drawn at V4's size
{
  const axle = { left: 0.4, right: 0.41, radiusM: 0.2538, restY: 0.3 };
  check("drawn at the model's radius: its limit, each side its own", drawnHubLimit(axle, true, 0.2538) === 0.4 && drawnHubLimit(axle, false, 0.2538) === 0.41);
  check("drawn 35 mm bigger (the Scirocco): the hub's limit 35 mm lower", Math.abs(drawnHubLimit(axle, true, 0.2888) - 0.365) < 1e-12);
  check("drawn smaller: higher", drawnHubLimit(axle, true, 0.24) > 0.4);
  // An at-rest cut (the Oreca's front: 20 mm, its tyre drawn 13 mm bigger): never held within a knee of the rest hub
  const oreca = { left: 0.33, right: 0.33, radiusM: 0.3422, restY: 0.35 };
  check("bodywork in the tyre at rest, drawn bigger: the limit a knee over the rest hub, nothing held at rest", drawnHubLimit(oreca, true, 0.355) === 0.35 + ARCH_KNEE_M && softArchHub(0.35, drawnHubLimit(oreca, true, 0.355)) === 0.35);
}

// The measurement: four corners under a body; over each wheel an inner liner close over the tyre (facing it) and the
// wing's outer skin higher up (facing out)
function points(pts: [number, number, number][], normals: [number, number, number][]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts.flat(), 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(normals.flat(), 3));
  return g;
}
function car(opts: { skinR: number; linerR: number; stray?: number }) {
  const rootG = new THREE.Group();
  const body = new THREE.Group();
  rootG.add(body);
  const R = 0.33;
  const corners: ArchCorner[] = [];
  const mat = new THREE.MeshBasicMaterial();
  for (const [x, z] of [[-0.8, 1.3], [0.8, 1.3], [-0.8, -1.3], [0.8, -1.3]] as const) {
    const steer = new THREE.Group();
    steer.position.set(x, 0.33, z);
    body.add(steer);
    // The wheel itself (left out)
    steer.add(new THREE.Mesh(points([[0, R - 0.001, 0]], [[0, 1, 0]]), mat));
    corners.push({ isFront: z > 0, isLeft: x > 0, steer, tyre: { unloadedRadiusM: R, halfWidthM: 0.15 } });
    const skin: [number, number, number][] = [];
    const skinN: [number, number, number][] = [];
    const liner: [number, number, number][] = [];
    const linerN: [number, number, number][] = [];
    for (let a = -1.2; a <= 1.2001; a += 0.1) {
      for (const dx of [-0.12, 0, 0.12]) {
        const dirY = Math.cos(a);
        const dirZ = Math.sin(a);
        skin.push([x + dx, 0.33 + opts.skinR * dirY, z + opts.skinR * dirZ]);
        skinN.push([0, dirY, dirZ]);
        liner.push([x + dx, 0.33 + opts.linerR * dirY, z + opts.linerR * dirZ]);
        linerN.push([0, -dirY, -dirZ]);
      }
    }
    body.add(new THREE.Mesh(points(skin, skinN), mat));
    body.add(new THREE.Mesh(points(liner, linerN), mat));
    // A brake caliper inside the wheel, facing up: hidden by the wheel, never a limit
    body.add(new THREE.Mesh(points([[x, 0.33 + 0.12, z + 0.05]], [[0, 1, 0]]), mat));
    if (opts.stray !== undefined) body.add(new THREE.Mesh(points([[x, 0.33 + opts.stray, z]], [[0, 1, 0]]), mat));
    // A shadow proxy right over the tyre (left out by name)
    const sh = new THREE.Mesh(points([[x, 0.33 + R, z]], [[0, 1, 0]]), mat);
    sh.name = "CarShadowTwin";
    body.add(sh);
  }
  return { rootG, corners };
}
{
  const { rootG, corners } = car({ skinR: 0.37, linerR: 0.332 });
  const m = measureArchRoom(corners, rootG);
  check("measured", m !== null);
  if (m) {
    check("the limit is the outer skin's: hub 0.33 + 0.37 - 0.33 = 0.37 m (to 0.5 mm: the lowest few skipped)", Math.abs(m.room.front.left - 0.37) < 5e-4 && Math.abs(m.room.rear.left - 0.37) < 5e-4, JSON.stringify(m.room));
    check("not the inner liner (2 mm over the tyre, facing it)", m.room.front.left > 0.36);
    check("the model's radius kept with it", m.room.front.radiusM === 0.33);
    check("the wheel, the parts inside it and the shadow proxy left out", m.corners.every((c) => c.hubMaxY > 0.36));
  }
}
{
  // A wing's side skin within the tyre's width (the tyre flush with it), facing out, 20 mm over the crown: the limit
  const { rootG, corners } = car({ skinR: 0.37, linerR: 0.332 });
  const mat = new THREE.MeshBasicMaterial();
  for (const c of corners) {
    const side = Math.sign(c.steer.position.x);
    const pts: [number, number, number][] = [];
    for (const dz of [-0.02, -0.01, 0, 0.01, 0.02]) pts.push([c.steer.position.x + side * 0.14, 0.33 + 0.35, c.steer.position.z + dz]);
    c.steer.parent!.add(new THREE.Mesh(points(pts, pts.map(() => [side, 0, 0] as [number, number, number])), mat));
  }
  const m = measureArchRoom(corners, rootG);
  check("a side skin the tyre is flush with: its height sets the limit (20 mm over the crown)", m !== null && Math.abs(m.room.front.left - 0.35) < 1e-3, JSON.stringify(m?.room));
  // Facing in (the wheelhouse's inner wall seen from the wheel): never
  const { rootG: r2, corners: c2 } = car({ skinR: 0.37, linerR: 0.332 });
  for (const c of c2) {
    const side = Math.sign(c.steer.position.x);
    c.steer.parent!.add(new THREE.Mesh(points([[c.steer.position.x + side * 0.14, 0.68, c.steer.position.z]], [[-side, 0, 0]]), mat));
  }
  const m2 = measureArchRoom(c2, r2);
  check("a side surface facing in: not a limit", m2 !== null && Math.abs(m2.room.front.left - 0.37) < 5e-4, JSON.stringify(m2?.room));
}
{
  // A tyre whose shoulder rounds off (its own WHEEL_xx_TYRE mesh, 18 mm lower at 130 mm out than over the tread) and
  // a wing that wraps over that shoulder, 10 mm inside a cylinder of the tread's radius: clear of the tyre, not a cut
  const shoulder = (withMesh: boolean) => {
    const { rootG, corners } = car({ skinR: 0.37, linerR: 0.332 });
    const mat = new THREE.MeshBasicMaterial();
    for (const c of corners) {
      const side = Math.sign(c.steer.position.x);
      if (withMesh) {
        const tyre: [number, number, number][] = [];
        for (let x = -0.15; x <= 0.1501; x += 0.01) {
          const r = 0.33 - Math.max(0, (Math.abs(x) - 0.1) / 0.05) ** 2 * 0.05;
          for (let a = 0; a < Math.PI * 2; a += Math.PI / 24) tyre.push([x, r * Math.cos(a), r * Math.sin(a)]);
        }
        const tm = new THREE.Mesh(points(tyre, tyre.map(() => [0, 1, 0] as [number, number, number])), mat);
        tm.name = "WHEEL_XX_TYRE";
        c.steer.add(tm);
      }
      const pts: [number, number, number][] = [-0.02, -0.01, 0, 0.01, 0.02].map((dz) => [c.steer.position.x + side * 0.13, 0.33 + 0.32, c.steer.position.z + dz]);
      c.steer.parent!.add(new THREE.Mesh(points(pts, pts.map(() => [0, 1, 0] as [number, number, number])), mat));
    }
    return measureArchRoom(corners, rootG);
  };
  const m = shoulder(true);
  // (the shoulder 312 mm from the axle there: the wing 8 mm over it, so the hub's limit 8-11 mm up, strips 2 mm wide)
  check("a wing over the tyre's rounded shoulder (its own mesh): no cut, the limit the wing over the shoulder", m !== null && m.corners.every((c) => c.cutAtRest === 0) && m.room.front.left > 0.336 && m.room.front.left < 0.342, JSON.stringify(m?.room));
  const flat = shoulder(false);
  check("...the same wing on a tyre without a mesh (a cylinder): a cut", flat !== null && flat.corners.every((c) => c.cutAtRest > 0.009), JSON.stringify(flat?.corners.map((c) => c.cutAtRest)));
}
{
  // A single stray vertex (a bracket) below the skin is skipped
  const { rootG, corners } = car({ skinR: 0.37, linerR: 0.332, stray: 0.34 });
  const m = measureArchRoom(corners, rootG);
  check("one stray vertex doesn't set the limit", m !== null && Math.abs(m.room.front.left - 0.37) < 5e-4, JSON.stringify(m?.room));
}
{
  // A model fault: the skin already 10 mm inside the drawn tyre at rest: reported, and not held for at rest (the limit
  // a knee over the hub as it stands), so the wheel isn't pulled into the road standing still
  const { rootG, corners } = car({ skinR: 0.32, linerR: 0.31 });
  const m = measureArchRoom(corners, rootG);
  // (10 mm in over the crown, deeper toward the arch's ends: a circle inside the tyre's, 25 mm at 69° from the top)
  check("skin inside the tyre at rest: the cut reported", m !== null && m.corners.every((c) => c.cutAtRest > 0.0099 && c.cutAtRest < 0.026), JSON.stringify(m?.corners.map((c) => c.cutAtRest)));
  const lim = m ? drawnHubLimit(m.room.front, true, 0.33) : Number.NaN;
  check("the rest hub kept, the limit a knee over it: nothing held at rest", m !== null && Math.abs(m.room.front.restY - 0.33) < 1e-12 && Math.abs(lim - (0.33 + ARCH_KNEE_M)) < 1e-12 && softArchHub(0.33, lim) === 0.33, JSON.stringify(m?.room));
}
{
  // A model not the same both sides: each side its own limit
  const { rootG, corners } = car({ skinR: 0.37, linerR: 0.332 });
  const right = corners.find((c) => c.isFront && !c.isLeft)!;
  const mat = new THREE.MeshBasicMaterial();
  const pts: [number, number, number][] = [-0.01, 0, 0.01, 0.02].map((dz) => [right.steer.position.x, 0.33 + 0.355, right.steer.position.z + dz]);
  right.steer.parent!.add(new THREE.Mesh(points(pts, pts.map(() => [0, 1, 0] as [number, number, number])), mat));
  const m = measureArchRoom(corners, rootG);
  check("a lower skin over the front right only: the front right's limit lower, the left's as it was", m !== null && m.room.front.right < 0.36 && Math.abs(m.room.front.left - 0.37) < 5e-4, JSON.stringify(m?.room));
}
{
  // Only a liner (nothing faces out): nothing to hold the wheel under
  const { rootG, corners } = car({ skinR: 0.9, linerR: 0.332 });
  const far = measureArchRoom(corners, rootG);
  check("a skin out of reach (over the tyre's length): no limit", far === null || far.corners.every((c) => c.hubMaxY > 0.5));
}

// The table
check("the table's entries are whole (front and rear, a hub height and a radius)", Object.values(ARCH_ROOM).every((r) => r && [r.front, r.rear].every((a) => Number.isFinite(a.left) && Number.isFinite(a.right) && Number.isFinite(a.restY) && a.radiusM > 0.05)));
check("a car not in the table: no limit", archRoomOf("not-a-car" as never) === null);

console.log(`\n${failures === 0 ? `All ${checks} arch room checks passed.` : `${failures} of ${checks} checks failed.`}`);
process.exit(failures === 0 ? 0 : 1);
