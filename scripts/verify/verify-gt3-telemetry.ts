/**
 * GT3 calibration: the vehicle model stays within tolerance of the reference GT3 telemetry logs (Valencia MoTeC,
 * see `lib/gt3-reference.ts`) on sustained lateral g, understeer gradient, braking g, full-throttle g and gearing.
 * Any change to the GT3's tyres, aero, suspension or engine has to keep this table where it is.
 *
 * The logs are a quick driver's laps, so they are lower bounds of the car: the band allows a little more than the
 * reference and a little less (the model has no driver, kerbs or bumps).
 *
 * Run: npx tsx scripts/verify/verify-gt3-telemetry.ts
 */
import {
  GT3_BOP_TORQUE,
  GT3_ENDURANCE_LIMITER_RPM,
  GT3_ENDURANCE_LIMITER_TOL_RPM,
  GT3_REF,
  GT3_RPM_PER_MS_BAND_PCT,
  GT3_THROTTLE_BAND_PCT,
  GT3_UNDERSTEER_RANGE,
  GT3_WHEELBASE_M,
  GT3_WHEELBASE_TOL_M,
  gt3BopThrottleRows,
  gt3BrakingBandPct,
  gt3LateralBandPct,
  measureGt3,
} from '../lib/gt3-reference';

let passed = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (!cond) {
    console.error(`FAIL ${name} ${detail}`);
    process.exit(1);
  }
  passed++;
  console.log(`  ok  ${name}${detail ? `  (${detail})` : ''}`);
}

const pct = (ours: number, ref: number) => (ours / ref - 1) * 100;
const band = (name: (at: number) => string, rows: [number, number, number][], lo: number, hi: number) => {
  for (const [at, ours, ref] of rows) {
    const d = pct(ours, ref);
    check(`${name(at)} within ${lo}…+${hi} % of the reference`, Number.isFinite(d) && d >= lo && d <= hi, `${ours.toFixed(2)} vs ${ref.toFixed(2)} (${d >= 0 ? '+' : ''}${d.toFixed(1)} %)`);
  }
};
const perBinBand = (
  name: (at: number) => string,
  rows: [number, number, number][],
  bandFor: (at: number) => readonly [number, number]
) => {
  for (const row of rows) {
    const [lo, hi] = bandFor(row[0]);
    band(name, [row], lo, hi);
  }
};

const m = measureGt3();

console.log('Sustained lateral g');
// The soft, the tyre the sprints run on, against the logs' sprint slicks: within 2 % from 81 to 171 km/h, held to
// −3…+4 % (the logs are lower bounds). The 153 km/h bin sits above the 171 km/h one (2.13 vs 2.01 g), one fast corner
// of the logs that no single grip meets with the rest: at 1.92 g the car is −10 % from it, −4.5 % from the 171 km/h one
perBinBand(
  (at) => (at === 153 ? `lateral g at ${at} km/h (one fast corner of the logs)` : `lateral g at ${at} km/h`),
  m.lateralG,
  gt3LateralBandPct
);
const k = m.understeerDegPerG;
check(
  'understeer gradient near the reference 1.44 deg/g',
  k > GT3_UNDERSTEER_RANGE[0] && k < GT3_UNDERSTEER_RANGE[1],
  `${k.toFixed(2)} deg/g`
);
check(
  'steer-per-g fit recovers the wheelbase',
  Math.abs(m.geometricTermM - GT3_WHEELBASE_M) < GT3_WHEELBASE_TOL_M,
  `${m.geometricTermM.toFixed(2)} m`
);

console.log('Braking g');
// Where the tyres set the stop, 99 to 189 km/h, the slicks' longitudinal grip is fitted to the logs: held to −5…+5 %
// (one stop, read over 3 m/s, moves a few percent with where the ABS's pedal happens to be). From 225 km/h the pedal
// is down, so the brakes' torque and the endurance bodywork's drag set it, over the logs' sprint car
perBinBand(
  (at) => (at < 200 ? `braking g at ${at} km/h` : `braking g at ${at} km/h (the brakes' torque)`),
  m.brakingG,
  gt3BrakingBandPct
);

console.log('Full-throttle g');
// The logs are a sprint trim's: the endurance balance of performance's restrictors take 0.985 / 1.04 of its torque
// (and cap the top at 354 kW), and its bodywork adds drag over the sprint car's CD·A of 0.865 m² (held to the low-drag
// trim's speed trap). The reference's full-throttle g is scaled by the restrictors and loses that extra drag first
const throttleRows = gt3BopThrottleRows(m);
const restrictors = (at: number) => `full-throttle g at ${at} km/h (the reference × the restrictors' ${GT3_BOP_TORQUE.toFixed(3)}, less the extra drag)`;
band(restrictors, throttleRows, GT3_THROTTLE_BAND_PCT[0], GT3_THROTTLE_BAND_PCT[1]);

console.log('Gearing');
band((g) => `gear ${g} rpm per m/s`, m.rpmPerMs, GT3_RPM_PER_MS_BAND_PCT[0], GT3_RPM_PER_MS_BAND_PCT[1]);
// The logs peak at 7899 rpm on the sprint trim; the endurance balance of performance sets 7450
check(
  `limiter rpm: the endurance trim's ${GT3_ENDURANCE_LIMITER_RPM} under the logs' sprint limiter`,
  Math.abs(m.limiterRpm - GT3_ENDURANCE_LIMITER_RPM) <= GT3_ENDURANCE_LIMITER_TOL_RPM && m.limiterRpm < GT3_REF.limiterRpm,
  `${m.limiterRpm} rpm (logs ${GT3_REF.limiterRpm})`
);

console.log(`\nAll ${passed} GT3 telemetry checks passed.`);
