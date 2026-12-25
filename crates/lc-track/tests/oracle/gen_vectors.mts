/**
 * Reference vectors for crates/lc-track, produced by the TypeScript modules it ports:
 *   src/lib/sim/track-surfaces.ts, f12026-car/ContactPatch.ts, f12026-car/contact-patch-load.ts,
 *   track-evolution.ts (+ wet-tyres.ts), and the per-wheel sampling of track-environment.ts.
 *
 * Every value is an f64 as 16 hex digits of its bits; one record per line: `<tag> <values...>`.
 * crates/lc-track/tests/ts_vectors.rs replays the same inputs in Rust, in the same order, and compares.
 *
 * Run (the sources import `three` and `@/lib/text`, so they run from a copy next to the main checkout's
 * node_modules; `@/lib/text` is stubbed there, which only feeds UI labels):
 *   O=<scratch>; mkdir -p $O/src/lib/sim/f12026-car
 *   cp src/lib/sim/{track-surfaces,track-evolution,wet-tyres}.ts $O/src/lib/sim/
 *   cp src/lib/sim/f12026-car/{TrackColliderQuery,ContactPatch,contact-patch-load}.ts $O/src/lib/sim/f12026-car/
 *   sed -i '' "s#import { text as t } from '@/lib/text';#const t = (k: string) => k;#" $O/src/lib/sim/track-evolution.ts
 *   ln -s <main checkout>/node_modules $O/node_modules   # plus a tsconfig.json with "@/*": ["./src/*"]
 *   cd $O && LC_TS_SRC=$O/src ./node_modules/.bin/tsx <worktree>/crates/lc-track/tests/oracle/gen_vectors.mts \
 *     <worktree>/crates/lc-track/tests/oracle/vectors.txt <worktree>/crates/lc-track/tests/oracle/scenarios.txt
 */

import { writeFileSync } from 'node:fs';

const SRC = process.env.LC_TS_SRC;
if (!SRC) throw new Error('set LC_TS_SRC to the src/ copy');
const surf = await import(`${SRC}/lib/sim/track-surfaces.ts`);
const cp = await import(`${SRC}/lib/sim/f12026-car/ContactPatch.ts`);
const tcq = await import(`${SRC}/lib/sim/f12026-car/TrackColliderQuery.ts`);
const load = await import(`${SRC}/lib/sim/f12026-car/contact-patch-load.ts`);
const evo = await import(`${SRC}/lib/sim/track-evolution.ts`);
const wet = await import(`${SRC}/lib/sim/wet-tyres.ts`);

const lines: string[] = [];
const dv = new DataView(new ArrayBuffer(8));
const hex = (v: number) => {
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
};
const rec = (tag: string, ...vals: number[]) => lines.push(`${tag} ${vals.map(hex).join(' ')}`);
const KINDS = ['road', 'kerb', 'sausage', 'runoff', 'pitlane', 'grass', 'gravel'];

// ---- surfaces
for (const rr of [0, 0.002, 0.04, 0.5, -1])
  for (const fz of [0, 3000, 9000])
    for (const v of [0, 0.5, 5, 19.9, 20, 21, 22, 30, 36, 50, 80]) rec('drag', rr, fz, v, surf.surfaceDragN(rr, fz, v));
for (let i = -20; i <= 180; i++) {
  const x = i * 0.01;
  rec('kerb', x, surf.kerbProfileM(x));
}
const ripplePropSets = [
  ...KINDS.map((k) => surf.DEFAULT_SURFACE_TABLE[k]),
  { ...surf.DEFAULT_SURFACE_TABLE.kerb, bumpHeightM: 0.016, bumpLengthM: 0.8, bumpRise: 0.3 },
  { ...surf.DEFAULT_SURFACE_TABLE.kerb, bumpHeightM: 0.016, bumpLengthM: 0.8, bumpRise: 1.4 },
];
ripplePropSets.forEach((p, k) => {
  for (let i = -40; i <= 260; i += 2) {
    const along = i * 0.0173;
    for (const fade of [1, 0.37]) rec('ripple', surf.surfaceRippleM(p, along, fade));
  }
});

