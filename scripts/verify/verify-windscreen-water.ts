/**
 * Rain water on the windscreen and visor (src/lib/render/windscreen-water.ts): the drop simulation, the wiper, the
 * fine-bead wetness grid, finding a car model's windscreen glass, its side windows and its own parked wiper, sweeping
 * that wiper over a curved windscreen, and the wiper timing in rain-fx.ts.
 *
 *   node scripts/verify/run-verify.mjs windscreen-water
 */
import * as THREE from "three";
import {
  carHasOwnWiper,
  ChassisMotion,
  DropletField,
  findModelWiper,
  findSideGlass,
  findWindscreenGlass,
  GlassHeights,
  glassDrying,
  mirrorWiper,
  ModelWiperRig,
  WetnessGrid,
  WINDSCREEN_DROP_BUDGET,
  wiperArcDeg,
  wiperBladeDeg,
  wiperSpecFor,
  wiperStrokeStartDeg,
  wiperTurns,
  type DropForces,
  type WiperSpec,
  type WiperSweep,
} from "../../src/lib/render/windscreen-water";
import { stepWindscreenWipers, type WindscreenWetState } from "../../src/lib/render/rain-fx";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

/** Gravity along a windscreen raked about 58° back, at a standstill: down the glass */
const STILL: DropForces = { ax: 0, ay: -5.2, airMs: 0 };
const volume = (f: DropletField) => {
  let v = 0;
  for (let i = 0; i < f.count; i++) v += f.r[i] ** 3;
  return v;
};

console.log("\n== Drops");
{
  const f = new DropletField(2000, 1.4, 0.8);
  for (let i = 0; i < 60; i++) f.step(1 / 60, 3, 1, STILL, null);
  let inside = true;
  for (let i = 0; i < f.count; i++) inside &&= f.x[i] >= 0 && f.x[i] <= f.width && f.y[i] >= 0 && f.y[i] <= f.height && f.r[i] > 0;
  check("rain lands and beads on the glass", f.count > 100 && inside, `${f.count} drops after 1 s`);

  const m = new DropletField(10, 1, 1);
  m.add(0.5, 0.5, 0.002);
  m.step(1 / 60, 0, 1, { ax: 0, ay: 0, airMs: 0 }, null);
  m.add(0.5005, 0.5, 0.0015);
  const merged = m.count === 1 && Math.abs(m.r[0] ** 3 - (0.002 ** 3 + 0.0015 ** 3)) < 1e-12;
  check("a drop landing on another merges with it (volumes add)", merged, `count ${m.count}, r ${(m.r[0] * 1000).toFixed(3)} mm`);

  const g = new DropletField(400, 1, 1);
  g.add(0.3, 0.8, 0.0035);
  g.add(0.7, 0.8, 0.001);
  const big0 = { x: g.x[0], y: g.y[0] };
  for (let i = 0; i < 90; i++) g.step(1 / 60, 0, 1, STILL, null);
  // Find the drops again by size
  let big = -1;
  let small = -1;
  for (let i = 0; i < g.count; i++) {
    if (g.r[i] > 0.0025 && (big < 0 || g.y[i] < g.y[big])) big = i;
    if (Math.abs(g.x[i] - 0.7) < 0.002 && Math.abs(g.y[i] - 0.8) < 0.002) small = i;
  }
  const ranDown = big >= 0 && g.y[big] < big0.y - 0.02;
  const trail = g.count > 2;
  check(
    "standing still, a heavy drop runs down the glass leaving a trail; a small one stays",
    ranDown && trail && small >= 0,
    `big ran ${big >= 0 ? ((big0.y - g.y[big]) * 1000).toFixed(0) : "?"} mm, ${g.count - 2} trail beads`
  );

  const a = new DropletField(50, 1, 1);
  a.add(0.5, 0.3, 0.0015);
  const y0 = a.y[0];
  for (let i = 0; i < 30; i++) a.step(1 / 60, 0, 1, { ...STILL, airMs: 50 }, null);
  let up = -Infinity;
  for (let i = 0; i < a.count; i++) up = Math.max(up, a.y[i]);
  const blownOff = a.count === 0 || up > y0 + 0.05;
  check("at 180 km/h the air drives a 1.5 mm drop up the glass", blownOff, `moved ${a.count ? ((up - y0) * 1000).toFixed(0) : "off the glass"} mm`);

  const full = new DropletField(50, 1, 1);
  for (let i = 0; i < 200; i++) full.add(Math.random(), Math.random(), 0.001);
  check("a full field drops further impacts instead of growing past its budget", full.count <= 50, `${full.count}/50`);
}

