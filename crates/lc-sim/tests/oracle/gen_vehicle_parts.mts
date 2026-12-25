/**
 * Reference vectors for crates/lc-sim's kinematics, compliance, steering, aero, driveline, ERS, kerb, plank, outline,
 * road-texture and straight-mode modules, produced by the TypeScript modules they port:
 *   src/lib/sim/suspension-kinematics.ts (+ strut-kinematics.ts)  -> suspension_kinematics.rs
 *   src/lib/sim/f12026-car/suspension-compliance.ts               -> suspension_compliance.rs
 *   src/lib/sim/f12026-car/steering-torque.ts                     -> steering_torque.rs
 *   src/lib/sim/aero-wake.ts                                      -> aero_wake.rs
 *   src/lib/sim/f12026-car/aero-road-frame.ts                     -> aero_road_frame.rs
 *   src/lib/sim/stall-controller.ts                               -> stall_controller.rs
 *   src/lib/sim/auto-gearbox.ts                                   -> auto_gearbox.rs
 *   src/lib/sim/f12026-car/ers-2026.ts (+ f1-energy-circuits.ts)  -> ers_2026.rs
 *   src/lib/sim/kerb-hits.ts                                      -> kerb_hits.rs
 *   src/lib/sim/plank-contact.ts                                  -> plank_contact.rs
 *   src/lib/sim/f12026-car/body-outline.ts (+ contact-box.ts)     -> body_outline.rs
 *   src/lib/sim/road-texture.ts                                   -> road_texture.rs
 *   src/lib/sim/straight-mode-zones.ts                            -> straight_mode_zones.rs
 *
 * Writes <crate dir>/tests/oracle/vehicle_parts_ts.txt, one case a line: `<tag> <inputs…> = <outputs…>`, numbers as
 * in gen_tyre_brake.mts (16 hex digits of the f64's bits, booleans 0/1, an absent optional `-`). `S <kind> begin …`
 * starts a sequence whose `S <kind> run <n> …` lines hold their inputs for n steps and give the TS's state after them.
 *
 * Run as gen_tyre_brake.mts is run, with this script:
 *   cd $O && LC_TS_SRC=$O/src LC_TS_REV="<revisions>" ./node_modules/.bin/tsx \
 *     <worktree>/crates/lc-sim/tests/oracle/gen_vehicle_parts.mts <worktree>/crates/lc-sim
 */

import { writeFileSync } from 'node:fs';
import path from 'node:path';

const SRC = process.env.LC_TS_SRC;
if (!SRC) throw new Error('set LC_TS_SRC to the src/ copy');
const REV = process.env.LC_TS_REV ?? 'unknown';
const crateDir = process.argv[2];
if (!crateDir) throw new Error('usage: gen_vehicle_parts.mts <crate dir>');

const { AMG_GT3_CONFIG } = await import(`${SRC}/lib/sim/gt3/AmgGt3Config.ts`);
const { LC26_TUNED_CONFIG } = await import(`${SRC}/lib/sim/f12026-car/Lc26Tune.ts`);
const sk = await import(`${SRC}/lib/sim/suspension-kinematics.ts`);
const sc = await import(`${SRC}/lib/sim/f12026-car/suspension-compliance.ts`);
const st = await import(`${SRC}/lib/sim/f12026-car/steering-torque.ts`);
const aw = await import(`${SRC}/lib/sim/aero-wake.ts`);
const arf = await import(`${SRC}/lib/sim/f12026-car/aero-road-frame.ts`);
const stall = await import(`${SRC}/lib/sim/stall-controller.ts`);
const gb = await import(`${SRC}/lib/sim/auto-gearbox.ts`);
const ers = await import(`${SRC}/lib/sim/f12026-car/ers-2026.ts`);
const fec = await import(`${SRC}/lib/sim/f1-energy-circuits.ts`);
const kh = await import(`${SRC}/lib/sim/kerb-hits.ts`);
const pc = await import(`${SRC}/lib/sim/plank-contact.ts`);
const bo = await import(`${SRC}/lib/sim/f12026-car/body-outline.ts`);
const cb = await import(`${SRC}/lib/sim/contact-box.ts`);
const tcq = await import(`${SRC}/lib/sim/f12026-car/TrackColliderQuery.ts`);
const rt = await import(`${SRC}/lib/sim/road-texture.ts`);
const smz = await import(`${SRC}/lib/sim/straight-mode-zones.ts`);
const PRESETS = [AMG_GT3_CONFIG, LC26_TUNED_CONFIG];

const dv = new DataView(new ArrayBuffer(8));
const hex = (v: number) => {
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
};
const opt = (v: number | undefined) => (v === undefined ? '-' : hex(v));
const b01 = (v: boolean) => (v ? '1' : '0');
const nextAfter = (v: number, dir: 1 | -1) => {
  if (v === 0) return dir > 0 ? 5e-324 : -5e-324;
  dv.setFloat64(0, v, false);
  let b = dv.getBigUint64(0, false);
  b += (v > 0) === (dir > 0) ? 1n : -1n;
  dv.setBigUint64(0, b, false);
  return dv.getFloat64(0, false);
};
const around = (...vs: number[]) => vs.flatMap((v) => [nextAfter(v, -1), v, nextAfter(v, 1)]);

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let rand = mulberry32(0x4c43_5635);
const reseed = (s: number) => (rand = mulberry32(s));
const uni = (lo: number, hi: number) => lo + (hi - lo) * rand();
const pick = <T>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
const NASTY = [0, -0, NaN, Infinity, -Infinity, 1e-300, -1e-300, 5e-324, 1e300, -1e300];
const val = (lo: number, hi: number, nasty = 0.06) => (rand() < nasty ? pick(NASTY) : uni(lo, hi));

const out: string[] = [
  '# TS reference vectors for the kinematics, compliance, steering, aero, driveline, ERS, kerb, plank, outline,',
  '# road-texture and straight-mode modules',
  `# generated by crates/lc-sim/tests/oracle/gen_vehicle_parts.mts from ${REV}; do not edit`,
];
const line = (tag: string, ins: string[], outs: string[]) => out.push(`${tag} ${ins.join(' ')} = ${outs.join(' ')}`);

// ---------------------------------------------------------------------------------------------------------------------
// suspension-kinematics.ts

type V3 = readonly [number, number, number];
const v3 = (p: V3) => p.map(hex).join(' ');

/** A hardpoint set built in the TS and listed for the Rust to build from the same inputs */
interface HpSet {
  raw: readonly V3[] | undefined;
  isFront: boolean;
  actuation: 'pull_rod' | 'push_rod' | undefined;
  options: { geometry?: 'f1' | 'gt3'; staticCasterTrailM?: number; rockerProgressivityPerM?: number; isStrut?: boolean };
}
const hpSets: { set: HpSet; hp: ReturnType<typeof sk.buildDoubleWishboneHardpoints> }[] = [];
const addHp = (set: HpSet) => {
  const hp = sk.buildDoubleWishboneHardpoints(set.raw, set.isFront, set.actuation, set.options);
  const o = set.options;
  line(
    'khp',
    [
      String(hpSets.length),
      b01(set.isFront),
      set.actuation ?? '-',
      o.geometry ?? '-',
      o.isStrut === undefined ? '-' : b01(o.isStrut),
      opt(o.staticCasterTrailM),
      opt(o.rockerProgressivityPerM),
      String(set.raw?.length ?? 0),
      ...(set.raw ?? []).map(v3),
    ],
    [
      v3(hp.carTopFront),
      v3(hp.carTopRear),
      v3(hp.carBottomFront),
      v3(hp.carBottomRear),
      v3(hp.tyreTop),
      v3(hp.tyreBottom),
      v3(hp.carSteer),
      v3(hp.tyreSteer),
      hex(hp.tieRodLengthM),
      hex(hp.rackTravelPerSteerRad),
      opt(hp.tieRodLeverageScale),
      hp.actuation,
      hex(hp.rockerProgressivityPerM),
      hex(hp.staticCasterTrailM),
      b01(hp.isStrut === true),
    ]
  );
  hpSets.push({ set, hp });
};

// The two presets as VehiclePhysics builds them
for (const cfg of [AMG_GT3_CONFIG, LC26_TUNED_CONFIG]) {
  const susp = cfg.suspensions;
  const geometry = susp.front.actuation === 'pull_rod' ? ('f1' as const) : ('gt3' as const);
  const staticCasterTrailM = cfg.chassis.ffbMechanicalTrailM ?? 0.012;
  for (const [axle, isFront] of [
    [susp.front, true],
    [susp.rear, false],
  ] as const) {
    addHp({
      raw: axle.hardpoints,
      isFront,
      actuation: axle.actuation,
      options: {
        geometry,
        staticCasterTrailM,
        rockerProgressivityPerM: axle.rockerProgressivityPerM,
        isStrut: axle.type === 'SuspensionType_Strut',
      },
    });
  }
}
// The defaults: no points, every geometry, both axles, the default arguments
for (const geometry of [undefined, 'f1', 'gt3'] as const)
  for (const isFront of [true, false]) addHp({ raw: undefined, isFront, actuation: undefined, options: { geometry } });
