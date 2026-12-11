/**
 * Drives of the MTRacing 496R on the flat pad, for checking its sound bank against its source: what the physics gives
 * the car's sound every 10 ms (`t,rpm,throttle,gear,kmh,shaftRadS,shaftNm`, as lc-gt3-drive-trace.ts writes them, then
 * `brake`, `tcActive` and `tcCut`: the traction control's cut, as CarAudio hands both to the player).
 * scripts/audio/render-bank-drive.ts plays a bank along it through the game's player.
 *
 * - `drive`: idle, two revs on the brake, a launch at full throttle and the auto box's up-shifts through every gear,
 *   3 s in 6th, a lift, hard braking with its down-shifts to 50 km/h, braking to a stop and idle.
 * - `limiter`: on the paddles, a pull in 1st, 2.5 s on the limiter in 2nd, a pull to the limiter in 3rd held 1.5 s, a
 *   lift, one down-shift and a coast.
 * - `preview`: on the paddles, idle, a launch with each up-shift a moment after the revs reach the limiter, to 5th,
 *   3 s in 5th, a 2 s lift, hard braking with a down-shift each time the lower gear lands under 8500 rpm, a stop and idle.
 * - `pit`: the pit limiter at 60 km/h, the pedal flat for 5 s against it, then off and braking to a stop.
 *
 *   npx tsx scripts/physics/mtr-496r-drive-trace.ts [out.csv] [--scenario drive|limiter|pit|preview] [--idle 2] [--aids semi_pro]
 */
import { writeFileSync } from 'node:fs';
import { MTR_496R_CONFIG } from '../../src/lib/sim/proto/Mtr496rConfig';
import { createMtr496rSim } from '../../src/lib/sim/proto/Mtr496rSim';
import { createFlatTestTrack } from '../lib/flat-track';

const argv = process.argv.slice(2);
const opt = (name: string, fallback: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
};
const positional = argv.filter((a, i) => !a.startsWith('--') && (i === 0 || !argv[i - 1].startsWith('--')));
const SCENARIO = opt('scenario', 'drive');
if (!['drive', 'limiter', 'pit', 'preview'].includes(SCENARIO)) throw new Error('--scenario: drive, limiter, pit or preview');
const IDLE_S = Number(opt('idle', '2'));

const DT = 1 / 500;
const car = createMtr496rSim(createFlatTestTrack());
car.assistPreset = opt('aids', 'semi_pro') as typeof car.assistPreset;
car.autoGearbox = SCENARIO !== 'limiter' && SCENARIO !== 'preview';
car.teleportToDistance(500, 0, 0);

const rows: string[] = ['t,rpm,throttle,gear,kmh,shaftRadS,shaftNm,brake,tcActive,tcCut'];
let t = 0;
let next = 0;
// rpm and gear after the step, speed from before it (as lc-gt3-drive-trace.ts writes them)
const record = (throttle: number, brake: number, kmh: number) => {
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
      brake.toFixed(3),
      tel.f12026?.tcActive ? 1 : 0,
      (tel.liveTuner?.tcCutFraction ?? 0).toFixed(3),
    ].join(',')
  );
  next += 0.01;
};

type Input = { throttle: number; brake: number; analogSteer: number; shiftUp?: boolean; shiftDown?: boolean };
const step = (input: Input) => {
  const kmh = car.vxMs * 3.6;
  car.step(DT, input);
  t += DT;
  record(input.throttle, input.brake, kmh);
};