console.log("\n== Wiper");
{
  const spec = wiperSpecFor("amg-gt3")!;
  const twin = wiperSpecFor("liana")!;
  check(
    "open cars have no wipers; GT3s one blade, road cars two",
    wiperSpecFor("lc26") === null && wiperSpecFor("lc25") === null && spec.pivots.length === 1 && twin.pivots.length === 2
  );
  const m = mirrorWiper(spec);
  check(
    "the blade parks at phase 0, reaches the far end at 0.5, and mirrors for the other side",
    Math.abs(wiperBladeDeg(spec, 0) - spec.parkDeg) < 1e-9 &&
      Math.abs(wiperBladeDeg(spec, 0.5) - (spec.parkDeg + spec.sweepDeg)) < 1e-9 &&
      Math.abs(wiperBladeDeg(m, 0.25) - (180 - wiperBladeDeg(spec, 0.25))) < 1e-9
  );

  // A blade parked standing up the middle swings out to one side, back through park and out to the other: a stroke
  // starts at park or at whichever end it last turned round at, and the arc it can wipe spans both sides
  const centred: WiperSpec = { pivots: [[0.5, -0.05]], inner: 0.2, outer: 0.8, parkDeg: 90, sweepDeg: 50, centred: true };
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  check(
    "a centred blade reaches one end at 0.25, passes park at 0.5 and reaches the other end at 0.75",
    near(wiperBladeDeg(centred, 0), 90) &&
      near(wiperBladeDeg(centred, 0.25), 140) &&
      near(wiperBladeDeg(centred, 0.5), 90) &&
      near(wiperBladeDeg(centred, 0.75), 40) &&
      wiperTurns(centred).join() === "0.25,0.75" &&
      wiperTurns(spec).join() === "0.5"
  );
  check(
    "each of its strokes starts where the last one turned round",
    near(wiperStrokeStartDeg(centred, 0.1), 90) &&
      near(wiperStrokeStartDeg(centred, 0.3), 140) &&
      near(wiperStrokeStartDeg(centred, 0.7), 140) &&
      near(wiperStrokeStartDeg(centred, 0.8), 40) &&
      near(wiperStrokeStartDeg(spec, 0.2), spec.parkDeg) &&
      near(wiperStrokeStartDeg(spec, 0.7), spec.parkDeg + spec.sweepDeg)
  );
  let outside = 0;
  for (const s of [centred, mirrorWiper(centred), spec, m]) {
    const [from, span] = wiperArcDeg(s);
    for (let k = 0; k <= 100; k++) {
      const off = (wiperBladeDeg(s, k / 100) - from) / span;
      if (off < -1e-9 || off > 1 + 1e-9) outside++;
    }
  }
  check(
    "the arc it can wipe holds every angle the blade takes, centred or not, mirrored or not",
    outside === 0 && near(wiperArcDeg(centred)[0], 40) && near(wiperArcDeg(centred)[1], 100),
    `${outside} angles outside`
  );

  // A wet windscreen 1.4 × 0.8 m, one blade from the bottom middle sweeping 150° from the right
  const W = 1.4;
  const H = 0.8;
  const f = new DropletField(3000, W, H);
  for (let i = 0; i < 2500; i++) f.add(Math.random() * W, Math.random() * H, 0.0007 + Math.random() * 0.0008);
  const v0 = volume(f);
  const pivot: readonly [number, number] = [W / 2, -0.02];
  const sweep = (from: number, to: number): WiperSweep => ({ pivots: [pivot], inner: 0.15, outer: 0.78, fromDeg: from, toDeg: to });
  const steps = 40;
  for (let s = 0; s < steps; s++) f.step(1 / 60, 0, 1, { ax: 0, ay: 0, airMs: 0 }, sweep(10 + (150 * s) / steps, 10 + (150 * (s + 1)) / steps));
  let inBand = 0;
  let beyond = 0;
  let beyondBig = 0;
  for (let i = 0; i < f.count; i++) {
    const dx = f.x[i] - pivot[0];
    const dy = f.y[i] - pivot[1];
    const rho = Math.hypot(dx, dy);
    const deg = THREE.MathUtils.radToDeg(Math.atan2(dy, dx));
    // The blade's fine traces (under half a millimetre) are left behind on purpose
    if (rho > 0.2 && rho < 0.74 && deg > 20 && deg < 150 && f.r[i] > 0.0005) inBand++;
    if (rho > 0.2 && rho < 0.74 && deg >= 160 && deg < 175) {
      beyond++;
      if (f.r[i] > 0.0016) beyondBig++;
    }
  }
  check(
    "one stroke clears the arc it swept and piles the water at its end",
    inBand < 25 && beyond > 10 && beyondBig > 3,
    `${inBand} drops left in the arc, ${beyond} at the end (${beyondBig} grown beads)`
  );
  check("the blade moves water, it does not make it (volume never grows)", volume(f) <= v0 * 1.0001, `${((volume(f) / v0) * 100).toFixed(1)}% kept`);

  // The same stroke at 144 fps: frames between the 60 Hz steps sweep as steps of no time (the drawn blade's place), so
  // the arc is as clear and the pile as big, and the fine traces it leaves are about as many
  const fast = new DropletField(3000, W, H);
  const slow = new DropletField(3000, W, H);
  for (let i = 0; i < 2500; i++) {
    const x = Math.random() * W;
    const y = Math.random() * H;
    const r = 0.0007 + Math.random() * 0.0008;
    fast.add(x, y, r);
    slow.add(x, y, r);
  }
  const frames = 96;
  for (let k = 0; k < frames; k++) fast.step(k % 12 < 5 ? 1 / 60 : 0, 0, 1, { ax: 0, ay: 0, airMs: 0 }, sweep(10 + (150 * k) / frames, 10 + (150 * (k + 1)) / frames));
  for (let s = 0; s < steps; s++) slow.step(1 / 60, 0, 1, { ax: 0, ay: 0, airMs: 0 }, sweep(10 + (150 * s) / steps, 10 + (150 * (s + 1)) / steps));
  const tally = (field: DropletField) => {
    let left = 0;
    let traces = 0;
    for (let i = 0; i < field.count; i++) {
      const rho = Math.hypot(field.x[i] - pivot[0], field.y[i] - pivot[1]);
      const deg = THREE.MathUtils.radToDeg(Math.atan2(field.y[i] - pivot[1], field.x[i] - pivot[0]));
      if (rho > 0.2 && rho < 0.74 && deg > 20 && deg < 150) {
        if (field.r[i] > 0.0005) left++;
        else traces++;
      }
    }
    return { left, traces };
  };
  const a = tally(fast);
  const b = tally(slow);
  check(
    "a stroke swept at 144 fps clears its arc as one at 60 does, with as many fine traces",
    a.left < 25 && b.left < 25 && Math.abs(a.traces - b.traces) <= Math.max(12, 0.5 * b.traces),
    `144 fps: ${a.left} left, ${a.traces} traces; 60: ${b.left} left, ${b.traces} traces`
  );
}

