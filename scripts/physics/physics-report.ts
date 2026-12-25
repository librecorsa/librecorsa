/**
 * Physics validation report: tyre curves, the GT3 against real-car telemetry, the LC26 against its reference data,
 * plausibility bands and the fixed-step integrator, all measured from the simulator's own code and written to
 * docs/physics/ (README.md, one SVG and one CSV per chart). Deterministic: re-running on the same commit gives the
 * same files.
 *
 *   npm run physics:report
 */
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import * as THREE from 'three';
import { computeTyreForces, createTyreRuntime as createLc26Tyre } from '../../src/lib/sim/ac-tyre';
import { LC26_AI_REFERENCE, LC26_TYRES } from '../../src/lib/sim/lc26-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { compoundData, F12026_CAR_CONFIG, type CarPhysicsConfig } from '../../src/lib/sim/f12026-car/F12026CarConfig';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { brushForces, brushPeakSlipTan, brushSpeedGrip, type BrushForces } from '../../src/lib/sim/f12026-car/brush-tyre';
import { FlatGroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import {
  combinedSlipForces,
  createTyreRuntime,
  tyrePeakMu,
  tyrePeakSlipTan,
  tyrePressureGrip,
  VehiclePhysics,
  type TyreRuntime,
} from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { GT3_REF, measureGt3, RHO } from '../lib/gt3-reference';
import { createFlatTestTrack } from '../lib/flat-track';
import { lineChart, seriesCsv, type ChartBand, type ChartSeries, type SeriesColor } from '../lib/svg-chart';

const OUT = path.join(__dirname, '..', '..', 'docs', 'physics');
fs.mkdirSync(OUT, { recursive: true });
const write = (name: string, body: string) => fs.writeFileSync(path.join(OUT, name), body);
const fmt = (v: number, d = 2) => v.toFixed(d);
const pct = (ours: number, ref: number) => `${ours >= ref ? '+' : ''}${(((ours - ref) / ref) * 100).toFixed(1)} %`;
const DEG = Math.PI / 180;
const sha = (() => {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
})();

const md: string[] = [];
const charts: string[] = [];
function chart(name: string, svg: string, csv: string): string {
  write(`${name}.svg`, svg);
  write(`${name}.csv`, csv);
  charts.push(name);
  return `![${name}](${name}.svg)\n\n<sub>Data: [${name}.csv](${name}.csv)</sub>`;
}

// ---------------------------------------------------------------------------
// 1. Tyres
// ---------------------------------------------------------------------------

/** The f12026-car / GT3 tyre at its working point: optimum temperature and pressure, no camber, new, dry */
interface RigidTyre {
  rt: TyreRuntime;
  tempC: number;
  /** Steady-state lateral force (N) at load fz (N) and slip angle α (rad), as VehiclePhysics computes it */
  fy(fz: number, alphaRad: number): number;
  peakMu(fz: number): number;
}

function rigidTyre(cfg: CarPhysicsConfig, rear = false): RigidTyre {
  const rt = createTyreRuntime(compoundData(cfg, cfg.compoundSlots.soft), rear);
  const th = rt.data.thermalData;
  const tempC = 0.5 * (th.optimalTempC[0] + th.optimalTempC[1]);
  const scale = rt.thermal.evaluate(tempC) * tyrePressureGrip(rt.data.pressureData, rt.data.pressureData.optimalPsi);
  const out = { fx: 0, fy: 0, sx: 0, sy: 0 };
  const brushOut: BrushForces = { fx: 0, fy: 0, slipNorm: 0 };
  return {
    rt,
    tempC,
    peakMu: (fz) => tyrePeakMu(rt, fz, 'y') * scale,
    fy(fz, alpha) {
      // The curve the game runs: a brush tyre against its peak slip at this load, in the game's own functions; the
      // magic-formula family against the peak its stiffness law gives at this load
      if (rt.brush) {
        const peak = brushPeakSlipTan(rt.brush, fz, scale, 1);
        brushForces(rt.brush, 0, Math.tan(alpha), peak, brushOut);
        return tyrePeakMu(rt, fz, 'y') * scale * brushSpeedGrip(rt.brush, 50 * Math.tan(alpha)) * fz * brushOut.fy;
      }
      combinedSlipForces(rt, rt.data.modelData, 0, Math.tan(alpha) / tyrePeakSlipTan(rt, fz), out);
      return tyrePeakMu(rt, fz, 'y') * scale * fz * out.fy;
    },
  };
}

/** The LC26 tyre (ac-tyre's model) at its optimum: fresh, in its window, steady state at 50 m/s */
function lc26Tyre() {
  const spec = LC26_TYRES.soft.front;
  const curve = spec.thermalCurve;
  const tempC = curve.reduce((best, p) => (p[1] > best[1] ? p : best))[0];
  return {
    spec,
    tempC,
    fy(fz: number, alphaRad: number) {
      const t = createLc26Tyre(spec, tempC);
      const v = 50;
      // One long step: the carcass relaxation is integrated exactly, so this is the steady state
      const r = computeTyreForces(t, { fz, vx: v, vy: v * Math.tan(alphaRad), rimSpeed: v, camberLeftRad: 0, surfaceGrip: 1, dt: 1 });
      return Math.abs(r.fy);
    },
  };
}

const gt3Front = rigidTyre(AMG_GT3_CONFIG);
const f1Front = rigidTyre(F12026_CAR_CONFIG);
const lc26Front = lc26Tyre();

const LOADS = [2000, 4000, 6000, 8000];
const LOAD_COLORS: SeriesColor[] = ['r1', 'r2', 'r3', 'r4'];
const alphas = Array.from({ length: 61 }, (_, i) => i * 0.25);

function fySeries(fy: (fz: number, a: number) => number): ChartSeries[] {
  return LOADS.map((fz, i) => {
    const points = alphas.map((a) => [a, fy(fz, a * DEG) / 1000] as const);
    const peak = points.reduce((b, p) => (p[1] > b[1] ? p : b));
    return { name: `${fz / 1000} kN`, color: LOAD_COLORS[i], points, highlight: peak };
  });
}

const tyreCars = [
  { id: 'gt3', label: 'Mercedes-AMG GT3', tyre: 'GT3 soft front', fy: (fz: number, a: number) => gt3Front.fy(fz, a) },
  { id: 'f12026', label: 'F1 2026 Rigid-Body (f12026-car)', tyre: 'soft (C3) front', fy: (fz: number, a: number) => f1Front.fy(fz, a) },
  { id: 'lc26', label: 'F1 2026 Prototype (LC26)', tyre: 'soft front', fy: (fz: number, a: number) => lc26Front.fy(fz, a) },
];
const fyMd: string[] = [];
for (const c of tyreCars) {
  const series = fySeries(c.fy);
  const yMax = Math.ceil(Math.max(...series.flatMap((s) => s.points.map((p) => p[1]))) + 1);
  const name = `tyre-fy-vs-slip-${c.id}`;
  fyMd.push(
    `**${c.label}**, ${c.tyre}\n\n` +
      chart(
        name,
        lineChart({
          title: `${c.label}: lateral force vs slip angle`,
          subtitle: `${c.tyre[0].toUpperCase()}${c.tyre.slice(1)} at its optimum temperature and pressure, no camber; dot = peak`,
          x: { min: 0, max: 15, step: 3, label: 'Slip angle (deg)' },
          y: { min: 0, max: yMax, step: yMax > 16 ? 4 : 2, label: 'Lateral force (kN)' },
          series,
          description: `Steady-state lateral force of the ${c.tyre} tyre of the ${c.label} against slip angle at 2, 4, 6 and 8 kN vertical load. Each curve rises to a peak near ${c.id === 'lc26' ? lc26Front.spec.frictionLimitAngleDeg.toFixed(1) : ((Math.atan((c.id === 'gt3' ? gt3Front : f1Front).rt.tanPeakAngle) / DEG).toFixed(1))} degrees and falls off gently past it; heavier loads give more force but less per newton (load sensitivity).`,
        }),
        seriesCsv('slip_angle_deg', 'fy_kN', series)
      )
  );
}

// Peak μ vs load, all three cars
const loadsMu = Array.from({ length: 37 }, (_, i) => 1000 + i * 250);
const lc26PeakMu = (fz: number) => {
  // ac-tyre's μ at the peak slip angle, read back from the force at the friction-limit angle
  return lc26Front.fy(fz, lc26Front.spec.frictionLimitAngleDeg * DEG) / fz;
};
const muSeries: ChartSeries[] = [
  { name: 'GT3', color: 's1', points: loadsMu.map((fz) => [fz / 1000, gt3Front.peakMu(fz)] as const) },
  { name: 'f12026-car', color: 's2', points: loadsMu.map((fz) => [fz / 1000, f1Front.peakMu(fz)] as const) },
  { name: 'LC26', color: 's3', points: loadsMu.map((fz) => [fz / 1000, lc26PeakMu(fz)] as const) },
];
const muChart = chart(
  'tyre-mu-vs-load',
  lineChart({
    title: 'Peak friction coefficient vs vertical load',
    subtitle: 'Soft front tyre of each car at its optimum; the drop with load is load sensitivity',
    x: { min: 0, max: 10, step: 2, label: 'Vertical load (kN)' },
    y: { min: 1.2, max: 2.6, step: 0.2, label: 'Peak lateral μ' },
    series: muSeries,
    description: 'Peak lateral friction coefficient of the soft front tyre of the GT3, the f12026-car and the LC26 from 0.5 to 10 kN. All three fall as the load rises, the property that makes weight transfer cost grip.',
  }),
  seriesCsv('fz_kN', 'peak_mu', muSeries)
);

// Grip vs temperature
const temps = Array.from({ length: 41 }, (_, i) => i * 5);
const tSeries: ChartSeries[] = [
  { name: 'GT3', color: 's1', points: temps.map((t) => [t, gt3Front.rt.thermal.evaluate(t)] as const) },
  { name: 'f12026-car', color: 's2', points: temps.map((t) => [t, f1Front.rt.thermal.evaluate(t)] as const) },
  { name: 'LC26', color: 's3', points: temps.map((t) => [t, interp(lc26Front.spec.thermalCurve, t)] as const) },
];
function interp(lut: readonly (readonly [number, number])[], x: number): number {
  if (x <= lut[0][0]) return lut[0][1];
  for (let i = 1; i < lut.length; i++) {
    if (x <= lut[i][0]) {
      const [x0, y0] = lut[i - 1];
      const [x1, y1] = lut[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return lut[lut.length - 1][1];
}
const tempChart = chart(
  'tyre-grip-vs-temperature',
  lineChart({
    title: 'Grip vs tread temperature',
    subtitle: 'Soft compound of each car; 1.0 = full grip in its working window',
    x: { min: 0, max: 200, step: 25, label: 'Tread temperature (°C)' },
    y: { min: 0.5, max: 1.05, step: 0.1, label: 'Grip multiplier' },
    series: tSeries,
    description: 'Grip multiplier against tread temperature for the soft compound of each car. The GT3 slick works from about 70 °C, the F1 tyres from about 90-100 °C; all lose grip cold and when overheated.',
  }),
  seriesCsv('temp_C', 'grip', tSeries)
);

/** Peak slip angle (deg) of a rigid-body tyre at load `fz`, by the law the game runs */
const peakSlipDeg = (t: RigidTyre, fz: number) =>
  Math.atan(t.rt.brush ? brushPeakSlipTan(t.rt.brush, fz, 1, 1) : tyrePeakSlipTan(t.rt, fz)) / DEG;

const tyreTable = [
  '| Tyre (soft, front) | Peak slip angle at 4 kN | Peak μ at 4 kN | Working window | Optimum hot pressure |',
  '| :-- | --: | --: | :-- | --: |',
  `| GT3 | ${fmt(peakSlipDeg(gt3Front, 4000), 1)}° | ${fmt(gt3Front.peakMu(4000))} | ${gt3Front.rt.data.thermalData.optimalTempC.join('–')} °C | ${gt3Front.rt.data.pressureData.optimalPsi} psi |`,
  `| f12026-car | ${fmt(peakSlipDeg(f1Front, 4000), 1)}° | ${fmt(f1Front.peakMu(4000))} | ${f1Front.rt.data.thermalData.optimalTempC.join('–')} °C | ${f1Front.rt.data.pressureData.optimalPsi} psi |`,
  `| LC26 | ${fmt(lc26Front.spec.frictionLimitAngleDeg, 1)}° | ${fmt(lc26PeakMu(4000))} | peak at ${lc26Front.tempC} °C | ${lc26Front.spec.pressureRefPsi} psi |`,
].join('\n');

// ---------------------------------------------------------------------------
// 2. GT3 against real-car telemetry
// ---------------------------------------------------------------------------

const m = measureGt3();

/**
 * The logs are a sprint trim's, the game's GT3 the endurance trim: verify-gt3-telemetry compares full-throttle g against
 * the logs scaled by the endurance restrictors' torque and less the endurance bodywork's extra drag. The two constants
 * are read from the suite itself (not copied), so the report shows the comparison the suite enforces
 */
const SUITE_SRC = fs.readFileSync(path.join(__dirname, '..', 'verify', 'verify-gt3-telemetry.ts'), 'utf8');
function suiteConstant(name: string): number {
  const hit = new RegExp(`const ${name} = ([0-9.]+)(?: / ([0-9.]+))?;`).exec(SUITE_SRC);
  if (!hit) throw new Error(`physics-report: ${name} not found in verify-gt3-telemetry.ts (its full-throttle trim terms moved)`);
  return hit[2] ? Number(hit[1]) / Number(hit[2]) : Number(hit[1]);
}
const BOP_TORQUE = suiteConstant('BOP_TORQUE');
const SPRINT_CDA = suiteConstant('SPRINT_CDA');
/** Full-throttle rows against the logs adjusted to the endurance trim, as the suite judges them: [km/h, ours, adjusted] */
const throttleTrimmed = m.throttleG.map(([at, ours, ref], i) => {
  const { dragG, speedMs, massKg } = m.throttleDrag[i];
  const sprintDragG = (0.5 * RHO * SPRINT_CDA * speedMs ** 2) / (massKg * 9.81);
  return [at, ours, ref * BOP_TORQUE - Math.max(0, dragG - sprintDragG)] as [number, number, number];
});

function gt3Chart(
  name: string,
  title: string,
  rows: [number, number, number][],
  lo: number,
  hi: number,
  yAxis: { min: number; max: number; step: number; label: string },
  /** The logs as the suite judges them, when it adjusts them (the band is then around these) */
  judged?: { rows: [number, number, number][]; name: string; note: string }
) {
  const sim: ChartSeries = { name: 'Simulator', color: 's1', points: rows.map(([k, o]) => [k, o] as const), markers: true };
  const ref: ChartSeries = { name: judged ? 'MoTeC (real car, sprint trim)' : 'MoTeC (real car)', color: judged ? 'muted' : 's2', points: rows.map(([k, , r]) => [k, r] as const), line: false };
  const adj: ChartSeries | null = judged ? { name: judged.name, color: 's2', points: judged.rows.map(([k, , r]) => [k, r] as const), line: false } : null;
  const bandRows = judged?.rows ?? rows;
  const band: ChartBand = {
    lower: bandRows.map(([k, , r]) => [k, r * (1 + lo / 100)] as const),
    upper: bandRows.map(([k, , r]) => [k, r * (1 + hi / 100)] as const),
    color: 's2',
    label: `CI tolerance ${String(lo).replace('-', '−')}…+${hi} %`,
  };
  const xs = rows.map((r) => r[0]);
  return chart(
    name,
    lineChart({
      title,
      subtitle: 'Mercedes-AMG GT3 model vs reference GT3 Evo MoTeC logs (Valencia, 3 runs)',
      x: { min: Math.floor(Math.min(...xs) / 20) * 20, max: Math.ceil(Math.max(...xs) / 20) * 20, step: 20, label: 'Speed (km/h)' },
      y: yAxis,
      series: adj ? [sim, ref, adj] : [sim, ref],
      bands: [band],
      description: `${title}: the simulator's GT3 against values extracted from real GT3 Evo telemetry at the same speeds, with the tolerance the verify-gt3-telemetry suite enforces on every commit.${judged ? ` ${judged.note}` : ''}`,
    }),
    seriesCsv('speed_kmh', 'g', adj ? [sim, ref, adj] : [sim, ref])
  );
}
const gt3Lat = gt3Chart('gt3-lateral-g', 'GT3 sustained lateral g', m.lateralG, -12, 12, { min: 1.2, max: 2.6, step: 0.2, label: 'Lateral acceleration (g)' });
const gt3Brk = gt3Chart('gt3-braking-g', 'GT3 braking g', m.brakingG, -12, 12, { min: 1.2, max: 2.6, step: 0.2, label: 'Deceleration (g)' });
const TRIM_NOTE = `The logs are a sprint trim's and the game's GT3 runs the endurance trim, so the suite compares against the logs × the endurance restrictors' ${BOP_TORQUE.toFixed(3)} (0.985 / 1.04 of the torque), less the endurance bodywork's drag over the sprint car's CD·A of ${SPRINT_CDA} m²; the band is around those adjusted values.`;
const gt3Thr = gt3Chart('gt3-throttle-g', 'GT3 full-throttle g', m.throttleG, -15, 20, { min: 0, max: 1.2, step: 0.2, label: 'Acceleration (g)' }, {
  rows: throttleTrimmed,
  name: 'MoTeC adjusted to the endurance trim (as the suite)',
  note: TRIM_NOTE,
});
const gt3Table = [
  '| Measurement | Speed / gear | Simulator | Real car | Difference |',
  '| :-- | --: | --: | --: | --: |',
  ...m.lateralG.map(([k, o, r]) => `| Sustained lateral g | ${k} km/h | ${fmt(o)} | ${fmt(r)} | ${pct(o, r)} |`),
  ...m.brakingG.map(([k, o, r]) => `| Braking g | ${k} km/h | ${fmt(o)} | ${fmt(r)} | ${pct(o, r)} |`),
  ...throttleTrimmed.map(([k, o, adj], i) => `| Full-throttle g (endurance trim)¹ | ${k} km/h | ${fmt(o)} | ${fmt(adj)} (logs ${fmt(m.throttleG[i][2])}) | ${pct(o, adj)} |`),
  `| Understeer gradient | – | ${fmt(m.understeerDegPerG)} °/g | ${fmt(GT3_REF.understeerDegPerG)} °/g | ${pct(m.understeerDegPerG, GT3_REF.understeerDegPerG)} |`,
  ...m.rpmPerMs.map(([g, o, r]) => `| Engine rpm per m/s | gear ${g} | ${fmt(o, 1)} | ${fmt(r, 1)} | ${pct(o, r)} |`),
  `| Limiter (endurance trim)¹ | – | ${m.limiterRpm} rpm | ${GT3_REF.limiterRpm} rpm (sprint logs) | ${pct(m.limiterRpm, GT3_REF.limiterRpm)} |`,
  '',
  `¹ The logs are a sprint trim's; the game's GT3 runs the endurance trim (its balance of performance: less torque, a ${m.limiterRpm} rpm limiter, more drag). Full-throttle g is compared as \`verify-gt3-telemetry\` compares it: against the logs × ${BOP_TORQUE.toFixed(3)} (0.985 / 1.04 of the torque), less the endurance bodywork's drag over the sprint car's CD·A of ${SPRINT_CDA} m², with the logs' own value in brackets. Read raw against the logs, the car looks slower than it is; the limiter is the trim's, not a miss.`,
].join('\n');

// ---------------------------------------------------------------------------
// 3. LC26 against its reference data; f12026-car against plausibility bands
// ---------------------------------------------------------------------------

const wideFlat = createFlatTestTrack(40_000, 3000);
/** Best 1 s average lateral g of the LC26 on a slow steer ramp at constant speed (no driver aids) */
function lc26Lateral(vMs: number): number {
  const sim = new F1Physics2026(wideFlat);
  sim.setAssistPreset('pro');
  sim.teleportToDistance(1500, vMs);
  const hist: number[] = [];
  let best = 0;
  const T = 12;
  for (let t = 0; t < T; t += 1 / 120) {
    const throttle = THREE.MathUtils.clamp(0.25 + 0.6 * (vMs - sim.vxMs), 0, 1);
    sim.step(1 / 120, { throttle, analogSteer: Math.min(1, t / T) * Math.min(1, (24 / vMs) ** 1.5) });
    hist.push(Math.abs(sim.telemetry.lateralG));
    if (hist.length > 120) hist.shift();
    if (hist.length === 120) best = Math.max(best, hist.reduce((a, b) => a + b, 0) / 120);
    if (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) > 0.35) break;
  }
  return best;
}
const vfRef = LC26_AI_REFERENCE.lateral.map(([v, a]) => [v * 3.6, a / 9.81] as const);
const vfSim = LC26_AI_REFERENCE.lateral.map(([v]) => [v * 3.6, lc26Lateral(v)] as const);
const vfSeries: ChartSeries[] = [
  { name: 'Simulator', color: 's1', points: vfSim, markers: true },
  { name: 'Reference data', color: 's2', points: vfRef, line: false },
];
const vfChart = chart(
  'lc26-lateral-g',
  lineChart({
    title: 'LC26 sustained lateral g vs speed',
    subtitle: "Simulator (no aids, steer ramp at constant speed) vs the car package's own cornering-limit table",
    x: { min: 80, max: 260, step: 30, label: 'Speed (km/h)' },
    y: { min: 1.6, max: 4.4, step: 0.4, label: 'Lateral acceleration (g)' },
    series: vfSeries,
    description: 'Best one-second lateral acceleration of the LC26 on a slow steering ramp at constant speed, against the cornering-limit table that ships with its reference car data. Downforce makes the limit rise with speed.',
  }),
  seriesCsv('speed_kmh', 'g', vfSeries)
);
const vfGaps = vfSim.map(([, o], i) => ((vfRef[i][1] - o) / vfRef[i][1]) * 100);
const vfGapMin = Math.min(...vfGaps).toFixed(0);
const vfGapMax = Math.max(...vfGaps).toFixed(0);
const vfTable = [
  '| Speed | Simulator | Reference data | Difference |',
  '| --: | --: | --: | --: |',
  ...vfSim.map(([k, o], i) => `| ${fmt(k, 0)} km/h | ${fmt(o)} g | ${fmt(vfRef[i][1])} g | ${pct(o, vfRef[i][1])} |`),
].join('\n');

/** f12026-car: peak lateral g on its CI steer ramp (verify-f12026-car), and 300→100 km/h braking */
function rigidLateral(cfg: CarPhysicsConfig, kmh: number): number {
  const car = new VehiclePhysics({ ground: new FlatGroundQuery(0), config: cfg });
  car.reset(0, 0, 0, kmh / 3.6);
  let maxLat = 0;
  let pedal = 0.3;
  for (let t = 0; t < 8; t += 1 / 120) {
    pedal = THREE.MathUtils.clamp(pedal + (car.telemetry.speedKmh < kmh ? 0.02 : -0.02), 0, 1);
    car.step(1 / 120, { throttle: pedal, brake: 0, steer: -Math.min(1, t / 8) * 0.9 });
    maxLat = Math.max(maxLat, Math.abs(car.telemetry.latG));
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(car.quaternion);
    const lat = new THREE.Vector3(1, 0, 0).applyQuaternion(car.quaternion);
    if (Math.abs(Math.atan2(car.velocity.dot(lat), car.velocity.dot(fwd))) > 0.35) break;
  }
  return maxLat;
}
const f1Lat120 = rigidLateral(F12026_CAR_CONFIG, 120);
const f1Lat240 = rigidLateral(F12026_CAR_CONFIG, 240);
const plausTable = [
  '| Car | Check | Simulator | Accepted range | Source of the range |',
  '| :-- | :-- | --: | :-- | :-- |',
  `| f12026-car | Peak lateral g at 120 km/h | ${fmt(f1Lat120)} g | 2.2–3.8 g | 2026 F1 cars, engineering band |`,
  `| f12026-car | Peak lateral g at 240 km/h | ${fmt(f1Lat240)} g | 3.4–5.5 g | 2026 F1 cars, engineering band |`,
].join('\n');

// ---------------------------------------------------------------------------
// 4. Fixed-step integrator: the same drive at different frame rates
// ---------------------------------------------------------------------------

interface FrameRateCar {
  step(dt: number, i: object): void;
  speed(): number;
  dist(): number;
}
const RATES = [30, 60, 144, 240];
function frameRateRow(label: string, make: () => FrameRateCar) {
  const res = RATES.map((hz) => {
    const car = make();
    for (let i = 0; i < hz * 3; i++) car.step(1 / hz, { throttle: 1, analogSteer: -0.05 });
    return { speed: car.speed(), dist: car.dist() };
  });
  const ref = res[res.length - 1];
  const dv = Math.max(...res.map((r) => Math.abs(r.speed - ref.speed))) * 3.6;
  const ds = Math.max(...res.map((r) => Math.abs(r.dist - ref.dist)));
  return `| ${label} | ${res.map((r) => fmt(r.speed * 3.6, 2)).join(' | ')} | ${fmt(dv, 2)} km/h | ${fmt(ds, 2)} m |`;
}
const track = createFlatTestTrack(20_000, 600);
const standing = (s: { resetToStartGrid(f?: boolean): void }) => s.resetToStartGrid(false);
const integratorTable = [
  '| Car (3 s from a standing start, full throttle, slight steer) | 30 Hz | 60 Hz | 144 Hz | 240 Hz | Largest speed difference | Largest distance difference |',
  '| :-- | --: | --: | --: | --: | --: | --: |',
  frameRateRow('LC26 (km/h)', () => {
    const s = new F1Physics2026(track);
    standing(s);
    return { step: (dt, i) => s.step(dt, i as never), speed: () => s.vxMs, dist: () => s.sMeters };
  }),
  frameRateRow('f12026-car (km/h)', () => {
    const s = new F12026CarSim(track);
    standing(s);
    return { step: (dt, i) => s.step(dt, i as never), speed: () => s.vxMs, dist: () => s.sMeters };
  }),
  frameRateRow('GT3 (km/h)', () => {
    const s = createAmgGt3Sim(track);
    standing(s);
    return { step: (dt, i) => s.step(dt, i as never), speed: () => s.vxMs, dist: () => s.sMeters };
  }),
].join('\n');

// ---------------------------------------------------------------------------
// 5. Where the numbers come from
// ---------------------------------------------------------------------------

const root = path.join(__dirname, '..', '..');
function tagCounts(file: string): Record<string, number> {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const counts: Record<string, number> = {};
  for (const mm of text.matchAll(/\[(mod|setup|derived|assumed|spec|est|motec|ref_[a-z_]+\.ini)\b[^\]]*\]/g)) {
    const k = mm[1].startsWith('ref_') ? 'ref' : mm[1];
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}
const prov = {
  gt3: tagCounts('src/lib/sim/gt3/AmgGt3Config.ts'),
  f1: tagCounts('src/lib/sim/f12026-car/F12026CarConfig.ts'),
  vf: tagCounts('src/lib/sim/lc26-data.ts'),
};
const c = (r: Record<string, number>, ...k: string[]) => k.reduce((s, x) => s + (r[x] ?? 0), 0) || '–';
const provTable = [
  '| Car | Fit to real-car telemetry | Reference car data | Specification | Regulations baseline | Engineering estimate | Derived |',
  '| :-- | --: | --: | --: | --: | --: | --: |',
  `| GT3 (\`AmgGt3Config.ts\`) | ${c(prov.gt3, 'motec')} | – | ${c(prov.gt3, 'spec')} | – | ${c(prov.gt3, 'est')} | ${c(prov.gt3, 'derived')} |`,
  `| f12026-car (\`F12026CarConfig.ts\`) | – | ${c(prov.f1, 'ref')} | ${c(prov.f1, 'spec')} | – | ${c(prov.f1, 'est')} | ${c(prov.f1, 'derived')} |`,
  `| LC26 (\`lc26-data.ts\`) | – | ${c(prov.vf, 'mod', 'setup')} | – | ${c(prov.vf, 'assumed')} | – | ${c(prov.vf, 'derived')} |`,
].join('\n');

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

md.push(
  `# Physics validation`,
  '',
  `> **This report measures the game's earlier physics (V3).** The game has run on V4 since 22 December 2026. A report for V4 comes later.`,
  '',
  `Generated by \`npm run physics:report\` from commit \`${sha}\`. Every number, chart, and CSV on this page is produced directly by LibreCorsa's own tyre functions and 500 Hz rigid-body vehicle step; re-running the script after any physics edit shows exactly what changed.`,
  '',
  `Because not every car has real-world telemetry available, each section states what its numbers are benchmarked against:`,
  '',
  `- **Real-car telemetry:** The Mercedes-AMG GT3 compared against reference GT3 Evo MoTeC logs. This is the only direct comparison against an instrumented race car.`,
  `- **Reference data:** The LC26 compared against the cornering-limit table shipped with its reference car package, verifying that the simulation reproduces its own reference inputs rather than claiming equivalence to a real car.`,
  `- **Plausibility bands:** Engineering ranges expected for a car in that class, enforced in CI on every commit via \`npm run verify\`.`,
  '',
  `## Tyres`,
  '',
  `Steady-state lateral force versus slip angle across four vertical loads. Force rises nearly linearly through small slip angles, peaks, and tapers smoothly as the contact patch transitions into sliding. Higher vertical loads generate more total force but less grip per newton: the load sensitivity that causes weight transfer to reduce net cornering grip. Curves are evaluated at optimum temperature and hot pressure with zero camber on fresh rubber and dry asphalt; in-game, temperature, pressure, camber, wear, graining, and standing water continuously scale this baseline.`,
  '',
  ...fyMd.flatMap((s) => [s, '']),
  muChart,
  '',
  tempChart,
  '',
  tyreTable,
  '',
  `## Mercedes-AMG GT3 against real-car telemetry`,
  '',
  `Reference points come from three runs (~24 minutes) of GT3 Evo MoTeC telemetry logged at Valencia: sustained lateral g by speed, braking deceleration by speed (95th percentile above 60% brake pedal), full-throttle longitudinal acceleration by speed, engine RPM per m/s per gear, and the steady-state understeer gradient. Because these represent fast laps from a real session, they serve as practical lower bounds of the car's envelope. The test harness executes matching manoeuvres on flat ground at sea-level air density without driver aids while matching the slip limits of the real car's ABS and TC (\`scripts/lib/gt3-reference.ts\`). \`verify-gt3-telemetry\` fails CI if any point exits the shaded tolerance band.`,
  '',
  gt3Lat,
  '',
  gt3Brk,
  '',
  gt3Thr,
  '',
  `<sub>${TRIM_NOTE}</sub>`,
  '',
  gt3Table,
  '',
  `## LC26 against its reference data`,
  '',
  `The LC26's tyre, aerodynamic, and chassis parameters originate from a community reference car package, which also includes the cornering-limit table plotted below. The simulator never reads that table: its cornering limits emerge solely from its tyre, aero, and suspension physics.`,
  '',
  `At sea level, the simulator sits ${vfGaps[0].toFixed(0)} % below the table at the lowest speed, where front-axle grip saturates around half lock (additional steering yields no extra force), and runs up to ${(-Math.min(...vfGaps)).toFixed(0)} % above the table at higher speeds where floor ground effect engages at operating ride height. Real 2026 cars pull higher lateral loads at speed (roughly 3.7–4 g from 140 km/h upward based on position traces), so the table serves as a conservative floor rather than a strict target at high speed.`,
  '',
  vfChart,
  '',
  vfTable,
  '',
  `## Plausibility bands`,
  '',
  `Because \`f12026-car\` has no measured telemetry dataset, CI validates it against engineering ranges expected for a 2026-regulation F1 car (matching the ramps tested in \`verify-f12026-car\`).`,
  '',
  plausTable,
  '',
  `## Fixed-step integration`,
  '',
  `Vehicle physics advances in fixed \`2 ms\` steps (\`500 Hz\`), subdivided into four \`0.5 ms\` substeps (\`2 kHz\`) for tyres and suspension. Rendering runs independently at whatever refresh rate your display sustains while physics catches up in whole fixed steps, keeping trajectories consistent across frame rates. The table below compares speed and distance after a three-second standing launch at four display refresh rates against the \`240 Hz\` baseline.`,
  '',
  `Any tiny residual divergence comes from two sources: accumulator remainder (up to one \`2 ms\` step difference at the 3-second cutoff) and driver aids (TC and ABS on \`f12026-car\` and GT3 update per render-frame slice, producing slight timing variation under wheelspin). The underlying vehicle solver remains strictly fixed-step.`,
  '',
  `Note that this verifies frame-rate independence rather than time-step convergence: every column executes the same \`500 Hz\` physics step.`,
  '',
  integratorTable,
  '',
  `## Parameter provenance`,
  '',
  `Every physical constant in the car data files is tagged inline with its origin. These counts are parsed directly from source when the report runs (a single tag may annotate a related group of parameters).`,
  '',
  provTable,
  '',
  `- **Fit to real-car telemetry (\`[motec]\`):** Calibrated until simulator manoeuvres reproduce the Valencia MoTeC benchmarks above.`,
  `- **Reference car data (\`[mod]\`, \`[setup]\`, \`[ref_….ini]\`):** Sourced from community reference car packages (see \`CREDITS.md\`).`,
  `- **Specification (\`[spec]\`):** Published vehicle, powertrain, tyre, and rulebook figures as annotated in source.`,
  `- **Regulations baseline (\`[assumed]\`):** 2026 FIA technical-regulation baseline figures where reference packages lacked data.`,
  `- **Engineering estimate (\`[est]\`) and derived (\`[derived]\`):** Physics-based estimates or quantities computed directly from other tagged values in the same file.`,
  ''
);
write('README.md', md.join('\n'));
console.log(`docs/physics: README.md + ${charts.length} charts (${charts.join(', ')})`);
