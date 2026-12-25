/**
 * Where a car's own model meets a road first while the car is upright: the end of its splitter, nose or front wing, its
 * sills behind the front and before the rear wheels, and the end of its tail, each as [across, over the floor, ahead of
 * its axle] (m) for `crates/lc-ai/src/v4_underside.rs`.
 *
 * The body is put on the physics' floor as the game does it (body-floor.ts). Heights are over the model's own floor (the
 * line it would stand on, put down between its wheels), so a body drawn with its rake reads the same as one drawn level.
 * `sure` is false, with why, where the model and the physics' ride height don't agree on what the floor is.
 *
 *   npx tsx scripts/cars/measure-underside.ts <car id>=<model.glb> ... > underside.json
 */
import * as THREE from 'three';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { bodyFloorClearance, staticFloorOf } from '../../src/lib/render/body-floor';
import { anyCarById, type CarId } from '../../src/lib/cars/car-registry';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';

/** Body faces are cut into pieces of about this (m²); a part touches with this much of itself */
const PIECE_M2 = 0.0004;
const PART_M2 = 0.004;
/** The area that makes the floor's height along 0.1 m of it */
const FLOOR_M2 = 0.01;
/** The lean the first touch is looked for at: a car leans about a degree on its springs and tyres */
const LEAN = Math.tan(Math.PI / 180);
/** A part under the floor by more than this isn't what the car's ride height was measured to, nor is a floor this far off the physics' */
const UNEVEN_M = 0.006;
/** [across from the middle, up, along, area] */
type P = [number, number, number, number];

