/**
 * The covered-places probe grid (src/lib/render/probe-grid.ts): its SH projection against known skies, the corridor
 * layout, a bake of a synthetic circuit (a tunnel, a street canyon, a see-through roof, a solid block in the corridor,
 * open road) and, when the circuit files are here, of Monaco's tunnel and three open stretches.
 *
 * Usage: npx tsx scripts/verify/verify-probe-grid.ts
 */
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { PROBES } from '../../src/lib/render/lighting-look';
import {
  bounceFor,
  evalL1,
  runProbeBake,
  type BounceBaker,
  type ProbeBakeJob,
  hemisphereDirections,
  planProbeGrid,
  projectL1,
  sampleProbeGrid,
  type CorridorLine,
} from '../../src/lib/render/probe-grid';
import { ProbeGrid } from '../../src/lib/render/probe-grid-host';
import { getActiveTrackData, setActiveTrack } from '../../src/lib/track-data';
import { loadTrackGeometry } from '../lib/glb-geometry';
import { hasFile, noteSkip } from '../lib/hosted-files';

let failed = 0;
const check = (ok: boolean, what: string) => {
  if (ok) console.log(`  ok   ${what}`);
  else {
    failed++;
    console.error(`  FAIL ${what}`);
  }
};
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const SIDE = new THREE.Vector3(1, 0, 0);

// --- SH projection of known skies -------------------------------------------------------------------------------
console.log('SH projection');
{
  const up = hemisphereDirections(2000, 1);
  const down = hemisphereDirections(2000, -1);
  const dirs = [...up, ...down];
  const w = dirs.map(() => 1 / dirs.length);
  const sh = new Float32Array(4);
  projectL1(dirs, dirs.map(() => 1), w, sh);
  check(Math.abs(evalL1(sh, UP) - 1) < 1e-3 && Math.abs(evalL1(sh, DOWN) - 1) < 1e-3 && Math.abs(evalL1(sh, SIDE) - 1) < 1e-3, `uniform sky reads 1 every way (${sh.join(', ')})`);
  projectL1(dirs, dirs.map((d) => (d.y > 0 ? 1 : 0)), w, sh);
  const u = evalL1(sh, UP), d = evalL1(sh, DOWN), s = evalL1(sh, SIDE);
  check(Math.abs(u - 1) < 0.01 && Math.abs(d) < 0.01 && Math.abs(s - 0.5) < 0.01, `upper hemisphere: up ${u.toFixed(3)}, down ${d.toFixed(3)}, side ${s.toFixed(3)}`);
  // A sky open only toward +x (a tunnel's mouth): the side facing it sees more than the one facing away
  projectL1(dirs, dirs.map((v) => (v.y > 0 && v.x > 0.5 ? 1 : 0)), w, sh);
  check(evalL1(sh, SIDE) > evalL1(sh, SIDE.clone().negate()) + 0.1 && sh.every(Number.isFinite), 'a sky open one way lights the face toward it');
  // The bake's own direction set: the weights sum to 1 and a uniform sky still reads 1
  const bu = hemisphereDirections(PROBES.upperRays, 1), bd = hemisphereDirections(PROBES.lowerRays, -1);
  const bw = [...bu.map(() => 0.5 / bu.length), ...bd.map(() => 0.5 / bd.length)];
  projectL1([...bu, ...bd], bw.map(() => 1), bw, sh);
  check(Math.abs(evalL1(sh, UP) - 1) < 0.02 && Math.abs(evalL1(sh, SIDE) - 1) < 0.02, `bake directions: uniform sky ${evalL1(sh, UP).toFixed(3)} up`);
}

