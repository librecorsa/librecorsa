/**
 * What a hybrid car's motor dials are worth over a lap: its own driver (or a drive plan) runs several flying laps on the
 * full physics with each garage setting, all else equal, and reports per lap the time, the sectors, the top speed, the
 * slowest corners' minimum speeds, the motor's energy out and in, the store's charge and the engine's power flat out.
 *
 *   NEXT_PUBLIC_HOSTED_CONTENT=1 npx tsx scripts/ai/ers-effect.ts --track daytona --car lc-lmdh \
 *     --variants 'd50r170={"motorDeployKw":50,"regenKw":170};d0r170={"motorDeployKw":0,"regenKw":170}' [--laps 5] [--plan]
 *
 * Each variant is `name=<live tuner patch as JSON>` (the cockpit's dials: `motorDeployKw`, `regenKw`, `ersMode`,
 * `driveMode`), applied before the run. Laps are numbered from the first full one (1); the first is driven on the
 * store's starting charge, so later laps show the steady state. The run is deterministic: the same variant twice gives
 * the same laps to the frame.
 *
 * Options: `--plan` drives a drive plan instead of the car's own driver; `--soc 0.1` starts the store at that share of
 * full; `--shift <m>` moves the start of the run in (the laps' sensitivity to where the run began, i.e. their noise);
 * `--json` prints the results as JSON, `--trace` with each lap's per-point trace. A variant's `_socTarget` sets the
 * hybrid controller's target charge for that run only, in memory (an experiment, not a garage setting).
 */
import { readFileSync } from 'node:fs';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { carLimitsFor } from '../../src/lib/sim/ai/ggv';
import { makeDrivePlan } from '../../src/lib/sim/ai/drive-plan';
import { tracksOwnPlanChecks } from '../../src/lib/sim/ai/plan-tracking';
import type { LiveTunerPatch, RacingLineId } from '../../src/types/f1';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { physicsLapLine, physicsLapVehicle, simFor, type PhysicsLapCar } from './lib/physics-lap';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const trackId = opt('track', 'daytona');
const vehicle = physicsLapVehicle(opt('car', 'lc-lmdh') as PhysicsLapCar);
const nLaps = Number(opt('laps', '5'));
const onPlan = argv.includes('--plan');
const gripScale = Number(opt('grip', '0.95'));
/** Metres to move the start of the run in by (a perturbation, for the laps' sensitivity to where the run began) */
const startShiftM = Number(opt('shift', '0'));
const json = argv.includes('--json') || argv.includes('--trace');
/** `--trace`: the JSON carries each lap's per-point trace too */
const trace = argv.includes('--trace');
/** `--soc 0.3`: the store's charge at the start of the run, as a share of full (default: the car's own, full) */
const startSoc = argv.includes('--soc') ? Number(opt('soc', '1')) : null;
const variants = opt('variants', 'default={}')
  .split(';')
  .filter(Boolean)
  .map((v) => {
    const k = v.indexOf('=');
    return { name: v.slice(0, k), patch: JSON.parse(v.slice(k + 1)) as LiveTunerPatch };
  });

const raw = JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson & {
  sectors?: { id: number; startS: number; endS: number }[];
};
setActiveTrack(trackId, raw);
const track = getActiveTrackData(1200);
const t = aiTrackFor(track);
const root = loadGlbGeometry(`public${track.meshUrl}`);
const line = (opt('line', '') || physicsLapLine(vehicle, track)) as RacingLineId;
const N = t.n;
const offsets = new Float64Array(N);
for (let i = 0; i < N; i++) offsets[i] = aiLineOffsetM(track.getSampleAtDistance(i * t.ds), line);
const scale = t.lengthM / raw.metadata.lengthMeters;
const sectors = (raw.sectors ?? [{ id: 1, startS: 0, endS: raw.metadata.lengthMeters }]).map((s) => ({
  id: s.id,
  i0: Math.round((s.startS * scale) / t.ds) % N,
}));

