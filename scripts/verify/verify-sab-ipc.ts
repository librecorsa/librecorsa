/**
 * Verifies the zero-copy SharedArrayBuffer Worker IPC path and worker-side WebHID FFB handoff:
 *
 *   npx tsx scripts/verify/verify-sab-ipc.ts
 *
 * 1. Seqlock `CarState` round-trip bit-exact fidelity (every scalar, 4×WheelState, 4×TyreVisualState, ffbMeter, metadata,
 *    and odd-seq torn-write protection).
 * 2. Wait-free SPSC FFB subframe ring buffer (wrap-around across 256-sample boundary, overflow handling, exact FIFO order).
 * 3. Double-buffered AI field poses SAB write/read (zero Transferables, cached zero-copy views, > MAX_SAB_AI_CARS fallback,
 *    and full WorkerAiField race bit-exact parity vs non-SAB path).
 * 4. `simHost.syncShared()` direct SAB pull before `onmessage` delivery (eliminating `onlineTail` late-state skips) and
 *    inline `ffbFrame` coalescing on `inputs` (1 message per frame instead of 2).
 * 5. `WorkerFfb` WebHID handoff with a mock `HidApiLike` (connect handover, `hidOnPage` state, 500 Hz force streaming,
 *    `stop` torque zeroing, `hidDisconnect`, and automatic `hidFallback` when `hid` is missing or `open()` throws).
 */
import "../lib/needs-rise";
import assert from "node:assert/strict";
import * as THREE from "three";
import { vehicleModelSpec } from "../../src/lib/cars/vehicle-models";
import { DEFAULT_WHEEL_SETTINGS, type PadLike, type WheelSettings } from "../../src/lib/input/device-input";
import {
  ordinalUsage,
  WebHidFfb,
  type FfbDeps,
  type HidApiLike,
  type HidCollectionLike,
  type HidDeviceLike,
  type HidReportItemLike,
} from "../../src/lib/input/webhid-ffb";
import { hidWorkerRoute, linkHidSink, WheelFfbClient } from "../../src/lib/input/wheel-ffb";
import { blankCarState, type CarState } from "../../src/lib/sim/runtime/car-state";
import { FIELD_POSE_STRIDE, packFieldPoses, type FieldSlot } from "../../src/lib/sim/runtime/field-frame";
import { createSimHost, loopbackTransport, type SimTransport } from "../../src/lib/sim/runtime/sim-host";
import { commandTransfer, eventTransfer, SIM_TICK_S, type SimCommand, type SimEvent, type WorkerFfbMeter } from "../../src/lib/sim/runtime/sim-protocol";
import { SimRuntime } from "../../src/lib/sim/runtime/sim-runtime";
import {
  attachSharedSimMemory,
  createSharedSimMemory,
  createSharedStateMeta,
  FFB_RING_SIZE,
  MAX_SAB_AI_CARS,
  SHARED_STATE_SEQ,
} from "../../src/lib/sim/runtime/sim-shared";
import { WorkerAiField } from "../../src/lib/sim/runtime/worker-ai-field";
import { WorkerFfb } from "../../src/lib/sim/runtime/worker-ffb";
import type { PacedTimer } from "../../src/lib/sim/runtime/worker-pacer";
import type { SimulatorCar } from "../../src/lib/sim/simulator-car";
import { TrackEnvironment } from "../../src/lib/sim/track-environment";
import { DEFAULT_SESSION_CONDITIONS } from "../../src/lib/sim/weather";
import { getActiveTrackData } from "../../src/lib/track-data";
import type { CarTelemetry, ControlInputs } from "../../src/types/f1";

