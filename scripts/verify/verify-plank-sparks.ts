/**
 * The floor sparks come from the plank's real contact with the road (`telemetry.plankContact`), never from speed or a
 * kerb alone, and that contact reaches the page whole.
 *
 *   npx tsx scripts/verify/verify-plank-sparks.ts
 *
 * 1. The sparks (floor-sparks.ts), from made-up contact: none at 300 km/h under 3 g on both kerbs with the plank clear
 *    of the road, nor from a near miss at the default clearance threshold; from friction work, as many as it is worth,
 *    on the road at the drawn plank's end, trailing the car at a share of its speed; the window drained once read.
 * 2. Across the worker (loopback, as `postMessage` clones): every joule of contact the simulation's car logs reaches
 *    the page once, though the worker sends telemetry with every second state and the page reads every third frame,
 *    and a strike's peak force is seen once.
 * 3. The export against the forces the physics applies: the LC26 at its lowest ride height at the Red Bull Ring logs
 *    exactly the substeps the plank pushed on the car, and its peak force within the pushes'.
 * 4. The plank's outline (`AeroData.plankOutline`): only its skids spark, where its own probe puts them on the road;
 *    the physics' work at an end goes to that end's skids on the road and nowhere else; it crosses the worker whole.
 *    The LC26's outline is the 2026 rules' plank, and probing it changes nothing the car does.
 * 5. V4's car, whose frames carry no plank contact: its skids are read against the road at the pose V4 published (not at
 *    the drawn one, carried ahead of it), on every car that sparks, and a car clear of the road costs two ground lookups.
 *    Its friction work is worked out on the page with V4's own plank: the numbers are the ones in the Rust source, a hard
 *    touch throws many times a light one's sparks, and on the physics that logs its own work it comes to the same.
 * 6. The road the sparks fly over: downhill, uphill, through a dip, over a crest and across a banking they stay on it, on
 *    High's pool as thrown and on Ultra by the road each spawn is given; the light on the road stays under the car.
 */
