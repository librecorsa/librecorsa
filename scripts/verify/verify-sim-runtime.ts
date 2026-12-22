/**
 * The simulation as the worker runs it (`src/lib/sim/runtime`), checked without a worker: a `SimRuntime` in this
 * process behind the same messages, every one cloned as `postMessage` clones it (`loopbackTransport`).
 *
 *   npx tsx scripts/verify/verify-sim-runtime.ts
 *
 * For every car model: the game sets up and drives its stand-in car as it does the real one, and the simulation's car
 * ends exactly where a car stepped directly with the same controls does. Then the hand-overs: a placement is seen at
 * once, a press is one press, every force-feedback sample arrives once, the clock stops when the game stops driving,
 * and the page takes the car back where the simulation had it.
 */
import '../lib/needs-rise';
import * as THREE from 'three';
import { setLc26OnRigidBody } from '../../src/lib/cars/lc26-engine';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createGroundHit } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { simMode } from '../../src/lib/sim/runtime/sim-mode';
import { FIELD_POSE_STRIDE, FieldPeers } from '../../src/lib/sim/runtime/field-frame';
import { F1Physics2026 } from '../../src/lib/f1-physics-2026';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { TrackLimitsMonitor } from '../../src/lib/sim/track-limits';
import { createSimHost, loopbackTransport } from '../../src/lib/sim/runtime/sim-host';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { getActiveTrackData } from '../../src/lib/track-data';
import type { ControlInputs, VehicleModelId } from '../../src/types/f1';
import { loadGlbGeometry } from '../lib/glb-geometry';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(70)} ${detail}`);
  if (!ok) failures.push(name);
};

const track = getActiveTrackData(1200);
const FRAME_S = 1 / 60;

/** The game's set-up of a new car (drive-session's createCar, shortened) */
function setUp(car: SimulatorCar): void {
  car.aiAutopilot = false;
  car.assistPreset = 'semi_pro';
  car.gamepadAssistEnabled = true;
  car.autoGearbox = true;
  car.aeroPreset = 'balanced';
  car.tireCompound = 'medium';
  car.resetToStartGrid(false);
  const tyres = car.getTyreSetup();
  car.setTyreSetup({ ...tyres });
}

/** A lap's worth of controls as a function of the frame: launch, a lift, steering, braking, a DRS press */
function controls(frame: number): Partial<ControlInputs> {
  const t = frame * FRAME_S;
  return {
    throttle: t < 6 ? 1 : t < 7 ? 0.2 : t < 11 ? 0.8 : 0.3,
    brake: t >= 9 && t < 9.5 ? 0.5 : 0,
    analogSteer: 0.04 * Math.sin(t * 0.9),
    toggleXMode: frame === 200,
  };
}

const yawOf = (q: THREE.Quaternion) => {
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
  return Math.atan2(f.x, f.z);
};
const poseOf = (car: SimulatorCar) => [
  car.worldPosition.x,
  car.worldPosition.y,
  car.worldPosition.z,
  car.worldQuaternion.x,
  car.worldQuaternion.y,
  car.worldQuaternion.z,
  car.worldQuaternion.w,
  car.vxMs,
  car.vyMs,
  car.yawRateRadS,
  car.telemetry.rpm,
  ...car.wheels.map((w) => w.spinVel),
];
const worstDifference = (a: number[], b: number[]) => a.reduce((worst, v, i) => Math.max(worst, Math.abs(v - b[i])), 0);

interface Rig {
  host: ReturnType<typeof createSimHost>;
  loop: ReturnType<typeof loopbackTransport>;
  car: SimulatorCar;
  twin: SimulatorCar;
}
function rig(vehicle: VehicleModelId): Rig {
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  const twin = vehicleModelSpec(vehicle).createSim(track, null);
  const car = host.adopt(twin, vehicle);
  setUp(car);
  return { host, loop, car, twin };
}
/** One frame of the game: the controls to the car, the simulation's clock, the end of the frame */
function frame(r: Rig, inputs: Partial<ControlInputs>, driving = true): void {
  if (driving) r.car.step(FRAME_S, inputs);
  r.loop.advance(FRAME_S);
  r.host.endFrame(true);
}

console.log('== Each car through the messages, against a car stepped directly');
const MODELS: [string, VehicleModelId, boolean][] = [
  ['LC26', 'lc26', false],
  ['LC26 (rigid-body)', 'lc26', true],
  ['LC25 Prototype', 'lc25', false],
  ['f12026-car', 'f12026-car', false],
  ['AMG GT3', 'amg-gt3', false],
  ['MTR 496R', 'mtr-496r', false],
  ['Pagani Zonda C12R', 'zonda-c12r', false],
  ['Ligier JS P4', 'ligier-jsp4', false],
  ['Audi R8 Hypercar', 'audi-r8-hit', false],
  ['Oreca 07', 'oreca-07', false],
  ['Vanwall Vandervell 680', 'vanwall-680', false],
  ['LC-LMDH', 'lc-lmdh', false],
  ['Nissan R33 JGTC', 'nissan-r33-jgtc', false],
  ['Nissan R32 JTCC', 'nissan-r32-jtcc', false],
  ['BMW M1 Procar', 'bmw-m1-procar', false],
  ['VW Scirocco GTX 16V', 'vw-scirocco-gtx', false],
  ['Lamborghini Diablo SE30 Jota', 'lamborghini-diablo-se30-jota', false],
  ['Chaparral 2D', 'chaparral-2d', false],
  ['Chaparral 2D 1967', 'chaparral-2d-67', false],
  ['Porsche 934 Turbo RSR', 'porsche-934-rsr', false],
  ['Chevrolet Copa Montana', 'copa-montana', false],
  ['Euro NASCAR', 'euronascar', false],
  ["Legends Car '34 Coupe", 'legends-car', false],
  ['F1 2007', 'f1-2007', false],
  ['McLaren MP4-13', 'mclaren-mp4-13', false],
  ['Formula Renault 3.5', 'fr35-2014', false],
  ['ETSEIB Motorsport CAT04', 'cat04', false],
  ['BMW M6 GT3', 'bmw-m6-gt3', false],
  ['Mazda MX-5 NE GT4', 'mx5-gt4', false],
  ['Global Mazda MX-5 Cup', 'mx5-cup', false],
  ['Aston Martin V8 Vantage GTE', 'aston-vantage-gte', false],
  ['Porsche 911 RSR', 'porsche-911-rsr', false],
  ['Ferrari 488 GTE Evo', 'ferrari-488-gte', false],
  ['Nissan GT-R NISMO GT1', 'nissan-gtr-gt1', false],
  ['KA100 Kart', 'ka100', false],
  ['Liana', 'liana', false],
];
for (const [name, vehicle, rigid] of MODELS) {
  setLc26OnRigidBody(rigid);
  const r = rig(vehicle);
  // The simulation takes the car over before it moves
  r.host.endFrame(true);
  const sim = r.loop.runtime.simulatedCar!;
  if (vehicle === 'lc26') {
    check(
      `${name}: the simulation built the engine the page chose`,
      rigid ? sim instanceof F12026CarSim : sim instanceof F1Physics2026,
      sim.constructor.name
    );
  }

  // The same car set up and stepped directly: whole ticks with each frame's controls
  const direct = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(direct);
  let acc = 0;
  let pressed = false;
  const FRAMES = 60 * 12;
  for (let f = 0; f < FRAMES; f++) {
    const inputs = controls(f);
    frame(r, inputs);
    pressed ||= inputs.toggleXMode === true;
    for (acc += FRAME_S; acc >= SIM_TICK_S; acc -= SIM_TICK_S) {
      direct.step(SIM_TICK_S, pressed ? { ...inputs, toggleXMode: true } : { ...inputs, toggleXMode: false });
      pressed = false;
    }
  }
  check(`${name}: the worker is driving`, r.host.remote);
  const worst = worstDifference(poseOf(sim), poseOf(direct));
  check(`${name}: ends where the directly stepped car does`, worst === 0, worst === 0 ? `${(sim.vxMs * 3.6).toFixed(0)} km/h, ${sim.sMeters.toFixed(0)} m` : `largest difference ${worst.toExponential(2)}`);

  // What the game reads from its stand-in at the next frame: the simulation's car, carried forward by the part of a
  // tick it has not run yet (position with its velocity, heading with its yaw rate)
  r.car.step(FRAME_S, controls(FRAMES));
  const lead = acc;
  const expected = sim.worldPosition.clone().addScaledVector(sim.worldVelocity ?? new THREE.Vector3(), lead);
  const off = r.car.worldPosition.distanceTo(expected);
  // Yaw rate is + to the right, which turns the heading (atan2 of forward x over z, + x being the car's left) down
  const turned = yawOf(r.car.worldQuaternion) - yawOf(sim.worldQuaternion);
  // The direction, against the car itself: one more tick of the directly stepped car turns the same way
  const yawBefore = yawOf(direct.worldQuaternion);
  direct.step(SIM_TICK_S, controls(FRAMES));
  const reallyTurned = yawOf(direct.worldQuaternion) - yawBefore;
  check(
    `${name}: the game reads the simulation's car, carried forward to the frame`,
    off < 1e-9 && // (about the car's own up axis: a rolled or pitched body turns its heading a hair less)
    Math.abs(turned + sim.yawRateRadS * lead) < 1e-9 + 0.02 * Math.abs(sim.yawRateRadS * lead) && (Math.abs(reallyTurned) < 1e-7 || turned * reallyTurned > 0) && r.car.renderLeadS === 0,
    `${(lead * 1000).toFixed(2)} ms forward: ${(sim.vxMs * lead * 1000).toFixed(0)} mm and ${((turned * 180) / Math.PI).toFixed(4)}° (the next tick turns ${((reallyTurned * 180) / Math.PI).toFixed(4)}°)`
  );
  // The whole telemetry comes with every second state: at most a tick behind
  check(`${name}: telemetry reaches the game`, Math.abs(r.car.telemetry.speedKmh - sim.telemetry.speedKmh) < 1 && r.car.telemetry.gear === sim.telemetry.gear, `${r.car.telemetry.speedKmh.toFixed(1)} km/h, gear ${r.car.telemetry.gear}`);
  check(`${name}: the page's own car stood still meanwhile`, Math.abs(r.twin.vxMs) < 0.5 && r.twin.sMeters !== sim.sMeters);
}
setLc26OnRigidBody(false);