// Six points (no tie rod: the default steer joints), and too few (the defaults)
addHp({ raw: (LC26_TUNED_CONFIG.suspensions.front.hardpoints as V3[]).slice(0, 6), isFront: true, actuation: 'push_rod', options: {} });
addHp({ raw: (AMG_GT3_CONFIG.suspensions.rear.hardpoints as V3[]).slice(0, 6), isFront: false, actuation: 'pull_rod', options: { geometry: 'gt3', rockerProgressivityPerM: 0 } });
addHp({ raw: (AMG_GT3_CONFIG.suspensions.front.hardpoints as V3[]).slice(0, 5), isFront: true, actuation: 'push_rod', options: { geometry: 'gt3' } });
// MacPherson struts on GT3, LC26 and road-car-like points
const gt3F = sk.buildDoubleWishboneHardpoints(undefined, true, 'push_rod', { geometry: 'gt3' });
const gt3R = sk.buildDoubleWishboneHardpoints(undefined, false, 'push_rod', { geometry: 'gt3' });
const pts = (h: typeof gt3F): V3[] => [h.carTopFront, h.carTopRear, h.carBottomFront, h.carBottomRear, h.tyreTop, h.tyreBottom, h.carSteer, h.tyreSteer];
const strutFront: V3[] = [
  [0.44, 0.45, 0.05],
  [0.44, 0.45, -0.05],
  [0.42, -0.13, 0.2],
  [0.4, -0.12, -0.15],
  [0.05, 0.62, -0.03],
  [0.07, -0.14, 0.01],
  [0.42, -0.05, -0.12],
  [0.1, -0.06, -0.13],
];
addHp({ raw: strutFront, isFront: true, actuation: 'push_rod', options: { geometry: 'gt3', isStrut: true, staticCasterTrailM: 0.03 } });
addHp({ raw: pts(gt3F), isFront: true, actuation: 'push_rod', options: { geometry: 'gt3', isStrut: true } });
addHp({ raw: pts(gt3R), isFront: false, actuation: 'push_rod', options: { isStrut: true, rockerProgressivityPerM: 0.4 } });
addHp({ raw: LC26_TUNED_CONFIG.suspensions.rear.hardpoints, isFront: false, actuation: 'pull_rod', options: { isStrut: true } });
// A steering arm on the lower ball joint: no rack ratio to measure (rackTravelPerSteerRad 0)
{
  const p = pts(gt3F);
  addHp({ raw: [...p.slice(0, 7), p[5]], isFront: true, actuation: 'push_rod', options: { geometry: 'gt3' } });
}
// Caster shifted as VehiclePhysics.setFrontCasterDeltaDeg does
for (const deltaDeg of [-6, -1.5, 2.5, 9]) {
  for (const base of [hpSets[0].hp, hpSets[2].hp]) {
    const dy = Math.max(0.05, base.tyreTop[1] - base.tyreBottom[1]);
    const kz0 = base.tyreTop[2] - base.tyreBottom[2];
    const caster0 = Math.atan2(-kz0, dy);
    const caster1 = Math.min(30 * (Math.PI / 180), Math.max(-10 * (Math.PI / 180), caster0 + deltaDeg * (Math.PI / 180)));
    const dz = -dy * Math.tan(caster1) - kz0;
    const raw: V3[] = [
      [base.carTopFront[0], base.carTopFront[1], base.carTopFront[2] + dz],
      [base.carTopRear[0], base.carTopRear[1], base.carTopRear[2] + dz],
      base.carBottomFront,
      base.carBottomRear,
      [base.tyreTop[0], base.tyreTop[1], base.tyreTop[2] + dz],
      base.tyreBottom,
      base.carSteer,
      base.tyreSteer,
    ];
    const s = hpSets[base === hpSets[0].hp ? 0 : 2].set;
    addHp({ raw, isFront: true, actuation: s.actuation, options: s.options });
  }
}
// Random perturbations of the preset points: other arm lengths, inclinations and steering arms
reseed(0x6b696e31);
for (let n = 0; n < 8; n++) {
  const base = pick(hpSets.slice(0, 4));
  const raw = pts(base.hp).map((p) => p.map((c) => c + uni(-0.03, 0.03)) as unknown as V3);
  addHp({ raw, isFront: base.set.isFront, actuation: pick(['pull_rod', 'push_rod'] as const), options: { ...base.set.options, isStrut: rand() < 0.25 } });
}

const cornerOut = (s: ReturnType<typeof sk.createCornerKinematicsState>) => [
  ...s.tyreTop.map(hex),
  ...s.tyreBottom.map(hex),
  hex(s.dynamicCamberDeltaRad),
  hex(s.uprightCamberRad),
  hex(s.bumpSteerToeInRad),
  hex(s.roadSteerRad),
  hex(s.wheelSteerRad),
  hex(s.kpiRad),
  hex(s.casterRad),
  hex(s.casterTrailM),
  hex(s.scrubRadiusM),
  hex(s.kingpinScrubM),
  hex(s.kingpinTrailM),
  hex(s.motionRatioNorm),
  hex(s.tieRodLeverageNorm),
  hex(s.contactInboardPerBump),
  hex(s.contactForwardPerBump),
  hex(s.hubInboardPerBump),
  hex(s.hubForwardPerBump),
  hex(s.steerHubDropM),
  hex(s.fvic[0]),
  hex(s.fvic[1]),
  hex(s.svicPitchSlope),
];
const corner = sk.createCornerKinematicsState();
const kc = (i: number, z: number, steer: number, isLeft: boolean, r: number) => {
  sk.solveCornerKinematics3D(hpSets[i].hp, z, steer, isLeft, r, corner);
  line('kc', [String(i), hex(z), hex(steer), b01(isLeft), hex(r)], cornerOut(corner));
};
line('kcdefault', [], cornerOut(sk.createCornerKinematicsState()));

// Every fourth knot, between knots, both sides of ±80 mm and past ±160 mm, straight and steered, on the presets
reseed(0x6b696e32);
const knotZ = (k: number) => -0.16 + (k / 128) * 0.32;
for (const i of [0, 1, 2, 3]) {
  for (let k = 0; k <= 128; k += 4) kc(i, knotZ(k), 0, k % 8 === 0, 0.33);
  for (const z of [...around(0.08, -0.08, 0.16, -0.16, 0), 0.2, -0.3, NaN, Infinity, -0]) kc(i, z, pick([0, 0.05, -0.12]), rand() < 0.5, uni(0.3, 0.36));
}
// Full jounce/rebound × steer sweeps on the presets' front axles
for (const i of [0, 2]) {
  for (let zi = 0; zi <= 8; zi++)
    for (const steer of [-0.45, -0.2, -0.04, 0.001, 0.1, 0.32, 0.5]) kc(i, -0.12 + zi * 0.03, steer, (zi + Math.round(steer * 100)) % 2 === 0, 0.33);
}
// Random draws on every set, nasty values among them
for (let i = 0; i < hpSets.length; i++) {
  const n = i < 4 ? 30 : 10;
  for (let c = 0; c < n; c++) {
    const steer = rand() < 0.3 ? 0 : val(-0.6, 0.6, 0.03);
    kc(i, val(-0.18, 0.18, 0.04), steer, rand() < 0.5, val(0.05, 0.4, 0.04));
  }
}