import { existsSync, readFileSync } from 'node:fs';
import * as THREE from 'three';
import { FloorSparks, outlineSparkCounts, plankSparkCounts, SPARK_CLEARANCE_M } from '../../src/lib/render/floor-sparks';
import type { GpuParticleGroup, GpuParticleSink, GpuParticleSpawn } from '../../src/lib/render/gpu-particles-gpu';
import { copyPlankContact, drainPlankContact, mergePlankContact, newPlankContact, newPlankOutline, PLANK_FAR_M, PLANK_OUTLINE_MAX } from '../../src/lib/sim/plank-contact';
import { createGroundHit, type GroundHit } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { PLANK_EXP_CAP_M, PLANK_FRICTION, PLANK_HALF_WIDTH_M, PLANK_RATE, PlankProbe } from '../../src/lib/sim/plank-probe';
import { v4CarConfig, V4PlaySession } from '../../src/lib/v4-session-adapter';
import type { PlankContactTelemetry, VehicleModelId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(78)} ${detail}`);
  if (!ok) failures.push(name);
};

/** A two-point plank (LC26-like: the ends at the axles, 54 mm up) with `workJ` slid off its rear end over `spanS` */
function window(workRearJ: number, clearRearM = 0.02, spanS = 1 / 60): PlankContactTelemetry {
  const w = newPlankContact();
  w.count = 2;
  w.halfWidthM = 0.15;
  w.points.splice(0, 6, 0, 0.054, 1.856, 0, 0.054, -1.544);
  w.minClearanceM[0] = 0.03;
  w.minClearanceM[1] = clearRearM;
  w.workJ[1] = workRearJ;
  w.peakN[1] = workRearJ > 0 ? 8000 : 0;
  w.contactS[1] = workRearJ > 0 ? 0.012 : 0;
  w.spanS = spanS;
  return w;
}

const SPEED = 300 / 3.6;
/** A car heading +Z at 300 km/h, its rig origin at (10, 2, 50) */
function car(plankContact?: PlankContactTelemetry) {
  return {
    worldPosition: new THREE.Vector3(10, 2, 50),
    worldQuaternion: new THREE.Quaternion(),
    vxMs: SPEED,
    // (what the old trigger read: flat out, heavy downforce, both sides on a kerb)
    telemetry: { plankContact, speedKmh: 300, verticalG: 3, onKerbLeft: true, onKerbRight: true },
  };
}
/** The CPU pool's live sparks: positions and velocities */
function live(fs: FloorSparks): { p: THREE.Vector3; v: THREE.Vector3 }[] {
  const out: { p: THREE.Vector3; v: THREE.Vector3 }[] = [];
  const pos = (fs as unknown as { positions: Float32Array }).positions;
  const vel = (fs as unknown as { velocities: THREE.Vector3[] }).velocities;
  const lives = (fs as unknown as { lives: Float32Array }).lives;
  for (let i = 0; i < lives.length; i++) if (lives[i] > 0) out.push({ p: new THREE.Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]), v: vel[i].clone() });
  return out;
}
/** A spark pool already following a car (its first frame with one only drains the window) */
function following(): FloorSparks {
  const fs = new FloorSparks();
  fs.update(1e-6, car(window(0)));
  return fs;
}

console.log('== The sparks, from made-up contact');
{
  check('the clearance threshold defaults to contact only (0 m)', SPARK_CLEARANCE_M === 0, `${SPARK_CLEARANCE_M}`);

  // The old trigger's case: flat out under 3 g on both kerbs, the plank clear of the road
  const fs = new FloorSparks();
  fs.update(1e-6, car(window(0, 0.02)));
  check('no sparks at 300 km/h under 3 g on both kerbs with the plank clear', live(fs).length === 0 && !fs.scraping, `${live(fs).length} sparks`);
  fs.update(1e-6, car(undefined));
  check('nor from a car that reports no plank contact', live(fs).length === 0);
  // A near miss: 2 mm off the road, at the default threshold
  fs.update(1e-6, car(window(0, 0.002)));
  check('nor from a 2 mm near miss at the default threshold', live(fs).length === 0);
  const counts = [0, 0, 0, 0];
  const nearCount = plankSparkCounts(window(0, 0.002, 0.05), SPEED, 0.006, counts);
  check('a threshold above it (6 mm) sparks a 2 mm near miss', nearCount > 0 && counts[1] > 0 && counts[0] === 0, `${nearCount.toFixed(2)} owed`);

  // A strike: 400 J slid off the rear end
  const strike = window(400);
  const owed = plankSparkCounts(strike, SPEED, 0, counts);
  const fs2 = following();
  fs2.update(1e-6, car(strike), { frontZ: 1.6, rearZ: -1.4 });
  const sparks = live(fs2);
  check('a 400 J strike throws sparks, as many as it is worth', sparks.length >= Math.floor(owed) && sparks.length <= Math.ceil(owed) && fs2.scraping, `${sparks.length} for ${owed.toFixed(1)} owed`);
  const zs = sparks.map((s) => s.p.z - 50);
  const xs = sparks.map((s) => s.p.x - 10);
  const ys = sparks.map((s) => s.p.y - 2);
  check('they leave the drawn plank\'s rear end (z -1.4), not the old 1.9 m point', zs.every((z) => Math.abs(z + 1.4) < 0.01), `z ${Math.min(...zs).toFixed(3)}..${Math.max(...zs).toFixed(3)}`);
  check('spread across the plank\'s width', xs.every((x) => Math.abs(x) <= 0.15 + 1e-6) && Math.max(...xs) - Math.min(...xs) > 0.05, `x ${Math.min(...xs).toFixed(2)}..${Math.max(...xs).toFixed(2)}`);
  check('on the road under it (its clearance below the plank)', ys.every((y) => Math.abs(y - (0.054 - 0.02 + 0.02)) < 1e-3), `y ${ys[0]?.toFixed(3)} m over the rig origin`);
  const shares = sparks.map((s) => s.v.z / SPEED);
  check('moving forward at 0.3..0.7 of the car\'s speed: they trail it, never thrown back', shares.every((r) => r >= 0.3 - 1e-9 && r <= 0.7 + 1e-9), `${Math.min(...shares).toFixed(2)}..${Math.max(...shares).toFixed(2)} × car speed`);
  check('a little up and sideways', sparks.every((s) => s.v.y >= 0.5 && s.v.y <= 2.5 && Math.abs(s.v.x) <= 1.2), `up ${Math.min(...sparks.map((s) => s.v.y)).toFixed(1)}..${Math.max(...sparks.map((s) => s.v.y)).toFixed(1)} m/s`);
  check('the window is drained once read', strike.workJ[1] === 0 && strike.peakN[1] === 0 && strike.spanS === 0);
  check('the road glow sits at the contact, on the road', Math.abs(fs2.contact.z - 50 + 1.4) < 1e-6 && Math.abs(fs2.contact.y - 2 - 0.034) < 1e-6, `(${(fs2.contact.x - 10).toFixed(2)}, ${(fs2.contact.y - 2).toFixed(3)}, ${(fs2.contact.z - 50).toFixed(2)})`);
  // The next frame has no new window: nothing more, though the glow holds a moment
  const before = live(fs2).length;
  fs2.update(1 / 60, car(strike));
  check('a frame with no new contact throws nothing more', live(fs2).length <= before, `${live(fs2).length} live`);
  // WebGL's sparks (High and below) are drawn: never culled by bounds taken of the pool at rest, each live one a lit
  // streak from where it is now, each spent one dark and no length
  {
    const ends = fs2.streaks.geometry.getAttribute('position').array as Float32Array;
    const colours = fs2.streaks.geometry.getAttribute('color').array as Float32Array;
    const lives2 = (fs2 as unknown as { lives: Float32Array }).lives;
    const pos2 = (fs2 as unknown as { positions: Float32Array }).positions;
    let lit = 0;
    let bad = 0;
    for (let i = 0; i < lives2.length; i++) {
      const o = i * 6;
      const len = Math.hypot(ends[o + 3] - ends[o], ends[o + 4] - ends[o + 1], ends[o + 5] - ends[o + 2]);
      const glow = colours[o] + colours[o + 1] + colours[o + 2];
      const atSpark = ends[o] === pos2[3 * i] && ends[o + 1] === pos2[3 * i + 1] && ends[o + 2] === pos2[3 * i + 2];
      if (lives2[i] > 0) {
        if (len > 0.05 && glow > 1 && atSpark) lit++;
        else bad++;
      } else if (len !== 0 || glow !== 0) bad++;
    }
    check(
      "WebGL's sparks are never culled, and each live one is a lit streak from where it is (spent ones dark)",
      fs2.streaks.frustumCulled === false && lit === live(fs2).length && lit > 0 && bad === 0,
      `${lit} lit streaks, ${bad} wrong`
    );
  }

  // Paused, in a menu or a replay (no car), the window fills; back on track its first frame only drains it
  const fs5 = new FloorSparks();
  const stale = window(400);
  fs5.update(1e-6, car(stale));
  check('the first frame with a car drains its window without a burst', live(fs5).length === 0 && stale.workJ[1] === 0, `${live(fs5).length} sparks`);
  fs5.update(1e-6, null);
  const meanwhile = window(400);
  fs5.update(1e-6, car(meanwhile));
  check('so does the first frame back after one without', live(fs5).length === 0 && meanwhile.workJ[1] === 0, `${live(fs5).length} sparks`);
  fs5.update(1e-6, car(window(400)));
  check('and the next strike sparks as usual', live(fs5).length > 0, `${live(fs5).length} sparks`);

  // A skid block's corner (four points): from that side of the block
  const corners = newPlankContact();
  corners.count = 4;
  corners.halfWidthM = 0.15;
  corners.points.splice(0, 12, 0.15, 0.06, 1.68, -0.15, 0.06, 1.68, 0.15, 0.06, -1.46, -0.15, 0.06, -1.46);
  corners.workJ[1] = 300;
  corners.minClearanceM[1] = -0.001;
  const fs3 = following();
  fs3.update(1e-6, car(corners));
  const cx = live(fs3).map((s) => s.p.x - 10);
  check('a skid block corner sparks from its own side (front-right: x <= 0)', cx.length > 0 && cx.every((x) => x <= 1e-6 && x >= -0.15 - 1e-6), `${cx.length} sparks, x ${Math.min(...cx).toFixed(2)}..${Math.max(...cx).toFixed(2)}`);

  // Ultra: the GPU takes them, as trails, bouncing off the road
  const spawns: { g: GpuParticleGroup; s: GpuParticleSpawn }[] = [];
  const sink: GpuParticleSink = { spawn: (g, s) => spawns.push({ g, s: { ...s } }), thicken: { smoke: 2, spray: 2, dust: 2, sparks: 4 } };
  const fs4 = following();
  fs4.gpuSink = sink;
  fs4.update(1e-6, car(window(400)));
  check('on Ultra they go to the GPU as glow trails, the CPU pool dry', spawns.length > 0 && spawns.every(({ g, s }) => g === 'glow' && s.trail === 1) && live(fs4).length === 0, `${spawns.length} spawns`);
  check('bouncing off the road under the contact', spawns.every(({ s }) => s.bounce > 0 && s.ground < s.y && s.y - s.ground < 0.05));
}

console.log('\n== The plank\'s outline, from made-up contact');
{
  /**
   * The two-point window with an outline: the plank's leading corner (plank material), the front skid, the middle skid
   * and the rear skid (z 1.43, 1.36, 0.71, -0.94), all clear unless set
   */
  const outlined = (workFrontJ: number, workRearJ: number) => {
    const w = window(workRearJ);
    w.workJ[0] = workFrontJ;
    const o = (w.outline = newPlankOutline());
    o.count = 4;
    o.points.splice(0, 12, 0.075, 0.054, 1.426, 0, 0.054, 1.356, 0, 0.054, 0.706, 0, 0.054, -0.944);
    o.skid.splice(0, 4, 0, 1, 1, 1);
    for (let k = 0; k < 4; k++) o.minClearanceM[k] = 0.02;
    return w;
  };
  const on = (w: PlankContactTelemetry, k: number, s = 0.012) => {
    w.outline!.contactS[k] = s;
    w.outline!.minClearanceM[k] = -0.002;
  };
  const counts = new Array<number>(PLANK_OUTLINE_MAX).fill(0);

  const corner = outlined(400, 0);
  on(corner, 0);
  check('the plank\'s own material on the road throws no sparks, whatever the work', outlineSparkCounts(corner, SPEED, 0, counts) === 0);
  const front = outlined(400, 0);
  on(front, 1);
  const owed = outlineSparkCounts(front, SPEED, 0, counts);
  check('the front skid on the road throws the front end\'s work', Math.abs(owed - 400 / 20) < 1e-9 && counts[1] === owed, `${owed.toFixed(1)} owed`);
  const two = outlined(400, 0);
  on(two, 1, 0.012);
  on(two, 2, 0.004);
  outlineSparkCounts(two, SPEED, 0, counts);
  check('shared among that end\'s skids on the road by their time there', Math.abs(counts[1] / counts[2] - 3) < 1e-9, `${counts[1].toFixed(1)} / ${counts[2].toFixed(1)}`);
  const rearWork = outlined(0, 400);
  on(rearWork, 1);
  outlineSparkCounts(rearWork, SPEED, 0, counts);
  check('work at the rear with no rear skid on the road throws no rear sparks', counts[3] === 0 && counts[1] > 0 && counts[1] < 2, `rear ${counts[3]}, front ${counts[1].toFixed(2)}`);
  const noWork = outlined(0, 0);
  on(noWork, 3, 0.02);
  outlineSparkCounts(noWork, SPEED, 0, counts);
  check('a skid on the road with no work to share throws 160 a second of it', Math.abs(counts[3] - 160 * 0.02) < 1e-9, counts[3].toFixed(2));
  const clear = outlined(400, 400);
  check('no skid on the road: nothing, though the physics\' points slid', outlineSparkCounts(clear, SPEED, 0, counts) === 0);
  const near = outlined(0, 0);
  near.outline!.minClearanceM[3] = 0.002;
  near.spanS = 0.05;
  outlineSparkCounts(near, SPEED, 0.006, counts);
  check('above a clearance threshold a skid near the road sparks, the plank never', counts[3] > 0 && counts[0] === 0, counts[3].toFixed(2));

  // Thrown: from the skid, laid onto the drawn plank end to end, on the road under it
  const fs = following();
  const strike = outlined(0, 400);
  on(strike, 3);
  strike.outline!.minClearanceM[3] = -0.003;
  fs.update(1e-6, car(strike), { frontZ: 1.6, rearZ: -1.4 });
  const sparks = live(fs);
  // The outline's span (1.426 to -0.944) onto the drawn one (1.6 to -1.4): the rear skid is its rear end
  check('the rear skid\'s sparks leave its place on the drawn plank', sparks.length > 0 && sparks.every((p) => Math.abs(p.p.z - 50 + 1.4) < 0.01), `${sparks.length} sparks at z ${(sparks[0]?.p.z - 50).toFixed(3)}`);
  check('across the skid, on the road under it', sparks.every((p) => Math.abs(p.p.x - 10) <= 0.04 + 1e-3 && Math.abs(p.p.y - 2 - (0.054 + 0.003 + 0.02)) < 1e-3));
  check('the outline is drained once read', strike.outline!.contactS[3] === 0 && strike.outline!.minClearanceM[3] === PLANK_FAR_M);

  // Across the worker: copied, then added into the page's window
  const a = outlined(0, 0);
  on(a, 2, 0.004);
  const b = copyPlankContact(a);
  on(a, 2, 0.006);
  a.outline!.minClearanceM[2] = -0.001;
  mergePlankContact(b, a);
  check('two outlines merge: time on the road added, least clearance kept', Math.abs(b.outline!.contactS[2] - 0.01) < 1e-12 && b.outline!.minClearanceM[2] === -0.002 && b.outline!.count === 4);
}

console.log('\n== The road the sparks fly over');
{
  /** A road `height(x, z)` high, and a car on it at (10, 50), heading +Z and standing as the road does there */
  const onRoad = (height: (x: number, z: number) => number) => {
    const ground = {
      query(x: number, z: number, probeY: number, out: GroundHit) {
        const h = height(x, z);
        Object.assign(out, createGroundHit(), { height: h, ny: 1, surface: 'road' });
        return h <= probeY;
      },
    };
    const e = 0.5;
    const ahead = new THREE.Vector3(0, (height(10, 50 + e) - height(10, 50 - e)) / (2 * e), 1).normalize();
    const left = new THREE.Vector3(1, (height(10 + e, 50) - height(10 - e, 50)) / (2 * e), 0).normalize();
    const up = new THREE.Vector3().crossVectors(ahead, left).normalize();
    const c = car(window(400, 0.054));
    c.worldPosition.set(10, height(10, 50), 50);
    c.worldQuaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(left, up, ahead));
    return { ground, c };
  };
  /**
   * How far from the road, straight up (m), the sparks of 40 strikes get in their lives: the lowest and the highest.
   * `gpu`: flown by the numbers Ultra's GPU is handed, by its own law (webgpu/gpu-particles.ts), its air drag too
   */
  const flown = (height: (x: number, z: number) => number, gpu: boolean, known = true) => {
    const { ground, c } = onRoad(height);
    let low = Infinity;
    let high = -Infinity;
    let end = 0;
    let n = 0;
    const seen = (x: number, y: number, z: number) => {
      low = Math.min(low, y - height(x, z));
      high = Math.max(high, y - height(x, z));
    };
    const DT = 1 / 60;
    for (let i = 0; i < 40; i++) {
      const fs = new FloorSparks();
      const spawns: GpuParticleSpawn[] = [];
      if (gpu) fs.gpuSink = { spawn: (_g, s) => void spawns.push({ ...s }), thicken: { smoke: 2, spray: 2, dust: 2, sparks: 4 } };
      fs.update(1e-6, { ...c, telemetry: { plankContact: window(0) } }, null, known ? ground : null);
      fs.update(1e-6, { ...c, telemetry: { plankContact: window(400, 0.054) } }, null, known ? ground : null);
      for (const s of spawns) {
        n++;
        for (let t = 0; t < s.life; t += DT) {
          const air = Math.exp(-s.drag * DT);
          s.vx *= air;
          s.vy = s.vy * air - s.gravity * DT;
          s.vz *= air;
          const [x0, z0] = [s.x, s.z];
          s.x += s.vx * DT;
          s.y += s.vy * DT;
          s.z += s.vz * DT;
          s.ground += s.groundSlopeX * (s.x - x0) + s.groundSlopeZ * (s.z - z0);
          if (s.y < s.ground) {
            s.y = s.ground;
            const away = s.vy - s.groundSlopeX * s.vx - s.groundSlopeZ * s.vz;
            if (away < 0) {
              s.vx *= 0.62;
              s.vz *= 0.62;
              s.vy = -away * s.bounce + s.groundSlopeX * s.vx + s.groundSlopeZ * s.vz;
            }
          }
          seen(s.x, s.y, s.z);
          end = Math.max(end, s.z - 50);
        }
      }
      if (gpu) continue;
      n += live(fs).length;
      for (let f = 0; f < 40; f++) {
        fs.update(DT, null);
        for (const { p } of live(fs)) {
          seen(p.x, p.y, p.z);
          end = Math.max(end, p.z - 50);
        }
      }
    }
    return { low, high, end, n };
  };
  // A spark leaves the road at 2.5 m/s at most: 0.32 m up, and 20 mm for where it starts (off a banking, square to it:
  // further straight up). Through a bend of the road the plane it flies over is a few centimetres off
  const HIGHEST_M = 0.4;
  const roads: [string, (x: number, z: number) => number, number, number?][] = [
    ['level', () => 2, 0.002],
    ['12 % downhill', (_x, z) => 300 - 0.12 * z, 0.002],
    ['12 % uphill', (_x, z) => 300 + 0.12 * z, 0.002],
    ['through a dip (8 % down, 8 % up 200 m on)', (_x, z) => 2 - 0.08 * z + (0.16 / 400) * z * z, 0.15],
    ['over a crest (6 % up, 6 % down 200 m on)', (_x, z) => 2 + 0.06 * z - (0.12 / 400) * z * z, 0.15],
    ['on a 30° banking', (x) => 2 + 0.577 * x, 0.002, 1 / Math.cos(Math.PI / 6) ** 2],
  ];
  for (const [name, height, off, steeper = 1] of roads) {
    for (const gpu of [false, true]) {
      const r = flown(height, gpu);
      check(`${gpu ? 'Ultra' : 'High'}, ${name}: on the road as far as they fly`, r.n > 400 && r.low >= -off && r.high <= HIGHEST_M * steeper + off, `${(1000 * r.low).toFixed(0)} to ${(1000 * r.high).toFixed(0)} mm over it, ${r.end.toFixed(0)} m on`);
    }
  }
  // No road to read: it goes on as steep as the car stands
  const blind = flown((_x, z) => 300 - 0.12 * z, false, false);
  check('with no road to read, it goes on as steep as the car stands', blind.low >= -0.01 && blind.high <= HIGHEST_M + 0.01, `${(1000 * blind.low).toFixed(0)} to ${(1000 * blind.high).toFixed(0)} mm`);
  // A hole ahead (or a bridge's deck) is no road
  const hole = flown((_x, z) => (z > 70 ? -40 : 2), true).high;
  check('a hole in the ground ahead does not pull them down', hole <= 42 + HIGHEST_M, `${hole.toFixed(1)} m over the hole's bottom, 42 deep`);

  // The light on the road: under the car while it shows, not where the floor first touched
  const { ground, c } = onRoad((_x, z) => 300 - 0.12 * z);
  const fs = new FloorSparks();
  fs.update(1e-6, { ...c, telemetry: { plankContact: window(0) } }, null, ground);
  fs.update(1e-6, { ...c, telemetry: { plankContact: window(400, 0.054) } }, null, ground);
  const under = fs.contact.clone().sub(c.worldPosition);
  let astray = 0;
  let held = 0;
  // (the 0.08 s it is held and the 0.12 s it fades: 17 m on)
  for (let f = 0; f < 12; f++) {
    c.worldPosition.z += SPEED / 60;
    c.worldPosition.y = 300 - 0.12 * c.worldPosition.z;
    fs.update(1 / 60, { ...c, telemetry: { plankContact: window(0) } }, null, ground);
    if (fs.scraping) held++;
    astray = Math.max(astray, fs.contact.clone().sub(c.worldPosition).distanceTo(under));
  }
  check('the light on the road drives on with the car while it shows', held > 0 && held < 12 && astray < 1e-6 && Math.abs(under.z + 1.544) < 0.02, `${(1000 * astray).toFixed(1)} mm astray after ${(12 * SPEED / 60).toFixed(0)} m, held ${held} frames`);

  // Ultra's own numbers, as the GPU gets and uses them
  const gpuSource = readFileSync('src/lib/render/webgpu/gpu-particles.ts', 'utf8');
  check(
    'the GPU bounces them off that road (its height and slope in the record, and in the step)',
    /recs\[o \+ 11\] = soft \? s\.ground : s\.ground - s\.groundSlopeX \* s\.x - s\.groundSlopeZ \* s\.z;/.test(gpuSource) &&
      /recs\[o \+ 14\] = soft \? s\.glow : s\.groundSlopeX;\s+recs\[o \+ 15\] = soft \? s\.glowFade : s\.groundSlopeZ;/.test(gpuSource) &&
      /const ground = S\.element\(instanceIndex\)\.w\.add\(dot\(slope, pos\.xz\)\)/.test(gpuSource)
  );
  const page = readFileSync('src/lib/drive-session.ts', 'utf8');
  check('the page gives the sparks the road', /floorSparks\.update\([^;]*physics\.groundQuery \?\? null\);/.test(page));
}

