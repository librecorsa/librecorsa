/**
 * The simulation worker's entry (src/lib/sim/runtime/sim-worker.ts) in a worker thread, on the real clock: a steering
 * wheel's car in lockstep, its frames posted a few milliseconds apart, over messages alone and sharing memory (where
 * the worker's wakes through a stalled frame wait with `Atomics.wait`, worker-pacer.ts, and the page wakes it with
 * each message).
 *
 *   npx tsx scripts/verify/verify-sim-worker-thread.ts
 *
 * Each frame goes once the last is answered and a few milliseconds more have passed, so it reaches a worker waiting
 * for its next wake. The frames step the car the same to the bit on both paths and as in this process
 * (`loopbackTransport`, which verify-wheel-sim-worker.ts holds to the page's own car), every frame is answered and
 * none held back, and with the frames on time the worker's own clock steps nothing. (The frames are stamped a minute
 * ahead of the clock, so a busy machine cannot make one late: what is checked is the pacing, not the late-frame rules.)
 * Then the page stalls: frames on the real clock, 60 a second, then none for 150 ms, and the worker runs the car on by
 * its own clock; sharing memory, its wakes through the stall come 4 ms apart, where `setTimeout` keeps to no time.
 */
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { createSimHost, loopbackTransport, type SimTransport } from '../../src/lib/sim/runtime/sim-host';
import { commandTransfer, type SimEvent } from '../../src/lib/sim/runtime/sim-protocol';
import { createSharedWords, wakeWorker } from '../../src/lib/sim/runtime/sim-shared';
import { startSimWorker } from '../../src/lib/sim/runtime/worker-sim-host';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { getActiveTrackData } from '../../src/lib/track-data';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(80)} ${detail}`);
  if (!ok) failures.push(name);
};
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const track = getActiveTrackData(1200);
const VEHICLE: VehicleModelId = 'lc26';
const FRAMES = 480;
/** Frames are stamped this far ahead of the clock: never late, so the worker's clock never runs the car on */
const AHEAD_MS = 60_000;

const BASE: ControlInputs = { throttle: 0, brake: 0, steerLeft: 0, steerRight: 0, manualOverride: false, toggleXMode: false, shiftUp: false, shiftDown: false, clutchBound: true };
const rim = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767) / 32767;
/** Open loop, as verify-wheel-sim-worker.ts drives: a launch, rim flicks, paddles, neutral, a mode and an overtake */
function scripted(f: number, t: number): ControlInputs {
  const flick = f % 180 < 6 ? 0.6 * Math.sign(Math.sin(f)) : 0;
  return {
    ...BASE,
    throttle: t < 4 ? 1 : t < 4.6 ? 0.1 : 0.85,
    brake: t >= 4 && t < 4.6 ? 0.7 : 0,
    clutch: t < 0.4 ? 1 - t / 0.4 : 0,
    analogSteer: rim(0.05 * Math.sin(t * 1.3) + flick),
    steerRim: true,
    shiftUp: f === 140 || f === 260 || f === 330,
    shiftDown: f === 300,
    neutral: f === 420,
    toggleXMode: f === 200,
    overtake: f === 380,
  };
}
const frameDt = (f: number) => (f % 293 === 140 ? 0.071 : f % 61 === 30 ? 0.034 : 1 / 60 + (((f * 7919) % 13) - 6) * 0.0004);
function setUp(car: SimulatorCar): void {
  car.aiAutopilot = false;
  car.assistPreset = 'semi_pro';
  car.gamepadAssistEnabled = false;
  car.autoGearbox = true;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(false);
}

/** Each lockstep state as the page got it, its time left out (the clock's, not the car's) */
const stateOf = (event: Extract<SimEvent, { type: 'state' }>) => {
  const { wallMs: _wallMs, ...rest } = event;
  return JSON.stringify(rest);
};

interface Run {
  states: string[];
  sent: number;
  answered: number;
  held: number;
  /** The time from a frame's message to its answer (ms) */
  answerMs: number[];
  /** Ticks the worker's own clock ran (its `?perf=1` reports) */
  clockTicks: number;
  /** The times between the worker's states while the page stalled, the car running on by its clock (ms) */
  stallGaps: number[];
  reports: number;
  errors: string[];
}

/** The same frames in this process: what the worker thread must give */
function inProcess(): Run {
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  host.lockstep = true;
  const states: string[] = [];
  loop.transport.listen((e) => {
    if (e.type === 'state') states.push(stateOf(e));
  });
  const car = host.adopt(vehicleModelSpec(VEHICLE).createSim(track, null), VEHICLE);
  setUp(car);
  host.endFrame(true);
  let t = 0;
  for (let f = 0; f < FRAMES; f++) {
    const dt = frameDt(f);
    t += dt;
    loop.advance(dt);
    car.step(dt, scripted(f, t));
    host.endFrame(true);
  }
  const n = host.lockstepFrames;
  return { states, sent: n.sent, answered: n.answered, held: n.held, answerMs: [], clockTicks: 0, stallGaps: [], reports: 0, errors: [] };
}

async function inThread(shared: boolean): Promise<Run> {
  const worker = new Worker(join(__dirname, '../lib/sim-worker-thread.mjs'), { execArgv: ['--import', 'tsx'], stdout: true, stderr: true });
  worker.stdout.on('data', () => {});
  worker.stderr.on('data', () => {});
  const words = shared ? createSharedWords(true) : null;
  const listeners = new Set<(event: SimEvent) => void>();
  worker.on('message', (event: SimEvent) => {
    for (const listener of listeners) listener(event);
  });
  // As worker-sim-host.ts: the memory first, and a wake after every message
  if (words) worker.postMessage({ type: 'shared', words });
  const transport: SimTransport = {
    shared: words,
    post: (command) => {
      const transfer = commandTransfer(command);
      worker.postMessage(command, transfer ?? []);
      if (words) wakeWorker(words);
    },
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose: () => listeners.clear(),
  };
  let aheadMs = AHEAD_MS;
  const host = createSimHost(transport, () => performance.timeOrigin + performance.now() + aheadMs);
  host.lockstep = true;
  const states: string[] = [];
  const errors: string[] = [];
  let clockTicks = 0;
  let reports = 0;
  let recording = true;
  transport.listen((e) => {
    if (e.type === 'state' && recording) states.push(stateOf(e));
    if (e.type === 'perf') {
      clockTicks += e.ticks;
      reports++;
    }
    if (e.type === 'error') errors.push(e.message);
  });
  transport.post({ type: 'perf', on: true });
  const car = host.adopt(vehicleModelSpec(VEHICLE).createSim(track, null), VEHICLE);
  setUp(car);
  // The worker takes the car over once it has made it
  for (let i = 0; i < 400 && !host.remote; i++) {
    host.endFrame(true);
    await sleep(25);
  }
  let t = 0;
  const answerMs: number[] = [];
  const answered = () => host.lockstepFrames.answered >= host.lockstepFrames.sent;
  for (let f = 0; f < FRAMES && host.remote; f++) {
    for (let i = 0; i < 1000 && !answered(); i++) await sleep(1);
    await sleep(2 + (f % 3));
    const dt = frameDt(f);
    t += dt;
    const sentMs = performance.now();
    car.step(dt, scripted(f, t));
    host.endFrame(true);
    // (answered as soon as the state arrives: the page's listener runs the moment it does)
    await new Promise<void>((done) => {
      const off = transport.listen((e) => {
        if (e.type !== 'state' && e.type !== 'frames') return;
        if (!answered()) return;
        answerMs.push(performance.now() - sentMs);
        off();
        done();
      });
      if (answered()) {
        off();
        done();
      }
    });
  }
  recording = false;
  // A last report of the worker's clock
  await sleep(1100);
  const n = { ...host.lockstepFrames };
  const ticksOnTime = clockTicks;
  // The page stalls: frames on the real clock, then none for 150 ms
  aheadMs = 0;
  let f = FRAMES;
  const frame = () => {
    const dt = 1 / 60;
    t += dt;
    car.step(dt, scripted(f++, t));
    host.endFrame(true);
  };
  for (let i = 0; i < 40; i++) {
    await sleep(16);
    frame();
  }
  await sleep(10);
  const stallAt: number[] = [];
  const offStall = transport.listen((e) => {
    if (e.type === 'state') stallAt.push(performance.now());
  });
  await sleep(150);
  offStall();
  frame();
  await sleep(50);
  host.dispose();
  await worker.terminate();
  const stallGaps = stallAt.slice(1).map((at, i) => at - stallAt[i]);
  return { states, sent: n.sent, answered: n.answered, held: n.held, answerMs, clockTicks: ticksOnTime, stallGaps, reports, errors };
}

async function main(): Promise<void> {
  console.log("== A wheel's car in the worker thread, over messages and sharing memory");
  const here = inProcess();
  const messages = await inThread(false);
  const shared = await inThread(true);
  for (const [name, run] of [
    ['messages', messages],
    ['shared', shared],
  ] as const) {
    const answer = [...run.answerMs].sort((a, b) => a - b);
    check(
      `${name}: every frame sent and answered, none held back, no error`,
      run.sent === FRAMES && run.answered === FRAMES && run.held === 0 && run.errors.length === 0,
      `${run.answered} of ${run.sent}, ${run.held} held; answered in ${answer[answer.length >> 1]?.toFixed(2)} ms (p50), ` +
        `${answer[Math.floor(answer.length * 0.99)]?.toFixed(2)} ms (p99)${run.errors.length ? `; ${run.errors[0]}` : ''}`
    );
    const firstApart = run.states.findIndex((s, i) => s !== here.states[i]);
    check(
      `${name}: every state the same to the bit as in this process`,
      run.states.length === here.states.length && firstApart === -1,
      firstApart === -1 ? `${run.states.length} states` : `${run.states.length} states against ${here.states.length}, first apart at ${firstApart}`
    );
    check(`${name}: frames on time: the worker's own clock steps nothing`, run.reports > 0 && run.clockTicks === 0, `${run.clockTicks} tick(s) in ${run.reports} report(s)`);
  }
  const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const spread = (xs: number[]) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length === 0 ? 'none' : `${s.length} gaps, mean ${(s.reduce((a, b) => a + b, 0) / s.length).toFixed(2)}, p50 ${s[s.length >> 1].toFixed(2)}, max ${s[s.length - 1].toFixed(2)} ms`;
  };
  // (the stall: no frame for 150 ms, the car run on from about 29 ms in: some 30 wakes). The mean holds the 4 ms (over
  // messages it is 5 to 6); one wake may come late by a scheduler's slice (gaps up to 7 ms on a Linux runner, even alone,
  // which takes the mean of 30 to 4.17), none by 6 ms or more
  const shGaps = shared.stallGaps;
  const shMean = shGaps.reduce((a, b) => a + b, 0) / Math.max(1, shGaps.length);
  check(
    'a stalled page: sharing memory, the car runs on with a wake every 4 ms',
    shGaps.length >= 20 && Math.abs(shMean - 4) < 0.25 && Math.max(...shGaps) < 10,
    `${spread(shGaps)}; over messages ${spread(messages.stallGaps)}`
  );
  check('a stalled page: over messages too, the car runs on', messages.stallGaps.length >= 15, `${messages.stallGaps.length} gaps`);
  check(
    'a frame reaches a worker waiting on shared memory as soon as it reaches one on setTimeout',
    p50(shared.answerMs) < p50(messages.answerMs) + 0.5,
    `answered in ${p50(shared.answerMs).toFixed(2)} ms sharing memory, ${p50(messages.answerMs).toFixed(2)} ms over messages (p50)`
  );

  // startSimWorker().dispose() rejects pending ping() promises instead of leaving them unsettled
  {
    const g = globalThis as { Worker?: unknown };
    const prevWorker = g.Worker;
    let terminated = 0;
    g.Worker = class {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      onerror: ((ev: ErrorEvent) => void) | null = null;
      postMessage() {}
      terminate() {
        terminated++;
      }
    };
    try {
      const transport = startSimWorker({ startTimeoutMs: 60_000 });
      const p1 = transport.ping();
      const p2 = transport.ping();
      transport.dispose();
      const [r1, r2, r3] = await Promise.allSettled([p1, p2, transport.ping()]);
      const rejectedClosed = (r: PromiseSettledResult<number>) => r.status === 'rejected' && r.reason === 'The simulation worker was closed';
      check(
        'startSimWorker().dispose() rejects pending and post-dispose ping() promises',
        rejectedClosed(r1) && rejectedClosed(r2) && rejectedClosed(r3),
        `r1=${r1.status} r2=${r2.status} r3=${r3.status}`
      );
      // Let DISPOSE_STOP_WAIT_MS finish so the fake worker terminates cleanly before exit
      await sleep(300);
      check('startSimWorker().dispose() terminates unresponsive worker after stop wait', terminated === 1, `terminated=${terminated}`);
    } finally {
      if (prevWorker === undefined) delete g.Worker;
      else g.Worker = prevWorker;
    }
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} worker-thread check(s) failed:\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log('\nAll worker-thread checks passed.');
}
void main();