const axle = sk.createAxleKinematicsState();
for (let c = 0; c < 64; c++) {
  const i = c < 40 ? c % 4 : Math.floor(rand() * hpSets.length);
  const zL = val(-0.15, 0.15, 0.03);
  const zR = rand() < 0.2 ? zL : val(-0.15, 0.15, 0.03);
  const steer = rand() < 0.4 ? 0 : uni(-0.5, 0.5);
  const track = uni(1.4, 1.7);
  const rL = val(0.28, 0.36, 0.03);
  const rR = rand() < 0.3 ? rL : uni(0.28, 0.36);
  sk.solveAxleKinematics3D(hpSets[i].hp, zL, zR, steer, track, rL, rR, axle);
  line('ka', [String(i), hex(zL), hex(zR), hex(steer), hex(track), hex(rL), hex(rR)], [
    ...cornerOut(axle.left),
    ...cornerOut(axle.right),
    hex(axle.rollCentreHeightM),
    hex(axle.rollCentreLatOffsetM),
    hex(axle.antiPitchFraction),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// suspension-compliance.ts

reseed(0x636f6d70);
const optUndef = (lo: number, hi: number) => (rand() < 0.25 ? undefined : rand() < 0.15 ? 0 : uni(lo, hi));
for (let c = 0; c < 40; c++) {
  const p = c % 2;
  const axleName = c % 4 < 2 ? 'front' : 'rear';
  const base = PRESETS[p].suspensions[axleName];
  const spec = c < 4 ? base : { ...base, camberComplianceDegPerKN: optUndef(-0.05, 0.05), latToeComplianceDegPerKN: optUndef(-0.03, 0.03), longToeComplianceDegPerKN: optUndef(-0.03, 0.03) };
  const isFront = rand() < 0.5;
  const k = sc.resolveAxleCompliance(spec, isFront);
  line('ccoef', [String(p), axleName, b01(isFront), opt(spec.camberComplianceDegPerKN), opt(spec.latToeComplianceDegPerKN), opt(spec.longToeComplianceDegPerKN)], [hex(k.camberRadPerN), hex(k.latToeRadPerN), hex(k.longToeRadPerN), b01(k.active)]);
}
for (let c = 0; c < 120; c++) {
  const pickC = () => (rand() < 0.3 ? 0 : uni(-5e-7, 5e-7));
  const coeff = { camberRadPerN: pickC(), latToeRadPerN: pickC(), longToeRadPerN: pickC(), active: rand() < 0.9 };
  const state = { camberComplianceRad: uni(-0.01, 0.01), rearToeComplianceRad: uni(-0.01, 0.01) };
  const ins = [hex(coeff.camberRadPerN), hex(coeff.latToeRadPerN), hex(coeff.longToeRadPerN), b01(coeff.active), b01(rand() < 0.5)];
  const fx = val(-8000, 8000), fy = val(-12000, 12000), h = pick([0.0005, 0.002, 0.015, 0.02, uni(0, 0.03), val(0, 0.03, 0.2)]);
  ins.push(hex(fx), hex(fy), hex(h), hex(state.camberComplianceRad), hex(state.rearToeComplianceRad));
  sc.stepWheelCompliance(state, coeff, ins[4] === '1', fx, fy, h);
  line('cstep', ins, [hex(state.camberComplianceRad), hex(state.rearToeComplianceRad)]);
}

// ---------------------------------------------------------------------------------------------------------------------
// steering-torque.ts

reseed(0x73746572);
line('stk', [], [hex(st.PATCH_HALF_WIDTH_SHARE), hex(st.PATCH_TWIST_DAMPING_S)]);
for (const [r, d] of [[0.33, 0], [0.33, -0.01], [0.33, 0.4], [0.33, 0.33], [0.33, NaN], [0.33, Infinity], [NaN, 0.01], [-0.3, 0.01]]) line('chl', [hex(r), hex(d)], [hex(st.contactHalfLengthM(r, d))]);
for (let c = 0; c < 30; c++) {
  const r = uni(0.25, 0.4), d = val(0, 0.03);
  line('chl', [hex(r), hex(d)], [hex(st.contactHalfLengthM(r, d))]);
}
for (const u of [...around(0, 1), -0, NaN, Infinity, -1, 0.5, ...Array.from({ length: 30 }, () => uni(-0.2, 1.2))]) {
  st.setLinearRackTrail(true);
  const lin = st.rackTrailShare(u);
  st.setLinearRackTrail(false);
  line('trail', [hex(u)], [hex(st.brushTrailShare(u)), hex(st.rackTrailShare(u)), hex(lin)]);
}
for (let c = 0; c < 40; c++) {
  const a = val(0, 0.12), b = val(0, 0.15);
  line('sfa', [hex(a), hex(b)], [hex(st.spinFrictionArmM(a, b))]);
}
for (let c = 0; c < 40; c++) {
  const xs = [val(0, 3e5), val(0, 4e5), val(0, 0.6), val(0, 0.6), val(0, 0.12), val(0, 0.15)];
  if (c < 4) xs[c] = [0, -1, 0, 1e-4][c];
  line('pts', xs.map(hex), [hex(st.patchTwistStiffness(...(xs as [number, number, number, number, number, number])))]);
}
for (let c = 0; c < 40; c++) {
  const xs = [val(-0.3, 0.3), val(-0.05, 0.05), val(0, 0.5), val(0, 0.12), val(0, 0.2)];
  line('spt', xs.map(hex), [hex(st.stepPatchTwist(...(xs as [number, number, number, number, number])))]);
}
const unit3 = () => {
  const v = [uni(-1, 1), uni(-1, 1), uni(-1, 1)];
  const l = Math.hypot(v[0], v[1], v[2]);
  return v.map((x) => x / l);
};
const frame = () => {
  // A body frame near level, yawed: ex left, ey up, ez forward
  const yaw = uni(-Math.PI, Math.PI), roll = uni(-0.05, 0.05), pitch = uni(-0.04, 0.04);
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const ez = [sy * cp, sp, cy * cp];
  const ex0 = [cy, 0, -sy];
  const ey0 = [ez[1] * ex0[2] - ez[2] * ex0[1], ez[2] * ex0[0] - ez[0] * ex0[2], ez[0] * ex0[1] - ez[1] * ex0[0]];
  const ex = ex0.map((x, i) => x * cr + ey0[i] * sr);
  const ey = ey0.map((x, i) => x * cr - ex0[i] * sr);
  return { ex, ey, ez };
};
const xyz = (v: number[]) => ({ x: v[0], y: v[1], z: v[2] });
for (let c = 0; c < 100; c++) {
  const { ex, ey, ez } = frame();
  const n = c % 3 === 0 ? ey : unit3();
  const fw = c % 3 === 0 ? ez : unit3();
  const lw = c % 3 === 0 ? ex : unit3();
  const side = rand() < 0.5 ? -1 : 1;
  const steer = c % 7 === 0 ? 0 : uni(-0.5, 0.5);
  const kin = { kpiRad: uni(0, 0.2), casterRad: uni(0, 0.2), casterTrailM: uni(0, 0.04), scrubRadiusM: uni(0, 0.05) };
  const loads = [uni(-6000, 6000), uni(-9000, 9000), uni(0, 9000), uni(-200, 200), uni(-100, 100)];
  const r = uni(0.28, 0.36);
  const m = st.kingpinMomentNm(xyz(ex), xyz(ey), xyz(ez), xyz(n), xyz(fw), xyz(lw), side, steer, r, kin, ...(loads as [number, number, number, number, number]));
  line('kpm', [...ex, ...ey, ...ez, ...n, ...fw, ...lw, side, steer, r, kin.kpiRad, kin.casterRad, kin.casterTrailM, kin.scrubRadiusM, ...loads].map(hex), [hex(m)]);
}
const psList = PRESETS.map((p) => p.chassis.powerSteering);
for (let c = 0; c < 90; c++) {
  const ps = c < 10 ? undefined : c < 50 ? psList[c % 2] : { steeringRatio: uni(10, 18), deadbandNm: uni(0, 20), rampNm: rand() < 0.1 ? 0 : uni(1, 20), maxRatio: rand() < 0.1 ? -0.1 : uni(0, 2), speedFadeMs: rand() < 0.5 ? undefined : ([uni(0, 10), uni(5, 30)] as [number, number]) };
  const rack = rand() < 0.05 ? pick([0, -0]) : uni(-400, 400);
  const v = val(0, 40);
  const psIns = ps ? [hex(ps.steeringRatio), hex(ps.deadbandNm), hex(ps.rampNm), hex(ps.maxRatio), ps.speedFadeMs ? `${hex(ps.speedFadeMs[0])} ${hex(ps.speedFadeMs[1])}` : '- -'] : ['-'];
  line('drt', [hex(rack), hex(v), ...psIns], [hex(st.driverRackTorqueNm(rack, v, ps))]);
}

// ---------------------------------------------------------------------------------------------------------------------
// aero-wake.ts

reseed(0x77616b65);
const wakeOut = (w: { dragMultiplier: number; frontDownforceMultiplier: number; rearDownforceMultiplier: number; totalDownforceMultiplier: number; copFrontShiftPct: number; wakeIntensity: number; sprayIntensity?: number }) => [
  hex(w.dragMultiplier), hex(w.frontDownforceMultiplier), hex(w.rearDownforceMultiplier), hex(w.totalDownforceMultiplier), hex(w.copFrontShiftPct), hex(w.wakeIntensity), opt(w.sprayIntensity),
];
line('wclean', [hex(aw.TOW_DRAG_CUT), hex(aw.TOW_DECAY_M), hex(aw.WAKE_REACH_M), hex(aw.TOW_HALF_WIDTH_M), hex(aw.TOW_SPREAD)], wakeOut(aw.CLEAN_AIR_WAKE_STATE));
for (let c = 0; c < 160; c++) {
  const L = c < 4 ? pick([0, -1, NaN, 5000]) : uni(3000, 6000);
  const myS = uni(0, L || 5000);
  const n = c === 4 ? 0 : 1 + Math.floor(rand() * 4);
  const em = Array.from({ length: n }, () => ({
    sMeters: rand() < 0.15 ? uni(0, L || 5000) : myS + (rand() < 0.1 ? uni(-140, 140) : uni(1, 135)) + (rand() < 0.1 ? (L || 5000) : 0),
    lateralOffsetM: uni(-3, 3),
    speedMs: rand() < 0.1 ? pick([NaN, 5, 10, 12]) : uni(8, 90),
  }));
  const mySpeed = c === 5 ? 7.9 : uni(8, 90);
  const lat = uni(-3, 3);
  const skip = rand() < 0.2 ? Math.floor(rand() * n) : -1;
  const wet = rand() < 0.5 ? 0 : val(0, 1.3, 0.1);
  const w = aw.evaluateAeroWakeDeficit(myS, lat, mySpeed, em, L, 0, skip, wet);
  line('wake', [hex(myS), hex(lat), hex(mySpeed), hex(L), String(skip), hex(wet), String(n), ...em.flatMap((e) => [hex(e.sMeters), hex(e.lateralOffsetM), hex(e.speedMs)])], wakeOut(w));
}
// A lead at exactly 10 m/s, and one exactly 2.2 m ahead
for (const e of [{ sMeters: 20, lateralOffsetM: 0, speedMs: 10 }, { sMeters: 2.2, lateralOffsetM: 0, speedMs: 50 }, { sMeters: 130, lateralOffsetM: 0, speedMs: 50 }]) {
  const w = aw.evaluateAeroWakeDeficit(0, 0, 50, [e], 5000, 0, -1, 0.5);
  line('wake', [hex(0), hex(0), hex(50), hex(5000), '-1', hex(0.5), '1', hex(e.sMeters), hex(e.lateralOffsetM), hex(e.speedMs)], wakeOut(w));
}
for (const r of [...around(0.12, -0.12, 0), NaN, 0.3, ...Array.from({ length: 20 }, () => uni(-0.2, 0.2))]) line('wroll', [hex(r)], [hex(aw.evaluateRollAeroFactor(r))]);
const air = { vxAirMs: 0, vyAirMs: 0, airspeedMs: 0, airspeedSq: 0, aeroBetaRad: 0 };
for (let c = 0; c < 60; c++) {
  const xs = [val(-90, 90), val(-10, 10), uni(-Math.PI, Math.PI), rand() < 0.3 ? 0 : uni(-15, 15), rand() < 0.3 ? 0 : uni(-15, 15)];
  if (c < 3) [xs[0], xs[1]] = [[0.5, 0.5], [1, 0], [0.6, -0.8]][c];
  aw.computeRelativeAirspeed(xs[0], xs[1], xs[2], xs[3], xs[4], air);
  line('wair', xs.map(hex), [hex(air.vxAirMs), hex(air.vyAirMs), hex(air.airspeedMs), hex(air.airspeedSq), hex(air.aeroBetaRad)]);
}

// ---------------------------------------------------------------------------------------------------------------------
// aero-road-frame.ts

reseed(0x61726672);
const normal = (tilt: number) => {
  const a = uni(-Math.PI, Math.PI);
  const v = [Math.sin(tilt) * Math.cos(a), Math.cos(tilt), Math.sin(tilt) * Math.sin(a)];
  return v;
};
const outN = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { this.x = x; this.y = y; this.z = z; return this; } };
for (let c = 0; c < 80; c++) {
  const flatL = c % 4 === 0, flatR = c % 4 === 0 || c % 4 === 1;
  const nL = flatL ? [0, 1, 0] : normal(uni(0, 0.4));
  const nR = flatR ? [0, 1, 0] : c % 9 === 0 ? nL.map((x) => -x) : normal(uni(0, 0.4));
  const gL = rand() < 0.85, gR = rand() < 0.85;
  const hL = [uni(-2, 2), uni(0, 1), uni(-2, 2)], hR = [uni(-2, 2), uni(0, 1), uni(-2, 2)];
  const pickup = [uni(-2, 2), uni(0, 0.4), uni(-2, 2)];
  const g = [uni(-0.1, 0.1), uni(-0.1, 0.1)];
  const wl = { grounded: gL, hardpointWorld: xyz(hL), ground: { nx: nL[0], ny: nL[1], nz: nL[2] } };
  const wr = { grounded: gR, hardpointWorld: xyz(hR), ground: { nx: nR[0], ny: nR[1], nz: nR[2] } };
  const clr = arf.axleRoadClearance(xyz(pickup), wl, wr, g[0], g[1], outN as never);
  line('arc', [...pickup, b01(gL), ...hL, ...nL, b01(gR), ...hR, ...nR, ...g].map((x) => (typeof x === 'string' ? x : hex(x))), [hex(clr), hex(outN.x), hex(outN.y), hex(outN.z)]);
}
// Opposed normals that nearly cancel: the sum's length between the two guards' scales
for (const eps of [1e-7, 1e-5, 1e-4, 2e-3]) {
  const nL = normal(0.3), nR = [-nL[0] + eps, -nL[1], -nL[2]];
  const wl = { grounded: true, hardpointWorld: xyz([0.8, 0.3, 1.6]), ground: { nx: nL[0], ny: nL[1], nz: nL[2] } };
  const wr = { grounded: true, hardpointWorld: xyz([-0.8, 0.3, 1.6]), ground: { nx: nR[0], ny: nR[1], nz: nR[2] } };
  const clr = arf.axleRoadClearance(xyz([0, 0.1, 1.6]), wl, wr, 0.02, 0.03, outN as never);
  line('arc', [0, 0.1, 1.6, '1', 0.8, 0.3, 1.6, ...nL, '1', -0.8, 0.3, 1.6, ...nR, 0.02, 0.03].map((x) => (typeof x === 'string' ? x : hex(x))), [hex(clr), hex(outN.x), hex(outN.y), hex(outN.z)]);
}
for (let c = 0; c < 60; c++) {
  const ex = c % 5 === 0 ? [1, uni(-0.1, 0.1), 0] : unit3();
  if (c === 1) ex[1] = 1.0000000000000002;
  const nf = c % 3 === 0 ? [0, 1, 0] : normal(uni(0, 0.4));
  const nr = c % 3 === 0 ? [0, 1, 0] : c % 7 === 0 ? nf.map((x) => -x) : normal(uni(0, 0.4));
  line('rrr', [...ex, ...nf, ...nr].map(hex), [hex(arf.roadRelativeRollRad(xyz(ex), xyz(nf), xyz(nr)))]);
}
for (let c = 0; c < 50; c++) {
  const g = c % 4 === 0 ? [0, 1, 0] : normal(uni(0, 0.5));
  const ey = c % 5 === 0 ? unit3() : g.map((x) => x + uni(-0.05, 0.05));
  const grounded = rand() < 0.85, upY = uni(0.8, 1);
  line('rns', [b01(grounded), ...g.map(hex), ...ey.map(hex), hex(upY)], [hex(arf.roadNormalStrutScale(grounded, { nx: g[0], ny: g[1], nz: g[2] }, xyz(ey), upY))]);
}
for (let c = 0; c < 40; c++) {
  const p = c % 2;
  const cfg = PRESETS[p];
  const names = ['FRONT_WING', 'VENTURI_FLOOR', 'REAR_WING'].filter(() => rand() < 0.6 || c < 2);
  const rh = rand() < 0.3 ? uni(0.6, 1.6) : undefined;
  const aero = {
    ...cfg.aero,
    wings: cfg.aero.wings.filter((w: { name: string }) => names.includes(w.name)),
    rhMap: rh === undefined ? undefined : { cdA: rh },
    drag: c < 4 ? cfg.aero.drag : pick([0, -1, uni(0.3, 1.5), uni(0.3, 1.5)]),
    sideForceSlopeArea: rand() < 0.5 ? undefined : uni(-1, 4),
    sideForcePosZ: rand() < 0.5 ? undefined : uni(-1, 0.5),
    dragCentreY: rand() < 0.3 ? undefined : uni(-0.5, 0.7),
  };
  if (c < 2) Object.assign(aero, { wings: cfg.aero.wings, rhMap: undefined, drag: cfg.aero.drag, sideForceSlopeArea: cfg.aero.sideForceSlopeArea, sideForcePosZ: cfg.aero.sideForcePosZ, dragCentreY: cfg.aero.dragCentreY });
  const wb = c < 2 ? cfg.chassis.wheelbase : uni(2.3, 3.7);
  const r = arf.resolveAeroSideForceParams(aero, { ...cfg.chassis, wheelbase: wb });
  line('rsfp', [String(p), names.join(',') || '-', opt(rh), hex(aero.drag), opt(aero.sideForceSlopeArea), opt(aero.sideForcePosZ), opt(aero.dragCentreY), hex(wb)], [hex(r.slopeArea), hex(r.posZ), hex(r.posY)]);
}
for (let c = 0; c < 60; c++) {
  const { ex, ey, ez } = frame();
  const a = c % 6 === 0 ? [uni(-0.5, 0.5), 0, uni(-0.5, 0.5)] : [uni(-80, 80), uni(-2, 2), uni(-80, 80)];
  const w = [uni(-0.5, 0.5), uni(-1.5, 1.5), uni(-0.5, 0.5)];
  const params = { slopeArea: c % 9 === 0 ? pick([0, -1]) : uni(1.8, 3.6), posZ: uni(-0.6, 0.1), posY: uni(-0.1, 0.25) };
  const rho = uni(1.1, 1.3);
  const f = arf.evaluateAeroSideForce(xyz(a), xyz(w), xyz(ex), xyz(ey), xyz(ez), rho, params, outN as never);
  line('ras', [...a, ...w, ...ex, ...ey, ...ez, rho, params.slopeArea, params.posZ, params.posY].map(hex), [hex(f), hex(outN.x), hex(outN.y), hex(outN.z)]);
}
line('rlagk', [], [hex(arf.WING_AERO_ATTACHED_SHARE)]);
for (let c = 0; c < 40; c++) {
  const xs = [c < 4 ? pick([0, -0.002, NaN, 0.002]) : uni(0, 0.004), c === 5 ? 0 : uni(2.3, 3.7), val(0, 90)];
  line('rlag', xs.map(hex), [hex(arf.convectiveAeroLagAlpha(xs[0], xs[1], xs[2]))]);
}
for (let c = 0; c < 20; c++) {
  const t = val(-3, 3), l = c % 4 === 0 ? t : c % 4 === 1 ? (t === 0 ? -0 : t) : val(-3, 3);
  line('rblend', [hex(t), hex(l)], [hex(arf.wagnerAeroBlend(t, l))]);
}

// ---------------------------------------------------------------------------------------------------------------------
// stall-controller.ts

reseed(0x7374616c);
line('sk', [], [hex(stall.CLUTCH_BITE_START), hex(stall.CLUTCH_BITE_LOCK), hex(stall.ENGINE_STALL_DELAY_S), hex(stall.ENGINE_RESTART_CRANK_S)]);
for (const p of [...around(0.85, 0.18), NaN, -1, 2, ...Array.from({ length: 40 }, () => uni(0, 1))]) line('cpe', [hex(p)], [hex(stall.clutchPedalEngagement(p))]);
for (const r of [0, 800, 833.3333333333334, 833.3, 900, 4000, NaN, ...Array.from({ length: 10 }, () => uni(500, 9000))]) line('ssr', [hex(r)], [hex(stall.stallSpeedRpm(r)), hex(stall.stallSpeedRadS(r))]);
for (let seq = 0; seq < 14; seq++) {
  const sc2 = new stall.StallController();
  const idle = uni(80, 120), stallW = idle * 0.6;
  line('S stall begin', [String(seq)], []);
  let omega = idle;
  for (let r = 0; r < 40; r++) {
    const op = rand();
    if (op < 0.05) {
      sc2.reset();
      line('S stall reset', [], []);
      continue;
    }
    if (op < 0.1) {
      const o2 = rand() < 0.5 ? omega : uni(0, idle);
      const got = sc2.recoverIfAuto(o2, idle);
      line('S stall recover', [hex(o2), hex(idle)], [hex(got), b01(sc2.stalled)]);
      continue;
    }
    // Free inputs, or lugging below the stall speed in gear, cranking with the clutch down, bump-starting
    const mode = pick(['free', 'free', 'lug', 'crank', 'bump']);
    const n = 1 + Math.floor(rand() * (mode === 'free' ? 40 : 160));
    const ins = {
      dt: pick([0.0005, 0.002]),
      inGear: mode === 'lug' || mode === 'bump' ? true : mode === 'crank' ? rand() < 0.5 : rand() < 0.75,
      engage: mode === 'crank' ? 0 : mode === 'free' ? pick([0, 0.05, 0.3, 0.6, 1, uni(0, 1)]) : pick([0.3, 0.6, 1]),
      clutch: mode === 'crank' ? pick([0.85, 0.86, 1]) : mode === 'free' ? pick([0, 0.5, 0.86, 1, uni(0, 1)]) : 0,
      throttle: pick([0, 0.04, 0.06, uni(0, 1)]),
      omega: mode === 'lug' || (mode === 'free' && rand() < 0.4) ? uni(0, stallW) : mode === 'bump' ? uni(stallW * 1.05, idle * 1.5) : mode === 'crank' ? uni(0, idle * 0.6) : uni(stallW, idle * 2),
      wheel: mode === 'bump' ? uni(idle * 0.65, idle * 1.5) : uni(0, idle * 1.5),
    };
    let got = 0;
    const omega0 = ins.omega;
    for (let k = 0; k < n; k++) {
      got = sc2.step(ins.dt, ins.inGear, ins.engage, ins.clutch, ins.throttle, ins.omega, ins.wheel, idle, stallW);
      ins.omega = got;
    }
    omega = got;
    const priv = sc2 as unknown as { lowRpmTimerS: number; restartTimerS: number };
    line('S stall run', [String(n), hex(omega0), hex(ins.dt), b01(ins.inGear), hex(ins.engage), hex(ins.clutch), hex(ins.throttle), hex(ins.wheel), hex(idle), hex(stallW)], [hex(got), b01(sc2.stalled), hex(priv.lowRpmTimerS), hex(priv.restartTimerS)]);
  }
}

// Stalled, then a bump start at exactly 1.1 × the stall speed (and just under it)
for (const omegaBump of [0.9 * 1.1, 0.9 * 1.1 - 1e-9]) {
  const sc2 = new stall.StallController();
  const idle = 100, stallW = 90;
  line('S stall begin', ['99'], []);
  const runs: [number, number, boolean, number, number, number, number][] = [
    [200, 50, true, 1, 0, 0, 20],
    [1, stallW * 1.1 - (0.9 * 1.1 - omegaBump) * 100, true, 0.6, 0, 0.3, 80],
  ];
  for (const [n, omega0, inGear, engage, clutch, throttle, wheel] of runs) {
    let got = omega0;
    for (let k = 0; k < n; k++) got = sc2.step(0.002, inGear, engage, clutch, throttle, got, wheel, idle, stallW);
    const priv = sc2 as unknown as { lowRpmTimerS: number; restartTimerS: number };
    line('S stall run', [String(n), hex(omega0), hex(0.002), b01(inGear), hex(engage), hex(clutch), hex(throttle), hex(wheel), hex(idle), hex(stallW)], [hex(got), b01(sc2.stalled), hex(priv.lowRpmTimerS), hex(priv.restartTimerS)]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// auto-gearbox.ts

reseed(0x67656172);
const schedOut = (s: Record<string, unknown>) => s;
const randSchedule = () => {
  const up = uni(6000, 9000);
  return schedOut({
    upshiftRpm: up,
    limiterRpm: up + uni(0, 600),
    downshiftRpm: uni(2500, 5000),
    lugRpm: uni(1000, 2500),
    downshiftMarginRpm: uni(200, 1500),
    upshiftMaxBrake: pick([0.05, 0.2, 1]),
    liftThrottle: pick([0, 0.1, 0.3]),
    downshiftHoldS: rand() < 0.5 ? undefined : uni(0.5, 3),
    brakeDownshift: rand() < 0.5 ? undefined : { rpm: uni(5000, 8000), pedal: uni(0.1, 0.5), gapS: uni(0.1, 0.5) },
    upshiftWhileSpinning: rand() < 0.3 ? true : rand() < 0.5 ? false : undefined,
  }) as never;
};
const schedIns = (s: { upshiftRpm: number; limiterRpm: number; downshiftRpm: number; lugRpm: number; downshiftMarginRpm: number; upshiftMaxBrake: number; liftThrottle: number; downshiftHoldS?: number; brakeDownshift?: { rpm: number; pedal: number; gapS: number }; upshiftWhileSpinning?: boolean }) => [
  hex(s.upshiftRpm), hex(s.limiterRpm), hex(s.downshiftRpm), hex(s.lugRpm), hex(s.downshiftMarginRpm), hex(s.upshiftMaxBrake), hex(s.liftThrottle), opt(s.downshiftHoldS),
  s.brakeDownshift ? `${hex(s.brakeDownshift.rpm)} ${hex(s.brakeDownshift.pedal)} ${hex(s.brakeDownshift.gapS)}` : '- - -',
  s.upshiftWhileSpinning === undefined ? '-' : b01(s.upshiftWhileSpinning),
];
line('gdefault', [], (() => { const d = gb.createAutoShiftInput(); return [String(d.gear), String(d.topGear), hex(d.engineRpm), hex(d.roadRpm), hex(d.lowerGearRpm), b01(d.clutchClosed), hex(d.throttle), hex(d.brake), hex(d.sinceUpshiftS), hex(d.sinceDownshiftS), b01(d.drivenGrounded), b01(d.drivenSpinning), hex(gb.MANUAL_OVERRIDE_S)]; })());
// An upshift override held against a wanted downshift, then the brake exactly at its threshold (and the throttle
// exactly at the lift)
for (const [brake, throttle] of [[0.05, 0.05], [0.05000000000000001, 0.05], [0, 0.02], [0, 0.019999999999999997]]) {
  const sched = { upshiftRpm: 8000, limiterRpm: 8300, downshiftRpm: 4000, lugRpm: 1500, downshiftMarginRpm: 600, upshiftMaxBrake: 0.2, liftThrottle: 0.1 } as never;
  const ov = new gb.ManualShiftOverride();
  line('S gear begin', schedIns(sched), []);
  ov.shifted(1, 3);
  line('S gear shifted', ['1', '3'], []);
  if (brake === 0) {
    ov.tick(5);
    line('S gear tick', [hex(5)], []);
  }
  const car = { gear: 3, topGear: 7, engineRpm: 3000, roadRpm: 3000, lowerGearRpm: 4500, clutchClosed: true, throttle, brake, sinceUpshiftS: 0.2, sinceDownshiftS: Infinity, drivenGrounded: true, drivenSpinning: false };
  const shift = gb.autoShift(car, sched, ov);
  const priv = ov as unknown as { dir: number; gear: number; timerS: number };
  line('S gear shift', [String(car.gear), String(car.topGear), hex(car.engineRpm), hex(car.roadRpm), hex(car.lowerGearRpm), b01(car.clutchClosed), hex(car.throttle), hex(car.brake), hex(car.sinceUpshiftS), hex(car.sinceDownshiftS), b01(car.drivenGrounded), b01(car.drivenSpinning)], [String(shift), String(priv.dir), String(priv.gear), hex(priv.timerS)]);
}
for (let seq = 0; seq < 16; seq++) {
  const sched = randSchedule();
  const ov = new gb.ManualShiftOverride();
  line('S gear begin', schedIns(sched), []);
  for (let r = 0; r < 30; r++) {
    const op = rand();
    if (op < 0.15) {
      const dir = rand() < 0.5 ? -1 : 1, g = 1 + Math.floor(rand() * 7);
      ov.shifted(dir as -1 | 1, g);
      line('S gear shifted', [String(dir), String(g)], []);
    } else if (op < 0.25) {
      const dt = pick([0.002, 0.3, 1.2, uni(0, 1)]);
      ov.tick(dt);
      line('S gear tick', [hex(dt)], []);
    } else if (op < 0.28) {
      ov.clear();
      line('S gear clear', [], []);
    } else {
      const top = 6 + Math.floor(rand() * 3);
      const car = {
        gear: Math.floor(rand() * (top + 1)), topGear: top, engineRpm: uni(800, 9500), roadRpm: uni(500, 9500), lowerGearRpm: uni(1000, 11000),
        clutchClosed: rand() < 0.85, throttle: pick([0, 0.01, 0.02, 0.05, 0.2, 1, uni(0, 1)]), brake: pick([0, 0.04, 0.05, 0.06, 0.3, 1, uni(0, 1)]),
        sinceUpshiftS: pick([Infinity, uni(0, 4)]), sinceDownshiftS: pick([Infinity, uni(0, 1)]), drivenGrounded: rand() < 0.9, drivenSpinning: rand() < 0.2,
      };
      if (r % 5 === 0) car.engineRpm = sched.limiterRpm - 200 + pick([-1e-9, 0, 1]);
      const shift = gb.autoShift(car, sched, ov);
      const priv = ov as unknown as { dir: number; gear: number; timerS: number };
      line('S gear shift', [String(car.gear), String(car.topGear), hex(car.engineRpm), hex(car.roadRpm), hex(car.lowerGearRpm), b01(car.clutchClosed), hex(car.throttle), hex(car.brake), hex(car.sinceUpshiftS), hex(car.sinceDownshiftS), b01(car.drivenGrounded), b01(car.drivenSpinning)], [String(shift), String(priv.dir), String(priv.gear), hex(priv.timerS)]);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// ers-2026.ts, f1-energy-circuits.ts' inStretch

reseed(0x65727332);
{
  const R = ers.F1_2026_ERS;
  line('ek', [], [R.maxDcW, R.maxTorqueNm, R.storeJ, R.rechargePerLapJ, R.overtakeRechargeJ, R.mechPerDc, R.standingStartKmh, R.limitStepW, R.limitHoldS, R.limitRateWps, R.limitFreeBelowW, R.limitFreeBelowKmh, ers.SUPERCLIP_DC_W, ers.SUPERCLIP_RAMP_WPS, ers.BOOST_RAMP_WPS, ers.DEPLOY_THROTTLE_START, ers.CUT_ENERGY_MARGIN_J, ers.BOOST_RACE_FLOOR_W].map(hex));
}
for (const w of [...around(100_000, 350_000), 0, NaN, ...Array.from({ length: 12 }, () => uni(0, 400_000))]) {
  const rate = pick([100_000, 50_000]);
  line('ecut', [hex(w), hex(rate)], [hex(ers.cutEnergyJ(w, rate)), hex(ers.cutEnergyJ(w))]);
}
for (const e of [...around(20_000), 0, NaN, 4e6, 1e9, ...Array.from({ length: 12 }, () => uni(0, 4e6))]) {
  const rate = pick([100_000, 50_000]);
  line('esafe', [hex(e), hex(rate)], [hex(ers.maxSafeDeployW(e, rate)), hex(ers.maxSafeDeployW(e))]);
}
for (const v of [...around(290, 300, 310, 337.5, 340, 345, 355), -5, NaN, 0, ...Array.from({ length: 30 }, () => uni(0, 370))]) {
  const outs: string[] = [];
  for (const curves of ['base', 'rev1'] as const) for (const ot of [false, true]) for (const alt1 of [false, true]) outs.push(hex(ers.ersKDeployLimitW(v, ot, curves, alt1)));
  line('elim', [hex(v)], [...outs, hex(ers.ersKDeployLimitW(v, false))]);
}
for (let c = 0; c < 30; c++) {
  const xs = [val(0, 90), c < 3 ? pick([Infinity, NaN, -Infinity]) : val(-50, 1500), uni(700, 1300)];
  line('eval', xs.map(hex), [hex(ers.ersValueSPerMJ(xs[0], xs[1], xs[2]))]);
}
for (let c = 0; c < 40; c++) {
  const w = { fromM: uni(0, 5000), toM: rand() < 0.2 ? uni(0, 5000) : uni(0, 5000) };
  const s = c < 6 ? pick([w.fromM, w.toM, NaN]) : uni(-10, 5010);
  line('estr', [hex(s), hex(w.fromM), hex(w.toM)], [b01(fec.inStretch(s, w))]);
}
for (const [sv, f, t] of [[100, 50, 100], [50, 50, 100], [100, 100, 100], [900, 900, 100], [100, 900, 100], [500, 900, 100]]) line('estr', [hex(sv), hex(f), hex(t)], [b01(fec.inStretch(sv, { fromM: f, toM: t }))]);
type ErsIn = Parameters<InstanceType<typeof ers.Ers2026Control>['step']>[0];
const ersIns = (i: ErsIn) => [
  hex(i.h), hex(i.speedKmh), hex(i.throttle), b01(i.shifting), hex(i.soc), b01(i.overtake), hex(i.overtakeShare), i.curves, b01(i.alt1Sector), hex(i.cutStepW), hex(i.cutRateWps), b01(i.resetSector),
  b01(i.boost), b01(i.boostCapped), b01(i.boostHoldOnly), hex(i.share), hex(i.fillShare), hex(i.valueSPerMJ), hex(i.deployAboveSPerMJ), hex(i.superclipBelowSPerMJ), hex(i.superclipRoomJ),
];
const ersState = (c: InstanceType<typeof ers.Ers2026Control>) => {
  const p = c as unknown as Record<string, number | boolean>;
  return [
    hex(p.levelW as number), b01(p.inPeriod as boolean), b01(p.limited as boolean), hex(p.holdS as number), b01(p.prevFlatOut as boolean), b01(p.superclipping as boolean), hex(p.superclipW as number),
    b01(p.superclipInhibited as boolean), b01(p.standingStart as boolean), b01(p.boostHeld as boolean), hex(p.boostFromW as number), hex(p.flatS as number), hex(c.lastDcW), hex(c.deployCeilingW), hex(c.fillCeilingW),
  ];
};
/** A lap's control inputs: a slow corner, flat out down a straight, braking; the store and recharge room carried */
for (let seq = 0; seq < 13; seq++) {
  // The last three run long flat-out stretches where the cut finishes and the car superclips
  const clip = seq >= 10;
  const c = new ers.Ers2026Control();
  const mass = uni(780, 900);
  let soc = uni(0.2, 1), room = uni(0, 8.5e6), speed = uni(60, 120), toBrake = uni(300, 1200);
  const race = rand() < 0.5;
  const scenario = {
    curves: rand() < 0.2 ? 'rev1' : 'base', overtake: rand() < 0.4, overtakeShare: pick([1, 1, 0.5, uni(0, 1)]), cutStepW: pick([150_000, 150_000, 250_000, 350_000]), cutRateWps: pick([100_000, 50_000]),
    managed: clip || rand() < 0.8, boostCapped: race, boostHoldOnly: rand() < 0.15, share: pick([1, 0.9, uni(0.5, 1)]), fillShare: uni(0, 1),
  };
  line('S ers begin', [String(seq), hex(mass)], []);
  if (rand() < 0.3) {
    c.armStandingStart();
    speed = 0;
    line('S ers arm', [], []);
  }
  for (let r = 0; r < 50; r++) {
    const op = rand();
    if (op < 0.03) {
      c.release();
      line('S ers release', [], ersState(c));
      continue;
    }
    if (op < 0.04) {
      c.reset();
      line('S ers reset', [], ersState(c));
      continue;
    }
    const phase = r % 14;
    // 0..1 corner exit, 2..9 straight, 10..13 braking
    const throttle = phase < 10 ? pick(phase < 2 ? [0.5, 0.8, 1] : [1, 1, 0.99, 0.96, 0.9]) : pick([0, 0, 0.3]);
    if (phase < 10) speed = Math.min(345, Math.max(clip && phase > 1 ? 240 : 0, speed + uni(5, 25)));
    else speed = Math.max(60, speed - uni(20, 50));
    toBrake = phase < 10 ? Math.max(0, toBrake - uni(30, 120)) : uni(600, 1500);
    const boost = rand() < (clip ? 0.03 : 0.12);
    const deployAbove = clip ? 1e6 : scenario.managed ? uni(0, 2.5) * (1.2 - soc) : NaN;
    const i: ErsIn = {
      h: 0.002, speedKmh: speed, throttle, shifting: rand() < 0.05, soc, overtake: scenario.overtake, overtakeShare: scenario.overtakeShare, curves: scenario.curves as never,
      alt1Sector: race && rand() < 0.3, cutStepW: scenario.cutStepW, cutRateWps: scenario.cutRateWps, resetSector: rand() < 0.03, boost, boostCapped: scenario.boostCapped,
      boostHoldOnly: scenario.boostHoldOnly, share: scenario.share, fillShare: scenario.fillShare, valueSPerMJ: ers.ersValueSPerMJ(speed / 3.6, toBrake, mass),
      deployAboveSPerMJ: deployAbove, superclipBelowSPerMJ: rand() < (clip ? 0.5 : 0.1) ? 1e6 : uni(0, clip ? 40 : 1.5), superclipRoomJ: room,
    };
    const n = rand() < 0.2 ? 1 : 1 + Math.floor(rand() * (clip ? 500 : 250));
    let dc = 0;
    for (let k = 0; k < n; k++) {
      dc = c.step(i);
      c.lastDcW = dc;
    }
    // The store and the lap's recharge room as the car would carry them over the run
    soc = Math.min(1, Math.max(0, soc - (dc * n * i.h) / ers.F1_2026_ERS.storeJ));
    if (dc < 0) room = Math.max(0, room + dc * n * i.h);
    if (r % 14 === 13) room = uni(0, 8.5e6);
    line('S ers run', [String(n), ...ersIns(i)], [hex(dc), ...ersState(c), b01(c.boosting), b01(c.clipping), b01(c.isStandingStart)]);
  }
}

// Superclipping, a dip under 210 km/h flat out (the latch), back above it (no re-entry), a lift (cleared), and again
{
  const c = new ers.Ers2026Control();
  line('S ers begin', ['99', hex(800)], []);
  const base: ErsIn = {
    h: 0.002, speedKmh: 300, throttle: 1, shifting: false, soc: 0.5, overtake: false, overtakeShare: 1, curves: 'base' as never, alt1Sector: false,
    cutStepW: 150_000, cutRateWps: 100_000, resetSector: false, boost: false, boostCapped: true, boostHoldOnly: false, share: 1, fillShare: 0.5,
    valueSPerMJ: 0.2, deployAboveSPerMJ: 1e6, superclipBelowSPerMJ: 1e6, superclipRoomJ: 4e6,
  };
  for (const [n, over] of [
    [2500, {}], [400, {}], [50, { speedKmh: 205 }], [300, { speedKmh: 260 }], [10, { throttle: 0 }], [800, { speedKmh: 260 }],
    [50, { speedKmh: 205 }], [5, { resetSector: true, speedKmh: 205 }], [300, { speedKmh: 260 }],
  ] as [number, Partial<ErsIn>][]) {
    const i = { ...base, ...over };
    let dc = 0;
    for (let k = 0; k < n; k++) {
      dc = c.step(i);
      c.lastDcW = dc;
    }
    line('S ers run', [String(n), ...ersIns(i)], [hex(dc), ...ersState(c), b01(c.boosting), b01(c.clipping), b01(c.isStandingStart)]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// kerb-hits.ts

reseed(0x6b657262);
line('hk', [], [kh.KERB_HIT_TAU_S, kh.KERB_HIT_FAST_TAU_S, kh.KERB_HIT_FULL_SHARE, kh.KERB_HIT_FELT_SHARE, kh.KERB_HIT_COUNT_SHARE, kh.KERB_HIT_LEVEL_TAU_S, kh.KERB_HIT_RATE_HOLD_S, kh.KERB_FEEL_FULL_LEVEL].map(hex));
type KS = ReturnType<typeof kh.createKerbHitState>;
const kerbState = (s: KS) => [hex(s.loadFastN), hex(s.loadMeanN), hex(s.hitN), hex(s.hitPowN2), hex(s.hitRateHz), hex(s.sinceHitS), b01(s.armed), hex(s.sinceFeltS), hex(s.feltRun), b01(s.feltArmed)];
line('hdefault', [], kerbState(kh.createKerbHitState()));
// Single steps from arbitrary states: a flipped branch shows here on its own
for (let c = 0; c < 120; c++) {
  const s: KS = {
    loadFastN: uni(0, 9000), loadMeanN: uni(0, 9000), hitN: uni(-1500, 1500), hitPowN2: uni(0, 2e6), hitRateHz: pick([0, uni(0, 60)]), sinceHitS: uni(0, 0.4),
    armed: rand() < 0.5, sinceFeltS: uni(0, 0.4), feltRun: Math.floor(rand() * 5), feltArmed: rand() < 0.5,
  };
  const before = kerbState(s);
  const fz = val(0, 12000, 0.03), grounded = rand() < 0.9, stat = uni(2000, 6000), h = pick([0.0005, 0.001, 0.002]);
  kh.stepKerbHit(s, fz, grounded, stat, h);
  line('hstep', [...before, hex(fz), b01(grounded), hex(stat), hex(h)], [...kerbState(s), hex(kh.rawKerbHitLevel(s, stat)), hex(kh.kerbHitLevel(s, stat))]);
}
// The felt threshold met exactly (static load = 4 × the hit), and the felt run's hold met exactly
for (let c = 0; c < 8; c++) {
  const h = pick([0.0005, 0.002]);
  const s0: KS = { loadFastN: 4000, loadMeanN: 3600, hitN: -10, hitPowN2: 1e5, hitRateHz: 0, sinceHitS: 0.1, armed: false, sinceFeltS: 0.1, feltRun: 2, feltArmed: true };
  const probe = { ...s0 };
  kh.stepKerbHit(probe, 5200, true, 4000, h);
  const exact = c % 2 === 0;
  const stat = exact ? probe.hitN * 4 : probe.hitN * 2;
  if (!exact) {
    // since + h lands on the hold exactly
    let sf = kh.KERB_HIT_RATE_HOLD_S - h;
    while (sf + h > kh.KERB_HIT_RATE_HOLD_S) sf = nextAfter(sf, -1);
    while (sf + h < kh.KERB_HIT_RATE_HOLD_S) sf = nextAfter(sf, 1);
    s0.sinceFeltS = sf;
  }
  const before = kerbState(s0);
  kh.stepKerbHit(s0, 5200, true, stat, h);
  line('hstep', [...before, hex(5200), '1', hex(stat), hex(h)], [...kerbState(s0), hex(kh.rawKerbHitLevel(s0, stat)), hex(kh.kerbHitLevel(s0, stat))]);
}
// Sequences: asphalt, ridged and slotted kerbs at their passing rates, single bumps, air
for (let seq = 0; seq < 6; seq++) {
  const s = kh.createKerbHitState();
  const stat = uni(2500, 5500), h = pick([0.0005, 0.002]);
  const hz = uni(8, 70), amp = pick([0.05, 0.2, 0.6, 1]) * stat;
  line('S kerb begin', [hex(stat), hex(h)], []);
  let t = 0;
  for (let r = 0; r < 70; r++) {
    const n = 1 + Math.floor(rand() * 4);
    const kind = Math.floor(r / 20) % 3;
    const fz = stat + (kind === 0 ? uni(-0.03, 0.03) * stat : kind === 1 ? amp * Math.sin(2 * Math.PI * hz * t) : r % 20 === 3 ? 0.8 * stat : 0);
    const grounded = !(kind === 2 && r % 20 > 15);
    for (let k = 0; k < n; k++) kh.stepKerbHit(s, fz, grounded, stat, h);
    t += n * h;
    line('S kerb run', [String(n), hex(fz), b01(grounded)], [...kerbState(s), hex(kh.rawKerbHitLevel(s, stat)), hex(kh.kerbHitLevel(s, stat))]);
  }
}
for (const sn of [0, -1, NaN]) line('hlevel0', [hex(sn)], [hex(kh.rawKerbHitLevel({ ...kh.createKerbHitState(), hitPowN2: 1e6, feltRun: 3, sinceFeltS: 0 }, sn)), hex(kh.kerbHitLevel({ ...kh.createKerbHitState(), hitPowN2: 1e6, feltRun: 3, sinceFeltS: 0 }, sn))]);

// ---------------------------------------------------------------------------------------------------------------------
// plank-contact.ts

reseed(0x706c6e6b);
type PCT = ReturnType<typeof pc.newPlankContact>;
const outlineFields = (o: NonNullable<PCT['outline']>) => [hex(o.count), ...o.points.map(hex), ...o.skid.map(hex), ...o.minClearanceM.map(hex), ...o.contactS.map(hex)];
const plankFields = (w: PCT) => [hex(w.count), ...w.points.map(hex), hex(w.halfWidthM), ...w.peakN.map(hex), ...w.workJ.map(hex), ...w.contactS.map(hex), ...w.minClearanceM.map(hex), hex(w.spanS), ...(w.outline ? ['1', ...outlineFields(w.outline)] : ['0'])];
line('pk', [], [hex(pc.PLANK_FAR_M), String(pc.PLANK_OUTLINE_MAX), ...plankFields(pc.newPlankContact()), ...outlineFields(pc.newPlankOutline())]);
const randOutline = () => {
  const o = pc.newPlankOutline();
  o.count = Math.floor(rand() * 11);
  for (let i = 0; i < 30; i++) o.points[i] = uni(-2, 2);
  for (let k = 0; k < 10; k++) {
    o.skid[k] = rand() < 0.4 ? 1 : 0;
    o.minClearanceM[k] = rand() < 0.3 ? pc.PLANK_FAR_M : val(-0.01, 0.05, 0.05);
    o.contactS[k] = rand() < 0.5 ? 0 : uni(0, 0.05);
  }
  return o;
};
const randWindow = (withOutline: boolean) => {
  const w = pc.newPlankContact();
  w.count = Math.floor(rand() * 5);
  for (let i = 0; i < 12; i++) w.points[i] = uni(-2, 2);
  w.halfWidthM = uni(0, 0.2);
  for (let k = 0; k < 4; k++) {
    w.peakN[k] = rand() < 0.4 ? 0 : val(0, 20000, 0.05);
    w.workJ[k] = rand() < 0.4 ? 0 : uni(0, 300);
    w.contactS[k] = rand() < 0.4 ? 0 : uni(0, 0.05);
    w.minClearanceM[k] = rand() < 0.3 ? pc.PLANK_FAR_M : uni(-0.01, 0.05);
  }
  w.spanS = uni(0, 0.05);
  if (withOutline) w.outline = randOutline();
  return w;
};
{
  // NaN and signed-zero clearances through the merge's min
  const into = randWindow(false), from = randWindow(false);
  const put = (a: number[], v: number[]) => v.forEach((x, k) => (a[k] = x));
  put(into.minClearanceM, [NaN, 0, -0, 0.02]);
  put(from.minClearanceM, [0.01, -0, 0, NaN]);
  put(into.peakN, [NaN, -0, 0, 1]);
  put(from.peakN, [1, 0, -0, NaN]);
  const before = plankFields(into);
  const fromF = plankFields(from);
  pc.mergePlankContact(into, from);
  line('pmerge', [...before, '|', ...fromF], plankFields(into));
}
for (let c = 0; c < 26; c++) {
  const into = randWindow(c % 3 === 0);
  const from = randWindow(c % 2 === 0);
  const before = plankFields(into);
  const fromF = plankFields(from);
  const op = c % 4;
  if (op === 3) {
    pc.drainPlankContact(into);
    line('pdrain', before, plankFields(into));
  } else if (op === 2) {
    line('pcopy', fromF, plankFields(pc.copyPlankContact(from)));
  } else {
    pc.mergePlankContact(into, from);
    line('pmerge', [...before, '|', ...fromF], plankFields(into));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// body-outline.ts, contact-box.ts, TrackColliderQuery.ts' convexHullIndices / writeOutlineEdges

reseed(0x626f6479);
const boxOut = (b: { halfLengthM: number; halfWidthM: number; centreAheadM: number; reachM: number }) => [hex(b.halfLengthM), hex(b.halfWidthM), hex(b.centreAheadM), hex(b.reachM)];
line('bdefault', [], boxOut(cb.DEFAULT_CONTACT_BOX));
const ptsOut = (ps: { x: number; z: number }[]) => [String(ps.length), ...ps.flatMap((p) => [hex(p.x), hex(p.z)])];
for (let c = 0; c < 24; c++) {
  const p = c % 2;
  const cfg = PRESETS[p];
  const kind = Math.floor(c / 2) % 4;
  const plan: [number, number][] | undefined =
    kind === 0 ? cfg.chassis.bodyPlan : kind === 1 ? undefined : kind === 2 ? [] : Array.from({ length: 2 + Math.floor(rand() * 8) }, () => [rand() < 0.15 ? pick([0, -0.2]) : uni(0.2, 1), uni(-2.5, 2.8)] as [number, number]);
  const slot = pick(['soft', 'medium', 'hard', 'intermediate', 'wet'] as const);
  const tyres = cfg.tyreCompounds[cfg.compoundSlots[slot]];
  const outline = bo.bodyOutline(cfg, tyres, plan);
  const planIns = plan === undefined ? ['-'] : [String(plan.length), ...plan.flatMap(([x, z]) => [hex(x), hex(z)])];
  line('bout', [String(p), slot, ...planIns], [...ptsOut(outline), ...boxOut(bo.contactBoxOfBody(outline, plan)), ...boxOut(bo.contactBoxOfConfig(cfg, plan))]);
}
for (const p of [0, 1]) line('bcfg', [String(p)], boxOut(bo.contactBoxOfConfig(PRESETS[p])));
for (let c = 0; c < 40; c++) {
  const n = c === 0 ? 0 : c === 1 ? 1 : c === 2 ? 3 : 3 + Math.floor(rand() * 14);
  const grid = c % 5 === 0;
  const ps = Array.from({ length: n }, () => (grid ? { x: Math.round(uni(-3, 3)) * 0.5, z: Math.round(uni(-3, 3)) * 0.5 } : { x: uni(-1.2, 1.2), z: uni(-3, 3) }));
  if (c === 2) ps.splice(0, 3, { x: 0, z: 0 }, { x: 1, z: 1 }, { x: 2, z: 2 });
  const hull = tcq.convexHullIndices(ps);
  const box = cb.contactBoxOfOutline(ps);
  line('bhull', ptsOut(ps), [String(hull.length), ...hull.map(String), ...boxOut(box)]);
  if (hull.length >= 1) {
    const k = hull.length;
    const corners = new Float64Array(2 * k);
    hull.forEach((i, j) => { corners[2 * j] = ps[i].x; corners[2 * j + 1] = ps[i].z; });
    const edges = new Float64Array(tcq.OUTLINE_EDGE_STRIDE * k);
    tcq.writeOutlineEdges(corners, k, edges);
    line('bedges', [String(k), ...Array.from(corners).map(hex)], Array.from(edges).map(hex));
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// road-texture.ts

reseed(0x726f6164);
line('tk', [], [hex(rt.ROAD_TEXTURE_RMS_M)]);
const sebring = rt.circuitRoadProfile('sebring');
line('tprof', ['sebring'], [hex(sebring.baseRoughnessScale), String(sebring.slabZones.length), ...sebring.slabZones.flatMap((z: Record<string, number>) => ['cx', 'cz', 'halfX', 'halfZ', 'fadeM', 'roughnessScale', 'gridAngleRad', 'slabLengthM', 'slabWidthM', 'slabAmpM', 'seamAmpM', 'seamSigmaM'].map((k) => hex(z[k])))]);
for (const id of [undefined, '', 'monza', 'Sebring']) line('tprof', [id === undefined ? '-' : `"${id}"`], [rt.circuitRoadProfile(id) ? '1' : '0']);
const slope = { dhdx: 0, dhdz: 0 };
for (let c = 0; c < 190; c++) {
  const inZone = c % 3 === 0 && c >= 60;
  const zone = sebring.slabZones[c % 2];
  const x = c < 6 ? pick([0, NaN, 1e9, -1e9, Infinity, 1e15]) : inZone ? zone.cx + uni(-1.05, 1.05) * zone.halfX : uni(-2000, 2000);
  const z = inZone ? zone.cz + uni(-1.05, 1.05) * zone.halfZ : uni(-2000, 2000);
  const patch = pick([0, 0, 0.05, 0.08, -0.1, uni(0, 0.12), 1.5]);
  const withSlope = rand() < 0.6;
  const prof = c >= 60 ? (rand() < 0.85 ? sebring : null) : undefined;
  const seam = pick([1, 1, 0.5, 0]);
  slope.dhdx = 7;
  slope.dhdz = 7;
  const hgt = rt.roadTextureHeightM(x, z, patch, withSlope ? slope : undefined, prof, seam);
  line('th', [hex(x), hex(z), hex(patch), b01(withSlope), prof ? 'sebring' : '-', hex(seam)], [hex(hgt), ...(withSlope ? [hex(slope.dhdx), hex(slope.dhdz)] : [])]);
}

// On each zone's edges and just inside
for (const zone of sebring.slabZones) {
  for (const [dx, dz] of [[1, 0.5], [-1, 0.5], [0.5, 1], [0.5, -1], [1 - 1e-9, 0.5], [0.5, 1 - 1e-9]]) {
    const xw = zone.cx + dx * zone.halfX, zw = zone.cz + dz * zone.halfZ;
    slope.dhdx = 7;
    slope.dhdz = 7;
    const hgt = rt.roadTextureHeightM(xw, zw, 0.05, slope, sebring, 1);
    line('th', [hex(xw), hex(zw), hex(0.05), '1', 'sebring', hex(1)], [hex(hgt), hex(slope.dhdx), hex(slope.dhdz)]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// straight-mode-zones.ts

reseed(0x7374726d);
line('zk', [], [smz.STRAIGHT_NOTICE_M, smz.FLAP_PRESS_REACH_M, smz.FLAP_PRESS_MAX_WAIT_S, smz.LOW_GRIP_ZONE_DELAY_M, smz.STRAIGHT_MAX_CURVATURE, smz.STRAIGHT_MIN_M, smz.STRAIGHT_KINK_MAX_M, smz.STRAIGHT_KINK_MIN_RADIUS_M].map(hex));
for (let c = 0; c < 80; c++) {
  const a = uni(0, 1), b = uni(0, 1);
  const p = c < 8 ? pick([a, b, NaN, 0, 1, -0.2, 1.2]) : uni(-0.1, 1.1);
  const delay = pick([0, -0.01, 0.01, 0.05, uni(0, 0.3)]);
  line('zin', [hex(p), hex(a), hex(b), hex(delay)], [b01(smz.inLapWindow(p, a, b)), b01(smz.inDelayedLapWindow(p, a, b, delay))]);
}
for (const [p, a, b, d] of [[0.375, 0.25, 0.5, 0.25], [0.5, 0.25, 0.5, 0.25], [0.875, 0.75, 0.25, 0.5], [0.1, 0.75, 0.25, 0.5]]) line('zin', [hex(p), hex(a), hex(b), hex(d)], [b01(smz.inLapWindow(p, a, b)), b01(smz.inDelayedLapWindow(p, a, b, d))]);
const winOut = (ws: { start: number; end: number }[]) => [String(ws.length), ...ws.flatMap((w) => [hex(w.start), hex(w.end)])];
for (let c = 0; c < 50; c++) {
  const n = c === 0 ? 0 : 1 + Math.floor(rand() * 6);
  const ws = Array.from({ length: n }, () => {
    const s0 = rand() < 0.1 ? pick([0, 1, -0.3, 1.4]) : uni(0, 1);
    return { start: s0, end: rand() < 0.1 ? pick([1, 1.2, 0, s0]) : uni(0, 1) };
  });
  if (c === 1) ws.splice(0, ws.length, { start: 0.9, end: 1 }, { start: 0, end: 0.1 }, { start: 0.4, end: 0.5 });
  line('zmerge', winOut(ws), winOut(smz.mergeLapWindows(ws)));
}
for (let c = 0; c < 60; c++) {
  const ws = smz.mergeLapWindows(Array.from({ length: 1 + Math.floor(rand() * 4) }, () => ({ start: uni(0, 1), end: uni(0, 1) })));
  const p = c < 3 ? pick([NaN, Infinity, ws[0].start]) : uni(0, 1);
  const lap = uni(3000, 7000), reach = pick([smz.FLAP_PRESS_REACH_M, smz.STRAIGHT_NOTICE_M, uni(0, 2000)]);
  const r = smz.lapWindowFor(p, ws, lap, reach);
  line('zfor', [hex(p), hex(lap), hex(reach), ...winOut(ws)], r ? ['1', hex(r.window.start), hex(r.window.end), hex(r.aheadM)] : ['0']);
}

const file = path.join(crateDir, 'tests/oracle/vehicle_parts_ts.txt');
writeFileSync(file, out.join('\n') + '\n');
console.log(`${out.length} lines, ${out.join('\n').length} bytes -> ${file}`);
