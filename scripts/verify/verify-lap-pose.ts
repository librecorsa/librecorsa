/**
 * The lap recording of a car simulated in the worker: its samples are stamped with the telemetry's lap time, so their
 * pose must be the one that telemetry is from (`SimulatorCar.telemetryPose`), not the pose drawn this frame. The drawn
 * pose is carried forward or back to the frame's time (up to 50 ms), and telemetry comes with every other state only;
 * recorded from it, a lap at speed jumped metres between samples and the online board refused it ("Positions imply a
 * speed above 420 km/h").
 *
 * The LC26 drives a lap of RISE Motordrome on autopilot; each step is sent through the worker proxy's view
 * (`CarStateView`) as the worker sends it, and each frame carries the drawn pose by a lead of up to 50 ms either way.
 *
 *   npx tsx scripts/verify/verify-lap-pose.ts
 */
import '../lib/needs-rise';
import { getActiveTrackData } from '../../src/lib/track-data';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { LapRecorder } from '../../src/lib/sim/lap-recorder';
import { lapPhysicsVersion, type LapRecording } from '../../src/lib/sim/lap-types';
import { CarStateView, PAGE_OWNED_TELEMETRY, captureCarState, type CarState } from '../../src/lib/sim/runtime/car-state';
import { createSimHost, type SimTransport } from '../../src/lib/sim/runtime/sim-host';
import { commandTransfer, eventTransfer, SIM_TICK_S, type SimEvent } from '../../src/lib/sim/runtime/sim-protocol';
import { SimRuntime } from '../../src/lib/sim/runtime/sim-runtime';
import { createSharedSimMemory } from '../../src/lib/sim/runtime/sim-shared';
import { checkLap } from '../../cloudflare/api/lap-check';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

const TRACK = 'rwanda_official_short';
const track = getActiveTrackData();
const car = new F1Physics2026(track);
car.aiAutopilot = true;
const view = new CarStateView({ ...car.telemetry });
let state: CarState | undefined;

const recorder = (driverName: string) =>
  new LapRecorder({ trackLengthM: track.totalLengthM, turns: [], trackId: TRACK, vehicle: 'lc26', driverName, driverCode: 'TST' });
const drawn = recorder('Drawn Pose');
const ticked = recorder('Telemetry Pose');
const conditions = { assists: 'pro', compound: 'medium', surface: 'dry', realism: 'full', physicsVersion: lapPhysicsVersion('lc26', TRACK), sim: 'v4', simRev: 1, autopilot: false } as const;

// A seeded spread of render leads, the worst the proxy allows (±50 ms)
let seed = 12345;
const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

let drawnLap: LapRecording | null = null;
let tickedLap: LapRecording | null = null;
let laps = 0;
let maxGapM = 0;
for (let f = 0, sent = 0; f < 60 * 600 && laps < 2; f++) {
  car.step(1 / 60, {});
  // The worker's state, with its telemetry every other time (sim-runtime.ts `report`)
  state = captureCarState(car, state ?? ({ p: [0, 0, 0], q: [0, 0, 0, 1], wheels: [{}, {}, {}, {}] } as unknown as CarState));
  view.apply(state);
  if (sent++ % 2 === 0) {
    const telemetry: Record<string, unknown> = { ...car.telemetry };
    for (const key of PAGE_OWNED_TELEMETRY) delete telemetry[key];
    view.applyTelemetry(telemetry);
  }
  // The frame draws the car carried to its own time
  view.carryForward((random() * 2 - 1) * 0.05);
  maxGapM = Math.max(maxGapM, view.worldPosition.distanceTo(view.telemetryPose.position));
  const a = drawn.update({ telemetry: view.telemetry, position: view.worldPosition, quaternion: view.worldQuaternion, conditions, input: 'keyboard' });
  const b = ticked.update({ telemetry: view.telemetry, position: view.telemetryPose.position, quaternion: view.telemetryPose.quaternion, conditions, input: 'keyboard' });
  if (a) drawnLap = a.recording;
  if (b) {
    laps++;
    // The second lap is a flying one
    if (laps === 2) tickedLap = b.recording;
  }
}

check('a flying lap completed through the worker view', tickedLap !== null && drawnLap !== null);
check('the drawn pose strays from the telemetry pose (the test bites)', maxGapM > 3, `${maxGapM.toFixed(1)} m`);
if (tickedLap && drawnLap) {
  const fromDrawn = checkLap(drawnLap);
  check('recorded from the drawn pose, the board refuses the lap', !fromDrawn.ok && /420 km\/h/.test(fromDrawn.error), fromDrawn.ok ? 'accepted' : fromDrawn.error);
  const fromTicked = checkLap(tickedLap);
  check('recorded from the telemetry pose, the board takes it', fromTicked.ok, fromTicked.ok ? `${tickedLap.lapTimeMs} ms` : fromTicked.error);
  check('both recordings keep the same lap time', tickedLap.lapTimeMs === drawnLap.lapTimeMs, `${tickedLap.lapTimeMs} / ${drawnLap.lapTimeMs}`);
}

