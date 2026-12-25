/**
 * Regression suite for lockstep clock stability (#590 / #609):
 *
 * Verifies that under cross-thread `performance.timeOrigin` skew (macOS/Android sleep/suspend),
 * slow devices, severe worker stalls with held-back lockstep frames, prolonged page stalls,
 * and non-monotonic frame deltas, simulated time NEVER runs faster than 1.0x wall-clock time
 * and never loses or multiplies held frame time.
 *
 * Run: npx tsx src/lib/sim/runtime/lockstep-clock-test.ts
 */
import { vehicleModelSpec } from "@/lib/cars/vehicle-models";
import { createSimHost, type SimTransport } from "@/lib/sim/runtime/sim-host";
import { commandTransfer, eventTransfer, SIM_TICK_S, type SimCommand, type SimEvent } from "@/lib/sim/runtime/sim-protocol";
import { SimRuntime } from "@/lib/sim/runtime/sim-runtime";
import { createSharedSimMemory } from "@/lib/sim/runtime/sim-shared";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import { getActiveTrackData } from "@/lib/track-data";
import type { ControlInputs } from "@/types/f1";

let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail = ""): void => {
  if (ok) passed++;
  else failed++;
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
};

const track = getActiveTrackData(1200);
const FRAME_S = 1 / 60;
const DRIVE: Partial<ControlInputs> = { throttle: 0.75, brake: 0, analogSteer: 0.02, steerRim: true };

function setUp(car: SimulatorCar): void {
  car.aiAutopilot = false;
  car.assistPreset = "semi_pro";
  car.gamepadAssistEnabled = false;
  car.autoGearbox = true;
  car.aeroPreset = "balanced";
  car.tireCompound = "medium";
  car.resetToStartGrid(false);
}

const simTimeS = (car: SimulatorCar): number => (car as unknown as { simTimeMs: number }).simTimeMs / 1000;

/**
 * Deterministic lockstep rig with separate page and worker wall clocks, optional worker queueing/busy periods,
 * and simulated `stepBy` execution duration on the worker clock.
 */
function createSkewedRig(opts: {
  /** Worker clock minus page clock (ms): positive when worker `timeOrigin` jumped ahead after sleep/suspend */
  clockSkewMs: number;
  /** Simulated worker CPU time per `inputs` frame (ms) */
  workerStepCostMs?: number;
  shared?: boolean;
}) {
  let pageWallMs = 100_000;
  let workerWallMs = pageWallMs + opts.clockSkewMs;
  const listeners = new Set<(event: SimEvent) => void>();
  const pendingToWorker: SimCommand[] = [];
  const pendingToPage: SimEvent[] = [];
  let workerBusy = false;
  let lastStateWallMs = 0;
  let totalCoastTicks = 0;

  const sharedMemory = opts.shared ? createSharedSimMemory(true) : null;
  const runtime = new SimRuntime(
    (event) => {
      if ((event.type === "state" || event.type === "sabState") && event.wallMs === 0) event.wallMs = workerWallMs;
      if (event.type === "state" || event.type === "sabState") lastStateWallMs = event.wallMs;
      const transfer = eventTransfer(event);
      const sent = transfer ? structuredClone(event, { transfer }) : structuredClone(event);
      pendingToPage.push(sent);
    },
    null,
    { wallNowMs: () => workerWallMs }
  );
  if (sharedMemory) {
    runtime.handle(structuredClone({ type: "shared", words: sharedMemory.words, zeroCopy: true } satisfies SimCommand));
  }

  const transport: SimTransport = {
    shared: sharedMemory?.words ?? null,
    sharedMemory,
    zeroCopy: sharedMemory !== null,
    post(command) {
      const transfer = commandTransfer(command);
      const copy = transfer ? structuredClone(command, { transfer }) : structuredClone(command);
      if (workerBusy) {
        pendingToWorker.push(copy);
      } else {
        runtime.handle(copy);
        if (opts.workerStepCostMs && copy.type === "inputs" && copy.frame) {
          workerWallMs += opts.workerStepCostMs;
        }
      }
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      listeners.clear();
    },
  };

  const host = createSimHost(transport, () => pageWallMs);
  host.lockstep = true;
  const twin = vehicleModelSpec("f12026-car").createSim(track, null);
  const car = host.adopt(twin, "f12026-car");
  setUp(car);

  const deliverToPage = () => {
    const batch = pendingToPage.splice(0);
    for (const ev of batch) for (const l of listeners) l(ev);
  };
  deliverToPage();
  host.endFrame(true);
  deliverToPage();

  const simCar = runtime.simulatedCar!;

  return {
    host,
    car,
    simCar,
    runtime,
    get pageWallMs() {
      return pageWallMs;
    },
    get workerWallMs() {
      return workerWallMs;
    },
    get lastStateWallMs() {
      return lastStateWallMs;
    },
    get totalCoastTicks() {
      return totalCoastTicks;
    },
    setWorkerBusy(busy: boolean) {
      workerBusy = busy;
      if (!busy) {
        const queued = pendingToWorker.splice(0);
        for (const cmd of queued) {
          runtime.handle(cmd);
          if (opts.workerStepCostMs && cmd.type === "inputs" && cmd.frame) {
            workerWallMs += opts.workerStepCostMs;
          }
        }
      }
    },
    /** Advances both clocks by `dtS` while waking `coast()` on the sim-worker schedule */
    advanceWithWorkerWakes(dtS: number) {
      const targetPage = pageWallMs + dtS * 1000;
      const targetWorker = targetPage + opts.clockSkewMs;
      let nextWake = workerWallMs + runtime.nextCoastMs(workerWallMs);
      while (nextWake <= targetWorker + 1e-9) {
        workerWallMs = nextWake;
        if (!workerBusy) {
          const ticks = runtime.coast(workerWallMs);
          totalCoastTicks += ticks;
        }
        const delayMs = runtime.inLockstep && !runtime.coastingNow ? Math.min(250, runtime.nextCoastMs(workerWallMs)) : SIM_TICK_S * 1000;
        nextWake = workerWallMs + Math.max(SIM_TICK_S * 1000, delayMs);
      }
      pageWallMs = targetPage;
      workerWallMs = Math.max(workerWallMs, targetWorker);
    },
    stepPageFrame(dtS: number, inputs: Partial<ControlInputs> = DRIVE) {
      deliverToPage();
      car.step(dtS, inputs);
      host.endFrame(true);
    },
    deliverToPage,
  };
}