console.log('\n== Set-up, placement and hand-over (f12026-car)');
{
  const r = rig('f12026-car');
  r.host.endFrame(true);
  const sim = r.loop.runtime.simulatedCar!;

  // Settings reach the simulation's car, and the game reads them back at once
  r.car.tireCompound = 'hard';
  r.car.assistPreset = 'pro';
  r.car.autoGearbox = false;
  const setup = r.car.getTyreSetup();
  setup.camberDeg = { ...setup.camberDeg, front: setup.camberDeg.front - 0.5 };
  r.car.setTyreSetup(setup);
  check('a setting is read back at once and reaches the simulation', r.car.tireCompound === 'hard' && sim.tireCompound === 'hard' && sim.assistPreset === 'pro' && sim.autoGearbox === false);
  check('a tyre setup reaches the simulation', Math.abs(sim.getTyreSetup().camberDeg.front - r.car.getTyreSetup().camberDeg.front) < 1e-9, `front camber ${sim.getTyreSetup().camberDeg.front.toFixed(1)}°`);

  // A placement: seen at once (from the page's own car), and still there once the simulation's states arrive
  for (let f = 0; f < 120; f++) frame(r, { throttle: 1 });
  const before = r.car.sMeters;
  r.car.teleportToDistance(1000, 30);
  const atOnce = r.car.sMeters;
  frame(r, { throttle: 0.3 });
  frame(r, { throttle: 0.3 });
  check('a teleport is seen at once, never the old position', Math.abs(atOnce - 1000) < 1 && Math.abs(before - 1000) > 50, `${before.toFixed(0)} m → ${atOnce.toFixed(0)} m`);
  check('and the simulation carries on from there', Math.abs(r.car.sMeters - 1001) < 3 && Math.abs(sim.sMeters - r.car.sMeters) < 1, `${r.car.sMeters.toFixed(1)} m`);
  // A paddle: one frame's press is one gear, however many ticks the frame spans
  for (let f = 0; f < 30; f++) frame(r, { throttle: 0.4 });
  const gear = sim.telemetry.gear;
  frame(r, { throttle: 0.4, shiftUp: true });
  for (let f = 0; f < 30; f++) frame(r, { throttle: 0.4 });
  check('a paddle pressed for one frame shifts one gear', sim.telemetry.gear === gear + 1, `gear ${gear} → ${sim.telemetry.gear}`);
  // Overtake and Reverse/Drive: one frame's press is seen on one tick, however many ticks the frame spans (the 2026
  // car flips Overtake on each step that sees the press: on four ticks it went on and straight back off)
  {
    const seen = { overtake: 0, selectGear: 0 };
    const step = sim.step.bind(sim);
    sim.step = (dtS: number, inputs: Partial<ControlInputs>) => {
      if (inputs.overtake) seen.overtake++;
      if (inputs.selectGear) seen.selectGear++;
      return step(dtS, inputs);
    };
    frame(r, { throttle: 0.4, overtake: true });
    frame(r, { throttle: 0.4, selectGear: 1 });
    for (let f = 0; f < 10; f++) frame(r, { throttle: 0.4 });
    sim.step = step;
    check('an Overtake press for one frame is one press in the simulation', seen.overtake === 1, `seen on ${seen.overtake} tick(s)`);
    check('a Drive press for one frame is one press in the simulation', seen.selectGear === 1, `seen on ${seen.selectGear} tick(s)`);
  }

  // Force feedback: every 500 Hz sample of the simulation reaches the game once
  let samples = 0;
  const FRAMES = 240;
  for (let f = 0; f < FRAMES; f++) {
    frame(r, { throttle: 0.5, analogSteer: 0.05 });
    samples += r.car.telemetry.ffbSubframeSamples?.length ?? 0;
  }
  const expectedSamples = Math.round((FRAMES * FRAME_S) / 0.002);
  // The frame that takes them comes before the ticks that make the last ones: within one frame's worth
  check('every force-feedback sample arrives once', Math.abs(samples - expectedSamples) <= 10, `${samples} of ${expectedSamples}`);

  // The game stops driving (pause, a menu): the simulation's clock stops with it
  // (the frame that stops driving still runs: the stop goes out at its end)
  frame(r, {}, false);
  const stopped = !r.loop.runtime.running;
  const sBefore = sim.sMeters;
  for (let f = 0; f < 60; f++) frame(r, {}, false);
  check('the clock stops when the game stops driving', stopped && sim.sMeters === sBefore, `${sim.vxMs.toFixed(1)} m/s held`);
  frame(r, { throttle: 0.5 });
  frame(r, { throttle: 0.5 });
  check('and runs again with the next controls', r.loop.runtime.running && sim.sMeters > sBefore);

  // An AI or online race: the page takes the car back, where the simulation had it
  const sHandBack = r.car.sMeters;
  const vHandBack = r.car.vxMs;
  r.host.endFrame(false);
  check('the page takes the car back where the simulation had it', !r.host.remote && Math.abs(r.twin.sMeters - sHandBack) < 1 && Math.abs(r.twin.vxMs - vHandBack) < 1, `${r.twin.sMeters.toFixed(0)} m at ${(r.twin.vxMs * 3.6).toFixed(0)} km/h`);
  const sTwin = r.twin.sMeters;
  r.car.step(FRAME_S, { throttle: 0.5 });
  r.host.endFrame(false);
  check('and drives it itself', r.twin.sMeters > sTwin && r.car.sMeters === r.twin.sMeters && !r.loop.runtime.running);

  // The worker does not take a car on the move (its own has other tyres and fuel by now): only one fresh on the grid
  r.host.endFrame(true);
  const leftAlone = !r.host.remote;
  r.car.resetToStartGrid(false);
  r.host.endFrame(true);
  frame(r, { throttle: 1 });
  frame(r, { throttle: 1 });
  check('the worker takes the car again only from a grid start', leftAlone && r.host.remote && Math.abs(r.car.sMeters - r.loop.runtime.simulatedCar!.sMeters) < 0.5, `${r.car.sMeters.toFixed(1)} m`);

  // A car change: the old car's commands no longer reach the simulation
  const oldCar = r.car;
  const twin2 = vehicleModelSpec('amg-gt3').createSim(track, null);
  const car2 = r.host.adopt(twin2, 'amg-gt3');
  setUp(car2);
  oldCar.tireCompound = 'soft';
  r.host.endFrame(true);
  const sim2 = r.loop.runtime.simulatedCar!;
  check('after a car change the simulation runs the new car, deaf to the old one', sim2.vehicleId === 'amg-gt3' && sim2.tireCompound === 'medium' && r.host.remote, `${sim2.vehicleId}`);
}