// --- Layout -----------------------------------------------------------------------------------------------------
console.log('layout');
{
  const line: CorridorLine = { xyz: [0, 0, 0, 0, 0, 400], halfWidth: 6, marginM: 10 };
  const L = planProbeGrid([line]);
  const at = (x: number, z: number) => L.inCorridor[Math.floor((z - L.minZ) / L.cellM) * L.nx + Math.floor((x - L.minX) / L.cellM)];
  check(at(0, 200) === 1 && at(14, 200) === 1 && at(-14, 200) === 1, 'cells across the road and its margin are probed');
  check(at(22, 200) === 0 && at(-22, 200) === 0, 'cells past the margin are not');
  let border = 0;
  for (let x = 0; x < L.nx; x++) border += L.inCorridor[x] + L.inCorridor[(L.nz - 1) * L.nx + x];
  check(border === 0, 'the box keeps an open border (clamped lookups read open sky)');
}

// --- Synthetic circuit ------------------------------------------------------------------------------------------
console.log('synthetic bake');
const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
};
function bake(grid: ProbeGrid, root: THREE.Object3D, sun: THREE.Vector3) {
  root.updateMatrixWorld(true);
  const t0 = performance.now();
  const steps = grid.bakeSteps([root], sun);
  let r = steps.next();
  let maxStep = 0;
  let maxKind = '';
  let buildMs = 0;
  let maxBuild = 0;
  while (!r.done) {
    const s0 = performance.now();
    const kind = r.value;
    r = steps.next();
    const dt = performance.now() - s0;
    if (kind === 'build') {
      buildMs += dt;
      maxBuild = Math.max(maxBuild, dt);
    }
    if (dt > maxStep) {
      maxStep = dt;
      maxKind = kind;
    }
  }
  console.log(`  gathering ${buildMs.toFixed(0)} ms (longest step ${maxBuild.toFixed(1)} ms); longest step was a ${maxKind} step`);
  return { stats: r.value, ms: performance.now() - t0, maxStep, maxBuild, buildMs };
}
{
  const opaque = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });
  const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.3 });
  const root = new THREE.Group();
  // Ground under the whole line (z 0..600)
  root.add(box(400, 1, 700, 0, -0.5, 300, opaque));
  // A tunnel z 100..200: walls 7 m each side of the centre, roof at 6 m (a thick slab), open ends
  root.add(box(1, 6, 100, -7.5, 3, 150, opaque), box(1, 6, 100, 7.5, 3, 150, opaque), box(16, 1, 100, 0, 6.5, 150, opaque));
  // A street canyon z 280..340: 30 m walls 8 m off the centre, no roof
  root.add(box(2, 30, 60, -9, 15, 310, opaque), box(2, 30, 60, 9, 15, 310, opaque));
  // A glass roof z 400..440
  root.add(box(16, 0.2, 40, 0, 6, 420, glass));
  // A canopy z 460..490: one plane 5 m up, wound upward (seen from below, every ray meets its back face)
  const canopy = new THREE.Mesh(new THREE.PlaneGeometry(16, 30), opaque);
  canopy.rotation.x = -Math.PI / 2;
  canopy.position.set(0, 5, 475);
  root.add(canopy);
  // A solid block in the corridor beside the road, z 500..530 (its probes stand inside it)
  root.add(box(10, 12, 30, 15, 6, 515, opaque));
  const grid = new ProbeGrid([{ xyz: [0, 0, 0, 0, 0, 600], halfWidth: 6, marginM: 12 }]);
  const sun = new THREE.Vector3(0.3, 0.8, 0.5).normalize();
  const { stats, ms, maxStep } = bake(grid, root, sun);
  console.log(`  ${stats.probed} probes, ${stats.covered} covered, ${stats.inside} inside a solid, ${stats.rays} rays, ${ms.toFixed(0)} ms (longest step ${maxStep.toFixed(2)} ms)`);
  const v = (x: number, y: number, z: number, n = UP) => grid.at(x, y, z, n);
  const mid = v(0, 0.5, 150);
  check(mid.vis < 0.15, `tunnel floor mid: sky ${mid.vis.toFixed(3)} (under 0.15)`);
  check(mid.lamp > 0.5, `tunnel mid lamps ${mid.lamp.toFixed(2)} (over 0.5)`);
  const wall = v(-6.9, 2, 150, SIDE);
  check(wall.vis < 0.25, `tunnel wall mid: sky ${wall.vis.toFixed(3)} (under 0.25)`);
  check(v(0, 7.5, 150).vis > 0.99, `on the tunnel's roof: open sky (${v(0, 7.5, 150).vis.toFixed(3)})`);
  check(v(0, 0.5, 30).vis > 0.99 && v(0, 0.5, 250).vis > 0.99 && v(0, 0.5, 580).vis > 0.99, 'open road reads 1');
  const canyon = v(0, 0.5, 310);
  check(canyon.vis > 0.98, `street canyon floor reads open (${canyon.vis.toFixed(3)})`);
  check(v(0, 0.5, 420).vis > 0.99, `see-through roof isn't cover (${v(0, 0.5, 420).vis.toFixed(3)})`);
  const under = v(0, 0.5, 475);
  check(under.vis < 0.5, `under a one-sided canopy wound upward: covered (sky ${under.vis.toFixed(3)})`);
  // Leaving the tunnel: the sky comes back over a few metres, never darker further out
  const exit: number[] = [];
  for (let z = 190; z <= 216; z += 2) exit.push(v(0, 0.5, z).vis);
  check(exit.every((x, i) => i === 0 || x >= exit[i - 1] - 0.02), `exit ramps up: ${exit.map((x) => x.toFixed(2)).join(' ')}`);
  check(exit[exit.length - 1] > 0.99, 'past the mouth: open');
  // Beside the solid block: its inside probes took their neighbours', nothing is NaN
  const finite = grid.data.a.every(Number.isFinite) && grid.data.b.every(Number.isFinite);
  check(finite, 'no NaN or infinity in the grid');
  check(stats.inside > 0, `probes inside the solid block found (${stats.inside})`);
  check(v(9.5, 0.5, 515, SIDE.clone().negate()).vis > 0.9, `the block's open face reads open (${v(9.5, 0.5, 515, SIDE.clone().negate()).vis.toFixed(3)})`);
  // Sunlit bounce: the tunnel's floor near the mouth sees the sunlit road outside
  check(v(0, 0.5, 196).bounce > v(0, 0.5, 150).bounce, `bounce near the mouth ${v(0, 0.5, 196).bounce.toFixed(3)} over mid ${v(0, 0.5, 150).bounce.toFixed(3)}`);
  // The CPU sampler and the texture hold the same numbers (half floats)
  const tex = grid.uniforms.uLcProbeA.value.image.data as Uint16Array;
  let worst = 0;
  for (let i = 0; i < grid.data.a.length; i++) worst = Math.max(worst, Math.abs(THREE.DataUtils.fromHalfFloat(tex[i]) - grid.data.a[i]));
  check(worst < 2e-3, `texture matches the data (worst ${worst.toExponential(1)})`);
  // The strength fades in once baked
  grid.update(0.5, null);
  const s1 = grid.uniforms.uLcProbeStrength.value;
  grid.update(5, null);
  check(s1 > 0 && s1 < 1 && grid.uniforms.uLcProbeStrength.value === 1, `fades in (${s1.toFixed(2)} after 0.5 s, then 1)`);
  grid.setEnabled(false);
  grid.update(5, null);
  check(grid.uniforms.uLcProbeStrength.value === 0, 'the rung fades it out');

  // The sun moved (the clock runs): the bounce re-baked from the bake's ray hits equals a whole bake for the new sun
  const lines: CorridorLine[] = [{ xyz: [0, 0, 0, 0, 0, 600], halfWidth: 6, marginM: 12 }];
  const jobFor = (g: ProbeGrid, s: THREE.Vector3): ProbeBakeJob => {
    const it = g.prepareSteps([root]);
    let r = it.next();
    while (!r.done) r = it.next();
    r.value.sun = [s.x, s.y, s.z];
    return r.value;
  };
  const drain = <T>(it: Generator<void, T, void>): T => {
    let r = it.next();
    while (!r.done) r = it.next();
    return r.value;
  };
  const keep: { baker?: BounceBaker } = {};
  const tFull = performance.now();
  drain(runProbeBake(jobFor(new ProbeGrid(lines), sun), keep));
  const fullMs = performance.now() - tFull;
  const sun2 = new THREE.Vector3(-0.6, 0.5, -0.3).normalize();
  const tRe = performance.now();
  const re = bounceFor(keep.baker!, [sun2.x, sun2.y, sun2.z]);
  const reMs = performance.now() - tRe;
  const whole = drain(runProbeBake(jobFor(new ProbeGrid(lines), sun2)));
  let worstRe = 0;
  let moved = 0;
  for (let k = 0; k < re.length; k++) {
    worstRe = Math.max(worstRe, Math.abs(re[k] - whole.b[k * 4]));
    if (Math.abs(re[k] - grid.data.b[k * 4]) > 1e-3) moved++;
  }
  check(worstRe < 1e-6 && moved > 0, `bounce re-bake for a moved sun = a whole bake (worst ${worstRe.toExponential(1)}, ${moved} cells changed; ${reMs.toFixed(0)} ms against ${fullMs.toFixed(0)} ms)`);
  const sunDown = new THREE.Vector3(0.3, -0.2, 0.9).normalize();
  check(bounceFor(keep.baker!, [sunDown.x, sunDown.y, sunDown.z]).every((v) => v === 0), 'the sun under the horizon bounces nothing');
  // The crossfade to a re-baked bounce: smooth, never past either end, and the texture follows
  {
    type Following = { resun: string | null; startResun(b: Float32Array, s: [number, number, number]): void };
    const g = grid as unknown as Following;
    g.resun = 'idle';
    const before = grid.data.b.slice();
    g.startResun(re, [sun2.x, sun2.y, sun2.z]);
    let k0 = -1;
    for (let k = 0; k < re.length; k++) if (Math.abs(re[k] - before[k * 4]) > 1e-3) k0 = k;
    const trail: number[] = [];
    for (let i = 0; i < 30; i++) {
      grid.update(0.1, null);
      trail.push(grid.data.b[k0 * 4]);
    }
    const lo = Math.min(before[k0 * 4], re[k0]), hi = Math.max(before[k0 * 4], re[k0]);
    const monotone = trail.every((v, i) => i === 0 || (re[k0] > before[k0 * 4] ? v >= trail[i - 1] : v <= trail[i - 1]));
    const halfNow = THREE.DataUtils.fromHalfFloat((grid.uniforms.uLcProbeB.value.image.data as Uint16Array)[k0 * 4]);
    check(
      monotone && trail.every((v) => v >= lo - 1e-6 && v <= hi + 1e-6) && trail[3] !== re[k0] && Math.abs(trail[trail.length - 1] - re[k0]) < 1e-6 && Math.abs(halfNow - re[k0]) < 2e-3 && g.resun === 'idle',
      `bounce crossfades (${before[k0 * 4].toFixed(3)} -> ${trail.slice(0, 22).filter((_, i) => i % 3 === 0).map((v) => v.toFixed(3)).join(' ')} -> ${re[k0].toFixed(3)})`
    );
  }  // A bake with the clock stopped keeps nothing to follow the sun with: once the sun has moved, the grid asks (once)
  // for the bake to run again keeping it, and that bake's bounce crossfades in over the first's
  {
    const local = new ProbeGrid(lines);
    bake(local, root, sun);
    const light = { color: new THREE.Color(1, 1, 1), intensity: 1, position: sun2.clone().multiplyScalar(100) };
    local.update(1 / 60, { ...light, position: sun.clone().multiplyScalar(100) });
    const still = local.takeFollowRequest();
    local.update(1 / 60, light);
    const asked = local.takeFollowRequest();
    const again = local.takeFollowRequest();
    check(!still && asked && !again, `the sun moved after a bake that keeps nothing: the grid asks to bake again, once (${still} ${asked} ${again})`);
    const a0 = local.data.a.slice();
    const steps = local.bakeSteps([root], sun2, undefined, true);
    while (!steps.next().done);
    const g = local as unknown as { resun: string | null };
    for (let i = 0; i < 300 && g.resun !== 'idle'; i++) local.update(1 / 60, light);
    let worst = 0;
    for (let k = 0; k < re.length; k++) worst = Math.max(worst, Math.abs(local.data.b[k * 4] - re[k]));
    const sameA = local.data.a.every((v, i) => v === a0[i]);
    check(worst < 1e-6 && sameA && g.resun === 'idle', `that bake's bounce crossfades in to the new sun's, the rest kept (worst ${worst.toExponential(1)})`);
  }
  // No worker (bakeSteps on this thread, following): the bounce follows the sun, a little each frame, to the same numbers
  {
    const local = new ProbeGrid(lines);
    local.update(1 / 60, null);
    const steps = local.bakeSteps([root], sun, undefined, true);
    while (!steps.next().done);
    const light = { color: new THREE.Color(1, 1, 1), intensity: 1, position: sun2.clone().multiplyScalar(100) };
    const g = local as unknown as { resun: string | null };
    let frames = 0;
    let baking = 0;
    while (frames < 10000) {
      local.update(1 / 60, light);
      frames++;
      if (g.resun === 'baking') baking++;
      if (frames > 1 && g.resun === 'idle') break;
    }
    let worst = 0;
    for (let k = 0; k < re.length; k++) worst = Math.max(worst, Math.abs(local.data.b[k * 4] - re[k]));
    check(worst < 1e-6 && baking >= 1 && local.timing.resuns === 1, `without a worker the bounce follows the sun (${baking} frame(s) of ${PROBES.resunFrameMs} ms) to a whole bake's numbers (worst ${worst.toExponential(1)})`);
  }
}