console.log('\n== V4\'s car: its plank read against the road at V4\'s own pose');
{
  /** A level road at `roadY`, and how often it was asked */
  const road = { roadY: 0, asked: 0 };
  const ground = {
    query(_x: number, _z: number, _probeY: number, out: GroundHit) {
      road.asked++;
      Object.assign(out, createGroundHit(), { height: road.roadY, ny: 1, surface: 'road' });
      return true;
    },
  };
  /** V4's session as it is with `vehicle` at `pose` (its sim and HUD left out), drawn at `at` */
  const drawing = (vehicle: VehicleModelId, pose: { pos: number[]; quat: number[] }, at: THREE.Vector3, q: THREE.Quaternion) =>
    Object.assign(Object.create(V4PlaySession.prototype) as Pick<V4PlaySession, 'sparkCar'>, {
      spawnedVehicle: vehicle, fxReady: true, drawnTel: {}, plank: null, sparkProxy: { vxMs: 0, telemetry: {} },
      fxProxy: { worldPosition: at, worldQuaternion: q, vxMs: SPEED },
      drive: { coordinator: { bridge: { poses: [{ valid: true, vel: [0, 0, SPEED], ...pose }] } } },
    });
  const DT = 1 / 60;
  /** Sparks a second off a car held `clearM` over the road at 300 km/h (drawn `drawnUpM` higher), and what it takes to know */
  const thrown = (vehicle: VehicleModelId, clearM: number, pitchRad = 0, drawnUpM = 0) => {
    const cfg = v4CarConfig(vehicle)!;
    const y = cfg.chassis.cgHeight + (cfg.aero.plankOutline?.y ?? cfg.aero.plank?.y ?? cfg.aero.floorOffsetY);
    const at = new THREE.Vector3(10, road.roadY + clearM - y, 50);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), pitchRad);
    const pose = { pos: at.toArray(), quat: q.toArray() };
    at.y += drawnUpM;
    const v4 = drawing(vehicle, pose, at, q);
    const fs = new FloorSparks();
    fs.update(DT, v4.sparkCar(ground, DT));
    road.asked = 0;
    const live0: number[] = [];
    const heights: number[] = [];
    fs.gpuSink = { spawn: (_g, s) => (live0.push(s.z - at.z), void heights.push(s.y - at.y)), thicken: { smoke: 2, spray: 2, dust: 2, sparks: 4 } };
    // (driving on: the road's texture under it changes)
    for (let f = 0; f < 60; f++) {
      at.z = pose.pos[2] += SPEED * DT;
      fs.update(DT, v4.sparkCar(ground, DT));
    }
    return { n: live0.length, z: live0, y: heights, asked: road.asked / 60 };
  };
  // (well past the road's own texture, some 3 mm of it)
  const down = thrown('lc26', -0.01);
  check('the LC26\'s skids pressed into the road throw sparks', down.n > 60, `${down.n} a second`);
  const clear = thrown('lc26', 0.04);
  check('clear of the road by 40 mm: none, for two ground lookups a frame', clear.n === 0 && clear.asked === 2, `${clear.n} sparks, ${clear.asked} lookups`);
  // The nose down under braking: the front skid alone (its leading end 20 mm lower than the middle)
  const nose = thrown('lc26', 0.012, 0.015);
  check('nose down they come off the front', nose.n > 0 && nose.z.every((z) => z > 0), `${nose.n} from z ${Math.min(...nose.z).toFixed(2)} on`);
  for (const id of ['lc25', 'f12026-car', 'f1-2007', 'mclaren-mp4-13', 'fr35-2014'] as const) {
    const on = thrown(id, -0.01);
    const off = thrown(id, 0.04);
    check(`${id}: from both ends of its plank on the road, none off it`, on.z.some((z) => z > 0) && on.z.some((z) => z < 0) && off.n === 0, `${on.n} and ${off.n} a second`);
  }
  // The pose V4 published, not the one carried ahead for drawing, which puts the nose in the road under braking
  const drawnIn = thrown('lc26', 0.012, 0, -0.022);
  check('drawn 10 mm into the road, clear of it on V4: none', drawnIn.n === 0, `${drawnIn.n} a second`);
  const drawnOff = thrown('lc26', -0.01, 0, 0.022);
  check('on the road on V4, drawn clear of it: they come off the drawn car', drawnOff.n > 60 && drawnOff.y.every((y) => y > 0 && y < 0.12), `${drawnOff.n} a second`);
  // Its friction work: V4's own plank, worked out here
  const rust = readFileSync('crates/lc-sim/src/vehicle/helpers.rs', 'utf8');
  for (const [name, here] of Object.entries({ PLANK_RATE, PLANK_FRICTION, PLANK_HALF_WIDTH_M, PLANK_EXP_CAP_M })) {
    const there = Number(new RegExp(`pub const ${name}: f64 = ([\\d_.]+);`).exec(rust)?.[1].replaceAll('_', ''));
    check(`${name} is V4's (crates/lc-sim/src/vehicle/helpers.rs)`, there === here, `${here} here, ${there} there`);
  }
  const pressed = (depthM: number) => {
    const cfg = v4CarConfig('lc26')!;
    const probe = new PlankProbe(cfg);
    const c = probe.probe([10, road.roadY - depthM - cfg.chassis.cgHeight - cfg.aero.plank!.y, 50], [0, 0, 0, 1], ground, DT, SPEED);
    return c.workJ[0];
  };
  check('1 mm into the road at 300 km/h: 2,000 N at each end, 35 % of it friction', Math.abs(pressed(0.001) - 0.35 * 2000 * SPEED * DT) < 1e-6, `${pressed(0.001).toFixed(0)} J a frame`);
  const light = thrown('lc26', -0.0001);
  const hard = thrown('lc26', -0.002);
  check('a hard touch bursts, a light one throws a few', light.n > 0 && hard.n > 4 * light.n, `${hard.n} a second 2 mm in, ${light.n} at 0.1 mm`);
  check('a burst over the most a frame throws is shared by both ends', hard.z.filter((z) => z > 0).length > hard.n / 4 && hard.z.filter((z) => z < 0).length > hard.n / 4, `${hard.z.filter((z) => z > 0).length} front, ${hard.z.filter((z) => z < 0).length} rear`);
  const block = new PlankProbe(v4CarConfig('lc-lmdh')!);
  check('a car with a wearing skid block is read at its four corners', block.contact.count === 4 && block.contact.points.slice(0, 6).filter((x) => Math.abs(x) === PLANK_HALF_WIDTH_M).length === 2);
  const page = readFileSync('src/lib/drive-session.ts', 'utf8');
  check('the page gives the sparks the car V4 draws', /v4Play\.sparkCar\(/.test(page) && !/v4Fx === null \? fxCar : null/.test(page));
}