console.log("\n== Fine-bead wetness");
{
  const g = new WetnessGrid(1.4, 0.8);
  for (let i = 0; i < 60; i++) g.step(1 / 60, 0.45, 0, null);
  g.upload();
  const filled = g.maxWet > 0.4 && g.maxWet < 0.5;
  g.step(1 / 60, 0, 0, { pivots: [[0.7, -0.02]], inner: 0.15, outer: 0.78, fromDeg: 10, toDeg: 170 });
  const cols = g.cols;
  // A cell straight up from the pivot, half way out: wiped; a top corner beyond the blade's reach: still wet
  const at = (x: number, y: number) => g.wet[Math.floor(y / (0.8 / g.rows)) * cols + Math.floor(x / (1.4 / cols))];
  const wiped = at(0.7, 0.4) === 0;
  const corner = at(0.02, 0.78) > 0.4;
  const dry = new WetnessGrid(1.4, 0.8);
  for (let i = 0; i < 600; i++) dry.step(1 / 60, 0.45, 3, null);
  dry.upload();
  check(
    "rain wets the glass, the blade wipes its arc dry, the corners stay wet, the air thins it",
    filled && wiped && corner && dry.maxWet < 0.2,
    `1 s: ${g.maxWet.toFixed(2)}, wiped ${wiped}, corner ${corner}, at speed ${dry.maxWet.toFixed(2)}`
  );
}

console.log("\n== Drying after the rain (#371)");
{
  // A parked car after a shower: drops too big to run stay put, and only drying takes them off the glass
  const f = new DropletField(2000, 1.4, 0.8);
  const g = new WetnessGrid(1.4, 0.8);
  for (let i = 0; i < 300; i++) {
    f.step(1 / 60, 8, 1, STILL, null);
    g.step(1 / 60, 0.45, 0, null);
  }
  g.upload();
  const wetCount = f.count;
  let rMax = 0;
  for (let i = 0; i < f.count; i++) rMax = Math.max(rMax, f.r[i]);
  // The rain stops: the old rule (no drying) keeps the big drops for good
  const kept = new DropletField(2000, 1.4, 0.8);
  for (let i = 0; i < 300; i++) kept.step(1 / 60, 8, 1, STILL, null);
  const keptBefore = kept.count;
  for (let i = 0; i < 60 * 180; i++) kept.step(1 / 60, 0, 1, STILL, null, glassDrying(0).dropMs);
  check(
    "while it rains (or just stopped) nothing dries the glass",
    glassDrying(0).dropMs === 0 && glassDrying(0).filmPerS === 0 && glassDrying(5).dropMs === 0 && kept.count > keptBefore * 0.5,
    `${kept.count}/${keptBefore} drops after 3 min at the rain's drying rate`
  );
  let t = 0;
  let clearAtS = -1;
  let filmAtS = -1;
  while (t < 240) {
    const d = glassDrying(t);
    f.step(1 / 60, 0, 1, STILL, null, d.dropMs);
    // (standing still: no air, only the film's own drying, as the pass adds it to the air's)
    g.step(1 / 60, 0, d.filmPerS, null);
    t += 1 / 60;
    if (clearAtS < 0 && f.count === 0) clearAtS = t;
    if (filmAtS < 0) {
      g.upload();
      if (g.maxWet < 0.01) filmAtS = t;
    }
  }
  check(
    "after the rain a parked car's windscreen dries: every drop and the film gone in about two minutes",
    wetCount > 100 && clearAtS > 20 && clearAtS < 150 && filmAtS > 20 && filmAtS < 150,
    `${wetCount} drops (largest ${(rMax * 1000).toFixed(1)} mm) gone after ${clearAtS.toFixed(0)} s, film after ${filmAtS.toFixed(0)} s`
  );
  check("full drying is the residue's rate", glassDrying(60).dropMs === 0.00006 && glassDrying(60).filmPerS === 0.04);
}