const mm = (v: number) => Math.round(v * 1000);
const out: Record<string, unknown> = {};
for (const arg of process.argv.slice(2)) {
  const [id, file] = arg.split('=') as [CarId, string];
  try {
    const def = anyCarById(id);
    if (!def) throw new Error('no such car');
    const cfg = vehicleModelSpec(def.physics).rigConfig;
    const ch = cfg.chassis;
    const scene = loadGlbGeometry(file);
    scene.updateMatrixWorld(true);
    let car: THREE.Object3D = scene;
    scene.traverse((o) => { if (o.userData.wheelCentres) car = o; });
    const x = car.userData as { wheelCentres: Record<string, number[]>; tyreRadius?: Record<string, number> };
    const [lf, lr] = [x.wheelCentres.WHEEL_LF, x.wheelCentres.WHEEL_LR];
    const [rF, rR] = [x.tyreRadius?.LF ?? lf[1], x.tyreRadius?.LR ?? lr[1]];
    const oz = ch.wheelbase * (0.5 - ch.frontWeightFraction) - 0.5 * (lf[2] + lr[2]);
    const toCar = new THREE.Matrix4().makeTranslation(0, rF - lf[1], oz).multiply(car.matrixWorld.clone().invert());
    const [fz, rz] = [lf[2] + oz, lr[2] + oz];
    const L = fz - rz;
    const floor = staticFloorOf(cfg);
    const body = scene.getObjectByName('BODY');
    if (!body) throw new Error('no BODY');
    const drop = bodyFloorClearance(body, toCar, fz, rz, floor) ?? 0;

    const pieces: P[] = [];
    const [a, b, c, u, w] = [0, 1, 2, 3, 4].map(() => new THREE.Vector3());
    body.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const m = toCar.clone().multiply(mesh.matrixWorld);
      const pos = mesh.geometry.getAttribute('position');
      const ix = mesh.geometry.index;
      const n = ix ? ix.count : pos.count;
      for (let t = 0; t + 2 < n; t += 3) {
        [a, b, c].forEach((v, k) => v.fromBufferAttribute(pos, ix ? ix.getX(t + k) : t + k).applyMatrix4(m));
        const area = 0.5 * u.subVectors(b, a).cross(w.subVectors(c, a)).length();
        if (area < 1e-9 || Math.min(a.y, b.y, c.y) > 0.45) continue;
        const k = Math.min(24, Math.max(1, Math.ceil(Math.sqrt(area / PIECE_M2))));
        for (let i = 0; i < k; i++) for (let j = 0; j < k - i; j++) {
          for (const s of j < k - i - 1 ? [1 / 3, 2 / 3] : [1 / 3]) {
            const p = (i + s) / k, q = (j + s) / k;
            const at = (k3: 'x' | 'y' | 'z') => a[k3] + (b[k3] - a[k3]) * p + (c[k3] - a[k3]) * q;
            pieces.push([Math.abs(at('x')), at('y') - drop, at('z'), area / (k * k)]);
          }
        }
      }
    });

    /** The first `area` of the pieces of `keep` in the order of `score`, area-weighted: [across, `height`, along] */
    const first = (area: number, keep: (p: P) => boolean, score: (p: P) => number, height: (p: P) => number) => {
      const s = pieces.filter(keep).map((p) => [score(p), p] as const).sort((l, r) => l[0] - r[0]);
      let sum = 0;
      const m = [0, 0, 0];
      for (const [, p] of s) {
        sum += p[3];
        m[0] += p[0] * p[3]; m[1] += height(p) * p[3]; m[2] += p[2] * p[3];
        if (sum >= area) return m.map((v) => v / sum);
      }
      return null;
    };
    // The underside between the wheels, each 0.1 m, and the line it stands on: the lower hull's edge under the middle
    const under: [number, number][] = [];
    for (let z = rz + rR; z + 0.1 <= fz - rF; z += 0.1) {
      const r = first(FLOOR_M2, (p) => p[2] >= z && p[2] < z + 0.1, (p) => p[1], (p) => p[1]);
      if (r) under.push([r[2], r[1]]);
    }
    const mid = 0.5 * (fz + rz);
    const at = ([l, r]: [number, number][], z: number) => l[1] + ((r[1] - l[1]) * (z - l[0])) / (r[0] - l[0]);
    let floorLine: [number, number][] | null = null;
    for (const l of under) for (const r of under) {
      if (l[0] < mid && r[0] >= mid && (!floorLine || at([l, r], mid) < at(floorLine, mid))) floorLine = [l, r];
    }
    if (!floorLine) throw new Error('no floor');
    const line = floorLine;
    const gap = (p: P) => p[1] - at(line, p[2]);
    const part = (keep: (p: P) => boolean, score: (p: P) => number) => first(PART_M2, keep, score, gap);
    const ahead = (p: P) => p[2] > fz + 0.3 * rF, behind = (p: P) => p[2] < rz - 0.3 * rR;
    const sill = (from: number) => (p: P) => p[2] < from && p[2] > from - 0.25 * L && p[0] > 0.3;
    const rolled = (p: P) => gap(p) - LEAN * p[0];
    const points = {
      nose: part(ahead, (p) => rolled(p) - LEAN * (p[2] - fz)),
      sillFront: part(sill(fz - rF), rolled),
      sillRear: part(sill(rz + rR + 0.25 * L), rolled),
      tail: part(behind, (p) => rolled(p) + LEAN * (p[2] - rz)),
    };
    const lowest = [part(ahead, gap), part((p) => !ahead(p) && !behind(p), gap), part(behind, gap)].map((p) => p && mm(p[1]));
    const why: string[] = [];
    // A floor drawn with its rake meets the physics' level one somewhere between the axles
    const over = [at(line, fz) - floor.frontY, at(line, rz) - floor.rearY];
    if (Math.min(...over) > UNEVEN_M || Math.max(...over) < -UNEVEN_M) why.push(`floor drawn ${mm(over[0])} and ${mm(over[1])} mm over the physics'`);
    ['nose', 'middle', 'tail'].forEach((n, k) => { if (lowest[k] === null || lowest[k]! < -mm(UNEVEN_M)) why.push(`${n} ${lowest[k]} mm from the floor`); });
    Object.entries(points).forEach(([n, p]) => { if (!p) why.push(`no ${n}`); });
    out[id] = {
      points: Object.fromEntries(Object.entries(points).map(([n, p], k) => [n, p && [p[0], p[1], p[2] - (k < 2 ? fz : rz)].map((v) => +v.toFixed(3))])),
      sure: why.length === 0, why, lowest, under: under.map(([z, y]) => [+z.toFixed(2), mm(y)]),
      floor: { drawn: [mm(at(line, fz)), mm(at(line, rz))], physics: [mm(floor.frontY), mm(floor.rearY)] },
      axles: [+fz.toFixed(3), +rz.toFixed(3)],
      ends: [+pieces.reduce((m, p) => Math.max(m, p[2]), -9).toFixed(3), +pieces.reduce((m, p) => Math.min(m, p[2]), 9).toFixed(3)],
    };
  } catch (e) {
    out[id] = { error: String(e).slice(0, 200) };
  }
}
console.log(JSON.stringify(out, null, 1));