// ---- contact patch on an analytic ground (only + - * / and sqrt, mirrored in ts_vectors.rs)
function analyticHeight(x: number, z: number): [number, number, number, number] | null {
  if (x >= 40) return null;
  if ((x >= 4.7 && x < 4.92) || (x >= 5.08 && x < 5.3)) return null;
  let h = 0.03 * x + 0.01 * z;
  let gx = 0.03;
  let gz = 0.01;
  let kerb = false;
  if (x >= 10 && x < 30) {
    h = h + 0.025;
    kerb = true;
  }
  if (x >= 20 && x < 20.06) h = h - 0.02;
  if (x >= 25 && x < 25.05) {
    h = h - 0.3 * (x - 25);
    gx = gx - 0.3;
  } else if (x >= 25.05 && x < 25.1) {
    h = h - 0.3 * (25.1 - x);
    gx = gx + 0.3;
  }
  if (z >= 1 && z < 1.5) {
    h = h + 0.04 * (z - 1);
    gz = gz + 0.04;
    kerb = true;
  } else if (z >= 1.5) {
    h = h + 0.02;
    kerb = true;
  }
  return [h, gx, gz, kerb ? 1 : 0];
}
const analyticGround = {
  query(x: number, z: number, probeY: number, out: any): boolean {
    const a = analyticHeight(x, z);
    if (!a || a[0] > probeY) return false;
    const inv = 1 / Math.sqrt(1 + a[1] * a[1] + a[2] * a[2]);
    const kind = a[3] ? 'kerb' : 'road';
    out.height = a[0];
    out.nx = -a[1] * inv;
    out.ny = inv;
    out.nz = -a[2] * inv;
    out.surface = kind;
    out.grip = surf.DEFAULT_SURFACE_TABLE[kind].friction;
    out.props = surf.DEFAULT_SURFACE_TABLE[kind];
    out.source = 'analytic';
    return true;
  },
};
const headings = [0, 0.3, Math.PI / 2, 2.5, -1.2].map((a) => [Math.cos(a), Math.sin(a)]);
headings.forEach(([fx, fz]) => rec('heading', fx, fz));
const patchSets = [
  [0.1, 0.15, 0.33, 0.35],
  [0.4, 0.2, 0.33, 0.35],
  [0.12, 0.15, 0.33, 0.02],
];
// Inputs are rebuilt in ts_vectors.rs by the same loops; records hold the outputs only.
// x positions: a coarse sweep, then fine sweeps over the step up (10), the slot (20), the drop (30) and the mesh edge (40)
const xs: number[] = [];
for (let i = 0; i <= 31; i++) xs.push(-0.5 + i * 1.3);
for (const edge of [5, 10, 20, 25, 30, 40]) for (let i = 0; i <= 20; i++) xs.push(edge - 0.45 + i * 0.045);
const zsAll = [0, 0.9, 1.1, 1.4, 1.6];
const hit = tcq.createGroundHit();
patchSets.forEach(([hl, hw, r, ms], p) => {
  const hs = p === 0 ? [0, 1, 2, 3, 4] : [0, 3];
  const zs = p === 0 ? zsAll : [0, 1.1, 1.6];
  for (const h of hs)
    for (const x of xs)
      for (const z of zs) {
        for (const probeY of [10, 0.3]) {
          if (probeY !== 10 && (p !== 0 || h !== 0)) continue;
          Object.assign(hit, tcq.createGroundHit());
          const ok = cp.queryContactPatch(analyticGround, x, z, probeY, headings[h][0], headings[h][1], hl, hw, r, ms, hit);
          rec('patch', ok ? 1 : 0, hit.height, hit.nx, hit.ny, hit.nz, KINDS.indexOf(hit.surface));
        }
      }
});

