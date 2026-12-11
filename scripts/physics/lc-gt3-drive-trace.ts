/**
 * A driving run of the LC-GT3 on the flat pad for the sound bank's drive preview: idle, a launch and full throttle
 * through the gears to ≈ 260 km/h, a lift and hard braking with the auto box's downshifts, then a second pull from
 * 3rd. Writes `t,rpm,throttle,gear,kmh,shaftRadS,shaftNm` every 10 ms (the driveshafts' mean speed and torque last):
 * Engine Simulator's DriveRecorder drives its engine along it (docs/cars/lc-gt3.md, "Sound") and
 * scripts/audio/render-bank-drive.ts plays a bank along it through the game's player. `--car` runs the same drive in
 * another GT3 (the AMG or the M6, to compare their banks), `--idle` holds the idle that long first (s, default 1.5).
 * `--scenario hairpin` is a second drive on the paddles, to hear the shifts at other revs than the auto box's: a pull to
 * 5th, hard braking into a hairpin with late down-shifts (each as the lower gear lands 500 rpm under the limiter) to
 * 1st, a pull out to 5th, a lift and one down-shift on its own at 56 % of the limiter (4500 rpm in the LC-GT3), then
 * easy braking with lazy down-shifts at 47 % of it (3750 rpm) to 2nd.
 *
 *   npx tsx scripts/physics/lc-gt3-drive-trace.ts [out.csv] [--car lc-gt3|amg-gt3|bmw-m6-gt3] [--idle 1.5]
 *     [--scenario drive|hairpin]
 */
import { writeFileSync } from 'node:fs';
import { AMG_GT3_CONFIG } from '../../src/lib/sim/gt3/AmgGt3Config';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { BMW_M6_GT3_CONFIG } from '../../src/lib/sim/gt3/BmwM6Gt3Config';
import { createBmwM6Gt3Sim } from '../../src/lib/sim/gt3/BmwM6Gt3Sim';
import { LC_GT3_CONFIG } from '../../src/lib/sim/gt3/LcGt3Config';
import { createLcGt3Sim } from '../../src/lib/sim/gt3/LcGt3Sim';
import { createFlatTestTrack } from '../lib/flat-track';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && (i === 0 || !argv[i - 1].startsWith('--')));
const CREATE = { 'lc-gt3': createLcGt3Sim, 'amg-gt3': createAmgGt3Sim, 'bmw-m6-gt3': createBmwM6Gt3Sim } as const;
const GEARBOX = { 'lc-gt3': LC_GT3_CONFIG, 'amg-gt3': AMG_GT3_CONFIG, 'bmw-m6-gt3': BMW_M6_GT3_CONFIG } as const;
const carId = opt('car', 'lc-gt3') as keyof typeof CREATE;
if (!CREATE[carId]) throw new Error(`--car: one of ${Object.keys(CREATE).join(', ')}`);
const IDLE_S = Number(opt('idle', '1.5'));
const SCENARIO = opt('scenario', 'drive');
if (SCENARIO !== 'drive' && SCENARIO !== 'hairpin') throw new Error('--scenario: drive or hairpin');

const DT = 1 / 500;
const car = CREATE[carId](createFlatTestTrack());
car.assistPreset = 'semi_pro';
car.autoGearbox = SCENARIO === 'drive';
car.teleportToDistance(500, 0, 0);

const rows: string[] = ['t,rpm,throttle,gear,kmh,shaftRadS,shaftNm'];
let t = 0;
let next = 0;
// rpm and gear after the step, speed from before it (as the first trace was written)
const record = (throttle: number, kmh: number) => {
  if (t < next) return;
  const tel = car.telemetry;
  rows.push(
    [
      t.toFixed(3),
      tel.rpm.toFixed(0),
      throttle.toFixed(3),
      tel.gear,
      kmh.toFixed(1),
      (tel.driveshaftRadS ?? 0).toFixed(2),
      (tel.driveshaftTorqueNm ?? 0).toFixed(0),
    ].join(',')
  );
  next += 0.01;
};