interface Lap {
  lapS: number;
  sectorsS: number[];
  topKmh: number;
  v: Float64Array;
  /** Per AI grid point (the trace, `--trace`): time into the lap, throttle, TC cut, motor and crank power (kW), charge (MJ), gear */
  t: Float64Array;
  thr: Float64Array;
  cut: Float64Array;
  motKw: Float64Array;
  iceKw: Float64Array;
  socMJ: Float64Array;
  gear: Float64Array;
  /** Motor's mechanical work out (+) and in (−) over the lap (MJ) */
  deployMJ: number;
  harvestMJ: number;
  /** Store's charge at the lap's start and end (MJ) */
  soc0MJ: number;
  soc1MJ: number;
  fuel0Kg: number;
  fuel1Kg: number;
  /** Flat out (throttle ≥ 0.99, past 0.9 of the limiter, no shift, clutch home): mean crank, motor and shaft power (kW) */
  wotIceKw: number;
  wotMotorKw: number;
  wotShaftKw: number;
  wotS: number;
  /** Flat out at any engine speed: the same means, and the time */
  fullIceKw: number;
  fullMotorKw: number;
  fullShaftKw: number;
  fullS: number;
  /** Mean motor power while on the throttle (kW) and the share of the lap the motor deployed */
  deployingS: number;
  offTrack: number;
  wallHits: number;
  /** On the brakes past half the pedal: the share of the braking torque the rear axle gave (calipers and drivetrain) */
  rearBrakeShare: number;
}

function run(patchIn: LiveTunerPatch): { laps: Lap[]; tuner: Record<string, unknown> } {
  // `_socTarget` (an experiment, never a garage setting): the hybrid controller's target charge for this run only, set on
  // the car's config in memory and put back after (`EnduranceHybridDialsData.socTarget`, 0.5 when unset)
  const { _socTarget, ...patch } = patchIn as LiveTunerPatch & { _socTarget?: number };
  const plan = makeDrivePlan(t, offsets, carLimitsFor(vehicle, gripScale));
  const car = simFor(vehicle, track, root) as F12026CarSim;
  const dials = car.vehicle.config.hybridDials as { socTarget?: number } | undefined;
  const hadTarget = dials ? Object.prototype.hasOwnProperty.call(dials, 'socTarget') : false;
  const wasTarget = dials?.socTarget;
  if (dials && _socTarget !== undefined) dials.socTarget = _socTarget;
  try {
    return drive(car, plan, patch);
  } finally {
    if (dials && _socTarget !== undefined) {
      if (hadTarget) dials.socTarget = wasTarget;
      else delete dials.socTarget;
    }
  }
}