// ---- contact-patch load
const shares: [number, number, number] = [0, 0, 0];
for (const cam of [-0.06, -0.01, 0, 0.02, 0.05])
  for (const psi of [19, 22, 26])
    for (const growth of [0, 0.004, 0.03])
      for (const shift of [6.5, 3, 0])
        for (const fyr of [-1.4, 0, 0.8, 2.5]) {
          load.computeContactBandLoadShares(shares, cam, psi, 22, 0.9, growth, shift, fyr);
          rec('bands', cam, psi, 22, 0.9, growth, shift, fyr, shares[0], shares[1], shares[2]);
        }
for (const fz of [0, 1500, 6000])
  for (const fy of [-9000, -1200, 0, 4000, 15000])
    for (const width of [0.25, 0.305])
      for (const sign of [-1, 1])
        for (const [cfa, sig] of [
          [0, 0.2],
          [90000, 0],
          [90000, 0.25],
          [250000, 0.12],
        ]) {
          load.computeContactBandLoadShares(shares, 0.03 * sign, 23, 22, 0.9, 0.002, 6.5, fy / Math.max(fz, 1));
          rec('mx', fz, fy, width, sign, shares[0], shares[1], shares[2], cfa, sig, load.computeOverturningMomentNm(fz, fy, width, sign, shares, cfa, sig));
        }

// ---- wet helpers
for (const mm of [-1, 0, 0.05, 0.4, 1.15, 3]) rec('wfw', mm, wet.wetnessFromWater(mm));
for (const r of [0, 0.3, 0.65, 1])
  for (const w of [0, 0.18, 0.3, 0.65, 1])
    for (const ow of [0, 0.5, 1]) for (const sev of [0.5, 1, 1.5]) rec('groove', r, w, ow, sev, wet.wetGrooveGripEffect(r, w, ow, sev));

// ---- track evolution (the drive script is mirrored in ts_vectors.rs)
const L = 5200.5;
const st = new evo.TrackEvolutionState(L, 38);
const sample = evo.DEFAULT_TRACK_EVOLUTION_SAMPLE ? { ...evo.DEFAULT_TRACK_EVOLUTION_SAMPLE } : {};
const dumpState = (tag: string) => {
  rec(`${tag}_rl`, ...st.racingLineRubber);
  rec(`${tag}_om`, ...st.offLineMarbles);
  rec(`${tag}_td`, ...st.sectorTempDeltaC);
  rec(`${tag}_lr`, ...st.laneRubber);
  rec(`${tag}_lm`, ...st.laneMarbles);
  rec(`${tag}_mean`, st.meanRacingLineRubber());
};
const samples = (tag: string) => {
  for (let j = 0; j < 40; j++) {
    const s = j * 131.3 - 100;
    for (const lat of [-7, -3.3, 0, 0.6, 4.9])
      for (const [w, sev] of [
        [0, 1],
        [0.3, 1],
        [0.7, 0.5],
        [1, 1],
      ]) {
        st.sampleInto(s, lat, 0.4, w, sev, sample);
        rec(tag, sample.gripMultiplier, sample.marbleLevel, sample.rubberLevel, sample.trackTempC, sample.trackSurfaceTempC, sample.grooveWetPenalty);
      }
  }
};
const flux = (tag: string, waterMm: number) => {
  // SectorFlux64 as documented in evolution.rs, applied to the TS state (f32 outputs)
  const f = (v: number) => Math.fround(v);
  const wetness = f(wet.wetnessFromWater(f(waterMm)));
  for (let g = 0; g < 64; g++) {
    let rubber = 0;
    let marbles = 0;
    let temp = 0;
    for (let s = g * 4; s < g * 4 + 4; s++) {
      rubber += st.racingLineRubber[s];
      marbles += st.offLineMarbles[s];
      temp += st.sectorTempDeltaC[s];
    }
    rec(tag, f(rubber / 4), wetness, wetness, f(marbles / 4), f(st.baseTrackTempC + temp / 4), f(waterMm), 0);
  }
};
const driveOn = (st: any, n: number, k0: number) => {
  for (let i = 0; i < n; i++) {
    const k = k0 + i;
    const s = (k * 3.7) % L;
    const lat = ((k % 11) - 5) * 0.83;
    const rl = ((k % 3) - 1) * 0.4;
    const p = (k % 37) * 900;
    const dt = 1 / 60;
    st.depositCarPass(s, lat, rl, p, dt);
    for (let w = 0; w < 4; w++) st.depositWheelPass(s + (w < 2 ? 1.6 : -1.6), lat + (w % 2 === 0 ? 0.8 : -0.8), rl, p * 0.3 + w * 500, dt);
  }
};
const drive = (n: number, k0: number) => driveOn(st, n, k0);
dumpState('evo0');
drive(6000, 0);
st.depositCarPass(NaN, 0, 0, 5000, 1 / 60);
st.depositCarPass(100, 0, 0, 5000, 0);
dumpState('evo1');
samples('samp1');
flux('flux1', 0);
for (let i = 0; i < 20; i++) st.weatherWash(0.8, 30);
st.weatherWash(0, 30);
st.weatherWash(NaN, 30);
drive(500, 6000);
dumpState('evo2');
samples('samp2');
flux('flux2', 1.3);
st.reset('green');
st.timeScale = 2;
drive(1000, 7000);
dumpState('evo3');
st.holdFullGrip(true);
drive(50, 8000);
st.weatherWash(1, 60);
dumpState('evo4');
st.holdFullGrip(false);
st.timeScale = 0.5;
drive(300, 9000);
dumpState('evo5');
st.sampleInto(NaN, 0, 0, 0, 1, sample);
rec('samp_nan', sample.gripMultiplier, sample.marbleLevel, sample.rubberLevel, sample.trackTempC, sample.trackSurfaceTempC, sample.grooveWetPenalty);