// --- Monaco -----------------------------------------------------------------------------------------------------
console.log('Monaco');
if (!hasFile('public/tracks/monaco/track_data.json') || !hasFile('public/tracks/monaco/monaco.glb')) {
  noteSkip('monaco', 'public/tracks/monaco');
} else {
  const raw = JSON.parse(readFileSync('public/tracks/monaco/track_data.json', 'utf8'));
  setActiveTrack('monaco', raw);
  const track = getActiveTrackData(1200);
  const root = loadTrackGeometry({ id: 'monaco', meshUrl: raw.metadata?.mesh?.url ?? '/tracks/monaco/monaco.glb' });
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mode = o.userData.alphaMode as string | undefined;
    mesh.material = new THREE.MeshStandardMaterial({ transparent: mode === 'BLEND', alphaTest: mode === 'MASK' ? 0.5 : 0 });
  });
  const xyz: number[] = [];
  const hw: number[] = [];
  for (const p of track.samples) {
    xyz.push(p.position.x, p.position.y, p.position.z);
    hw.push((p.width ?? 12) / 2);
  }
  const grid = new ProbeGrid([{ xyz, halfWidth: hw, marginM: PROBES.marginM }]);
  const { stats, ms, maxStep, maxBuild, buildMs } = bake(grid, root, new THREE.Vector3(0.4, 0.75, 0.3).normalize());
  console.log(`  grid ${grid.layout.nx}x${grid.layout.nz} @ ${grid.layout.cellM.toFixed(1)} m: ${stats.probed} probes, ${stats.covered} covered, ${stats.inside} inside, ${stats.rays} rays, ${(ms / 1000).toFixed(1)} s (longest step ${maxStep.toFixed(1)} ms)`);
  const at = (s: number, n = UP) => {
    const p = track.getSampleAtDistance(s);
    return grid.at(p.position.x, p.position.y + 0.3, p.position.z, n);
  };
  for (const s of [1600, 1660, 1720]) {
    const r = at(s);
    check(r.vis < 0.35, `tunnel s=${s}: sky ${r.vis.toFixed(3)} (under 0.35), lamps ${r.lamp.toFixed(2)}`);
  }
  for (const s of [420, 960, 2400]) {
    const r = at(s);
    check(r.vis > 0.98, `open s=${s}: sky ${r.vis.toFixed(3)}`);
  }
  check(grid.data.a.every(Number.isFinite) && grid.data.b.every(Number.isFinite), 'no NaN or infinity');
  // In the game only the gathering runs on the main thread (idle slices; the bake runs on a worker): it must come in
  // many small steps (a share of the whole, not wall-clock ms, so a loaded machine doesn't fail it)
  check(maxBuild < buildMs / 4, `gathering in small steps: longest ${maxBuild.toFixed(1)} of ${buildMs.toFixed(0)} ms (bake steps up to ${maxStep.toFixed(1)} ms, on the worker)`);
  // Without a worker the sun's bounce is re-baked on this thread (a bake that follows the sun): spread over many
  // frames, never one long one
  {
    const follow = grid.bakeSteps([root], new THREE.Vector3(0.4, 0.75, 0.3).normalize(), undefined, true);
    while (!follow.next().done);
    const light = { color: new THREE.Color(1, 1, 1), intensity: 1, position: new THREE.Vector3(-0.5, 0.35, 0.6).normalize().multiplyScalar(100) };
    const g = grid as unknown as { resun: string | null };
    let baking = 0;
    let worstMs = 0;
    for (let i = 0; i < 20000; i++) {
      const t0 = performance.now();
      grid.update(1 / 60, light);
      const dt = performance.now() - t0;
      if (g.resun === 'baking' || grid.timing.resuns === 1) worstMs = Math.max(worstMs, dt);
      if (g.resun === 'baking') baking++;
      if (i > 1 && g.resun === 'idle') break;
    }
    check(grid.timing.resuns === 1 && baking > 10, `the bounce re-bake on this thread: ${baking} frames, ${grid.timing.resunWorkerMs.toFixed(0)} ms in all (longest frame ${worstMs.toFixed(1)} ms)`);
  }
}

