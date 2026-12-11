/**
 * The drivers a suite measures a car's braking and launch with, now that the player's driver aids on a car without
 * factory TC or ABS (`pro.tcLevel === 0`, `pro.absLevel === 0`) are deliberately a little slower than a skilled driver
 * (`NON_FACTORY_ABS_PEAK_SHARE`, `F12026CarSim` `NON_FACTORY_TC` / `NON_FACTORY_ABS`):
 *
 * - `thresholdBraker` and `skilledThrottle`: the skilled driver `verify-assist-pace.ts` benchmarks those aids against,
 *   on one pedal. The braker holds the wheel closest to locking at 98 % of its own peak brake slip; the throttle holds
 *   the driven wheels at 99 % of their peak drive slip.
 * - `brakeAsTheAi`: the car's own autopilot told to stop. It brakes on the autopilot's ABS (`autopilotDials`: the car's
 *   table at the presets' levels), which the player's aid calibration doesn't touch, so the braking line the
 *   autopilot plans is checked against the stop the autopilot makes.
 * - `absAgainstThreshold`: the player's ABS against the threshold braker, as `verify-assist-pace.ts` measures it.
 *
 * A check of what the car can do measures it on the AI's ABS or the skilled driver; a check of the aid compares the
 * aid with the skilled driver.
 */
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';

/** The brake pedal of a skilled threshold braker: call it once per step (`dt` s) for the pedal to give */
export function thresholdBraker(): (sim: F12026CarSim, dt: number) => number {
  let pedal = 1;
  let prevWorst = 0;
  return (sim, dt) => {
    const W = sim.vehicle.wheels;
    let worst = 0;
    for (let i = 0; i < 4; i++) {
      worst = Math.max(worst, Math.max(0, -W[i].slipRatio) / Math.max(0.02, W[i].peakBrakeSlipRatio));
    }
    // A little ahead of where the wheel is going, as a foot feels it
    const ahead = worst + ((worst - prevWorst) / dt) * 0.015;
    prevWorst = worst;
    const err = 0.98 - ahead;
    pedal = Math.max(0.05, Math.min(1, pedal + (err < 0 ? 3.5 : 2.5) * err * dt));
    return Math.max(0.05, Math.min(1, pedal + err * 0.35));
  };
}

/**
 * The throttle of a skilled driver pulling away: call it once per step for the pedal to give. Under 40 km/h it reads
 * the driven wheels' slip speed (their slip ratio grows without bound towards rest), above it their slip ratio
 */
export function skilledThrottle(): (sim: F12026CarSim) => number {
  let pedal = 1;
  let prevNorm = 0;
  return (sim) => {
    const W = sim.vehicle.wheels;
    const [dl, dr] = sim.vehicle.drivenWheels;
    const blendMs = 11.1;
    const norm =
      sim.vehicle.speedMs < blendMs
        ? Math.max(
            Math.max(0, W[dl].omega * W[dl].rollingRadius - W[dl].vx),
            Math.max(0, W[dr].omega * W[dr].rollingRadius - W[dr].vx)
          ) /
          (blendMs * Math.max(0.04, 0.5 * (W[dl].peakDriveSlipRatio + W[dr].peakDriveSlipRatio)))
        : Math.max(
            Math.max(0, W[dl].slipRatio) / Math.max(0.04, W[dl].peakDriveSlipRatio),
            Math.max(0, W[dr].slipRatio) / Math.max(0.04, W[dr].peakDriveSlipRatio)
          );
    const lead = norm + (norm - prevNorm) * 2;
    prevNorm = norm;
    pedal = Math.max(0.2, Math.min(1, pedal + (0.99 - lead) * 0.35));
    return pedal;
  };
}

/**
 * Puts the car on its autopilot with a stop ahead: step it with no inputs (`{}`) and it brakes as the AI does, on the
 * semi-pro preset's autopilot ABS, or the assisted preset's with `assisted`
 */
export function brakeAsTheAi(sim: F12026CarSim, assisted = false): void {
  sim.aiAutopilot = true;
  sim.aiSelfRecovery = false;
  sim.aiPaceScale = 1;
  sim.aiAssistedAids = assisted;
  // Under walking pace, over the 0.1 m/s the autopilot reads as waiting on the grid
  sim.aiSpeedCapMs = 0.2;
}

/** Warms every tyre's tread, carcass and core to `tempC`, as `verify-assist-pace.ts` does before its stops */
export function warmTyres(sim: F12026CarSim, tempC = 82): void {
  for (const w of sim.vehicle.wheels) {
    w.surfaceTempC = w.coreTempC = tempC;
    for (let b = 0; b < 3; b++) w.bandTempsC[b] = w.bandCarcassTempsC[b] = w.bandCoreTempsC[b] = tempC;
    w.circumferentialTempsC.fill(tempC);
  }
}

/**
 * The player's ABS against the skilled driver, as `verify-assist-pace.ts` measures it: tyres at 82 °C, a quarter
 * second of cruise at `fromKmh`, then a stop to `toKmh` once on the threshold braker (Pro, no aids) and once on a full
 * pedal with the preset's ABS. Returns both distances (m), the ABS stop over the driver's, and the ABS stop's worst
 * wheel slip ratio and body slip angle (°)
 */
export function absAgainstThreshold(
  make: () => F12026CarSim,
  preset: 'semi_pro' | 'assisted',
  fromKmh: number,
  toKmh: number,
  dt = 1 / 120
): { thresholdM: number; absM: number; ratio: number; absLock: number; absSlipDeg: number } {
  const run = (aid: boolean) => {
    const sim = make();
    sim.assistPreset = aid ? preset : 'pro';
    if (!aid) sim.setLiveTuner({ tcLevel: 0, absLevel: 0 });
    sim.teleportToDistance(1500, fromKmh / 3.6);
    warmTyres(sim);
    let cruise = 0.4;
    for (let t = 0; t < 0.25; t += dt) {
      cruise = Math.max(0, Math.min(1, cruise + (fromKmh / 3.6 - sim.vxMs) * 0.5 * dt));
      sim.step(dt, { throttle: cruise, brake: 0, analogSteer: 0, steerRim: true });
    }
    const pedal = thresholdBraker();
    const s0 = sim.sMeters;
    let lock = 0;
    let slipDeg = 0;
    for (let t = 0; t < 15 && sim.telemetry.speedKmh > toKmh; t += dt) {
      sim.step(dt, { throttle: 0, brake: aid ? 1 : pedal(sim, dt), analogSteer: 0, steerRim: true });
      lock = Math.max(lock, -Math.min(...sim.telemetry.wheelSlipRatios));
      slipDeg = Math.max(slipDeg, (Math.abs(Math.atan2(sim.vyMs, Math.max(1, Math.abs(sim.vxMs)))) * 180) / Math.PI);
    }
    return { dist: sim.sMeters - s0, lock, slipDeg };
  };
  const thr = run(false);
  const abs = run(true);
  return { thresholdM: thr.dist, absM: abs.dist, ratio: abs.dist / thr.dist, absLock: abs.lock, absSlipDeg: abs.slipDeg };
}