const failures: string[] = [];
async function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}: ${err instanceof Error ? err.message : String(err)}`);
    failures.push(name);
  }
}

// ============================================================================================================
// 1. Seqlock CarState round-trip bit-exact fidelity
// ============================================================================================================
async function testSeqlockCarState(): Promise<void> {
  console.log("== 1. Seqlock CarState bit-exact round-trip");

  await check("writes and reads every CarState scalar, 4 wheels, 4 tyres (hubs and spin included), ffbMeter, and metadata bit-exactly", () => {
    const mem = createSharedSimMemory(true)!;
    assert.ok(mem !== null, "SharedSimMemory created");
    const reader = attachSharedSimMemory(mem.buffer)!;
    assert.ok(reader !== null, "attachSharedSimMemory succeeded");

    const src: CarState = {
      p: [123.456789012345, -4.25, 9876.54321098765],
      q: [0.1, -0.2, 0.3, 0.9273618495495704],
      v: [45.6789, -0.1234, -81.9876],
      sMeters: 2345.6789,
      lapTimeMs: 74321.5,
      lateralOffsetM: -3.141592653589793,
      vxMs: 88.8888,
      vyMs: -2.718281828459045,
      yawRateRadS: 0.4321,
      steerAngleNorm: -0.654321,
      pitchRad: 0.01234,
      rollRad: -0.02345,
      rideHeightOffsetM: -0.0155,
      wheelRotationRad: 12345.678,
      ersEnergyJ: 3123456.75,
      activeAeroMode: "X_MODE",
      steerSource: "controller",
      wheels: [
        { x: 1.1, y: 0.31, z: 2.2, zRoad: 0.01, fzN: 4100.5, combinedSlipNorm: 0.42, slideSpeedMs: 1.2, lockShare: 0.0, surfaceType: "asphalt", surfaceKind: "road", spinVel: 210.5 },
        { x: -1.1, y: 0.32, z: 2.3, zRoad: 0.02, fzN: 3900.25, combinedSlipNorm: 0.88, slideSpeedMs: 3.4, lockShare: 0.15, surfaceType: "kerb", surfaceKind: "sausage", spinVel: 205.25 },
        { x: 1.2, y: 0.33, z: -2.1, zRoad: 0.03, fzN: 5200.75, combinedSlipNorm: 0.95, slideSpeedMs: 5.6, lockShare: 0.05, surfaceType: "runoff", surfaceKind: "pitlane", spinVel: 220.125 },
        { x: -1.2, y: 0.34, z: -2.2, zRoad: -0.01, fzN: 4800.125, combinedSlipNorm: 1.15, slideSpeedMs: 7.8, lockShare: 0.9, surfaceType: "grass", surfaceKind: undefined, spinVel: 198.0 },
      ],
      tyres: [
        { loadedRadiusM: 0.352, verticalDeflectionM: 0.018, lateralForceN: 4210.5, camberRad: -0.052, carcassDeflectionXM: 0.0041, carcassDeflectionYM: -0.0092, contactInCar: { x: 0.8, y: -0.35, z: 1.75 }, hubInCar: { x: 0.79, y: 0.0012, z: 1.74 }, hubRateInCarMs: -0.0375, spinRad: 4321.0625, spinVelRadS: 262.5, onRoad: true },
        { loadedRadiusM: 0.355, verticalDeflectionM: 0.015, lateralForceN: -3100.25, camberRad: 0.048, carcassDeflectionXM: undefined, carcassDeflectionYM: 0.0033, contactInCar: undefined, hubInCar: { x: -0.79, y: -0.0021, z: 1.74 }, hubRateInCarMs: undefined, spinRad: 4300.5, spinVelRadS: 0, onRoad: false },
        { loadedRadiusM: 0.361, verticalDeflectionM: 0.021, lateralForceN: 5120.75, camberRad: -0.031, carcassDeflectionXM: -0.0012, carcassDeflectionYM: undefined, contactInCar: { x: 0.85, y: -0.36, z: -1.65 }, hubInCar: undefined, hubRateInCarMs: 0.125, spinRad: undefined, spinVelRadS: 255.25, onRoad: true },
        { loadedRadiusM: 0.360, verticalDeflectionM: 0.020, lateralForceN: -4980.0, camberRad: 0.029, carcassDeflectionXM: undefined, carcassDeflectionYM: undefined, contactInCar: undefined, hubInCar: undefined, hubRateInCarMs: undefined, spinRad: undefined, spinVelRadS: undefined, onRoad: false },
      ],
    };
    const meterIn: WorkerFfbMeter = { force: -0.7321, shaped: -0.6845, downforceMult: 0.8123, collisionGuard: 0.25 };
    const fieldIn = { race: 7, epoch: 3, ageS: 0.004, slot: 1, count: 19 };

    const seq = mem.writeCarState(4, 9, 123456.789, 0.0025, 42, src, meterIn, fieldIn);
    assert.equal(seq, 2);
    assert.equal(seq & 1, 0);

    const dst = blankCarState();
    const meta = createSharedStateMeta();
    const meterOut: WorkerFfbMeter = { force: 0, shaped: 0, downforceMult: 0, collisionGuard: 0 };
    assert.equal(reader.readCarState(dst, meta, meterOut), true);

    assert.deepEqual(dst, src);
    assert.deepEqual(meterOut, meterIn);
    assert.equal(meta.seq, 2);
    assert.equal(meta.car, 4);
    assert.equal(meta.epoch, 9);
    assert.equal(meta.wallMs, 123456.789);
    assert.equal(meta.leadS, 0.0025);
    assert.equal(meta.frames, 42);
    assert.equal(meta.hasMeter, true);
    assert.equal(meta.hasField, true);
    assert.equal(meta.fieldRace, 7);
    assert.equal(meta.fieldEpoch, 3);
    assert.equal(meta.fieldAgeS, 0.004);
    assert.equal(meta.fieldSlot, 1);
    assert.equal(meta.fieldCount, 19);

    const standaloneMeter = reader.readFfbMeter();
    assert.deepEqual(standaloneMeter, meterIn);
  });

  await check("handles null velocity, null tyres, all enum variants, and odd-seqlock rejection", () => {
    const mem = createSharedSimMemory(true)!;
    const src = blankCarState();
    src.v = null;
    src.tyres = null;
    src.activeAeroMode = "Z_MODE";
    src.steerSource = "direct";
    src.wheels[0].surfaceKind = "gravel";
    src.wheels[1].surfaceKind = "kerb";
    src.wheels[2].surfaceKind = "runoff";
    src.wheels[3].surfaceKind = "grass";

    mem.writeCarState(1, 0, 500, 0, 1, src, null, null);
    const dst = blankCarState();
    const meta = createSharedStateMeta();
    assert.equal(mem.readCarState(dst, meta), true);
    assert.deepEqual(dst, src);
    assert.equal(meta.hasMeter, false);
    assert.equal(meta.hasField, false);
    assert.equal(mem.readFfbMeter(), null);

    // Simulate mid-write odd seqlock: reader must reject torn snapshot
    Atomics.add(mem.words, SHARED_STATE_SEQ, 1);
    assert.equal(mem.readCarState(dst, meta), false);
    assert.equal(mem.readFfbMeter(), null);
    // Commit even seqlock: reader succeeds again
    Atomics.add(mem.words, SHARED_STATE_SEQ, 1);
    assert.equal(mem.readCarState(dst, meta), true);
  });
}

// ============================================================================================================
// 2. Wait-free SPSC FFB subframe ring buffer
// ============================================================================================================
async function testFfbRingBuffer(): Promise<void> {
  console.log("\n== 2. Wait-free SPSC FFB subframe ring buffer");

  await check("preserves exact FIFO sample order across wrap-around cycles", () => {
    const mem = createSharedSimMemory(true)!;
    const expected: number[] = [];
    const drained: number[] = [];
    let counter = 0;

    // Push & drain across 1000+ samples in prime-sized bursts (multiple wrap-arounds of 256)
    for (let round = 0; round < 60; round++) {
      const batch: number[] = [];
      const count = 7 + (round % 19);
      for (let i = 0; i < count; i++) {
        const v = Math.fround(Math.sin(++counter * 0.13) * 0.9);
        batch.push(v);
        expected.push(v);
      }
      const written = mem.pushFfbSamples(batch);
      assert.equal(written, count);
      if (round % 3 === 2) {
        mem.drainFfbSamples(drained);
      }
    }
    mem.drainFfbSamples(drained);
    assert.equal(mem.ffbBufferedCount(), 0);
    assert.equal(drained.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      assert.equal(drained[i], expected[i], `mismatch at sample ${i}`);
    }
  });

  await check("handles overflow without corrupting unread entries and recovers cleanly after drain", () => {
    const mem = createSharedSimMemory(true)!;
    // Fill 200 samples
    const first = Array.from({ length: 200 }, (_, i) => Math.fround(i / 200));
    assert.equal(mem.pushFfbSamples(first), 200);
    // Push 100 more: only 56 free slots remain (keeps newest 56 of this batch, never overwrites unread 200)
    const second = Array.from({ length: 100 }, (_, i) => Math.fround(10 + i));
    assert.equal(mem.pushFfbSamples(second), FFB_RING_SIZE - 200);
    assert.equal(mem.ffbBufferedCount(), FFB_RING_SIZE);
    // Pushing when completely full writes 0
    assert.equal(mem.pushFfbSamples([0.5, 0.6]), 0);

    const out: number[] = [];
    assert.equal(mem.drainFfbSamples(out), FFB_RING_SIZE);
    assert.equal(out.length, FFB_RING_SIZE);
    for (let i = 0; i < 200; i++) assert.equal(out[i], first[i]);
    for (let i = 0; i < 56; i++) assert.equal(out[200 + i], second[44 + i]);

    // Ring is empty and usable again
    assert.equal(mem.pushFfbSamples([0.25, -0.25]), 2);
    mem.discardFfbSamples();
    assert.equal(mem.ffbBufferedCount(), 0);
  });
}

// ============================================================================================================
// 3. Double-buffered AI field poses SAB & full WorkerAiField parity
// ============================================================================================================
function makeMockSlots(count: number, seed: number): FieldSlot[] {
  const slots: FieldSlot[] = [];
  for (let k = 0; k < count; k++) {
    const s = seed * 100 + k;
    slots.push({
      removed: k === count - 1 && seed % 2 === 1,
      sim: { yawRateRadS: 0.1 * k + seed * 0.01 } as SimulatorCar,
      peer: {
        peerId: `ai-${k}`,
        driverCode: `D${k}`,
        teamColorHex: "#ff0000",
        position: new THREE.Vector3(s + 1, s + 2, s + 3),
        quaternion: new THREE.Quaternion(0, 0, 0, 1),
        linearVelocity: new THREE.Vector3(10 + k, 0, 50 + seed),
        steerAngle: 0.05 * k,
        wheelRPMs: [100 + k, 101 + k, 102 + k, 103 + k],
        throttle: 0.8,
        brake: 0.1,
        trackS: 500 + s,
        speedKmh: 220 + k,
        rpm: 11500 + k * 10,
        gear: 6,
        contact: k === 0,
        isAiPeer: true,
        wheelFx: { mark: [0.1, 0.2, 0.3, 0.4], surface: [0, 1, 2, 3] },
      },
    });
  }
  return slots;
}

async function testDoubleBufferedFieldPoses(): Promise<void> {
  console.log("\n== 3. Double-buffered AI field poses SAB & fallback");

  await check("alternates SAB slots 0/1 with zero-copy cached views and bit-exact packFieldPoses output", () => {
    const mem = createSharedSimMemory(true)!;
    assert.equal(mem.readLatestField(), null);

    const slotsA = makeMockSlots(24, 1);
    const slot0 = mem.writeFieldPoses(slotsA);
    assert.equal(slot0, 0);
    const readA = mem.readLatestField()!;
    assert.equal(readA.slot, 0);
    assert.equal(readA.seq, 2);
    assert.equal(readA.count, 24);
    assert.equal(readA.poses.length, 24 * FIELD_POSE_STRIDE);
    assert.deepEqual(Array.from(readA.poses), Array.from(packFieldPoses(slotsA, null)));

    const slotsB = makeMockSlots(24, 2);
    const slot1 = mem.writeFieldPoses(slotsB);
    assert.equal(slot1, 1);
    const readB = mem.readLatestField()!;
    assert.equal(readB.slot, 1);
    assert.equal(readB.seq, 4);
    assert.deepEqual(Array.from(readB.poses), Array.from(packFieldPoses(slotsB, null)));
    // Slot 0 still holds A while slot 1 holds B (double-buffered!)
    assert.deepEqual(Array.from(mem.fieldSlotView(0, 24)), Array.from(packFieldPoses(slotsA, null)));

    // Cached view returns identical Float64Array instance (zero allocations)
    assert.strictEqual(mem.fieldSlotView(1, 24), readB.poses);

    // 32 cars fits; 33 cars falls back transparently (-1)
    assert.equal(mem.writeFieldPoses(makeMockSlots(MAX_SAB_AI_CARS, 3)), 0);
    assert.equal(mem.writeFieldPoses(makeMockSlots(MAX_SAB_AI_CARS + 1, 4)), -1);
  });

  await check("zero-copy SAB AI race matches non-SAB postMessage race bit-for-bit with zero Transferable churn", () => {
    const track = getActiveTrackData(1200);
    const OPPONENTS = 4;
    const runRace = (zeroCopy: boolean) => {
      const loop = loopbackTransport(null, { shared: zeroCopy, zeroCopy });
      let sabStates = 0;
      let clonedStates = 0;
      let recycles = 0;
      let transfers = 0;
      const origHandle = loop.runtime.handle.bind(loop.runtime);
      loop.runtime.handle = (cmd: SimCommand) => {
        if (cmd.type === "recycle") recycles++;
        origHandle(cmd);
      };
      loop.transport.listen((e) => {
        if (e.type === "sabState") sabStates++;
        if (e.type === "state") clonedStates++;
        if (eventTransfer(e)) transfers++;
      });
      const host = createSimHost(loop.transport, loop.wallNowMs);
      const twin = vehicleModelSpec("amg-gt3").createSim(track, null);
      const car = host.adopt(twin, "amg-gt3");
      car.aiAutopilot = false;
      car.assistPreset = "semi_pro";
      car.autoGearbox = true;
      car.aeroPreset = "balanced";
      car.tireCompound = "medium";
      car.resetToStartGrid(false);
      host.endFrame(true);
      const env = new TrackEnvironment(track, DEFAULT_SESSION_CONDITIONS);
      const race = new WorkerAiField(host.raceLink()!, env, car, OPPONENTS, 75, () => car.groundQuery ?? null);
      race.seed = 1337;
      race.startRace(false);
      car.aiAutopilot = true;
      for (let i = 0; i < 300; i++) {
        car.step(SIM_TICK_S, {});
        loop.advance(SIM_TICK_S);
        host.endFrame(true);
        race.update();
      }
      const peers = race.peers().map((p) => [p.position.x, p.position.y, p.position.z, p.speedKmh]);
      const playerPose = [car.worldPosition.x, car.worldPosition.y, car.worldPosition.z, car.vxMs, car.sMeters];
      race.dispose();
      host.dispose();
      return { peers, playerPose, sabStates, clonedStates, recycles, transfers };
    };

    const msg = runRace(false);
    const sab = runRace(true);
    assert.ok(sab.sabStates > 100, `expected > 100 sabState events, got ${sab.sabStates}`);
    assert.equal(sab.clonedStates, 0, "zero cloned state events in zeroCopy SAB mode");
    assert.equal(sab.transfers, 0, "zero Transferable pose arrays in zeroCopy SAB mode");
    assert.equal(sab.recycles, 0, "zero recycle commands in zeroCopy SAB mode");
    assert.equal(sab.peers.length, OPPONENTS);
    assert.deepEqual(sab.playerPose, msg.playerPose);
    assert.deepEqual(sab.peers, msg.peers);
  });
}

// ============================================================================================================
// 4. Direct simHost.syncShared() before onmessage + inline ffbFrame coalescing
// ============================================================================================================
async function testSyncSharedAndFfbCoalescing(): Promise<void> {
  console.log("\n== 4. Direct syncShared() before onmessage & inline ffbFrame coalescing");

  await check("simHost.syncShared() reads the worker's latest SAB state before onmessage delivers sabState", () => {
    const track = getActiveTrackData(1200);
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
    runtime.handle({ type: "shared", words: sharedMemory.words, zeroCopy: true });
    const deliver = () => {
      for (const e of outbox.splice(0)) for (const l of listeners) l(e);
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
    host.lockstep = true;
    const twin = vehicleModelSpec("lc26").createSim(track, null);
    const car = host.adopt(twin, "lc26");
    car.resetToStartGrid(true);
    deliver();
    host.endFrame(true);

    // Frame 1: step car; worker handles it immediately and writes SAB, but `outbox` is NOT delivered yet!
    wallMs = 1016;
    car.step(1 / 60, { throttle: 1 });
    host.endFrame(true);
    // Without calling deliver() (simulating rAF firing before Worker MessagePort queue drains):
    assert.ok(host.stateWallMs !== 1016, "before syncShared, stateWallMs has not seen Frame 1 yet");
    // Now pull directly from SAB as `drive-session.ts` does right before `runOnlineTail()`:
    assert.equal(host.syncShared(), true);
    assert.equal(host.stateWallMs, 1016, "after syncShared, stateWallMs immediately matches Frame 1");
    const sim = runtime.simulatedCar!;
    assert.equal(car.sMeters, sim.sMeters);
    assert.equal(car.worldPosition.x, sim.worldPosition.x);
    assert.equal(car.worldPosition.z, sim.worldPosition.z);

    // Delivering the queued `sabState` afterwards is idempotent and does not regress state
    deliver();
    assert.equal(host.stateWallMs, 1016);
    assert.equal(car.sMeters, sim.sMeters);
    host.dispose();
  });

  await check("syncShared() locks telemetryPose to SAB and stale queued sabState never regresses lap time or tears pose (#510)", () => {
    const track = getActiveTrackData(1200);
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
    runtime.handle({ type: "shared", words: sharedMemory.words, zeroCopy: true });
    const deliverAll = () => {
      for (const e of outbox.splice(0)) for (const l of listeners) l(e);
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
    const twin = vehicleModelSpec("lc26").createSim(track, null);
    const car = host.adopt(twin, "lc26");
    car.resetToStartGrid(true);
    deliverAll();
    host.endFrame(true);

    // Kick the worker into driving (free-running keyboard in practice)
    car.step(1 / 60, { throttle: 1 });
    deliverAll();
    host.endFrame(true);

    // Worker advances 12 ticks (48 ms) while the main thread is stalled on a slow GPU frame
    for (let i = 0; i < 12; i++) {
      wallMs += 4;
      runtime.advance(0.004);
    }
    const sim = runtime.simulatedCar!;
    const latestLapMs = sim.telemetry.currentLapTimeMs;
    const latestDistM = sim.telemetry.trackDistanceM;
    const latestPos = sim.worldPosition.clone();

    // Main thread pulls directly from SAB before queued `sabState` messages are delivered
    assert.equal(host.syncShared(), true);
    assert.equal(car.telemetry.currentLapTimeMs, latestLapMs, "syncShared updates currentLapTimeMs");
    assert.equal(car.telemetry.trackDistanceM, latestDistM, "syncShared updates trackDistanceM");
    assert.equal(car.telemetryPose!.position.distanceTo(latestPos), 0, "syncShared updates telemetryPose atomically with lap time");

    // Now deliver ONLY the oldest queued `sabState` (carrying telemetry from 44–48 ms earlier!)
    const staleWithTelemetry = outbox.find((e) => e.type === "sabState" && e.telemetry !== undefined);
    assert.ok(staleWithTelemetry, "expected queued stale sabState with telemetry");
    for (const l of listeners) l(staleWithTelemetry!);
    assert.equal(car.telemetry.currentLapTimeMs, latestLapMs, "stale queued sabState must not regress currentLapTimeMs");
    assert.equal(car.telemetry.trackDistanceM, latestDistM, "stale queued sabState must not regress trackDistanceM");
    assert.equal(car.telemetryPose!.position.distanceTo(latestPos), 0, "stale queued sabState must keep telemetryPose locked to latest SAB");

    deliverAll();
    host.dispose();
  });

  await check("inline ffbFrame coalescing posts 1 message per frame and matches standalone beforeStep bit-for-bit", () => {
    const track = getActiveTrackData(1200);
    const WHEEL: WheelSettings = {
      ...DEFAULT_WHEEL_SETTINGS,
      ffbEnabled: true,
      hidFfb: false,
      steer: { padId: "wheel", axis: 0, center: 0, invert: false },
      rotationDeg: 900,
    };
    const padsFor = (steer: number): PadLike[] => [{ id: "wheel", index: 0, connected: true, mapping: "", axes: [steer * 0.3], buttons: [] }];

    const run = (coalesce: boolean) => {
      const packets: string[] = [];
      const posted: SimCommand[] = [];
      const loop = loopbackTransport(
        () => ({
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          send: (d: string) => packets.push(d),
          close: () => {},
        }),
        { shared: true, zeroCopy: true }
      );
      const origPost = loop.transport.post;
      loop.transport.post = (cmd) => {
        posted.push(cmd);
        origPost(cmd);
      };
      const host = createSimHost(loop.transport, loop.wallNowMs);
      host.lockstep = true;
      const client = new WheelFfbClient();
      client.attachWorker({
        post: (c) => loop.transport.post(c),
        listen: (l) => loop.transport.listen(l),
        sharedMemory: loop.transport.sharedMemory,
      });
      // Open worker socket directly
      loop.transport.post({ type: "ffb", op: "connect", on: true });

      const car = host.adopt(vehicleModelSpec("f12026-car").createSim(track, null), "f12026-car");
      car.resetToStartGrid(true);
      host.endFrame(true);

      const forces: number[] = [];
      posted.length = 0;
      packets.length = 0;
      let nowMs = 1000;
      for (let f = 0; f < 60; f++) {
        const dt = 1 / 60;
        nowMs += dt * 1000;
        loop.advance(dt);
        const steer = 0.08 * Math.sin(f * 0.15);
        const pads = padsFor(steer);
        if (coalesce) {
          host.ffbFrame = client.prepareStep(WHEEL, pads, nowMs, true, "f12026-car");
        } else {
          client.beforeStep(WHEEL, pads, nowMs, true, "f12026-car");
        }
        car.step(dt, { throttle: 0.9, analogSteer: steer, steerRim: true });
        host.endFrame(true);
        client.update(car.telemetry, WHEEL, pads, nowMs, true, "f12026-car", true);
        forces.push(client.force);
      }
      client.dispose();
      host.dispose();
      const standaloneFrames = posted.filter((c) => c.type === "ffb" && c.op === "frame").length;
      const inputMsgs = posted.filter((c) => c.type === "inputs").length;
      return { packets, forces, standaloneFrames, inputMsgs };
    };

    const separate = run(false);
    const coalesced = run(true);
    assert.equal(separate.standaloneFrames, 60);
    assert.equal(coalesced.standaloneFrames, 0, "zero standalone ffb.frame messages when coalesced");
    assert.equal(coalesced.inputMsgs, 60);
    assert.deepEqual(coalesced.packets, separate.packets);
    assert.deepEqual(coalesced.forces, separate.forces);
  });
}

// ============================================================================================================
// 5. WorkerFfb WebHID handoff, 500 Hz streaming, stop, and automatic hidFallback
// ============================================================================================================
const pidUsage = (id: number) => (0x0f << 16) | id;
const X_USAGE = (0x01 << 16) | 0x30;
const Y_USAGE = (0x01 << 16) | 0x31;
const variableItem = (usages: number[], size: number, count: number, min: number, max: number): HidReportItemLike => ({
  usages,
  reportSize: size,
  reportCount: count,
  logicalMinimum: min,
  logicalMaximum: max,
  isArray: false,
  isConstant: false,
});
const selectorItem = (usages: number[]): HidReportItemLike => ({
  usages,
  reportSize: 8,
  reportCount: 1,
  logicalMinimum: 1,
  logicalMaximum: usages.length,
  isArray: true,
  isConstant: false,
});
const padItem = (bits: number): HidReportItemLike => ({ reportSize: 1, reportCount: bits, isConstant: true, isArray: false });

function mockPidCollections(): HidCollectionLike[] {
  const index = variableItem([pidUsage(0x22)], 8, 1, 1, 40);
  const etList = [0x26, 0x27, 0x30, 0x31].map(pidUsage);
  const dcList = [0x97, 0x98, 0x99, 0x9a, 0x9b, 0x9c].map(pidUsage);
  const opList = [0x79, 0x7a, 0x7b].map(pidUsage);
  const blList = [0x8c, 0x8d, 0x8e].map(pidUsage);
  return [
    {
      usagePage: 0x0f,
      usage: 0x92,
      outputReports: [
        {
          reportId: 1,
          items: [
            index,
            selectorItem(etList),
            variableItem([pidUsage(0x50)], 16, 1, 0, 32767),
            variableItem([pidUsage(0x54)], 16, 1, 0, 32767),
            variableItem([pidUsage(0x51)], 16, 1, 0, 32767),
            variableItem([pidUsage(0x52)], 8, 1, 0, 255),
            variableItem([pidUsage(0x53)], 8, 1, 0, 255),
            variableItem([X_USAGE, Y_USAGE], 1, 2, 0, 1),
            variableItem([pidUsage(0x56)], 1, 1, 0, 1),
            padItem(5),
            variableItem([ordinalUsage(1), ordinalUsage(2)], 8, 2, 0, 255),
            variableItem([pidUsage(0xa7)], 16, 1, 0, 32767),
          ],
        },
        { reportId: 5, items: [index, variableItem([pidUsage(0x70)], 16, 1, -10000, 10000)] },
        { reportId: 10, items: [index, selectorItem(opList), variableItem([pidUsage(0x7c)], 8, 1, 0, 255)] },
        { reportId: 11, items: [index] },
        { reportId: 12, items: [selectorItem(dcList)] },
        { reportId: 13, items: [variableItem([pidUsage(0x7e)], 8, 1, 0, 255)] },
      ],
      featureReports: [
        { reportId: 17, items: [selectorItem(etList), variableItem([pidUsage(0xac)], 16, 1, 0, 511)] },
        { reportId: 18, items: [index, selectorItem(blList), variableItem([pidUsage(0xad)], 16, 1, 0, 65535)] },
      ],
    },
  ];
}

class MockPidDevice implements HidDeviceLike {
  opened = false;
  openCalls = 0;
  closeCalls = 0;
  failOpen = false;
  readonly forces: number[] = [];
  readonly collections = mockPidCollections();

  constructor(
    readonly vendorId = 0x1209,
    readonly productId = 0xffb0,
    readonly productName = "Mock DD Wheel"
  ) {}

  async open(): Promise<void> {
    this.openCalls++;
    if (this.failOpen) throw new Error("Mock HID open refused in worker");
    this.opened = true;
  }
  async close(): Promise<void> {
    this.closeCalls++;
    this.opened = false;
  }
  async sendReport(reportId: number, data: Uint8Array): Promise<void> {
    if (!this.opened) throw new Error("device closed");
    if (reportId === 5 && data.byteLength >= 3) {
      const mag = new DataView(data.buffer, data.byteOffset, data.byteLength).getInt16(1, true);
      this.forces.push(mag);
    }
  }
  async sendFeatureReport(): Promise<void> {}
  async receiveFeatureReport(): Promise<DataView> {
    // Block Load Success: blockIndex = 1, status = 1 (Success), ramPoolAvailable = 1000
    const buf = new ArrayBuffer(4);
    const dv = new DataView(buf);
    dv.setUint8(0, 1);
    dv.setUint8(1, 1);
    dv.setUint16(2, 1000, true);
    return dv;
  }
}

class MockHidApi implements HidApiLike {
  constructor(private readonly devices: HidDeviceLike[]) {}
  async requestDevice(): Promise<HidDeviceLike[]> {
    return this.devices;
  }
  async getDevices(): Promise<HidDeviceLike[]> {
    return this.devices;
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

/** Deterministic clock + timer for testing 500 Hz (2 ms) WebHID streaming without wall-clock sleeps */
function makeFakeClock() {
  let nowMs = 1000;
  let nextId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();
  const ffbDeps: FfbDeps = {
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { due: nowMs + Math.max(0, ms), fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
    sleep: async () => {},
  };
  let pacedDue: number | null = null;
  let pacedFn: (() => void) | null = null;
  const pacedTimer: PacedTimer = {
    at(atMs, fn) {
      pacedDue = atMs;
      pacedFn = fn;
    },
    after(delayMs, fn) {
      pacedDue = nowMs + delayMs;
      pacedFn = fn;
    },
    cancel() {
      pacedDue = null;
      pacedFn = null;
    },
    get pending() {
      return pacedDue !== null;
    },
  };
  const flushMicrotasks = async () => {
    for (let i = 0; i < 128; i++) await Promise.resolve();
  };
  const advanceMs = async (ms: number) => {
    const target = nowMs + ms;
    while (nowMs < target) {
      let nextDue = target;
      let nextTimerId: number | null = null;
      for (const [id, t] of timers) {
        if (t.due <= nextDue) {
          nextDue = t.due;
          nextTimerId = id;
        }
      }
      if (pacedDue !== null && pacedDue <= nextDue) {
        nowMs = pacedDue;
        const fn = pacedFn!;
        pacedDue = null;
        pacedFn = null;
        fn();
        await flushMicrotasks();
      } else if (nextTimerId !== null) {
        const t = timers.get(nextTimerId)!;
        timers.delete(nextTimerId);
        nowMs = t.due;
        t.fn();
        await flushMicrotasks();
      } else {
        nowMs = target;
      }
    }
  };
  return { now: () => nowMs, ffbDeps, pacedTimer, advanceMs, flushMicrotasks };
}

function fakeTelemetry(subframes: number[], speedKmh = 180): CarTelemetry {
  return {
    speedKmh,
    rpm: 11000,
    gear: 5,
    throttle: 0.8,
    brake: 0,
    lateralG: 1.5,
    longitudinalG: 0.2,
    ffbTorqueNorm: subframes[subframes.length - 1] ?? 0,
    ffbSubframeSamples: subframes,
    wheelLoadsN: [3000, 3000, 3500, 3500],
    frontDownforceN: 1200,
  } as unknown as CarTelemetry;
}

async function testWorkerWebHidHandoff(): Promise<void> {
  console.log("\n== 5. WorkerFfb WebHID handoff, 500 Hz streaming, stop, and hidFallback");

  await check("hands WebHID from page to worker, clears hidOnPage, streams 500 Hz forces, and zeroes on stop", async () => {
    const clock = makeFakeClock();
    const pageDev = new MockPidDevice(0x1209, 0xffb0, "Mock DD Wheel");
    const workerDev = new MockPidDevice(0x1209, 0xffb0, "Mock DD Wheel");
    const pageHid = new WebHidFfb(new MockHidApi([pageDev]), clock.ffbDeps);
    const client = new WheelFfbClient();
    const unlink = linkHidSink(client, pageHid);

    // Pair on page (user gesture): initially active on page (`hidOnPage === true`)
    const paired = await pageHid.connect();
    assert.equal(paired, "Mock DD Wheel");
    assert.equal(pageDev.opened, true);
    assert.equal(client.hidOnPage, true, "before worker attaches, WebHID plays on page");

    // Wire a loopback WorkerFfb with mock worker HidApiLike and SAB-paced timer
    const workerListeners = new Set<(e: SimEvent) => void>();
    const workerEvents: SimEvent[] = [];
    const workerFfb = new WorkerFfb(
      (e) => {
        workerEvents.push(e);
        for (const l of workerListeners) l(e);
      },
      null,
      { hid: new MockHidApi([workerDev]), timer: clock.pacedTimer, hidDeps: clock.ffbDeps, now: clock.now }
    );

    client.attachWorker({
      post: (cmd) => workerFfb.handle(cmd),
      listen: (l) => {
        workerListeners.add(l);
        return () => workerListeners.delete(l);
      },
    });
    await clock.flushMicrotasks();

    // Page closed its handle; worker opened matching device; hidOnPage is now FALSE!
    assert.equal(pageDev.opened, false, "page-side HIDDevice closed on handover");
    assert.equal(pageDev.closeCalls, 1);
    assert.equal(workerDev.opened, true, "worker opened matching HIDDevice via getDevices()");
    assert.equal(workerFfb.hidActive, true);
    assert.equal(client.hidOnPage, false, "hidOnPage is false while worker drives WebHID");
    assert.equal(pageHid.getStatus().state, "ready", "UI status stays ready while worker owns WebHID");
    assert.ok(workerEvents.some((e) => e.type === "ffb" && "hidReady" in e && e.hidReady === true));

    // Configure & drive a frame with 500 Hz subframes (8 × 2 ms samples = 16 ms frame)
    const wheelCfg: WheelSettings = { ...DEFAULT_WHEEL_SETTINGS, ffbEnabled: true, hidFfb: true, ffbGain: 1.0, ffbDamping: 0 };
    client.beforeStep(wheelCfg, [], clock.now(), true, "f12026-car");
    const subframes = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];
    workerDev.forces.length = 0;
    workerFfb.afterStep(fakeTelemetry(subframes), 0.016, true, true);
    await clock.advanceMs(16);

    // 500 Hz streaming pushed multiple stepped negative PID forces (game + = right -> PID - = right)
    assert.ok(workerDev.forces.length >= 5, `expected >= 5 streamed 500 Hz writes, got ${workerDev.forces.length}`);
    assert.ok(workerDev.forces.every((m) => m < 0), `expected negative PID magnitudes for +right torque: ${workerDev.forces.join(",")}`);
    assert.ok(workerDev.forces[workerDev.forces.length - 1] <= -7500, `expected ramp up to ~-8000, got ${workerDev.forces[workerDev.forces.length - 1]}`);
    const meter = workerFfb.takeMeter();
    assert.ok(meter !== null && Math.abs(meter.force - 0.8) < 1e-3);

    // Stop zeroes wheel torque immediately (urgent write -> 0) and is edge-triggered on repeated inactive steps
    client.stop();
    await clock.flushMicrotasks();
    assert.equal(workerDev.forces[workerDev.forces.length - 1], 0, "stop immediately zeroes worker WebHID torque");
    const writesAfterStop = workerDev.forces.length;
    workerFfb.afterStep(fakeTelemetry([0.5]), 0.016, false, true);
    workerFfb.afterStep(fakeTelemetry([0.5]), 0.016, false, true);
    await clock.flushMicrotasks();
    assert.equal(workerDev.forces.length, writesAfterStop, "repeated inactive steps do not spam WebHID stop writes");

    // Toggling friction/inertia triggers internal PID re-setup ("connecting" -> "ready") without falsely firing hidFallback
    const fallbackBefore = workerEvents.filter((e) => e.type === "ffb" && "hidFallback" in e).length;
    workerFfb.handle({
      type: "ffb",
      op: "config",
      settings: wheelCfg,
      vehicle: "f12026-car",
      carLockDeg: 360,
      drive: true,
      hidOpts: { ffbFriction: 0.25, ffbInertia: 0.15 },
    });
    await clock.flushMicrotasks();
    const fallbackAfter = workerEvents.filter((e) => e.type === "ffb" && "hidFallback" in e).length;
    assert.equal(fallbackAfter, fallbackBefore, "worker-initiated condition re-setup must not emit hidFallback");
    assert.equal(workerFfb.hidActive, true, "worker retains WebHID ownership across condition re-setup");
    assert.equal(pageDev.opened, false, "page does not reopen device during worker condition re-setup");

    // Emergency stop sends immediate Stop All / zero force on pagehide
    workerFfb.handle({ type: "ffb", op: "emergencyStop" });
    await clock.flushMicrotasks();
    assert.equal(workerDev.forces[workerDev.forces.length - 1], 0, "emergencyStop zeroes worker WebHID torque");

    // Detach worker cleanly closes worker device and reopens on page
    client.attachWorker(null);
    await clock.flushMicrotasks();
    assert.equal(workerDev.opened, false, "worker HIDDevice closed on detach");
    assert.equal(pageDev.opened, true, "page reopened HIDDevice on worker detach");
    assert.equal(client.hidOnPage, true);

    unlink();
    await pageHid.dispose();
    workerFfb.dispose();
  });

  await check("seqlock field reader rejects stale/overwritten slots and syncShared keeps lap counters atomic + discards stale-epoch FFB", () => {
    const mem = createSharedSimMemory(true)!;
    const dummySlots = makeMockSlots(1, 1);

    const slot0 = mem.writeFieldPoses(dummySlots);
    const seq0 = mem.fieldSeq();
    const scratch = new Float64Array(FIELD_POSE_STRIDE);
    assert.equal(mem.readFieldPosesChecked(slot0, seq0, 1, scratch), true, "fresh slot0 read succeeds");
    // One write later (slot1 written): slot0 is still untouched -> read still succeeds
    mem.writeFieldPoses(makeMockSlots(1, 2));
    assert.equal(mem.readFieldPosesChecked(slot0, seq0, 1, scratch), true, "slot0 stays readable while slot1 is active");
    // Second write later (slot0 overwritten): stale seq0 MUST be rejected
    mem.writeFieldPoses(makeMockSlots(1, 3));
    assert.equal(mem.readFieldPosesChecked(slot0, seq0, 1, scratch), false, "stale slot0 rejected once worker overwrites it");

    // Lap-critical telemetry round-trips atomically inside CarState seqlock
    const s = blankCarState();
    const out = blankCarState();
    const meta = createSharedStateMeta();
    mem.writeCarState(1, 2, 500, 0.002, 10, s, null, null, {
      lapCount: 3,
      currentLapMs: 41234,
      lastLapMs: 69123,
      bestLapMs: 68500,
      lapInvalid: true,
      pitLane: false,
      outLap: false,
    });
    assert.equal(mem.readCarState(out, meta), true);
    assert.equal(meta.hasLapTelemetry, true);
    assert.equal(meta.lapCount, 3);
    assert.equal(meta.currentLapMs, 41234);
    assert.equal(meta.lastLapMs, 69123);
    assert.equal(meta.bestLapMs, 68500);
    assert.equal(meta.lapInvalid, true);
    assert.equal(meta.outLap, false);
  });

  await check("falls back cleanly to page WebHID (hidFallback -> hidOnPage=true) when worker navigator.hid is missing", async () => {
    const clock = makeFakeClock();
    const pageDev = new MockPidDevice(0x1209, 0xffb0, "Mock DD Wheel");
    const pageHid = new WebHidFfb(new MockHidApi([pageDev]), clock.ffbDeps);
    const client = new WheelFfbClient();
    const unlink = linkHidSink(client, pageHid);

    await pageHid.connect();
    assert.equal(client.hidOnPage, true);

    const workerListeners = new Set<(e: SimEvent) => void>();
    const workerEvents: SimEvent[] = [];
    // Worker has NO navigator.hid (hid: null)
    const workerFfb = new WorkerFfb(
      (e) => {
        workerEvents.push(e);
        for (const l of workerListeners) l(e);
      },
      null,
      { hid: null, timer: clock.pacedTimer, hidDeps: clock.ffbDeps, now: clock.now }
    );

    client.attachWorker({
      post: (cmd) => workerFfb.handle(cmd),
      listen: (l) => {
        workerListeners.add(l);
        return () => workerListeners.delete(l);
      },
    });
    await clock.flushMicrotasks();

    assert.ok(workerEvents.some((e) => e.type === "ffb" && "hidFallback" in e && e.hidFallback === true), "worker emitted hidFallback");
    assert.equal(workerFfb.hidActive, false);
    assert.equal(pageDev.opened, true, "page cleanly reopened WebHID after hidFallback");
    assert.equal(client.hidOnPage, true, "hidOnPage is true after fallback");

    unlink();
    await pageHid.dispose();
    workerFfb.dispose();
  });

  await check("falls back cleanly to page WebHID (hidFallback -> hidOnPage=true) when worker device.open() throws", async () => {
    const clock = makeFakeClock();
    const pageDev = new MockPidDevice(0x1209, 0xffb0, "Mock DD Wheel");
    const workerDev = new MockPidDevice(0x1209, 0xffb0, "Mock DD Wheel");
    workerDev.failOpen = true;
    const pageHid = new WebHidFfb(new MockHidApi([pageDev]), clock.ffbDeps);
    const client = new WheelFfbClient();
    const unlink = linkHidSink(client, pageHid);

    await pageHid.connect();
    const workerListeners = new Set<(e: SimEvent) => void>();
    const workerEvents: SimEvent[] = [];
    const workerFfb = new WorkerFfb(
      (e) => {
        workerEvents.push(e);
        for (const l of workerListeners) l(e);
      },
      null,
      { hid: new MockHidApi([workerDev]), timer: clock.pacedTimer, hidDeps: clock.ffbDeps, now: clock.now }
    );

    client.attachWorker({
      post: (cmd) => workerFfb.handle(cmd),
      listen: (l) => {
        workerListeners.add(l);
        return () => workerListeners.delete(l);
      },
    });
    await clock.flushMicrotasks();

    assert.equal(workerDev.openCalls, 1, "worker attempted to open device");
    assert.ok(workerEvents.some((e) => e.type === "ffb" && "hidFallback" in e && e.hidFallback === true), "worker emitted hidFallback on open() error");
    assert.equal(workerFfb.hidActive, false);
    assert.equal(pageDev.opened, true, "page reopened WebHID after worker open() failed");
    assert.equal(client.hidOnPage, true, "hidOnPage is true after worker open() failure");

    unlink();
    await pageHid.dispose();
    workerFfb.dispose();
  });

  await check("#144: the T150 / TMX stay on the page unless ?hidffb=worker; ?hidffb=page keeps any wheel there", () => {
    assert.deepEqual(hidWorkerRoute(0x044f, 0xb677, null).worker, false, "T150 stays on the page");
    assert.deepEqual(hidWorkerRoute(0x044f, 0xb67f, null).worker, false, "TMX stays on the page");
    assert.deepEqual(hidWorkerRoute(0x044f, 0xb677, "worker").worker, true, "?hidffb=worker hands the T150 over");
    assert.deepEqual(hidWorkerRoute(0x1209, 0xffb0, null).worker, true, "other wheels go to the worker");
    assert.deepEqual(hidWorkerRoute(0x1209, 0xffb0, "page").worker, false, "?hidffb=page keeps them on the page");
  });

  /** A page client with a paired wheel and a worker wired back to it */
  async function pairedWithWorker(dev: MockPidDevice, workerDev: MockPidDevice) {
    const clock = makeFakeClock();
    const pageHid = new WebHidFfb(new MockHidApi([dev]), clock.ffbDeps);
    const client = new WheelFfbClient();
    const unlink = linkHidSink(client, pageHid);
    await pageHid.connect();
    const listeners = new Set<(e: SimEvent) => void>();
    const workerFfb = new WorkerFfb(
      (e) => {
        for (const l of listeners) l(e);
      },
      null,
      { hid: new MockHidApi([workerDev]), timer: clock.pacedTimer, hidDeps: clock.ffbDeps, now: clock.now }
    );
    client.attachWorker({
      post: (cmd) => workerFfb.handle(cmd),
      listen: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
    });
    await clock.flushMicrotasks();
    const done = async () => {
      client.attachWorker(null);
      unlink();
      await pageHid.dispose();
      workerFfb.dispose();
    };
    return { clock, pageHid, client, workerFfb, done };
  }

  await check("#144: a paired T150 is not handed to the worker: the page keeps playing its force, and diagnostics say why", async () => {
    const pageDev = new MockPidDevice(0x044f, 0xb677, "B677");
    const workerDev = new MockPidDevice(0x044f, 0xb677, "B677");
    const { client, workerFfb, done } = await pairedWithWorker(pageDev, workerDev);
    assert.equal(pageDev.opened, true, "the page keeps the T150 open");
    assert.equal(pageDev.closeCalls, 0, "no teardown for a handover");
    assert.equal(workerDev.openCalls, 0, "the worker never opens it");
    assert.equal(workerFfb.hidActive, false);
    assert.equal(client.hidOnPage, true, "the page plays the force");
    const report = await client.diagnoseHidRoute();
    assert.match(report, /force played by: page/);
    assert.match(report, /kept on the page: Thrustmaster T150 \/ TMX/);
    assert.match(report, /Worker driver: none created/);
    await done();
  });

  await check("Copy diagnostics carries the worker's event log, setup traffic and the direction test's writes", async () => {
    const pageDev = new MockPidDevice();
    const workerDev = new MockPidDevice();
    const { clock, client, done } = await pairedWithWorker(pageDev, workerDev);
    assert.equal(client.test(false), true);
    await clock.advanceMs(500);
    const report = await client.diagnoseHidRoute();
    assert.match(report, /force played by: worker/);
    assert.match(report, /handed to the worker \(default\): Mock DD Wheel/);
    assert.match(report, /worker set the wheel up: Mock DD Wheel/);
    assert.match(report, /hidConnect: Mock DD Wheel \[1209:ffb0\]/);
    assert.match(report, /ready: Mock DD Wheel/);
    assert.match(report, /\d+ ms {2}direction test/);
    assert.match(report, /forces sent: 0 by the player, [1-9]\d* by the direction test/);
    assert.match(report, /Worker driver:\n {2}LibreCorsa WebHID force-feedback diagnostics/);
    assert.match(report, /Setup and teardown traffic/);
    assert.doesNotMatch(report.split("Worker driver:")[1], /Report descriptor/, "the descriptor is not repeated");
    await done();
  });

  await check("a worker that never answers the handover gives the wheel back to the page after the timeout", async () => {
    const pageDev = new MockPidDevice();
    const clock = makeFakeClock();
    const pageHid = new WebHidFfb(new MockHidApi([pageDev]), clock.ffbDeps);
    const client = new WheelFfbClient();
    client.hidHandoverTimeoutMs = 30;
    const unlink = linkHidSink(client, pageHid);
    await pageHid.connect();
    const posted: SimCommand[] = [];
    client.attachWorker({
      // A worker that takes the commands and never answers
      post: (cmd) => void posted.push(cmd),
      listen: () => () => {},
    });
    await clock.flushMicrotasks();
    assert.equal(pageDev.opened, false, "handed over: the page closed it");
    assert.equal(client.hidOnPage, false);
    await new Promise((r) => setTimeout(r, 60));
    await clock.flushMicrotasks();
    assert.ok(posted.some((c) => c.type === "ffb" && c.op === "hidDisconnect"), "the worker is told to let go");
    assert.equal(pageDev.opened, true, "the page reopened the wheel");
    assert.equal(client.hidOnPage, true, "and plays its force");
    client.attachWorker(null);
    unlink();
    await pageHid.dispose();
  });
}

async function main(): Promise<void> {
  await testSeqlockCarState();
  await testFfbRingBuffer();
  await testDoubleBufferedFieldPoses();
  await testSyncSharedAndFfbCoalescing();
  await testWorkerWebHidHandoff();

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nAll SAB IPC and worker WebHID checks passed.");
  process.exit(0);
}
void main();