function drive(car: F12026CarSim, plan: ReturnType<typeof makeDrivePlan>, patch: LiveTunerPatch): { laps: Lap[]; tuner: Record<string, unknown> } {
  car.assistPreset = 'pro';
  car.aiAutopilot = true;
  car.aiPaceScale = onPlan ? 1 : 0.999;
  car.aiKickdown = tracksOwnPlanChecks(vehicle);
  car.aiPlan = onPlan ? plan : null;
  car.setLiveTuner?.(patch);
  car.resetToStartGrid(true, 0);
  let i0 = Math.floor(0.6 * t.n);
  for (let i = i0; i < Math.floor(0.97 * t.n); i++) if (plan.vExpected[i] < plan.vExpected[i0]) i0 = i;
  i0 = (i0 + Math.round(startShiftM / t.ds) + t.n) % t.n;
  car.teleportToDistance(i0 * t.ds, plan.vExpected[i0], plan.n[i0]);
  // Applied again after the placement, in case a placement puts the dials back
  car.setLiveTuner?.(patch);
  // The store's charge to start from (a share of full; the car's own start is a full store)
  if (startSoc !== null) car.vehicle.ersEnergyJ = startSoc * car.vehicle.config.ers.ERS_MAX_CHARGE;
  const tuner = car.getLiveTunerState?.() as unknown as Record<string, unknown>;
  const v = car.vehicle;
  const L = track.totalLengthM;
  const dt = 1 / 120;
  const laps: Lap[] = [];
  let lapsDone = 0, prev = car.sMeters, time = 0, lapStart = 0;
  let cur: Lap | null = null;
  let tAt = new Float64Array(N).fill(NaN);
  let lastWallMs = car.telemetry.f12026?.wallImpact?.atMs ?? 0;
  let frontBrake = 0, rearBrake = 0;
  const startLap = (): Lap => ({
    lapS: 0, sectorsS: [], topKmh: 0, v: new Float64Array(N).fill(NaN), t: new Float64Array(N).fill(NaN),
    thr: new Float64Array(N).fill(NaN), cut: new Float64Array(N).fill(NaN), motKw: new Float64Array(N).fill(NaN),
    iceKw: new Float64Array(N).fill(NaN), socMJ: new Float64Array(N).fill(NaN), gear: new Float64Array(N).fill(NaN), deployMJ: 0, harvestMJ: 0,
    soc0MJ: v.ersEnergyJ / 1e6, soc1MJ: 0, fuel0Kg: car.telemetry.fuelKg ?? 0, fuel1Kg: 0,
    wotIceKw: 0, wotMotorKw: 0, wotShaftKw: 0, wotS: 0, fullIceKw: 0, fullMotorKw: 0, fullShaftKw: 0, fullS: 0,
    deployingS: 0, offTrack: 0, wallHits: 0, rearBrakeShare: 0,
  });
  const limit = (nLaps + 1) * 3 * Math.max(60, plan.lapS) + 120;
  const redline = v.config.gearbox.gears.redline_rpm;
  while (lapsDone <= nLaps && time < limit) {
    car.step(dt, {});
    time += dt;
    const s = car.sMeters;
    if (s < prev - L / 2) {
      if (cur) {
        cur.lapS = time - lapStart;
        cur.soc1MJ = v.ersEnergyJ / 1e6;
        cur.fuel1Kg = car.telemetry.fuelKg ?? 0;
        const ts = sectors.map((sec) => (sec.i0 === 0 ? 0 : tAt[sec.i0]));
        ts.push(cur.lapS);
        cur.sectorsS = sectors.map((_, k) => ts[k + 1] - ts[k]);
        cur.wotIceKw /= Math.max(1e-9, cur.wotS);
        cur.wotMotorKw /= Math.max(1e-9, cur.wotS);
        cur.wotShaftKw /= Math.max(1e-9, cur.wotS);
        cur.fullIceKw /= Math.max(1e-9, cur.fullS);
        cur.fullMotorKw /= Math.max(1e-9, cur.fullS);
        cur.fullShaftKw /= Math.max(1e-9, cur.fullS);
        cur.rearBrakeShare = rearBrake / Math.max(1e-9, frontBrake + rearBrake);
        laps.push(cur);
      }
      lapsDone++;
      lapStart = time;
      tAt = new Float64Array(N).fill(NaN);
      frontBrake = rearBrake = 0;
      cur = lapsDone <= nLaps ? startLap() : null;
    }
    prev = s;
    if (!cur) continue;
    const tel = car.telemetry;
    const i = ((Math.round(s / t.ds) % N) + N) % N;
    if (!Number.isFinite(tAt[i])) tAt[i] = time - lapStart;
    cur.v[i] = car.vxMs;
    cur.topKmh = Math.max(cur.topKmh, car.vxMs * 3.6);
    const motorNm = (v as unknown as { mgukTorque: number }).mgukTorque;
    const motorW = motorNm * v.engineOmega;
    if (motorW > 0) cur.deployMJ += (motorW * dt) / 1e6;
    else cur.harvestMJ += (-motorW * dt) / 1e6;
    if (motorW > 500) cur.deployingS += dt;
    if (!Number.isFinite(cur.t[i])) {
      cur.t[i] = time - lapStart;
      cur.thr[i] = tel.throttle;
      cur.cut[i] = (car as unknown as { tcCut: number }).tcCut;
      cur.motKw[i] = motorW / 1000;
      cur.iceKw[i] = v.iceMechanicalPowerW / 1000;
      cur.socMJ[i] = v.ersEnergyJ / 1e6;
      cur.gear[i] = tel.gear;
    }
    const fullThrottle = tel.throttle >= 0.99 && tel.gear > 0 && (tel.clutch ?? 1) > 0.99;
    if (fullThrottle) {
      cur.fullS += dt;
      cur.fullIceKw += (v.iceMechanicalPowerW / 1000) * dt;
      cur.fullMotorKw += (Math.max(0, motorW) / 1000) * dt;
      cur.fullShaftKw += (v.driveshaftPowerW / 1000) * dt;
      if (tel.rpm > 0.9 * redline / 1.025 && v.driveshaftPowerW > 0) {
        cur.wotS += dt;
        cur.wotIceKw += (v.iceMechanicalPowerW / 1000) * dt;
        cur.wotMotorKw += (Math.max(0, motorW) / 1000) * dt;
        cur.wotShaftKw += (v.driveshaftPowerW / 1000) * dt;
      }
    }
    if (tel.brake > 0.5) {
      {
        for (const w of v.wheels) {
          if (w.isFront) frontBrake += w.brakeFrictionTorqueNm * dt;
          else rearBrake += w.brakeFrictionTorqueNm * dt;
        }
        // The drivetrain's braking at the rear wheels (overrun and regeneration), through the gearbox
        const gb = v.config.gearbox;
        const ratio = tel.gear > 0 ? gb.ratios[tel.gear - 1] * gb.finalDrive : 0;
        if (ratio > 0 && motorNm < 0) rearBrake += -motorNm * ratio * gb.efficiency * dt;
      }
    }
    if (tel.offTrack) cur.offTrack++;
    const wall = tel.f12026?.wallImpact;
    if (wall && wall.atMs !== lastWallMs && wall.speedMs > 2) cur.wallHits++;
    lastWallMs = wall?.atMs ?? lastWallMs;
  }
  return { laps, tuner };
}