// Regression (#510): zero-copy SAB with a free-running 250 Hz worker and a slow (~35 fps, 20–52 ms) main thread.
// `syncShared()` pulls newer SAB snapshots ahead of `onmessage`, and queued `sabState` messages with older telemetry
// arrive mid-backlog; `telemetryPose` and lap telemetry must stay atomically locked to the same worker tick.
{
  const sharedMemory = createSharedSimMemory(true)!;
  const outbox: SimEvent[] = [];
  const listeners = new Set<(e: SimEvent) => void>();
  let wallMs = 1000;
  const runtime = new SimRuntime(
    (e) => {
      const transfer = eventTransfer(e);
      outbox.push(transfer ? structuredClone(e, { transfer }) : structuredClone(e));
    },
    null,
    { wallNowMs: () => wallMs }
  );
  runtime.handle({ type: 'shared', words: sharedMemory.words, zeroCopy: true });
  const deliverAll = () => {
    for (const e of outbox.splice(0)) for (const l of listeners) l(e);
  };
  const deliverOne = () => {
    const e = outbox.shift();
    if (e) for (const l of listeners) l(e);
  };
  const transport: SimTransport = {
    shared: sharedMemory.words,
    sharedMemory,
    zeroCopy: true,
    post: (cmd) => {
      const transfer = commandTransfer(cmd);
      runtime.handle(transfer ? structuredClone(cmd, { transfer }) : structuredClone(cmd));
    },
    listen: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispose: () => listeners.clear(),
  };

  const host = createSimHost(transport, () => wallMs);
  host.lockstep = false;
  const twin = new F1Physics2026(track);
  const remoteCar = host.adopt(twin, 'lc26');
  remoteCar.aiAutopilot = true;
  remoteCar.resetToStartGrid(true);
  deliverAll();
  host.endFrame(true);

  const sabRecorder = recorder('SAB Stalled');
  let sabLap: LapRecording | null = null;
  let sabLaps = 0;
  let maxPoseSkewM = 0;

  for (let frame = 0; frame < 45 * 600 && sabLaps < 2; frame++) {
    // Variable 20–52 ms main-thread frame (~35 fps with frequent >50 ms hitches)
    const frameMs = 20 + Math.floor(random() * 33);
    const wakes = Math.max(1, Math.round(frameMs / (SIM_TICK_S * 1000)));
    for (let w = 0; w < wakes; w++) {
      wallMs += SIM_TICK_S * 1000;
      runtime.advance(SIM_TICK_S);
    }
    // Simulate Chrome delivering only part of the worker's queued `sabState` messages before rAF,
    // leaving older queued `sabState` events arriving after `syncShared()` has already read a newer SAB snapshot
    if (frame % 3 === 0) {
      host.syncShared();
      deliverOne();
    } else if (frame % 3 === 1) {
      deliverOne();
      host.syncShared();
    } else {
      deliverAll();
      host.syncShared();
    }

    remoteCar.step(frameMs / 1000, {});
    const pose = remoteCar.telemetryPose!;
    // Compare against the worker's actual position at the exact tick currently loaded in SAB
    const simCar = runtime.simulatedCar!;
    if (Math.abs(remoteCar.telemetry.currentLapTimeMs - simCar.telemetry.currentLapTimeMs) < 0.01) {
      maxPoseSkewM = Math.max(maxPoseSkewM, pose.position.distanceTo(simCar.worldPosition));
    }
    const done = sabRecorder.update({
      telemetry: remoteCar.telemetry,
      position: pose.position,
      quaternion: pose.quaternion,
      conditions,
      input: 'keyboard',
    });
    host.endFrame(true);
    if (done) {
      sabLaps++;
      if (sabLaps === 2) sabLap = done.recording;
    }
  }
  host.dispose();

  check('SAB free-running flying lap completed under 20–52 ms frame stalls', sabLap !== null);
  check('SAB telemetryPose stays locked to worker pose at matching lap time', maxPoseSkewM < 1e-6, `${maxPoseSkewM.toExponential(2)} m`);
  if (sabLap) {
    const sabChecked = checkLap(sabLap);
    check('SAB stalled-frame lap passes online board plausibility (no >420 km/h)', sabChecked.ok, sabChecked.ok ? `${sabLap.lapTimeMs} ms` : sabChecked.error);
  }
}

if (failures.length) {
  console.error(`\n${failures.length} failing: ${failures.join('; ')}`);
  process.exit(1);
}
console.log('\nAll lap pose checks passed');