// per-wheel: projection then sampling, as track-environment.ts does
const outS: [number, number, number, number] = [0, 0, 0, 0];
const outLat: [number, number, number, number] = [0, 0, 0, 0];
const wheelSets = [
  [
    [101.6, 50.9],
    [101.4, 49.3],
    [98.3, 51.0],
    [98.2, 49.2],
  ],
  [null, [101.4, 49.3], [NaN, 3], [300, 300]],
];
for (const [ws, carS, wb, ht] of [
  [0, 3.1, 3.6, 0.8],
  [1, 5199.9, 0, 0.1],
  [0, 2600, 2.7, 0.9],
] as const) {
  const wheels = wheelSets[ws].map((p) => (p ? { worldPos: { x: p[0], z: p[1] } } : undefined)) as any;
  evo.projectWheelsToTrackSLat(carS, 0.7, L, { x: 100, z: 50 }, { x: 0.96, z: 0.28 }, { x: -0.28, z: 0.96 }, wheels, wb, ht, outS, outLat);
  rec('proj', ws, carS, wb, ht, ...outS, ...outLat);
  for (const water of [
    [0, 0, 0, 0],
    [0.2, 0, 1.4, 0.05],
  ]) {
    const wGrip = [0, 0, 0, 0];
    const wMarb = [0, 0, 0, 0];
    const tmp = { ...evo.DEFAULT_TRACK_EVOLUTION_SAMPLE };
    for (let w = 0; w < 4; w++) {
      const wWet = water[w] > 0 ? wet.wetnessFromWater(water[w]) : 0.25;
      st.sampleInto(outS[w], outLat[w], 0.4, wWet, 1, tmp);
      wGrip[w] = tmp.gripMultiplier;
      wMarb[w] = tmp.marbleLevel;
    }
    rec('wheels', ...water, ...wGrip, ...wMarb);
  }
}

writeFileSync(process.argv[2], lines.join('\n') + '\n');
console.log(`${lines.length} records -> ${process.argv[2]}`);