console.log("\n== Finding the windscreen");
{
  const chassis = new THREE.Group();
  const eye = new THREE.Vector3(0.35, 0.95, -0.5);
  const glassMat = new THREE.MeshStandardMaterial({ name: "window_glass", transparent: true, opacity: 0.3 });
  // A windscreen 1.3 m wide, raked back about 58°, ahead of the eye
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.8), glassMat);
  screen.position.set(0, 1.0, 0.3);
  screen.rotation.x = -THREE.MathUtils.degToRad(58);
  // A side window and a headlight lens: neither is the windscreen
  const side = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.4), glassMat);
  side.position.set(0.8, 1.0, -0.5);
  side.rotation.y = Math.PI / 2;
  const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.15), new THREE.MeshStandardMaterial({ name: "lamp_glass", transparent: true, opacity: 0.2 }));
  lens.position.set(0.6, 0.6, 2.1);
  chassis.add(screen, side, lens);
  const found = findWindscreenGlass(chassis, eye);
  const ok =
    found !== null &&
    found.meshes.length === 1 &&
    found.meshes[0] === screen &&
    found.axisN.z > 0.3 &&
    found.axisN.y > 0.5 &&
    Math.abs(found.uMax - found.uMin - 1.3) < 0.01 &&
    Math.abs(found.vMax - found.vMin - 0.8) < 0.01;
  check(
    "the raked glass ahead of the eye is the windscreen; side window and lamp left out",
    ok,
    found ? `n (${found.axisN.y.toFixed(2)}, ${found.axisN.z.toFixed(2)}), ${(found.uMax - found.uMin).toFixed(2)} × ${(found.vMax - found.vMin).toFixed(2)} m` : "none"
  );
  const open = new THREE.Group();
  open.add(lens.clone());
  check("a car with no windscreen glass has none", findWindscreenGlass(open, eye) === null);
  const sides = findSideGlass(chassis, eye);
  check(
    "the window beside the driver is side glass; the windscreen and the lamp are not",
    sides.length === 1 && sides[0].mesh === side,
    sides.map((g) => g.mesh.uuid === side.uuid).join(",") || "none"
  );

  // The model's own wiper: a thin rod on the glass where the drawn blade parks; an aerial standing off the glass and
  // a vent strip along its foot are not one
  if (found) {
    const spec = wiperSpecFor("lc-lmdh")!;
    const w = found.uMax - found.uMin;
    const h = found.vMax - found.vMin;
    const at = (u: number, v: number, n: number) =>
      found.origin.clone().addScaledVector(found.axisU, u).addScaledVector(found.axisV, v).addScaledVector(found.axisN, n);
    const pivot = { u: found.uMin + spec.pivots[0][0] * w, v: found.vMin + spec.pivots[0][1] * h };
    const rad = THREE.MathUtils.degToRad(spec.parkDeg);
    // A box between two points on the glass, `thick` across, as one welded piece
    const rod = (a: THREE.Vector3, b: THREE.Vector3, thick: number) => {
      const g = new THREE.BoxGeometry(thick, thick, a.distanceTo(b));
      const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ name: "carbon" }));
      mesh.position.copy(a).add(b).multiplyScalar(0.5);
      mesh.lookAt(b);
      return mesh;
    };
    const blade = rod(
      at(pivot.u + Math.cos(rad) * 0.06, pivot.v + Math.sin(rad) * 0.06 + 0.06, 0.03),
      at(pivot.u + Math.cos(rad) * 0.5, pivot.v + Math.sin(rad) * 0.5 + 0.1, 0.03),
      0.012
    );
    const aerial = rod(at(pivot.u - 0.2, pivot.v + 0.1, 0.02), at(pivot.u - 0.2, pivot.v + 0.1, 0.5), 0.01);
    const vent = rod(at(-0.13, found.vMin - 0.08, 0.04), at(0.13, found.vMin - 0.08, 0.04), 0.004);
    chassis.add(blade, aerial, vent);
    const wipers = findModelWiper(chassis, found, spec);
    check(
      "the model's own wiper on the glass is found, the aerial and the vent strip are not",
      spec.modelWiper === true && wipers.length === 1 && wipers[0].mesh === blade && wipers[0].triangles.size === 12,
      wipers.map((x) => `${x.mesh === blade ? "blade" : x.mesh === aerial ? "aerial" : "vent"} ${x.triangles.size}`).join(", ") || "none"
    );
    chassis.remove(blade, aerial, vent);

    // An arm with a cover over it in short sections, between the rod's two ends (a section's middle is more than 3 cm
    // from either), and a sticker on the glass under it reaching off to one side, all in one mesh; and, in another, a
    // strip lying across the screen that the parked blade passes over
    const baked = (a: THREE.Vector3, b: THREE.Vector3, thick: number) => {
      const r = rod(a, b, thick);
      r.updateMatrix();
      return r.geometry.clone().applyMatrix4(r.matrix);
    };
    const armFrom = at(pivot.u + Math.cos(rad) * 0.06, pivot.v + Math.sin(rad) * 0.06, 0.03);
    const armTo = at(pivot.u + Math.cos(rad) * 0.5, pivot.v + Math.sin(rad) * 0.5, 0.03);
    const armAlong = armTo.clone().sub(armFrom).normalize();
    const coverLift = found.axisN.clone().multiplyScalar(0.01);
    const parts: THREE.BufferGeometry[] = [baked(armFrom, armTo, 0.012)];
    for (const k of [0.4, 0.5, 0.6]) {
      const mid = armFrom.clone().lerp(armTo, k).add(coverLift);
      parts.push(baked(mid.clone().addScaledVector(armAlong, -0.02), mid.clone().addScaledVector(armAlong, 0.02), 0.008));
    }
    const armSide = found.axisN.clone().cross(armAlong).normalize();
    const sticker = armFrom.clone().lerp(armTo, 0.5).addScaledVector(found.axisN, -0.03);
    const stickerGeometry = new THREE.BufferGeometry().setFromPoints([
      sticker.clone().addScaledVector(armAlong, -0.02).addScaledVector(armSide, -0.01),
      sticker.clone().addScaledVector(armAlong, 0.02).addScaledVector(armSide, -0.01),
      sticker.clone().addScaledVector(armAlong, 0.02).addScaledVector(armSide, 0.05),
      sticker.clone().addScaledVector(armAlong, -0.02).addScaledVector(armSide, 0.05),
    ]);
    stickerGeometry.setIndex([0, 1, 2, 0, 2, 3]);
    parts.push(stickerGeometry);
    // One geometry of them all
    const positions: number[] = [];
    const indices: number[] = [];
    for (const g of parts) {
      const base = positions.length / 3;
      positions.push(...(g.getAttribute("position").array as Float32Array));
      for (const i of g.index!.array) indices.push(base + i);
    }
    const armGeometry = new THREE.BufferGeometry();
    armGeometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    armGeometry.setIndex(indices);
    const arm = new THREE.Mesh(armGeometry, new THREE.MeshStandardMaterial({ name: "carbon" }));
    const strip = rod(
      at(pivot.u + Math.cos(rad) * 0.3 + armSide.dot(found.axisU) * 0.12, pivot.v + Math.sin(rad) * 0.3 + armSide.dot(found.axisV) * 0.12, 0.02),
      at(pivot.u + Math.cos(rad) * 0.3 - armSide.dot(found.axisU) * 0.12, pivot.v + Math.sin(rad) * 0.3 - armSide.dot(found.axisV) * 0.12, 0.02),
      0.006
    );
    chassis.add(arm, strip);
    const withCover = findModelWiper(chassis, found, spec);
    check(
      "the arm's cover goes with it; a sticker under it and a strip across the screen do not",
      withCover.length === 1 && withCover[0].mesh === arm && withCover[0].triangles.size === 4 * 12,
      withCover.map((x) => `${x.mesh === arm ? "arm" : "strip"} ${x.triangles.size}`).join(", ") || "none"
    );
    chassis.remove(arm, strip);
  }
}