console.log('\n== On the circuit\'s own colliders (autopilot)');
// The track mesh loads on the page; its colliders cross to the simulation as data, and the car there drives on them
const root = loadGlbGeometry('public/tracks/rwanda_official/rwanda_official.glb');
for (const [name, vehicle] of [['f12026-car', 'f12026-car'], ['LC26 as it ships', 'lc26']] as const) {
  setLc26OnRigidBody(true);
  const r = rig(vehicle);
  r.car.attachTrackRoot?.(root);
  r.car.resetToStartGrid(true);
  r.car.aiAutopilot = true;
  r.host.endFrame(true);
  const sim = r.loop.runtime.simulatedCar!;
  const direct = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(direct);
  direct.attachTrackRoot?.(root);
  direct.resetToStartGrid(true);
  direct.aiAutopilot = true;
  let acc = 0;
  for (let f = 0; f < 60 * 20; f++) {
    frame(r, {});
    for (acc += FRAME_S; acc >= SIM_TICK_S; acc -= SIM_TICK_S) direct.step(SIM_TICK_S, {});
  }
  check(`${name}: the simulation's car drives on the colliders it was sent`, sim.groundQuery != null && sim.groundQuery !== r.twin.groundQuery && r.host.remote, sim.constructor.name);
  const worst = worstDifference(poseOf(sim), poseOf(direct));
  check(`${name}: and ends where a car stepped directly on the mesh's colliders does`, worst === 0, worst === 0 ? `${(sim.vxMs * 3.6).toFixed(0)} km/h, ${sim.sMeters.toFixed(0)} m` : `largest difference ${worst.toExponential(2)}`);
  // The same car on the track samples' ground ends elsewhere: the colliders are what it drove on
  const flat = vehicleModelSpec(vehicle).createSim(track, null);
  setUp(flat);
  flat.resetToStartGrid(true);
  flat.aiAutopilot = true;
  for (let t = 0; t < 20 - 1e-9; t += SIM_TICK_S) flat.step(SIM_TICK_S, {});
  check(`${name}: (a car on the track samples' ground ends elsewhere)`, worstDifference(poseOf(flat), poseOf(direct)) > 1e-3);

  if (vehicle === 'f12026-car') {
    // Barrier contact, summed over every tick in the simulation, crosses to the game with the telemetry (race control's
    // wall rules read it): the car steered into the left barrier before turn 1
    r.car.aiAutopilot = false;
    r.car.teleportToDistance(225, 25, -7);
    for (let f = 0; f < 120 && (sim.telemetry.f12026?.wallContactS ?? 0) === 0; f++) frame(r, { throttle: 0.5, analogSteer: -1 });
    for (let f = 0; f < 30; f++) frame(r, { throttle: 0.5, analogSteer: -1 });
    const there = sim.telemetry.f12026?.wallContactS ?? 0;
    const here = r.car.telemetry.f12026?.wallContactS ?? 0;
    check(`${name}: barrier contact, summed in the simulation, reaches the game`, there > 0 && Math.abs(here - there) < 0.02, `${there.toFixed(3)} s there, ${here.toFixed(3)} s here`);
    // A restart puts the car somewhere else: the sum starts again on both cars, so race control, judging any touch from
    // what the game reads, sees no contact while the hand-over settles
    const control = new TrackLimitsMonitor();
    control.reset('practice');
    const judge = (n: number) => {
      const seen: number[] = [];
      for (let f = 0; f < n; f++) {
        const t = r.car.telemetry;
        seen.push(t.f12026?.wallContactS ?? 0);
        const ev = control.update({ nowMs: f * 16, dtS: FRAME_S, lapCount: t.lapCount, distM: r.car.sMeters, offTrack: false, throttle: 0.4, brake: 0, lateralM: 0, curvature: 0, deltaS: null, active: true, wallContactS: t.f12026?.wallContactS, wallRule: 'lap' });
        if (ev) return { ev, seen };
        frame(r, { throttle: 0.4 });
      }
      return { ev: null, seen };
    };
    judge(3);
    r.car.teleportToDistance(400, 20, 0);
    const after = judge(30);
    check(`${name}: after a restart the game's contact sum starts again, and no touch is judged`, after.ev === null && Math.max(...after.seen) < 1e-9, `${after.seen.slice(0, 6).map((v) => v.toFixed(3)).join(' ')} …`);
    // A hard barrier hit, counted in the simulation, reaches the game with the lap count (the lap recorder keeps a lap
    // with one off the online boards, wall-hit.ts); a restart zeroes the count on both cars
    r.car.teleportToDistance(225, 40, -6);
    const hardHits = () => sim.telemetry.f12026?.wallHardHits ?? 0;
    for (let f = 0; f < 120 && hardHits() === 0; f++) frame(r, { throttle: 1, analogSteer: -1 });
    // Braked to a stop, so the count settles and its last telemetry has crossed
    for (let f = 0; f < 90; f++) frame(r, { throttle: 0, brake: 1 });
    const hitThere = hardHits();
    const hitHere = r.car.telemetry.f12026?.wallHardHits ?? 0;
    check(`${name}: a hard barrier hit, counted in the simulation, reaches the game`, hitThere >= 1 && hitHere === hitThere && r.car.telemetry.lapCount === sim.telemetry.lapCount, `${hitThere} there, ${hitHere} here`);
    r.car.teleportToDistance(400, 20, 0);
    for (let f = 0; f < 6; f++) frame(r, { throttle: 0.4 });
    check(`${name}: and a restart zeroes the count on both cars`, hardHits() === 0 && (r.car.telemetry.f12026?.wallHardHits ?? -1) === 0, `${hardHits()} there, ${r.car.telemetry.f12026?.wallHardHits} here`);
  }

  if (vehicle === 'lc26') {
    // The kerbs' blocks (the circuit's surface table, read off the kerb meshes' texture coordinates) are the same under
    // the simulation's car as under the page's: every kerb the track data flags, 0.7 m out from the road's edge
    const here = r.twin.groundQuery!;
    const there = sim.groundQuery!;
    const a = createGroundHit();
    const b = createGroundHit();
    let kerbs = 0;
    let differ = 0;
    let blocks = 0;
    let tallest = 0;
    for (const smp of track.samples) {
      for (const side of [-1, 1]) {
        if (!(side < 0 ? smp.kerbLeft : smp.kerbRight)) continue;
        const reach = side * (smp.width / 2 + 0.7);
        for (let along = 0; along < 1; along += 0.1) {
          const x = smp.position.x + smp.binormal.x * reach + smp.tangent.x * along;
          const z = smp.position.z + smp.binormal.z * reach + smp.tangent.z * along;
          if (!here.query(x, z, smp.position.y + 3, a) || a.surface !== 'kerb') continue;
          kerbs++;
          if (!there.query(x, z, smp.position.y + 3, b) || b.surface !== 'kerb' || b.height !== a.height) differ++;
          if (b.props.bumpRise > 0) blocks++;
          // (the hump alone is a smooth 3 cm; a block's crest stands out against the next sample 10 cm on)
          tallest = Math.max(tallest, b.props.bumpHeightM);
        }
      }
    }
    check("the kerbs' blocks reach the simulation's ground: the same height under both cars at every kerb probed",
      kerbs > 2000 && differ === 0 && blocks === kerbs && tallest === 0.016, `${kerbs} points, ${differ} differ, blocks of ${(tallest * 1000).toFixed(0)} mm`);
  }
}