if (SCENARIO === 'drive') {
  let phase: 'idle' | 'blip' | 'pull' | 'brake' | 'pull2' | 'coast' = 'idle';
  let phaseT = 0;
  while (t < 40 + IDLE_S) {
    const kmh = car.vxMs * 3.6;
    let input: { throttle?: number; brake?: number; analogSteer: number } = { analogSteer: 0 };
    if (phase === 'idle') {
      input = { throttle: 0, brake: 1, analogSteer: 0 };
      if (phaseT > IDLE_S) (phase = 'blip'), (phaseT = 0);
    } else if (phase === 'blip') {
      // Two revs on the brake, then go
      const on = (phaseT > 0.1 && phaseT < 0.45) || (phaseT > 0.9 && phaseT < 1.25);
      input = { throttle: on ? 0.8 : 0, brake: 1, analogSteer: 0 };
      if (phaseT > 1.8) (phase = 'pull'), (phaseT = 0);
    } else if (phase === 'pull') {
      input = { throttle: 1, analogSteer: 0 };
      if (kmh > 262) (phase = 'brake'), (phaseT = 0);
    } else if (phase === 'brake') {
      input = { brake: phaseT < 0.15 ? phaseT / 0.15 : 1, throttle: 0, analogSteer: 0 };
      if (kmh < 95) (phase = 'pull2'), (phaseT = 0);
    } else if (phase === 'pull2') {
      input = { throttle: 1, analogSteer: 0 };
      if (kmh > 215) (phase = 'coast'), (phaseT = 0);
    } else {
      input = { throttle: 0, analogSteer: 0 };
      if (phaseT > 3) break;
    }
    car.step(DT, input);
    t += DT;
    phaseT += DT;
    record(input.throttle ?? 0, kmh);
  }
} else {
  // On the paddles: one press is one step of input with the paddle held, then released
  const { ratios, gears: shift } = GEARBOX[carId].gearbox;
  const redline = shift.redline_rpm;
  const upRpm = shift.upshift_rpm;
  type Phase = 'idle' | 'pull' | 'brake' | 'exit' | 'lift' | 'single' | 'coast' | 'lazy' | 'out';
  let phase: Phase = 'idle';
  let phaseT = 0;
  let sinceShift = 1;
  const go = (p: Phase) => ((phase = p), (phaseT = 0));
  while (t < 75 + IDLE_S) {
    const kmh = car.vxMs * 3.6;
    const tel = car.telemetry;
    const gear = tel.gear;
    const lower = gear > 1 ? (tel.rpm * ratios[gear - 2]) / ratios[gear - 1] : Infinity;
    const input: { throttle?: number; brake?: number; analogSteer: number; shiftUp?: boolean; shiftDown?: boolean } = { analogSteer: 0, throttle: 0 };
    // A paddle press once the last shift is through (the physics' down-shift takes 0.17 s to the clutch home)
    const up = () => {
      if (sinceShift > 0.2) (input.shiftUp = true), (sinceShift = 0);
    };
    const down = () => {
      if (sinceShift > 0.2) (input.shiftDown = true), (sinceShift = 0);
    };
    if (phase === 'idle') {
      input.brake = 1;
      if (gear === 0 && phaseT > 0.2) up();
      if (phaseT > IDLE_S) go('pull');
    } else if (phase === 'pull') {
      // Through the gears to 5th, then on in 5th to 500 rpm under the limiter
      input.throttle = 1;
      if (tel.rpm >= upRpm && gear < 5) up();
      if (gear === 5 && sinceShift > 0.5 && tel.rpm > redline - 500) go('brake');
    } else if (phase === 'brake') {
      // Hard braking into a hairpin, each down-shift as soon as the lower gear lands 500 rpm under the limiter, to 1st
      input.brake = phaseT < 0.15 ? phaseT / 0.15 : 1;
      if (gear > 1 && lower < redline - 500) down();
      if (gear === 1 && sinceShift > 0.6) go('exit');
    } else if (phase === 'exit') {
      input.throttle = 1;
      if (tel.rpm >= upRpm && gear < 5) up();
      if (gear === 5 && tel.rpm > 0.7 * redline) go('lift');
    } else if (phase === 'lift') {
      // Off the throttle in 5th, coasting down to 56 % of the limiter (4500 rpm in the LC-GT3)
      if (tel.rpm < 0.5625 * redline) go('single');
    } else if (phase === 'single') {
      // One down-shift on its own, mid-range, then coasting on
      if (phaseT < 0.05) down();
      if (phaseT > 1.5) go('coast');
    } else if (phase === 'coast') {
      if (phaseT > 1.0) go('lazy');
    } else if (phase === 'lazy') {
      // Easy braking with lazy down-shifts, each as the revs fall to 47 % of the limiter (3750 rpm), to 2nd
      input.brake = 0.4;
      if (gear > 2 && tel.rpm < 0.47 * redline) down();
      if (gear === 2 && sinceShift > 0.8) go('out');
    } else {
      input.throttle = 1;
      if (phaseT > 1.5) break;
    }
    car.step(DT, input);
    t += DT;
    phaseT += DT;
    sinceShift += DT;
    record(input.throttle ?? 0, kmh);
  }
}

const out = positional[0] ?? `${carId}-drive.csv`;
writeFileSync(out, rows.join('\n') + '\n');
console.log(`${rows.length - 1} samples, ${t.toFixed(1)} s -> ${out}`);