// ---- named acceptance scenarios (crates/lc-track/tests/scenarios.rs looks them up by tag)
lines.length = 0;
const A = [0.1, 0.15, 0.33, 0.35] as const;
const patchAt = (tag: string, ground: any, x: number, z: number, fx: number, fz: number) => {
  const h = tcq.createGroundHit();
  const ok = cp.queryContactPatch(ground, x, z, 10, fx, fz, A[0], A[1], A[2], A[3], h);
  const c = tcq.createGroundHit();
  ground.query(x, z, 10, c);
  rec(tag, x, z, fx, fz, ok ? 1 : 0, h.height, h.nx, h.ny, h.nz, c.height);
};
const plane = { query: (_x: number, _z: number, probeY: number, out: any) => (0.2 > probeY ? false : (Object.assign(out, tcq.createGroundHit(), { height: 0.2 }), true)) };
patchAt('sc_flat', plane, 3, 4, 1, 0);
patchAt('sc_kerb_climb', analyticGround, 9.95, 0, 1, 0);
patchAt('sc_kerb_drop', analyticGround, 30.05, 0, 1, 0);
patchAt('sc_slot_on_grade', analyticGround, 20.03, 0, 1, 0);
patchAt('sc_camber_edge', analyticGround, 3, 0.95, 1, 0);
{
  const sh: [number, number, number] = [0, 0, 0];
  load.computeContactBandLoadShares(sh, 0.035, 23.5, 22, 0.9, 0.003, 6.5, 0.9);
  rec('sc_mx', ...sh, load.computeOverturningMomentNm(6200, 7800, 0.305, 1, sh, 250000, 0.12), load.computeOverturningMomentNm(6200, -7800, 0.305, -1, sh, 250000, 0.12));
}
{
  const s1 = new evo.TrackEvolutionState(L, 38);
  const before = s1.meanRacingLineRubber();
  driveOn(s1, 6000, 0);
  const on = s1.sample(1000, 0, 0, 0, 1);
  const off = s1.sample(1000, 4.9, 0, 0, 1);
  rec('sc_rubber', before, s1.meanRacingLineRubber(), on.rubberLevel, on.gripMultiplier);
  rec('sc_marbles', on.marbleLevel, off.marbleLevel, off.gripMultiplier);
  const fl: number[] = [];
  for (let g = 0; g < 64; g++) {
    let r = 0, m = 0, t = 0;
    for (let k = g * 4; k < g * 4 + 4; k++) { r += s1.racingLineRubber[k]; m += s1.offLineMarbles[k]; t += s1.sectorTempDeltaC[k]; }
    if (g === 0 || g === 37) fl.push(Math.fround(r / 4), Math.fround(m / 4), Math.fround(38 + t / 4), Math.fround(wet.wetnessFromWater(Math.fround(0.6))));
  }
  rec('sc_flux', ...fl);
}
{
  const s2 = new evo.TrackEvolutionState(L, 38);
  s2.reset('heavy');
  const dryOn = s2.sample(500, 0, 0, 0, 1).gripMultiplier;
  const dryOff = s2.sample(500, 5, 0, 0, 1).gripMultiplier;
  const wetOn = s2.sample(500, 0, 0, 0.7, 1);
  const wetOff = s2.sample(500, 5, 0, 0.7, 1);
  rec('sc_wet_groove', dryOn, dryOff, wetOn.gripMultiplier, wetOff.gripMultiplier, wetOn.grooveWetPenalty, wetOff.grooveWetPenalty);
  const m0 = s2.meanRacingLineRubber();
  for (let i = 0; i < 5; i++) s2.weatherWash(1, 600);
  rec('sc_wash', m0, s2.meanRacingLineRubber(), s2.laneRubber[2], s2.laneRubber[0]);
}
writeFileSync(process.argv[3], lines.join('\n') + '\n');
console.log(`${lines.length} scenarios -> ${process.argv[3]}`);
