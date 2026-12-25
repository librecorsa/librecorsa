/**
 * Reference vectors for crates/lc-ai, produced by the TypeScript modules it ports:
 *   src/lib/sim/contact-box.ts, f12026-car/body-outline.ts (contactBoxOfConfig), track-evolution.ts
 *   (resolveCarToCarObbCollision), car-damage.ts, ai-car-control.ts, ai-tuning.ts (seededRng, hashString),
 * and, with LC_TRACKS_DIR set, the car-to-car contacts of the `ai_race_contact` oracle scenario
 * (scripts/oracle/export-v3-traces.ts): every `applyRigidBodyCollision` the field made, with the state of the car
 * it was made on, every contact incident, and each car's damage after each step it changed.
 *
 * Every value is an f64 as 16 hex digits of its bits; one record per line: `<tag> <values...>`.
 * crates/lc-ai/tests/obb_damage_control_ts.rs replays the same inputs in Rust, in the same order, and compares.
 *
 * Run from a checkout copy whose tsconfig maps "@/*" to its src/ and whose node_modules is the main checkout's
 * (the contact scenario also needs public/ai and the circuit's files under LC_TRACKS_DIR):
 *   cd <copy> && LC_TS_SRC=<copy>/src LC_TRACKS_DIR=<main checkout>/public/tracks \
 *     ./node_modules/.bin/tsx <worktree>/crates/lc-ai/tests/oracle/gen_vectors.mts <worktree>/crates/lc-ai/tests/oracle/vectors.txt
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SRC = process.env.LC_TS_SRC;
if (!SRC) throw new Error('set LC_TS_SRC to the src/ copy');
const out = process.argv[2];
if (!out) throw new Error('usage: gen_vectors.mts <vectors.txt>');

// The oracle exporter's stand-in for Math.random, set before anything is imported (as `seedMathRandom` does)
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
Math.random = mulberry32(0x4c435633);

const cb = await import(`${SRC}/lib/sim/contact-box.ts`);
const bo = await import(`${SRC}/lib/sim/f12026-car/body-outline.ts`);
const te = await import(`${SRC}/lib/sim/track-evolution.ts`);
const cd = await import(`${SRC}/lib/sim/car-damage.ts`);
const cc = await import(`${SRC}/lib/sim/ai-car-control.ts`);
const tune = await import(`${SRC}/lib/sim/ai-tuning.ts`);
const { AMG_GT3_CONFIG } = await import(`${SRC}/lib/sim/gt3/AmgGt3Config.ts`);
const { LC26_TUNED_CONFIG } = await import(`${SRC}/lib/sim/f12026-car/Lc26Tune.ts`);

const lines: string[] = [];
const dv = new DataView(new ArrayBuffer(8));
const hex = (v: number) => {
  dv.setFloat64(0, v, false);
  return dv.getUint32(0, false).toString(16).padStart(8, '0') + dv.getUint32(4, false).toString(16).padStart(8, '0');
};
const rec = (tag: string, ...vals: number[]) => lines.push(`${tag} ${vals.map(hex).join(' ')}`);
const b = (x: boolean) => (x ? 1 : 0);

// A fixed generator for the inputs below (not under test)
const draw = mulberry32(0x0b0b_ca5e);
const u = (lo: number, hi: number) => lo + (hi - lo) * draw();

// ---- rng: seededRng draws, hashString and the field's damage seeds
export const CODES = ['YOU', 'AIC', 'AI2', 'AI3', 'AI4', 'AI5', 'AI6', 'AI7', 'A', '', 'ZZZZ'];
for (const seed of [0, 1, 0x4c435633, 0xffffffff, 0x5bd1e995]) {
  const r = tune.seededRng(seed);
  rec('rng', seed, ...Array.from({ length: 8 }, () => r()));
}
CODES.forEach((c, i) => rec('hash', i, tune.hashString(c), (tune.hashString(c) ^ 0x5bd1e995) >>> 0));

// ---- contact boxes
rec('box_default', cb.DEFAULT_CONTACT_BOX.halfLengthM, cb.DEFAULT_CONTACT_BOX.halfWidthM, cb.DEFAULT_CONTACT_BOX.centreAheadM, cb.DEFAULT_CONTACT_BOX.reachM);
for (let k = 0; k < 40; k++) {
  const n = k % 9;
  const pts = Array.from({ length: n }, () => ({ x: u(-1.2, 1.2), z: u(-2.8, 3.1) }));
  const bx = cb.contactBoxOfOutline(pts);
  rec('box_outline', n, ...pts.flatMap((p) => [p.x, p.z]), bx.halfLengthM, bx.halfWidthM, bx.centreAheadM, bx.reachM);
}
[AMG_GT3_CONFIG, LC26_TUNED_CONFIG].forEach((cfg, i) => {
  const bx = bo.contactBoxOfConfig(cfg);
  rec('box_config', i, bx.halfLengthM, bx.halfWidthM, bx.centreAheadM, bx.reachM);
});

// ---- the OBB impulse
const car = (o: Record<string, number>) => o;
const obbCar = (x: number, z: number, yaw: number, speed: number, slipYaw: number) =>
  car({
    x,
    y: u(-0.3, 0.3),
    z,
    fwdX: Math.sin(yaw),
    fwdZ: Math.cos(yaw),
    vx: speed * Math.sin(yaw + slipYaw),
    vz: speed * Math.cos(yaw + slipYaw),
    yawRateRadS: u(-1.5, 1.5),
    massKg: u(80, 1400),
    yawInertiaKgM2: u(50, 1800),
    halfLengthM: u(1.9, 2.8),
    halfWidthM: u(0.8, 1.05),
    centreAheadM: u(-0.4, 0.4),
  });
const FIELDS = ['x', 'y', 'z', 'fwdX', 'fwdZ', 'vx', 'vz', 'yawRateRadS', 'massKg', 'yawInertiaKgM2', 'halfLengthM', 'halfWidthM', 'centreAheadM'];
for (let k = 0; k < 400; k++) {
  const A = obbCar(u(-50, 50), u(-50, 50), u(-Math.PI, Math.PI), u(0, 90), u(-0.3, 0.3));
  // Mostly overlapping or nearly so: B placed round A
  const r = k % 10 === 0 ? u(5, 40) : u(0, 5.5);
  const ang = u(-Math.PI, Math.PI);
  const B = obbCar(A.x + r * Math.sin(ang), A.z + r * Math.cos(ang), u(-Math.PI, Math.PI), u(0, 90), u(-0.3, 0.3));
  if (k % 7 === 0) B.y = A.y + u(1.3, 1.5);
  if (k % 11 === 0) delete (A as Record<string, number>).centreAheadM;
  const e = k % 3 === 0 ? 0.22 : u(0, 0.6);
  const f = k % 3 === 0 ? 0.28 : u(0, 0.8);
  const h = te.resolveCarToCarObbCollision(A, B, e, f);
  rec(
    'obb',
    ...FIELDS.map((n) => (A as Record<string, number>)[n] ?? 0),
    ...FIELDS.map((n) => (B as Record<string, number>)[n] ?? 0),
    e,
    f,
    b(h.collided),
    h.penetrationM,
    h.nx,
    h.nz,
    h.impactSpeedMs,
    h.contactX,
    h.contactZ,
    ...h.posDeltaA,
    ...h.posDeltaB,
    ...h.velDeltaA,
    ...h.velDeltaB,
    h.yawDeltaA,
    h.yawDeltaB
  );
}
for (let k = 0; k < 40; k++) {
  const p = [u(-20, 20), u(-20, 20), u(-20, 20), u(-20, 20)];
  const yaw = u(-Math.PI, Math.PI);
  const l = cd.worldToCarLocal(p[0], p[1], p[2], p[3], Math.sin(yaw), Math.cos(yaw));
  rec('local', ...p, Math.sin(yaw), Math.cos(yaw), l.x, l.z);
}

// ---- damage
const LEVELS = ['off', 'reduced', 'full'];
const ZONES = ['front', 'rear', 'left', 'right'];
const REASONS = [null, 'collision', 'wall_impact', 'suspension'];
const dmgState = (d: InstanceType<typeof cd.CarDamage>) => {
  const s = d.snapshot();
  const e = d.effects();
  return [
    s.front, s.rear, s.left, s.right, ...s.suspension, ...s.toeSign, ...s.punctured.map(b), b(s.terminal), REASONS.indexOf(s.terminalReason ?? null),
    d.overall, b(d.pristine), e.frontDownforceMult, e.rearDownforceMult, e.dragMult, ...e.wheelGripMult, ...e.wheelToeRad, e.powerMult,
  ];
};
for (let k = 0; k < 60; k++) {
  const level = k % 3;
  const code = k % CODES.length;
  const hl = u(1.9, 2.8);
  const hw = u(0.8, 1.05);
  const ca = u(-0.4, 0.4);
  const d = new cd.CarDamage(LEVELS[level], hl, hw, tune.seededRng(tune.hashString(CODES[code]) ^ 0x5bd1e995), ca);
  rec('dmg_new', level, hl, hw, code, ca);
  const hits = 1 + (k % 6);
  for (let j = 0; j < hits; j++) {
    const wall = draw() < 0.4;
    const lx = u(-1.3, 1.3);
    const lz = u(-3, 3);
    const sp = j === 0 && k % 13 === 0 ? NaN : u(0, k % 4 === 0 ? 34 : 18);
    const r = d.registerImpact({ localX: lx, localZ: lz, speedMs: sp, source: wall ? 'wall' : 'car' });
    rec('dmg_hit', lx, lz, sp, b(wall), b(r !== null), r?.severity ?? 0, ZONES.indexOf(r?.zone ?? 'front'), b(r?.puncture ?? false), b(r?.terminal ?? false), ...dmgState(d));
  }
}
const wakes = [null, { dragMultiplier: 0.83, frontDownforceMultiplier: 0.94, rearDownforceMultiplier: 0.97, totalDownforceMultiplier: 0.955, copFrontShiftPct: -0.64, wakeIntensity: 0.17, sprayIntensity: 0.05 }];
const effs = [null, { ...cd.NO_DAMAGE_EFFECTS }, { frontDownforceMult: 0.7, rearDownforceMult: 0.9, dragMult: 1.04, wheelGripMult: [1, 1, 1, 1], wheelToeRad: [0, 0, 0, 0], powerMult: 1 }];
wakes.forEach((w, wi) =>
  effs.forEach((e, ei) => {
    const r = cd.withDamage(w, e);
    rec('wake_dmg', wi, ei, b(r !== null), r?.dragMultiplier ?? 0, r?.frontDownforceMultiplier ?? 0, r?.rearDownforceMultiplier ?? 0, r?.totalDownforceMultiplier ?? 0, r?.copFrontShiftPct ?? 0, r?.wakeIntensity ?? 0, r?.sprayIntensity ?? 0);
  })
);

// ---- AI control
const MODES = ['racing', 'startled', 'spinning', 'stopped', 'rejoining', 'retired'];
for (let k = 0; k < 12; k++) {
  const reaction = u(0.15, 0.4);
  const catchSlip = u(0.15, 0.3);
  const c = new cc.AiCarControl(reaction, catchSlip);
  rec('ctl_new', reaction, catchSlip);
  let vx = u(0, 80);
  let vy = 0;
  let yaw = 0;
  let head = u(-0.3, 0.3);
  for (let f = 0; f < 320; f++) {
    // A car that is knocked, slides, slows, stops and comes back round
    vx += k % 2 ? u(-0.4, 0.15) : u(-0.25, 0.25);
    vy = vy * 0.98 + u(-0.3, 0.3) * (f % 100 < 20 ? 6 : 1);
    yaw = yaw * 0.95 + u(-0.2, 0.2) * (f % 120 < 15 ? 10 : 1);
    head = Math.atan2(Math.sin(head + yaw * 0.002 + u(-0.01, 0.01) * (k % 5 === 0 ? 40 : 1)), Math.cos(head + yaw * 0.002));
    const st = { vxMs: vx, vyMs: vy, yawRateRadS: yaw, roadYawRateRadS: u(-0.2, 0.2), headingErrRad: head, lateralM: u(-6, 6), steer: u(-1, 1), throttle: u(0, 1), brake: u(0, 1) };
    const sv = [st.vxMs, st.vyMs, st.yawRateRadS, st.roadYawRateRadS, st.headingErrRad, st.lateralM, st.steer, st.throttle, st.brake];
    if (f % 41 === 13) {
      const strong = draw() < 0.4;
      c.knock(st, strong);
      rec('ctl_knock', ...sv, b(strong), MODES.indexOf(c.mode));
    }
    if (f === 250 && k % 4 === 1) {
      c.stall();
      rec('ctl_stall', MODES.indexOf(c.mode));
    }
    if (f === 200 && k % 5 === 3) {
      c.retire();
      rec('ctl_retire', MODES.indexOf(c.mode));
    }
    if (f === 290 && k % 6 === 2) {
      c.marshalled();
      rec('ctl_marshalled', MODES.indexOf(c.mode));
    }
    const dt = 0.002 + (f % 10 === 0 ? 0.1 : 0);
    const clear = draw() < 0.7;
    const o = c.update(dt, st, clear);
    rec('ctl_upd', dt, ...sv, b(clear), b(o.autopilot), o.inputs.throttle ?? 0, o.inputs.brake ?? 0, o.inputs.analogSteer ?? 0, o.speedCapMs, MODES.indexOf(c.mode), c.spins, b(c.needsMarshal), b(c.incident));
  }
}
for (let k = 0; k < 20; k++) {
  const s = u(-20, 130);
  const d = u(0, 1);
  const t = cc.aiControlTraits(s, d);
  rec('traits', s, d, t.reactionS, t.catchSlipRad);
}

// ---- the oracle scenario's contacts (scripts/oracle/export-v3-traces.ts, scenario d)
const TRACKS = process.env.LC_TRACKS_DIR;
if (TRACKS) {
  const { F12026CarSim } = await import(`${SRC}/lib/sim/f12026-car/F12026CarSim.ts`);
  const { AiOpponentField } = await import(`${SRC}/lib/sim/ai-opponents.ts`);
  const { getActiveTrackData, setActiveTrack } = await import(`${SRC}/lib/track-data.ts`);
  const { loadGlbGeometry } = await import(`${SRC}/../scripts/lib/glb-geometry.ts`);
  // Each scenario starts from the same Math.random state (runAll)
  Math.random = mulberry32(0x4c435633);
  const raw = JSON.parse(readFileSync(path.join(TRACKS, 'istanbul_park/track_data.json'), 'utf8'));
  for (const s of raw.samples) s.ro = 1.15;
  setActiveTrack('istanbul_park', raw);
  const trk = getActiveTrackData(1200);
  const root = loadGlbGeometry(path.join(path.dirname(TRACKS), trk.meshUrl));
  const player = new F12026CarSim(trk, root);
  player.assistPreset = 'pro';
  const drivers = ['AIC', 'AI2', 'AI3', 'AI4', 'AI5', 'AI6', 'AI7'].map((code, i) => ({ code, teamColorHex: '#00ff00', pace: 0.96 - i * 0.005 }));
  const field = new AiOpponentField(trk, player, drivers, undefined, { seed: 7, learning: false, damage: 'full' });
  field.startRace(false);
  const sims = [player, ...field.aiSims()];
  const S = 4166;
  const placement = [[S + 300, 0, 62], [S + 318, 0, 40], [S + 250, -3.5, 58], [S + 270, 3.5, 57], [S + 345, -3.5, 50], [S + 365, 3.5, 49], [S + 395, -3.5, 47], [S + 420, 3.5, 46]];
  sims.forEach((c, i) => c.teleportToDistance(placement[i][0], placement[i][2], placement[i][1]));
  sims.forEach((c, i) => {
    const v = c.vehicle;
    rec('cbox', i, c.contactBox.halfLengthM, c.contactBox.halfWidthM, c.contactBox.centreAheadM, c.contactBox.reachM, v.config.chassis.cgHeight, v.config.chassis.inertia.yaw, v.config.chassis.totalMassKg);
  });
  let frame = 0;
  const orig = F12026CarSim.prototype.applyRigidBodyCollision;
  F12026CarSim.prototype.applyRigidBodyCollision = function (this: InstanceType<typeof F12026CarSim>, ...args: number[]) {
    const v = this.vehicle;
    rec(
      'capply', frame, sims.indexOf(this),
      v.position.x, v.position.y, v.position.z, v.quaternion.x, v.quaternion.y, v.quaternion.z, v.quaternion.w,
      v.velocity.x, v.velocity.y, v.velocity.z, v.angularVelocity.x, v.angularVelocity.y, v.angularVelocity.z, v.totalMassKg,
      this.worldPosition.x, this.worldPosition.y, this.worldPosition.z, this.vxMs, this.vyMs, this.yawRateRadS, this.contactMassKg, this.contactYawInertiaKgM2,
      ...args
    );
    return orig.apply(this, args as never);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const fieldCars = (field as any).cars as { code: string; damage: InstanceType<typeof cd.CarDamage> }[];
  // The field's own slot order (its contact pairs run in it)
  rec('corder', ...fieldCars.map((c) => CODES.indexOf(c.code)));
  const seen = fieldCars.map((c) => c.damage.version);
  for (; frame < 750; frame++) {
    player.step(0.002, { throttle: 0.6 });
    field.update(0.002);
    for (const inc of field.incidents) if (inc.kind === 'contact') rec('cincident', frame, CODES.indexOf(inc.a), CODES.indexOf(inc.b), inc.impactMs);
    fieldCars.forEach((c, i) => {
      if (c.damage.version === seen[i]) return;
      seen[i] = c.damage.version;
      rec('cdamage', frame, CODES.indexOf(c.code), ...dmgState(c.damage));
      // What F12026CarSim.setDamageEffects put on the vehicle (its wheels LF, RF, LR, RR)
      const v = sims[CODES.indexOf(c.code)].vehicle;
      rec('cvehdmg', frame, CODES.indexOf(c.code), ...v.damageGrip, ...v.damageToeRad, v.damagePowerMult);
    });
  }
}

writeFileSync(out, `${lines.join('\n')}\n`);
console.log(`${lines.length} records -> ${out}`);