console.log("\n== A model's own wiper, swept");
{
  check(
    "the LMDh, 496R, Vantage GTE and Oreca 07 sweep their models' own wipers; a car without one does not",
    carHasOwnWiper("lc-lmdh") &&
      carHasOwnWiper("mtr-496r") &&
      carHasOwnWiper("aston-vantage-gte") &&
      carHasOwnWiper("oreca-07") &&
      !carHasOwnWiper("amg-gt3")
  );
  // The Vantage GTE's and the Oreca's blades stand up the middle of the screen and swing out to each side, never
  // below the line through their pivot
  for (const id of ["aston-vantage-gte", "oreca-07"] as const) {
    const s = wiperSpecFor(id)!;
    const ends = [wiperBladeDeg(s, 0.25), wiperBladeDeg(s, 0.75)].sort((a, b) => a - b);
    check(
      `the ${id} wiper parks upright in the middle and swings to both sides`,
      s.centred === true &&
        Math.abs(s.pivots[0][0] - 0.5) < 0.03 &&
        Math.abs(s.parkDeg - 90) < 2 &&
        ends[0] > 0 &&
        ends[1] < 180 &&
        ends[0] < s.parkDeg - 40 &&
        ends[1] > s.parkDeg + 40,
      `${ends[0].toFixed(1)}° ← ${s.parkDeg}° → ${ends[1].toFixed(1)}°`
    );
  }
  // The 496R's blade stands up the middle of its screen; its driver sits on the left, so it sweeps over that way (the
  // glass frame's 0° is towards the car's left)
  const mtr = mirrorWiper(wiperSpecFor("mtr-496r")!);
  check(
    "the 496R's wiper parks standing up the middle and sweeps over to its driver's side",
    mtr.parkDeg === 90 && mtr.sweepDeg < 0 && mtr.parkDeg + mtr.sweepDeg > 0 && Math.abs(mtr.pivots[0][0] - 0.5) < 1e-9,
    `${mtr.parkDeg}° → ${mtr.parkDeg + mtr.sweepDeg}°`
  );

  // A windscreen curving back towards its sides (as a prototype's does), raked about 58°
  const chassis = new THREE.Group();
  const eye = new THREE.Vector3(0.35, 0.95, -0.5);
  const bend = 0.3;
  const screenGeometry = new THREE.PlaneGeometry(1.3, 0.8, 26, 16);
  const sp = screenGeometry.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < sp.count; i++) sp.setZ(i, -bend * sp.getX(i) ** 2);
  screenGeometry.computeVertexNormals();
  const screen = new THREE.Mesh(
    screenGeometry,
    new THREE.MeshStandardMaterial({ name: "window_glass", transparent: true, opacity: 0.3, side: THREE.DoubleSide })
  );
  screen.position.set(0, 1.0, 0.3);
  screen.rotation.x = -THREE.MathUtils.degToRad(58);
  chassis.add(screen);
  chassis.updateWorldMatrix(true, true);
  const glass = findWindscreenGlass(chassis, eye);
  if (!glass) check("the curved windscreen is found", false);
  else {
    // The glass's surface under a point of its frame, by a ray along its normal
    const ray = new THREE.Raycaster();
    const surface = (uAt: number, vAt: number): number => {
      // Past its edges (the pivot sits just below its foot): as at the edge, as the heights hold it
      const u = THREE.MathUtils.clamp(uAt, glass.uMin + 0.002, glass.uMax - 0.002);
      const v = THREE.MathUtils.clamp(vAt, glass.vMin + 0.002, glass.vMax - 0.002);
      const from = glass.origin.clone().addScaledVector(glass.axisU, u).addScaledVector(glass.axisV, v).addScaledVector(glass.axisN, 1);
      ray.set(from, glass.axisN.clone().negate());
      const hit = ray.intersectObject(screen, false)[0];
      return hit ? 1 - hit.distance : NaN;
    };
    const heights = new GlassHeights(glass, chassis);
    let worst = 0;
    const w = glass.uMax - glass.uMin;
    const h = glass.vMax - glass.vMin;
    for (const su of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      for (const sv of [0.15, 0.5, 0.85]) {
        const u = glass.uMin + su * w;
        const v = glass.vMin + sv * h;
        worst = Math.max(worst, Math.abs(heights.at(u, v) - surface(u, v)));
      }
    }
    const sag = surface(glass.uMin + 0.5 * w, glass.vMin + 0.5 * h) - surface(glass.uMin + 0.05 * w, glass.vMin + 0.5 * h);
    check("the glass's height over its plane follows its curve", sag > 0.08 && worst < 0.006, `sag ${(sag * 100).toFixed(1)} cm, worst ${(worst * 1000).toFixed(1)} mm off`);

    // The LMDh's own wiper: a strip lying 12 mm over the curved glass along where its spec parks, in a mesh with other
    // parts of the body (a piece of the cowl well below the glass)
    const spec = wiperSpecFor("lc-lmdh")!;
    const pivotU = glass.uMin + spec.pivots[0][0] * w;
    const pivotV = glass.vMin + spec.pivots[0][1] * h;
    const lift = 0.012;
    const park = THREE.MathUtils.degToRad(spec.parkDeg);
    const onGlass = (t: number, across: number, up = lift) => {
      const u = pivotU + Math.cos(park) * t - Math.sin(park) * across;
      const v = pivotV + Math.sin(park) * t + Math.cos(park) * across;
      return glass.origin.clone().addScaledVector(glass.axisU, u).addScaledVector(glass.axisV, v).addScaledVector(glass.axisN, surface(u, v) + up);
    };
    const pts: THREE.Vector3[] = [];
    const tris: number[] = [];
    const segs = 20;
    for (let k = 0; k <= segs; k++) {
      const t = 0.05 + ((spec.outer * h - 0.05) * k) / segs;
      pts.push(onGlass(t, -0.006), onGlass(t, 0.006));
      if (k > 0) {
        const a = 2 * (k - 1);
        tris.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const cowl = pts.length;
    const low = glass.origin.clone().addScaledVector(glass.axisV, glass.vMin - 0.3).addScaledVector(glass.axisN, -0.2);
    pts.push(low, low.clone().addScaledVector(glass.axisU, 0.4), low.clone().addScaledVector(glass.axisV, -0.2));
    tris.push(cowl, cowl + 1, cowl + 2);
    const bodyGeometry = new THREE.BufferGeometry().setFromPoints(pts);
    bodyGeometry.setIndex(tris);
    bodyGeometry.computeVertexNormals();
    const body = new THREE.Mesh(bodyGeometry, new THREE.MeshStandardMaterial({ name: "carbon" }));
    chassis.add(body);
    const found = findModelWiper(chassis, glass, spec, heights);
    check(
      "the strip lying over the curved glass is its wiper; the cowl below is not",
      found.length === 1 && found[0].mesh === body && found[0].triangles.size === 2 * segs,
      found.map((x) => `${x.mesh === body ? "body" : "other"} ${x.triangles.size}`).join(", ") || "none"
    );
    const parked = bodyGeometry.getAttribute("position").array.slice();
    const rig = new ModelWiperRig(chassis, glass, spec, found, heights);
    const blade = rig.blades[0];
    check(
      "the wiper leaves its mesh for one of its own beside it",
      rig.blades.length === 1 && rig.intact && blade?.parent === chassis && body.geometry.index!.count === 3 && blade.geometry.index!.count === 6 * segs
    );
    // Swept to the far end: each point turned about the pivot by the sweep, as far from it, still 12 mm over the glass
    rig.setAngle(spec.parkDeg + spec.sweepDeg);
    chassis.updateWorldMatrix(true, true);
    const bp = blade.geometry.getAttribute("position") as THREE.BufferAttribute;
    const toChassis = new THREE.Matrix4().copy(chassis.matrixWorld).invert().multiply(blade.matrixWorld);
    let liftErr = 0;
    let turnErr = 0;
    let reachErr = 0;
    const q = new THREE.Vector3();
    const p0 = new THREE.Vector3();
    for (let i = 0; i < bp.count; i++) {
      q.fromBufferAttribute(bp, i).applyMatrix4(toChassis).sub(glass.origin);
      const u = q.dot(glass.axisU);
      const v = q.dot(glass.axisV);
      liftErr = Math.max(liftErr, Math.abs(q.dot(glass.axisN) - surface(u, v) - lift));
      // The same point parked (the blade's vertices are the strip's, in order)
      p0.set(parked[i * 3], parked[i * 3 + 1], parked[i * 3 + 2]).sub(glass.origin);
      const du0 = p0.dot(glass.axisU) - pivotU;
      const dv0 = p0.dot(glass.axisV) - pivotV;
      const du1 = u - pivotU;
      const dv1 = v - pivotV;
      reachErr = Math.max(reachErr, Math.abs(Math.hypot(du1, dv1) - Math.hypot(du0, dv0)));
      if (Math.hypot(du0, dv0) > 0.2) {
        const turned = THREE.MathUtils.radToDeg(Math.atan2(du0 * dv1 - dv0 * du1, du0 * du1 + dv0 * dv1));
        turnErr = Math.max(turnErr, Math.abs(turned - spec.sweepDeg));
      }
    }
    check(
      "swept across, the blade turns about its pivot and rides the curve of the glass",
      liftErr < 0.006 && turnErr < 0.5 && reachErr < 1e-4,
      `${(liftErr * 1000).toFixed(1)} mm off its height over the glass, ${turnErr.toFixed(2)}° off the sweep`
    );
    rig.setAngle(spec.parkDeg);
    let back = 0;
    for (let i = 0; i < bp.count; i++) {
      q.fromBufferAttribute(bp, i).applyMatrix4(toChassis);
      back = Math.max(back, q.distanceTo(p0.set(parked[i * 3], parked[i * 3 + 1], parked[i * 3 + 2])));
    }
    check("back at park the blade is where the model parked it", back < 1e-5, `${(back * 1000).toFixed(4)} mm`);
    rig.release();
    check(
      "let go, the mesh has its own geometry back and the wiper's mesh is gone",
      body.geometry === bodyGeometry && blade.parent === null && !rig.intact
    );
  }
}

{
  const f = new DropletField(10, 1, 1);
  f.add(0.5, 0.5, 0.0015);
  f.step(1 / 60, 0, 1, { ax: 0, ay: -0.5, airMs: 0 }, null);
  const resting = !f.anyRunning(0.02);
  for (let i = 0; i < 5; i++) f.step(1 / 60, 0, 1, { ax: 0, ay: 0, airMs: 40 }, null);
  check("a bead held by the glass is not running; blown by the air at speed it is", resting && f.anyRunning(0.02));
}

console.log("\n== Wiper timing");
{
  const st: WindscreenWetState = { dropletDensity: 0, wiperPhase: 0, wiperMode: "intermittent" };
  const phases: number[] = [];
  for (let i = 0; i < 600; i++) {
    stepWindscreenWipers(st, 1 / 60, 0.15, 0, 0, false);
    phases.push(st.wiperPhase);
  }
  // A stroke takes 1 / 0.8 s; then the blade rests at park for a couple of seconds
  let strokes = 0;
  let restFrames = 0;
  for (let i = 1; i < phases.length; i++) {
    if (phases[i] === 0 && phases[i - 1] > 0) strokes++;
    if (phases[i] === 0) restFrames++;
  }
  check("intermittent wipers make full-speed strokes with a rest at park", strokes >= 2 && strokes <= 4 && restFrames > 250, `${strokes} strokes in 10 s, ${restFrames} frames parked`);
  const fast: WindscreenWetState = { dropletDensity: 0, wiperPhase: 0, wiperMode: "high" };
  let parked = 0;
  for (let i = 0; i < 300; i++) {
    stepWindscreenWipers(fast, 1 / 60, 0.9, 0.5, 40, false);
    if (fast.wiperPhase === 0) parked++;
  }
  check("fast wipers never rest", parked <= 1, `${parked} frames parked`);
}

console.log("\n== Cost");
{
  const W = 1.6;
  const H = 1.05;
  const f = new DropletField(WINDSCREEN_DROP_BUDGET.high, W, H);
  const g = new WetnessGrid(W, H);
  const pivot: readonly [number, number] = [W / 2, -0.03];
  for (let i = 0; i < 200; i++) f.step(1 / 60, 8, 1, STILL, null);
  // The fastest of five batches: a busy machine (other suites in parallel, other work) only ever slows a batch down.
  // The 0.6 ms budget is a developer machine's; a CI runner (`CI` set) is a shared cloud CPU about half as quick per
  // thread (0.84-0.88 ms on a Colab Xeon), where twice the budget still catches a real regression
  const BATCHES = 5;
  const PER = 120;
  let ms = Infinity;
  for (let b = 0; b < BATCHES; b++) {
    const t0 = performance.now();
    for (let k = 0; k < PER; k++) {
      const i = b * PER + k;
      const deg = 10 + 150 * (0.5 - 0.5 * Math.cos((i / 40) * Math.PI));
      const prev = 10 + 150 * (0.5 - 0.5 * Math.cos(((i - 1) / 40) * Math.PI));
      const sweep: WiperSweep = { pivots: [pivot], inner: 0.18, outer: 1.0, fromDeg: prev, toDeg: deg };
      f.step(1 / 60, 6, 1, { ax: 0, ay: 9, airMs: 45 }, sweep);
      g.step(1 / 60, 1.4, 1.2, sweep);
      g.upload();
    }
    ms = Math.min(ms, (performance.now() - t0) / PER);
  }
  const budgetMs = process.env.CI ? 1.2 : 0.6;
  check(
    "a frame of High's drops, blade and wetness costs well under a millisecond",
    ms < budgetMs,
    `${ms.toFixed(3)} ms per frame (fastest of ${BATCHES} batches, budget ${budgetMs} ms), ${f.count} drops`
  );
}

// The acceleration the drops feel is the car's real one at any frame rate, cornering included
{
  const felt = (hz: number, pose: (t: number, m: THREE.Matrix4) => void): THREE.Vector3 => {
    const cm = new ChassisMotion();
    const m = new THREE.Matrix4();
    const dt = 1 / hz;
    for (let t = 0; t <= 3; t += dt) {
      pose(t, m);
      cm.update(m, dt);
    }
    return cm.acceleration.clone();
  };
  // Straight ahead (+z, the chassis' forward), braking from 60 m/s at 12 m/s²
  const braking = (t: number, m: THREE.Matrix4) => m.makeTranslation(0, 0, 60 * t - 6 * t * t);
  const brake = [30, 60, 144].map((hz) => felt(hz, braking).z);
  check(
    "braking feels the same at 30, 60 and 144 fps (the real deceleration)",
    brake.every((a) => Math.abs(a + 12) < 1.2),
    brake.map((a) => a.toFixed(2)).join(" / ") + " m/s²"
  );
  // A steady left-hand corner (turning about +y from +z towards +x), 30 m/s on a 100 m radius: 9 m/s² towards the centre
  const R = 100;
  const V = 30;
  const q = new THREE.Quaternion();
  const corner = (t: number, m: THREE.Matrix4) => {
    const th = (V / R) * t;
    q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), th);
    m.compose(new THREE.Vector3(R - R * Math.cos(th), 0, R * Math.sin(th)), q, new THREE.Vector3(1, 1, 1));
  };
  const lat = [30, 60, 144].map((hz) => felt(hz, corner));
  check(
    "a steady corner is felt sideways, towards the corner's centre, at any frame rate",
    lat.every((a) => Math.abs(a.x - (V * V) / R) < 1 && Math.abs(a.z) < 1),
    lat.map((a) => `x ${a.x.toFixed(2)} z ${a.z.toFixed(2)}`).join(" / ")
  );
}

console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(", ")}` : "\nAll windscreen water checks passed.");
if (failures.length) process.exit(1);