if (SCENARIO === 'drive') {
  let phase: 'idle' | 'blip' | 'pull' | 'lift' | 'brake' | 'stop' | 'idle2' = 'idle';
  let phaseT = 0;
  const go = (p: typeof phase) => ((phase = p), (phaseT = 0));
  while (t < 90) {
    const kmh = car.vxMs * 3.6;
    const input: Input = { throttle: 0, brake: 0, analogSteer: 0 };
    if (phase === 'idle') {
      input.brake = 1;
      if (phaseT > IDLE_S) go('blip');
    } else if (phase === 'blip') {
      const on = (phaseT > 0.1 && phaseT < 0.45) || (phaseT > 0.9 && phaseT < 1.25);
      input.throttle = on ? 0.8 : 0;
      input.brake = 1;
      if (phaseT > 1.8) go('pull');
    } else if (phase === 'pull') {
      // Into 6th (≈ 258 km/h), then 3 s on in it
      input.throttle = 1;
      if (car.telemetry.gear < 6) phaseT = 0;
      else if (phaseT > 3) go('lift');
    } else if (phase === 'lift') {
      if (phaseT > 1.5) go('brake');
    } else if (phase === 'brake') {
      input.brake = phaseT < 0.15 ? phaseT / 0.15 : 1;
      if (kmh < 50) go('stop');
    } else if (phase === 'stop') {
      input.brake = 0.5;
      if (kmh < 0.5) go('idle2');
    } else {
      input.brake = 1;
      if (phaseT > 2) break;
    }
    step(input);
    phaseT += DT;
  }
} else if (SCENARIO === 'limiter') {
  const redline = MTR_496R_CONFIG.gearbox.gears.redline_rpm;
  let phase: 'idle' | 'pull1' | 'hold2' | 'pull3' | 'lift' | 'single' | 'coast' = 'idle';
  let phaseT = 0;
  let sinceShift = 1;
  let atLimiter = 0;
  const go = (p: typeof phase) => ((phase = p), (phaseT = 0), (atLimiter = 0));
  while (t < 60) {
    const tel = car.telemetry;
    const input: Input = { throttle: 0, brake: 0, analogSteer: 0 };
    const up = () => {
      if (sinceShift > 0.3) (input.shiftUp = true), (sinceShift = 0);
    };
    if (phase === 'idle') {
      input.brake = 1;
      if (tel.gear === 0 && phaseT > 0.2) up();
      if (phaseT > IDLE_S) go('pull1');
    } else if (phase === 'pull1') {
      input.throttle = 1;
      if (tel.gear === 1 && tel.rpm > 8850) up();
      if (tel.gear === 2 && sinceShift > 0.3) go('hold2');
    } else if (phase === 'hold2') {
      input.throttle = 1;
      if (tel.rpm > redline - 150) atLimiter += DT;
      if (atLimiter > 2.5) {
        up();
        go('pull3');
      }
    } else if (phase === 'pull3') {
      input.throttle = 1;
      if (tel.rpm > redline - 150) atLimiter += DT;
      if (atLimiter > 1.5) go('lift');
    } else if (phase === 'lift') {
      if (tel.rpm < 0.6 * redline) go('single');
    } else if (phase === 'single') {
      if (phaseT < 0.05 && sinceShift > 0.3) (input.shiftDown = true), (sinceShift = 0);
      if (phaseT > 1.5) go('coast');
    } else {
      if (phaseT > 1.5) break;
    }
    step(input);
    phaseT += DT;
    sinceShift += DT;
  }
} else if (SCENARIO === 'preview') {
  // On the paddles: each up-shift 0.25 s after the revs reach the limiter, to 5th; 3 s in 5th, a lift, then hard braking with a
  // down-shift each time the lower gear lands under 8500 rpm, to a stop
  const { ratios, gears } = MTR_496R_CONFIG.gearbox;
  const redline = gears.redline_rpm;
  let phase: 'idle' | 'pull' | 'lift' | 'brake' | 'stop' | 'idle2' = 'idle';
  let phaseT = 0;
  let sinceShift = 1;
  let atLimiter = 0;
  const go = (p: typeof phase) => ((phase = p), (phaseT = 0));
  while (t < 60) {
    const tel = car.telemetry;
    const kmh = car.vxMs * 3.6;
    const gear = tel.gear;
    const lower = gear > 1 ? (tel.rpm * ratios[gear - 2]) / ratios[gear - 1] : Infinity;
    const input: Input = { throttle: 0, brake: 0, analogSteer: 0 };
    if (phase === 'idle') {
      input.brake = 1;
      if (gear === 0 && phaseT > 0.2 && sinceShift > 0.3) (input.shiftUp = true), (sinceShift = 0);
      if (phaseT > IDLE_S) go('pull');
    } else if (phase === 'pull') {
      input.throttle = 1;
      atLimiter = tel.rpm > redline - 150 ? atLimiter + DT : atLimiter;
      if (gear < 5 && atLimiter > 0.25 && sinceShift > 0.3) (input.shiftUp = true), (sinceShift = 0), (atLimiter = 0);
      // (5th tops out under the limiter: 3 s in it)
      if (gear === 5 && sinceShift > 3) go('lift');
    } else if (phase === 'lift') {
      if (phaseT > 2) go('brake');
    } else if (phase === 'brake') {
      input.brake = phaseT < 0.15 ? phaseT / 0.15 : 1;
      if (gear > 1 && lower < 8500 && sinceShift > 0.3) (input.shiftDown = true), (sinceShift = 0);
      if (kmh < 40) go('stop');
    } else if (phase === 'stop') {
      input.brake = 0.5;
      if (kmh < 0.5) go('idle2');
    } else {
      input.brake = 1;
      if (phaseT > 3) break;
    }
    step(input);
    phaseT += DT;
    sinceShift += DT;
  }
} else {
  car.speedLimiterMs = 60 / 3.6;
  let phase: 'idle' | 'pull' | 'hold' | 'brake' | 'idle2' = 'idle';
  let phaseT = 0;
  const go = (p: typeof phase) => ((phase = p), (phaseT = 0));
  while (t < 40) {
    const kmh = car.vxMs * 3.6;
    const input: Input = { throttle: 0, brake: 0, analogSteer: 0 };
    if (phase === 'idle') {
      input.brake = 1;
      if (phaseT > IDLE_S) go('pull');
    } else if (phase === 'pull') {
      input.throttle = 1;
      if (kmh > 55) go('hold');
    } else if (phase === 'hold') {
      input.throttle = 1;
      if (phaseT > 5) go('brake');
    } else if (phase === 'brake') {
      input.brake = 0.6;
      if (kmh < 0.5) go('idle2');
    } else {
      input.brake = 1;
      if (phaseT > 1.5) break;
    }
    step(input);
    phaseT += DT;
  }
}

const out = positional[0] ?? `mtr-496r-${SCENARIO}.csv`;
writeFileSync(out, rows.join('\n') + '\n');
console.log(`${rows.length - 1} samples, ${t.toFixed(1)} s -> ${out}`);