console.log("== 1. Cross-thread performance.timeOrigin skew (+5 min and +1 hr) causes zero coast runaway");
for (const skewMs of [300_000, 3_600_000]) {
  const rig = createSkewedRig({ clockSkewMs: skewMs, shared: true });
  const FRAMES = 300; // 5.0 s at 60 Hz
  let minNextCoastMs = Infinity;
  for (let f = 0; f < FRAMES; f++) {
    rig.stepPageFrame(FRAME_S);
    minNextCoastMs = Math.min(minNextCoastMs, rig.runtime.nextCoastMs(rig.workerWallMs));
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  rig.deliverToPage();
  const elapsedWallS = FRAMES * FRAME_S;
  const elapsedSimS = simTimeS(rig.simCar);
  const ratio = elapsedSimS / elapsedWallS;
  check(
    `skew +${skewMs / 1000}s: 0 coast ticks, simulated time is 1.0x wall time`,
    rig.totalCoastTicks === 0 && minNextCoastMs > 20 && Math.abs(elapsedSimS - elapsedWallS) < 0.004 && ratio <= 1.001,
    `sim=${elapsedSimS.toFixed(3)}s wall=${elapsedWallS.toFixed(3)}s ratio=${ratio.toFixed(4)}x coastTicks=${rig.totalCoastTicks} minNextCoast=${minNextCoastMs.toFixed(1)}ms`
  );
  check(
    `skew +${skewMs / 1000}s: state.wallMs remains on page clock (not worker clock)`,
    Math.abs(rig.lastStateWallMs - (rig.pageWallMs - FRAME_S * 1000)) < 1,
    `stateWallMs=${rig.lastStateWallMs.toFixed(1)} pageWallMs=${rig.pageWallMs.toFixed(1)}`
  );
}

console.log("\n== 2. Genuine 120 ms page stall still coasts smoothly under +5 min clock skew");
{
  const rig = createSkewedRig({ clockSkewMs: 300_000, shared: true });
  for (let f = 0; f < 30; f++) {
    rig.stepPageFrame(FRAME_S);
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  const simBeforeStall = simTimeS(rig.simCar);
  const pageBeforeStall = rig.pageWallMs - FRAME_S * 1000;
  // Stall for 120 ms (total gap = FRAME_S + 0.120 s)
  const stallS = 0.12;
  rig.advanceWithWorkerWakes(stallS);
  const coastTicksDuringStall = rig.totalCoastTicks;
  const coastStateWallMs = rig.lastStateWallMs;
  // Late frame arrives carrying the stall time
  const lateDtS = FRAME_S + stallS;
  rig.stepPageFrame(lateDtS);
  rig.deliverToPage();
  const simAfter = simTimeS(rig.simCar);
  const expectedTotalS = 30 * FRAME_S + lateDtS;
  check(
    "coasted during genuine stall despite +5 min skew",
    coastTicksDuringStall >= 15 && coastTicksDuringStall <= 40,
    `${coastTicksDuringStall} ticks, simBefore=${simBeforeStall.toFixed(3)}s`
  );
  check(
    "late frame subtracts coasted time: total simulated time is 1.0x wall time",
    Math.abs(simAfter - expectedTotalS) < 0.004,
    `sim=${simAfter.toFixed(3)}s expected=${expectedTotalS.toFixed(3)}s`
  );
  check(
    "coast state.wallMs stays anchored on page clock",
    coastStateWallMs > pageBeforeStall && coastStateWallMs <= pageBeforeStall + 260,
    `coastStateWallMs=${coastStateWallMs.toFixed(1)} pageBefore=${pageBeforeStall.toFixed(1)}`
  );
}

console.log("\n== 3. Prolonged 2.0 s page stall without hold(true) stops at MAX_CATCH_UP_S (0.25 s)");
{
  const rig = createSkewedRig({ clockSkewMs: 0, shared: true });
  for (let f = 0; f < 30; f++) {
    rig.stepPageFrame(FRAME_S);
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  const simBefore = simTimeS(rig.simCar);
  // 2 full seconds with no lockstep frames and no quiet hold
  rig.advanceWithWorkerWakes(2.0);
  const simStalled = simTimeS(rig.simCar);
  const coastedS = simStalled - simBefore;
  const stillCoasting = rig.runtime.coastingNow;
  const idleDelayMs = rig.runtime.nextCoastMs(rig.workerWallMs);
  // Resuming frame is clamped to MAX_FRAME_CATCH_UP_S = 0.25 s
  rig.stepPageFrame(0.25);
  rig.deliverToPage();
  const simAfter = simTimeS(rig.simCar);
  check(
    "coasting caps at <= 0.25 s and exits coastingNow",
    coastedS > 0.2 && coastedS <= 0.25 + 1e-6 && !stillCoasting && idleDelayMs >= 200,
    `coasted=${coastedS.toFixed(3)}s coastingNow=${stillCoasting} nextCoastMs=${idleDelayMs.toFixed(0)}`
  );
  check(
    "clamped late frame does not double-step coasted time",
    simAfter - simBefore <= 0.254,
    `delta=${(simAfter - simBefore).toFixed(3)}s over 2.0s stall`
  );
}

console.log("\n== 4. Severe worker stalls + held-back lockstep frames + bursts never exceed 1.0x");
{
  const rig = createSkewedRig({ clockSkewMs: 120_000, shared: false });
  const TOTAL_FRAMES = 360; // 6.0 s at 60 Hz
  let wallS = 0;
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    // Severe worker stalls: 100 ms (6 frames), 300 ms (18 frames), 600 ms (36 frames)
    const busy = (f >= 40 && f < 46) || (f >= 120 && f < 138) || (f >= 220 && f < 256);
    rig.setWorkerBusy(busy);
    rig.stepPageFrame(FRAME_S);
    wallS += FRAME_S;
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  rig.setWorkerBusy(false);
  rig.deliverToPage();
  const simS = simTimeS(rig.simCar);
  const held = rig.host.lockstepFrames.held;
  check(
    "severe stalls held frames back, simulated time matches wall time (never > 1.0x, none lost)",
    held > 20 && Math.abs(simS - wallS) < 0.005 && simS <= wallS + 0.005,
    `sim=${simS.toFixed(3)}s wall=${wallS.toFixed(3)}s ratio=${(simS / wallS).toFixed(4)}x held=${held}`
  );
}

console.log("\n== 5. Slow device (worker step 22 ms > 16.7 ms frame) never amplifies past 1.0x");
{
  const rig = createSkewedRig({ clockSkewMs: 0, workerStepCostMs: 22, shared: true });
  const TOTAL_FRAMES = 180; // 3.0 s
  let wallS = 0;
  for (let f = 0; f < TOTAL_FRAMES; f++) {
    rig.stepPageFrame(FRAME_S);
    wallS += FRAME_S;
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  rig.deliverToPage();
  const simS = simTimeS(rig.simCar);
  check(
    "slow worker never triggers coast runaway or > 1.0x speedup",
    rig.totalCoastTicks === 0 && Math.abs(simS - wallS) < 0.005 && simS <= wallS + 0.005,
    `sim=${simS.toFixed(3)}s wall=${wallS.toFixed(3)}s coastTicks=${rig.totalCoastTicks}`
  );
}

console.log("\n== 6. Non-monotonic / negative / NaN dtSeconds safely clamped to 0");
{
  const rig = createSkewedRig({ clockSkewMs: 0, shared: true });
  for (let f = 0; f < 60; f++) {
    rig.stepPageFrame(FRAME_S);
    rig.advanceWithWorkerWakes(FRAME_S);
  }
  const simBefore = simTimeS(rig.simCar);
  rig.stepPageFrame(-0.05);
  rig.stepPageFrame(Number.NaN);
  rig.stepPageFrame(0);
  rig.setWorkerBusy(true);
  // While holding frames, negative/NaN dt must not subtract from heldS
  for (let i = 0; i < 4; i++) rig.stepPageFrame(FRAME_S);
  rig.stepPageFrame(-0.1);
  rig.stepPageFrame(Number.NaN);
  rig.setWorkerBusy(false);
  rig.stepPageFrame(FRAME_S);
  rig.deliverToPage();
  const simAfter = simTimeS(rig.simCar);
  const expectedDelta = 5 * FRAME_S;
  check(
    "negative/NaN dt never corrupts simTimeMs or subtracts from heldS",
    Number.isFinite(simAfter) && Math.abs(simAfter - simBefore - expectedDelta) < 0.005,
    `delta=${(simAfter - simBefore).toFixed(4)}s expected=${expectedDelta.toFixed(4)}s`
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