console.log('\n== Where the simulation runs');
{
  const g = globalThis as { window?: unknown; localStorage?: unknown; Worker?: unknown };
  const kept = new Map<string, string>();
  const inBrowser = (search: string, stored?: string, workers = true) => {
    kept.clear();
    if (stored) kept.set('librecorsa.simMode', stored);
    const had = g.Worker;
    g.window = { location: { search } };
    g.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) };
    g.Worker = workers ? class {} : undefined;
    const out = { mode: simMode(), kept: kept.get('librecorsa.simMode') };
    delete g.window;
    delete g.localStorage;
    g.Worker = had;
    return out;
  };
  check('in the worker, in a browser that never chose', inBrowser('').mode === 'worker' && inBrowser('', 'worker').mode === 'worker');
  const asked = inBrowser('?sim=main');
  const back = inBrowser('?sim=worker', 'main');
  check('on the page when asked for in the address, kept for the browser, and undone the same way',
    asked.mode === 'main' && asked.kept === 'main' && inBrowser('', 'main').mode === 'main' && back.mode === 'worker' && back.kept === 'worker');
  check('on the page where there are no workers, and off the browser', inBrowser('', undefined, false).mode === 'main' && simMode() === 'main');
}

console.log("\n== The driver's clutch pedal through the messages");
{
  setLc26OnRigidBody(false);
  const r = rig('bmw-m1-procar');
  for (let f = 0; f < 150; f++) frame(r, { throttle: 0.6, clutch: 1 });
  const heldKmh = r.car.telemetry.speedKmh;
  const heldRpm = r.car.telemetry.rpm;
  check("clutch held: the simulation's car revs on the spot", heldKmh < 1 && heldRpm > 2500, `${heldKmh.toFixed(2)} km/h, ${Math.round(heldRpm)} rpm`);
  for (let f = 0; f < 150; f++) frame(r, { throttle: 0.6 });
  check('clutch let go: it drives off', r.car.telemetry.speedKmh > 10, `${r.car.telemetry.speedKmh.toFixed(1)} km/h`);
  // A neutral press is one press through the messages, and the gear for the speed goes back in on a paddle
  r.car.autoGearbox = false;
  frame(r, { throttle: 0, neutral: true });
  for (let f = 0; f < 30; f++) frame(r, { throttle: 0 });
  check('neutral press: out of gear in the simulation', r.car.telemetry.gear === 0, `gear ${r.car.telemetry.gear}`);
  frame(r, { throttle: 0, shiftUp: true });
  for (let f = 0; f < 10; f++) frame(r, { throttle: 0 });
  check('a paddle out of neutral on the move: a gear for the speed', r.car.telemetry.gear >= 1, `gear ${r.car.telemetry.gear}, ${r.car.telemetry.speedKmh.toFixed(0)} km/h`);
}