const results = variants.map((vr) => {
  const t0 = Date.now();
  const r = run(vr.patch);
  return { ...vr, ...r, wallS: (Date.now() - t0) / 1000 };
});

// The slow corners: the baseline's last lap's speed minima under 170 km/h, at least 250 m apart
const base = results[0].laps[results[0].laps.length - 1];
const corners: number[] = [];
{
  const w = Math.max(1, Math.round(60 / t.ds));
  const cand: { i: number; v: number }[] = [];
  for (let i = 0; i < N; i++) {
    const vi = base.v[i];
    if (!Number.isFinite(vi) || vi * 3.6 > 170) continue;
    let isMin = true;
    for (let k = -w; k <= w && isMin; k++) {
      const vk = base.v[(i + k + N) % N];
      if (Number.isFinite(vk) && vk < vi) isMin = false;
    }
    if (isMin) cand.push({ i, v: vi });
  }
  cand.sort((a, b) => a.v - b.v);
  for (const c of cand) if (corners.every((j) => Math.min(Math.abs(j - c.i), N - Math.abs(j - c.i)) * t.ds > 250)) corners.push(c.i);
  corners.sort((a, b) => a - b);
}
const cornerMin = (lap: Lap, i: number) => {
  const w = Math.max(1, Math.round(60 / t.ds));
  let m = Infinity;
  for (let k = -w; k <= w; k++) {
    const vk = lap.v[(i + k + N) % N];
    if (Number.isFinite(vk)) m = Math.min(m, vk);
  }
  return m * 3.6;
};

const f = (x: number, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '-');
if (json) {
  console.log(
    JSON.stringify(
      results.map((r) => ({
        name: r.name,
        patch: r.patch,
        tuner: { motorDeployKw: r.tuner?.motorDeployKw, regenKw: r.tuner?.regenKw, ersMode: r.tuner?.ersMode, driveMode: r.tuner?.driveMode },
        ds: t.ds,
        laps: r.laps.map((l) => ({
          ...l,
          ...(trace
            ? { v: [...l.v], t: [...l.t], thr: [...l.thr], cut: [...l.cut], motKw: [...l.motKw], iceKw: [...l.iceKw], socMJ: [...l.socMJ], gear: [...l.gear] }
            : { v: undefined, t: undefined, thr: undefined, cut: undefined, motKw: undefined, iceKw: undefined, socMJ: undefined, gear: undefined }),
          corners: corners.map((i) => cornerMin(l, i)),
        })),
      }))
    )
  );
} else {
  console.log(`${trackId} · ${vehicle} · ${onPlan ? `plan at grip ${gripScale}` : 'own driver'} · ${line} line · corners at ${corners.map((i) => Math.round(i * t.ds)).join(', ')} m`);
  for (const r of results) {
    const tu = r.tuner ?? {};
    console.log(`\n== ${r.name}  ${JSON.stringify(r.patch)}  → deploy ${tu.motorDeployKw} kW, regen ${tu.regenKw} kW, mode ${tu.ersMode}, drive mode ${tu.driveMode}  (${r.wallS.toFixed(0)} s)`);
    console.log('lap      time   sectors                   top   corner mins (km/h)                deploy harvest  soc0  soc1  fuel   WOT ice/mot/shaft kW (s)   full ice/mot/shaft (s)  rearBrk off hits');
    r.laps.forEach((l, k) => {
      console.log(
        `${String(k + 1).padStart(3)} ${f(l.lapS).padStart(9)}  ${l.sectorsS.map((x) => f(x)).join(' ').padEnd(24)} ${f(l.topKmh, 1).padStart(6)}  ${corners.map((i) => f(cornerMin(l, i), 1).padStart(6)).join('')}  ${f(l.deployMJ, 2).padStart(6)} ${f(l.harvestMJ, 2).padStart(6)}  ${f(l.soc0MJ, 2)}  ${f(l.soc1MJ, 2)}  ${f(l.fuel0Kg - l.fuel1Kg, 2)}   ${f(l.wotIceKw, 0)}/${f(l.wotMotorKw, 0)}/${f(l.wotShaftKw, 0)} (${f(l.wotS, 1)})   ${f(l.fullIceKw, 0)}/${f(l.fullMotorKw, 0)}/${f(l.fullShaftKw, 0)} (${f(l.fullS, 1)})  ${f(l.rearBrakeShare, 3)} ${l.offTrack} ${l.wallHits}`
      );
    });
  }
}