async function main(): Promise<void> {
  console.log('\n== Across the worker');
  const RISE = ['public/tracks/rwanda_official/track_data.json', 'public/tracks/rwanda_official/rwanda_official.glb'];
  if (RISE.some((f) => !existsSync(f))) {
    console.log('SKIP: the loopback check drives on RISE Motordrome, hosted on librecorsa.org and not in this copy (npm run fetch-dev-content)');
  } else {
    const { createSimHost, loopbackTransport } = await import('../../src/lib/sim/runtime/sim-host');
    const { vehicleModelSpec } = await import('../../src/lib/cars/vehicle-models');
    const { getActiveTrackData } = await import('../../src/lib/track-data');
    const { VehiclePhysics } = await import('../../src/lib/sim/f12026-car/VehiclePhysics');
    const track = getActiveTrackData(1200);
    const FRAME_S = 1 / 60;
    const sumWork = (w?: PlankContactTelemetry) => (w ? w.workJ.reduce((a, b) => a + b, 0) : 0);
    const proto = VehiclePhysics.prototype as unknown as { takePlankContact(into: PlankContactTelemetry, up: number): void };
    const take = proto.takePlankContact;
    // Free running (telemetry with every second state, four ticks a frame) and in lockstep (a frame's step, every frame)
    for (const lockstep of [false, true]) {
      const mode = lockstep ? 'in lockstep' : 'free running';
      const loop = loopbackTransport();
      const host = createSimHost(loop.transport, loop.wallNowMs);
      host.lockstep = lockstep;
      const twin = vehicleModelSpec('f12026-car').createSim(track, null);
      const page = host.adopt(twin, 'f12026-car');
      page.aiAutopilot = true;
      page.resetToStartGrid(true);
      host.endFrame(true);
      const frame = () => {
        page.step(FRAME_S, {});
        loop.advance(FRAME_S);
        host.endFrame(true);
      };
      for (let f = 0; f < 30; f++) frame();
      const sim = loop.runtime.simulatedCar!;
      let telemetrySends = 0;
      loop.transport.listen((e) => {
        if (e.type === 'state' && e.telemetry) telemetrySends++;
      });
      // Every window the physics hands over from here on carries made-up contact: a joule a step, and one strike
      let produced = 0;
      let calls = 0;
      const STRIKE_N = 12345;
      proto.takePlankContact = function (into, up) {
        take.call(this, into, up);
        calls++;
        into.workJ[1] += 1;
        produced += 1;
        if (calls === 100) into.peakN[0] = Math.max(into.peakN[0], STRIKE_N);
      };
      for (const w of [sim.telemetry.plankContact, page.telemetry.plankContact, twin.telemetry.plankContact]) if (w) drainPlankContact(w);
      let consumed = 0;
      let strikesSeen = 0;
      const FRAMES = 300;
      for (let f = 0; f < FRAMES; f++) {
        frame();
        // The page reads every third frame, as a slow page would
        if (f % 3 === 2) {
          const w = page.telemetry.plankContact;
          if (w) {
            consumed += sumWork(w);
            if (w.peakN[0] === STRIKE_N) strikesSeen++;
            drainPlankContact(w);
          }
        }
      }
      proto.takePlankContact = take;
      const pending = sumWork(page.telemetry.plankContact) + sumWork(sim.telemetry.plankContact);
      const driven = host.remote && calls >= FRAMES;
      check(`${mode}: the simulation's car is the one stepped`, driven, `${calls} steps, ${telemetrySends} telemetry sends in ${FRAMES} frames`);
      check(`${mode}: every joule it logs reaches the page once`, driven && Math.abs(consumed + pending - produced) < 1e-6, `${consumed.toFixed(0)} read + ${pending.toFixed(0)} in flight of ${produced.toFixed(0)} J`);
      check(`${mode}: a strike's peak force is seen once`, strikesSeen === 1, `seen ${strikesSeen}×`);
    }
    // Two sends between reads add up on the page rather than replace each other
    const a = window(5);
    const b = window(7);
    mergePlankContact(a, b);
    check('two windows merge: work added, peak kept, least clearance', a.workJ[1] === 12 && a.peakN[1] === 8000 && a.minClearanceM[1] === 0.02 && Math.abs(a.spanS - 2 / 60) < 1e-12);
  }

  console.log('\n== The export against the physics\' own forces');
  if (!existsSync('public/tracks/spielberg/track_data.json') || !existsSync('public/tracks/spielberg/spielberg.glb')) {
    console.log('SKIP: the Red Bull Ring is hosted on librecorsa.org and not in this copy (npm run fetch-dev-content)');
  } else {
    const { getActiveTrackData, setActiveTrack } = await import('../../src/lib/track-data');
    const { vehicleModelSpec } = await import('../../src/lib/cars/vehicle-models');
    const { VehiclePhysics } = await import('../../src/lib/sim/f12026-car/VehiclePhysics');
    const { DEFAULT_CHASSIS_SETUP } = await import('../../src/lib/sim/car-setup');
    const { overtakingRulesForSeason } = await import('../../src/lib/sim/overtaking-rules');
    const { loadTrackGeometry } = await import('../lib/glb-geometry');
    setActiveTrack('spielberg', JSON.parse(readFileSync('public/tracks/spielberg/track_data.json', 'utf8')));
    const track = getActiveTrackData(1200);
    const root = loadTrackGeometry(track);
    const car = vehicleModelSpec('lc26').createSim(track, root) as ReturnType<ReturnType<typeof vehicleModelSpec>['createSim']> & {
      setOvertakingRules(r: unknown): void;
      applyChassisSetup(s: unknown): void;
    };
    car.setOvertakingRules(overtakingRulesForSeason(2026));
    car.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, rideHeightFrontMm: -15, rideHeightRearMm: -15 });
    car.resetToStartGrid(true);
    car.aiAutopilot = true;
    // The same car with no outline to probe, stepped alongside: probing it must change nothing it does
    const bare = vehicleModelSpec('lc26').createSim(track, root) as typeof car & {
      vehicle: { config: { aero: { plankOutline?: unknown }; chassis: { wheelbase: number; frontWeightFraction: number } } };
    };
    // (each car's config is its own copy)
    delete bare.vehicle.config.aero.plankOutline;
    bare.setOvertakingRules(overtakingRulesForSeason(2026));
    bare.applyChassisSetup({ ...DEFAULT_CHASSIS_SETUP, rideHeightFrontMm: -15, rideHeightRearMm: -15 });
    bare.resetToStartGrid(true);
    bare.aiAutopilot = true;
    // The plank's pushes on the car, as the physics applies them
    const proto = VehiclePhysics.prototype as unknown as {
      applyPlankContact(...a: unknown[]): unknown;
      addForceAt(f: THREE.Vector3, p: unknown): unknown;
    };
    const plank = proto.applyPlankContact;
    const add = proto.addForceAt;
    let inPlank = false;
    let pushes = 0;
    let maxPush = 0;
    /** Each push held for its substep (s): the contact time the export should log */
    let pushedS = 0;
    let substepS = 0;
    const own = (car as unknown as { vehicle: unknown }).vehicle;
    proto.addForceAt = function (this: unknown, f: THREE.Vector3, p: unknown) {
      if (inPlank && this === own && f.lengthSq() > 0) {
        pushes++;
        pushedS += substepS;
        maxPush = Math.max(maxPush, f.length());
      }
      return add.call(this, f, p);
    };
    proto.applyPlankContact = function (this: unknown, ...a: unknown[]) {
      substepS = a[0] as number;
      inPlank = true;
      try {
        return plank.apply(this, a);
      } finally {
        inPlank = false;
      }
    };
    // The flying start's settle puts the laden car down from its static height and may set its plank on the road before
    // the counting above began: that window is the settle's, not the lap's
    drainPlankContact(car.telemetry.plankContact!);
    let contactS = 0;
    let peak = 0;
    let work = 0;
    let minClear = Infinity;
    let outlineOnS = 0;
    let skidOnS = 0;
    let apart = 0;
    // The same car read by the page's probe of its pose, as V4's is
    const probe = new PlankProbe(v4CarConfig('lc26')!);
    // From the flying start past the T1 kerb and on to s ≈ 2800 m, where the front of the floor strikes
    for (let t = 0; t < 70; t += 1 / 120) {
      car.step(1 / 120, {});
      bare.step(1 / 120, {});
      apart = Math.max(apart, car.worldPosition.distanceTo(bare.worldPosition), Math.abs(car.vxMs - bare.vxMs));
      const o = car.telemetry.plankContact!.outline;
      if (o) for (let k = 0; k < o.count; k++) (o.skid[k] ? (skidOnS += o.contactS[k]) : (outlineOnS += o.contactS[k]));
      const w = car.telemetry.plankContact!;
      contactS += w.contactS[0] + w.contactS[1];
      peak = Math.max(peak, w.peakN[0], w.peakN[1]);
      work += w.workJ[0] + w.workJ[1];
      minClear = Math.min(minClear, w.minClearanceM[0], w.minClearanceM[1]);
      drainPlankContact(w);
      const { x, y, z } = car.worldPosition;
      probe.probe([x, y, z], car.worldQuaternion.toArray(), car.groundQuery!, 1 / 120, car.vxMs);
    }
    proto.addForceAt = add;
    proto.applyPlankContact = plank;
    check('the plank touches at the lowest ride height (else this proves nothing)', pushes > 0, `${pushes} pushes, ${(minClear * 1000).toFixed(1)} mm least clearance`);
    // (to the rounding of tens of thousands of substeps summed in two orders)
    check('the export logs the contact time of exactly the substeps the plank pushed', Math.abs(contactS - pushedS) <= 1e-9 * Math.max(pushedS, 1e-3),`${(contactS * 1000).toFixed(2)} ms logged, ${(pushedS * 1000).toFixed(2)} ms pushed`);
    check('its peak normal force within the pushes (friction on top: ≤ √(1 + 0.35²))', peak > 0 && peak <= maxPush + 1e-6 && peak >= maxPush / Math.hypot(1, 0.35) - 1e-6, `${peak.toFixed(0)} N, push ${maxPush.toFixed(0)} N`);
    check('and friction work slid off', work > 0, `${work.toFixed(0)} J`);
    const read = probe.contact.workJ[0] + probe.contact.workJ[1];
    check('read off its pose 120 times a second, as V4\'s car is, the work comes to the same', Math.abs(read / work - 1) < 0.1, `${read.toFixed(0)} J`);
    check('probing the plank\'s outline changes nothing the car does', apart === 0 && bare.vehicle.config.aero.plankOutline === undefined, `${apart} m (or m/s) apart`);
    check('the outline meets the road where the floor strikes, its skids too', outlineOnS + skidOnS > 0 && skidOnS > 0, `skids ${(skidOnS * 1000).toFixed(0)} ms, plank ${(outlineOnS * 1000).toFixed(0)} ms`);
    // The rules' plank (Section C, C3.6 and RV-PLANK) from the axles: XF = 430 to XR = -350, the front skid at XF = 500
    const o = car.telemetry.plankContact!.outline!;
    const zs = Array.from({ length: o.count }, (_, k) => o.points[3 * k + 2]);
    const cfg = bare.vehicle.config;
    const cgToFront = cfg.chassis.wheelbase * (1 - cfg.chassis.frontWeightFraction);
    const cgToRear = cfg.chassis.wheelbase * cfg.chassis.frontWeightFraction;
    const front = Math.max(...zs);
    const rear = Math.min(...zs);
    const frontSkid = Math.max(...zs.filter((_, k) => o.skid[k]));
    check(
      'the LC26\'s outline is the 2026 plank: XF 430 to XR -350, the front skid at XF 500',
      Math.abs(cgToFront - front - 0.43) < 1e-9 && Math.abs(rear + cgToRear - 0.35) < 1e-9 && Math.abs(cgToFront - frontSkid - 0.5) < 1e-9,
      `z ${front.toFixed(3)} to ${rear.toFixed(3)} m, front skid ${frontSkid.toFixed(3)} m`
    );
  }
}

void main().then(() => {
  if (failures.length) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('\nAll plank spark checks passed.');
});