console.log("\n== The cars drawn at the frame's time, when the frame's code runs late (#160)");
{
  // The game hands the host its frames' timestamps. A frame whose code starts late finds a state the simulation made
  // after the time the frame is drawn for: the car is carried back to that time, not left where the state had it
  setLc26OnRigidBody(false);
  const loop = loopbackTransport();
  let frameMs = 0;
  const host = createSimHost(loop.transport, () => frameMs);
  const car = host.adopt(vehicleModelSpec('lc26').createSim(track, null), 'lc26');
  setUp(car);
  host.endFrame(true);
  for (let f = 0; f < 240; f++) {
    frameMs = loop.wallNowMs();
    car.step(FRAME_S, controls(f));
    loop.advance(FRAME_S);
    host.endFrame(true);
  }
  const v = loop.runtime.simulatedCar!.worldVelocity!.clone();
  const drawnAt = (behindMs: number) => {
    frameMs = loop.wallNowMs() - behindMs;
    car.step(FRAME_S, controls(240));
    return car.worldPosition.clone();
  };
  const onTime = drawnAt(0);
  const worst = Math.max(...[2, 6, 12].map((ms) => onTime.clone().addScaledVector(v, -ms / 1000).distanceTo(drawnAt(ms))));
  check('the player\'s car: a frame drawn for a time before the newest state shows the car that much further back', worst < 1e-9, `${(v.length() * 3.6).toFixed(0)} km/h, off by ${worst.toExponential(1)} m`);

  // The AI cars of a worker race, from their packed poses
  const peers = new FieldPeers([{ peerId: 'ai-1', driverCode: 'AAA', teamColorHex: '#ffffff', vehicle: 'lc26' }], null);
  const packed = new Float64Array(FIELD_POSE_STRIDE);
  packed.set([100, 0, 200, 0, 0, 0, 1, 0, 0, 70], 0);
  peers.apply(packed);
  const shownZ = (leadS: number) => peers.shownAt(leadS)[0].position.z;
  check('the AI cars: carried back as well as forward to the frame\'s time', Math.abs(shownZ(0.004) - 200.28) < 1e-9 && Math.abs(shownZ(-0.006) - 199.58) < 1e-9, `${shownZ(0.004).toFixed(2)} m, ${shownZ(-0.006).toFixed(2)} m`);
}

console.log('\n== A pit stop on the same compound (f12026-car)');
{
  // The crew fits a new set of the compound already on (`fitNewTyres`): the simulation's car gets new tyres too. A new
  // set comes without the run's heat
  const r = rig('f12026-car');
  r.host.endFrame(true);
  const sim = r.loop.runtime.simulatedCar!;
  const heat = (c: SimulatorCar) => c.telemetry.tireTempsC.reduce((a, t) => a + t, 0) / 4;
  for (let f = 0; f < 600; f++) frame(r, { throttle: 0.7 });
  const run = heat(sim);
  const fresh = new F12026CarSim(track);
  fresh.tireCompound = r.car.tireCompound;
  const cold = heat(fresh);
  r.car.fitNewTyres?.();
  frame(r, { throttle: 0 });
  const after = heat(sim);
  check('a new set of the same compound reaches the simulation', Math.abs(run - cold) > 2 && Math.abs(after - cold) < Math.abs(run - cold) / 4, `${run.toFixed(1)} °C → ${after.toFixed(1)} °C (a new set ${cold.toFixed(1)} °C)`);
}

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll simulation-runtime checks passed.');