void (async () => {
  console.log('worker cancellation');
  const g = globalThis as { Worker?: unknown };
  const prevWorker = g.Worker;
  let terminated = 0;
  g.Worker = class {
    onmessage: ((ev: MessageEvent) => void) | null = null;
    onerror: ((ev: ErrorEvent) => void) | null = null;
    postMessage() {}
    terminate() {
      terminated++;
    }
  };
  try {
    const lines: CorridorLine[] = [{ xyz: [0, 0, 0, 0, 0, 40], halfWidth: 6, marginM: 6 }];
    const makeJob = (grid: ProbeGrid): ProbeBakeJob => ({
      layout: grid.layout,
      tris: new Float32Array(0),
      shapes: [],
      groundY: new Float32Array(grid.layout.nx * grid.layout.nz).fill(NaN),
      sun: [0, 1, 0],
    });
    const grid1 = new ProbeGrid(lines);
    const p1 = grid1.bakeInWorker(makeJob(grid1), UP, false);
    grid1.cancelWorker();
    let err1 = '';
    try {
      await p1;
    } catch (e) {
      err1 = (e as Error).message;
    }
    check(terminated === 1 && err1.includes('cancelled'), `cancelWorker() terminates worker and rejects in-flight bake (${err1})`);

    const grid2 = new ProbeGrid(lines);
    const p2 = grid2.bakeInWorker(makeJob(grid2), UP, false);
    grid2.dispose();
    let err2 = '';
    try {
      await p2;
    } catch (e) {
      err2 = (e as Error).message;
    }
    check(terminated === 2 && err2.includes('cancelled'), `dispose() terminates worker and rejects in-flight bake (${err2})`);
  } finally {
    if (prevWorker === undefined) delete g.Worker;
    else g.Worker = prevWorker;
  }

  if (failed) {
    console.error(`\n${failed} check(s) failed`);
    process.exit(1);
  }
  console.log('\nprobe grid: all checks passed');
})();
