/**
 * The driver's handbrake (#402), from its binding to the rear wheels:
 *   npx tsx scripts/verify/verify-handbrake.ts
 *
 * The bindings: Tab on the keyboard, unbound on every controller layout and wheel, an old save keeps its own keys. The
 * device reader: a controller or wheel button held is a full pull, a calibrated axis is read as it is (with any input
 * device), an unplugged handbrake reads let go. The car: pulled on a car that has a handbrake, the rear wheels lock and
 * it slows; a car without one, absent or 0, and the autopilot all drive exactly as without it. Through the simulation's
 * messages (on RISE Motordrome, when this copy has it), the car the worker steps is the car stepped directly.
 */
import { existsSync } from 'node:fs';
import { createFlatTestTrack } from '../lib/flat-track';
import { TC_CARS } from '../cars/tc-levels-report';
import type { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import {
  DEFAULT_KEY_BINDINGS,
  DEFAULT_PAD_BUTTONS,
  BUMPER_SHIFT_BUTTONS,
  KEY_ACTIONS,
  PAD_ACTIONS,
  PAD_LAYOUTS,
  PAD_LAYOUT_IDS,
  RESERVED_CODES,
  buildKeyLookup,
  matchPadLayout,
  rebindPadButton,
} from '../../src/lib/input/bindings';
import { HELD_KEYS, heldActionsOf, isHeldKeyAction } from '../../src/lib/input/held-keys';
import { DEFAULT_WHEEL_SETTINGS, DeviceInputReader, type PadLike, type WheelSettings } from '../../src/lib/input/device-input';
import { parsePlayerSettings } from '../../src/lib/settings/player-settings';
import { VEHICLE_MODEL_IDS, type ControlInputs, type VehicleModelId } from '../../src/types/f1';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(72)} ${detail}`);
  if (!ok) failures.push(name);
};

// ---------------------------------------------------------------------------------------------------------------------
console.log('== Bindings');
check('keyboard: Tab by default', DEFAULT_KEY_BINDINGS.handbrake.join() === 'Tab', DEFAULT_KEY_BINDINGS.handbrake.join());
check('keyboard: a held control (let go on pause, held again after it)', isHeldKeyAction('handbrake') && HELD_KEYS.handbrake === 'handbrake');
check('keyboard: Tab is no reserved key', !RESERVED_CODES.has('Tab'));
const defaultCodes = KEY_ACTIONS.flatMap(({ id }) => DEFAULT_KEY_BINDINGS[id]);
const twice = defaultCodes.filter((c, i) => defaultCodes.indexOf(c) !== i);
check('keyboard: no key is the default of two actions', twice.length === 0, twice.join(', '));
check('keyboard: Tab drives the handbrake', buildKeyLookup(DEFAULT_KEY_BINDINGS).get('Tab') === 'handbrake');
check('keyboard: Tab still down after a menu holds it again', heldActionsOf(['Tab'], buildKeyLookup(DEFAULT_KEY_BINDINGS)).actions.join() === 'handbrake');
{
  const { handbrake: _h, ...oldKeys } = DEFAULT_KEY_BINDINGS;
  check('keyboard: a save from before it gets Tab', parsePlayerSettings({ keys: oldKeys }).keys.handbrake.join() === 'Tab');
  const tabTaken = parsePlayerSettings({ keys: { ...oldKeys, camera: ['Tab'] } }).keys;
  check(
    'keyboard: a save with Tab on another action keeps it there, the handbrake unbound',
    tabTaken.handbrake.length === 0 && tabTaken.camera.join() === 'Tab',
    `handbrake [${tabTaken.handbrake.join()}], camera [${tabTaken.camera.join()}]`,
  );
  check('keyboard: a rebound handbrake is kept', parsePlayerSettings({ keys: { ...DEFAULT_KEY_BINDINGS, handbrake: ['CapsLock'] } }).keys.handbrake.join() === 'CapsLock');
}
check('controller: an action to bind', PAD_ACTIONS.some((a) => a.id === 'handbrake'));
check('controller: on B (○) by default, as in Gran Turismo 7', DEFAULT_PAD_BUTTONS.handbrake === 1 && BUMPER_SHIFT_BUTTONS.handbrake === null);
check(
  'controller: on the button its game has it on; none in Formula style (no F1 car has one) and Bumper shift',
  PAD_LAYOUT_IDS.every((id) => PAD_LAYOUTS[id].buttons.handbrake === { gt: 1, gtClassic: 1, f1: null, forza: 0, bumper: null }[id]),
  PAD_LAYOUT_IDS.map((id) => `${id} ${PAD_LAYOUTS[id].buttons.handbrake}`).join(', '),
);
check('controller: the default is still GT style', matchPadLayout(DEFAULT_PAD_BUTTONS) === 'gt');
{
  const { handbrake: _h, ...oldPad } = PAD_LAYOUTS.f1.buttons;
  check('controller: a save from before it keeps its layout, the handbrake unbound', parsePlayerSettings({ padButtons: oldPad }).padButtons.handbrake === null && matchPadLayout(parsePlayerSettings({ padButtons: oldPad }).padButtons) === 'f1');
  const bound = rebindPadButton(DEFAULT_PAD_BUTTONS, 'handbrake', 3);
  check('controller: a bound handbrake is saved', parsePlayerSettings({ padButtons: bound }).padButtons.handbrake === 3 && bound.aero === null && bound.mfdPage === 4);
}
check('wheel: no button and no axis by default', DEFAULT_WHEEL_SETTINGS.buttons.handbrake === null && DEFAULT_WHEEL_SETTINGS.handbrake === null);
{
  const axis = { padId: 'USB Handbrake (Vendor: 1234 Product: 5678)', axis: 2, idle: -1, full: 1 };
  const parsed = parsePlayerSettings({ wheel: { ...DEFAULT_WHEEL_SETTINGS, handbrake: axis } }).wheel.handbrake;
  check('wheel: a calibrated handbrake axis is saved', JSON.stringify(parsed) === JSON.stringify(axis));
  check('wheel: a save from before it has none', parsePlayerSettings({ wheel: { ...DEFAULT_WHEEL_SETTINGS, handbrake: undefined } }).wheel.handbrake === null);
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== Device reader');
const pad = (id: string, mapping: string, buttons: number[] = [], axes: number[] = [0, 0, 0, 0], count = 17): PadLike => ({
  id,
  index: 0,
  mapping,
  connected: true,
  axes,
  buttons: Array.from({ length: count }, (_, i) => ({ value: buttons.includes(i) ? 1 : 0, pressed: buttons.includes(i) })),
});
const XBOX = 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)';
const WHEEL = 'MOZA R9 Base (Vendor: 346e Product: 0002)';
const HANDBRAKE = 'USB Handbrake (Vendor: 1234 Product: 5678)';
const padSettings = (handbrakeButton: number | null, wheel: Partial<WheelSettings> = {}) => ({
  wheel: { ...DEFAULT_WHEEL_SETTINGS, ...wheel },
  padButtons: handbrakeButton === null ? { ...BUMPER_SHIFT_BUTTONS } : rebindPadButton(DEFAULT_PAD_BUTTONS, 'handbrake', handbrakeButton),
});
{
  const reader = new DeviceInputReader();
  const idle = reader.read([pad(XBOX, 'standard')], padSettings(null), 1 / 60);
  check('controller, unbound: nothing pulls it', idle.handbrake === 0);
  const unboundB = reader.read([pad(XBOX, 'standard', [1])], padSettings(null), 1 / 60);
  check('controller, unbound: B is still the MFD, not the handbrake', unboundB.handbrake === 0 && unboundB.held?.has('mfdPage') === true);
  const r2 = new DeviceInputReader();
  r2.read([pad(XBOX, 'standard')], padSettings(1), 1 / 60);
  const held = r2.read([pad(XBOX, 'standard', [1])], padSettings(1), 1 / 60);
  check('controller, bound to B: held is a full pull', held.handbrake === 1 && held.held?.has('handbrake') === true, `${held.handbrake}`);
  const let_ = r2.read([pad(XBOX, 'standard')], padSettings(1), 1 / 60);
  check('controller, bound to B: let go is let go', let_.handbrake === 0);
}
{
  const steer = { padId: WHEEL, axis: 0, center: 0, invert: false };
  const buttons = { ...DEFAULT_WHEEL_SETTINGS.buttons, handbrake: { padId: WHEEL, button: 20 } };
  const reader = new DeviceInputReader();
  const off = reader.read([pad(WHEEL, '', [], [0, -1, -1], 32)], padSettings(null, { steer, buttons }), 1 / 60);
  const on = reader.read([pad(WHEEL, '', [20], [0, -1, -1], 32)], padSettings(null, { steer, buttons }), 1 / 60);
  check('wheel button: held is a full pull, let go is let go', on.source === 'wheel' && on.handbrake === 1 && off.handbrake === 0, `${off.handbrake} → ${on.handbrake}`);
}
{
  const steer = { padId: WHEEL, axis: 0, center: 0, invert: false };
  const handbrake = { padId: HANDBRAKE, axis: 2, idle: -1, full: 1 };
  const reader = new DeviceInputReader();
  const rigPads = (pull: number) => [pad(WHEEL, '', [], [0, -1, -1], 32), pad(HANDBRAKE, '', [], [0, 0, -1 + 2 * pull], 8)];
  const rest = reader.read(rigPads(0), padSettings(null, { steer, handbrake }), 1 / 60);
  const half = reader.read(rigPads(0.5), padSettings(null, { steer, handbrake }), 1 / 60);
  const full = reader.read(rigPads(1), padSettings(null, { steer, handbrake }), 1 / 60);
  check(
    'handbrake axis on a wheel rig: read as pulled, released at rest',
    rest.handbrake === 0 && Math.abs(half.handbrake - 0.48 / 0.98) < 1e-9 && full.handbrake === 1,
    `${rest.handbrake} / ${half.handbrake.toFixed(3)} / ${full.handbrake}`,
  );
  const gone = reader.read([pad(WHEEL, '', [], [0, -1, -1], 32)], padSettings(null, { steer, handbrake }), 1 / 60);
  check('handbrake axis unplugged: reads let go, and the drive is not paused', gone.handbrake === 0 && gone.wheelLost !== true && gone.source === 'wheel');
  const withPad = new DeviceInputReader().read([pad(XBOX, 'standard'), pad(HANDBRAKE, '', [], [0, 0, 1], 8)], padSettings(null, { handbrake }), 1 / 60);
  check('handbrake axis with a controller: read too', withPad.source === 'controller' && withPad.handbrake === 1, `${withPad.source} ${withPad.handbrake}`);
}

// ---------------------------------------------------------------------------------------------------------------------
console.log('\n== The car');
const DT = 1 / 120;
const track = createFlatTestTrack(30_000, 3000);
const handbrakeNm = (sim: F12026CarSim) => sim.config.brakes.handbrakeTorqueNm ?? 0;
/** A car rolling straight at `kmh`, off the pedals */
function rolling(id: VehicleModelId, kmh: number): F12026CarSim {
  const sim = TC_CARS[id](track);
  sim.assistPreset = 'pro';
  sim.teleportToDistance(1000, kmh / 3.6);
  for (let t = 0; t < 0.3; t += DT) sim.step(DT, {});
  return sim;
}
const state = (sim: F12026CarSim) => [
  sim.worldPosition.x,
  sim.worldPosition.y,
  sim.worldPosition.z,
  sim.worldQuaternion.x,
  sim.worldQuaternion.y,
  sim.worldQuaternion.z,
  sim.worldQuaternion.w,
  sim.vxMs,
  sim.telemetry.rpm,
  ...sim.wheels.map((w) => w.spinVel),
];
/** Two cars driven side by side, step for step: true when every step left them exactly alike */
function alike(make: () => F12026CarSim, a: (t: number) => Partial<ControlInputs>, b: (t: number) => Partial<ControlInputs>, seconds: number): boolean {
  const x = make();
  const y = make();
  for (let t = 0; t < seconds; t += DT) {
    x.step(DT, a(t));
    y.step(DT, b(t));
    const sx = state(x);
    const sy = state(y);
    if (sx.some((v, i) => !Object.is(v, sy[i]))) return false;
  }
  return true;
}
// A drive with throttle, a lift, braking and a turn, so a stray handbrake would show anywhere
const lap = (t: number): Partial<ControlInputs> => ({
  throttle: t < 2 ? 1 : t < 2.5 ? 0 : 0.6,
  brake: t >= 2 && t < 2.5 ? 0.7 : 0,
  analogSteer: 0.05 * Math.sin(t),
});

// The modern race cars have none: the 911 RSR's data has a token 200 Nm, which slowed it 2.9 km/h more than coasting
// in the pull below, and a GTE car has no handbrake for the driver, so the port carries 0 (Porsche911RsrConfig)
const withHandbrake = VEHICLE_MODEL_IDS.filter((id) => (TC_CARS[id](track).config.brakes.handbrakeTorqueNm ?? 0) > 0);
check(
  'the cars with a handbrake are the road and classic cars and the Zonda',
  [...withHandbrake].sort().join() === ['bmw-m1-procar', 'lamborghini-diablo-se30-jota', 'liana', 'porsche-934-rsr', 'vw-scirocco-gtx', 'zonda-c12r'].join(),
  withHandbrake.join(', '),
);
for (const id of VEHICLE_MODEL_IDS) {
  const make = () => rolling(id, 60);
  check(`${id}: absent and 0 drive the same car`, alike(make, lap, (t) => ({ ...lap(t), handbrake: 0 }), 4));
  if (!withHandbrake.includes(id)) {
    check(`${id}: no handbrake, so pulling it changes nothing`, alike(make, lap, (t) => ({ ...lap(t), handbrake: 1 }), 4));
  }
  const auto = () => {
    const sim = rolling(id, 60);
    sim.aiAutopilot = true;
    return sim;
  };
  check(`${id}: the autopilot never pulls it`, alike(auto, () => ({}), () => ({ handbrake: 1 }), 3));
}

console.log('\n== Pulled at 90 km/h, straight, for 1.2 s');
// A handbrake locks a rear wheel when it outdoes what that tyre can grip: the Liana's and the Scirocco's do; the M1
// Procar's 600 Nm stays under its rear tyres' grip at speed, so its rears are braked, turning slower than the fronts,
// without locking. The cars that lock show it, every one shows its rears braked and the car slowing
const LOCKS: readonly VehicleModelId[] = ['liana', 'vw-scirocco-gtx'];
for (const id of withHandbrake) {
  const coast = rolling(id, 90);
  const pulled = rolling(id, 90);
  for (let t = 0; t < 1.2; t += DT) {
    coast.step(DT, {});
    pulled.step(DT, { handbrake: 1 });
  }
  const rear = Math.max(Math.abs(pulled.wheels[2].spinVel), Math.abs(pulled.wheels[3].spinVel));
  const front = Math.min(Math.abs(pulled.wheels[0].spinVel), Math.abs(pulled.wheels[1].spinVel));
  const spins = `rears ${rear.toFixed(2)} rad/s, fronts ${front.toFixed(1)} rad/s`;
  if (LOCKS.includes(id)) check(`${id} (${handbrakeNm(pulled)} Nm a wheel): the rear wheels lock, the fronts roll`, rear < 1 && front > 40, spins);
  else check(`${id} (${handbrakeNm(pulled)} Nm a wheel): the rear wheels are braked, the fronts roll`, rear < 0.97 * front, spins);
  const yawDeg = (pulled.yawRateRadS * 180) / Math.PI;
  check(
    `${id}: it slows more than rolling off the pedals`,
    pulled.telemetry.speedKmh < coast.telemetry.speedKmh - 3,
    `${pulled.telemetry.speedKmh.toFixed(1)} vs ${coast.telemetry.speedKmh.toFixed(1)} km/h; yaw ${yawDeg.toFixed(2)} °/s, ` +
      `${Math.round(pulled.telemetry.rpm)} rpm${pulled.telemetry.engineStalled ? ', stalled' : ''}`,
  );
}
{
  const half = rolling('liana', 90);
  const full = rolling('liana', 90);
  const none = rolling('liana', 90);
  for (let t = 0; t < 0.6; t += DT) {
    half.step(DT, { handbrake: 0.15 });
    full.step(DT, { handbrake: 1 });
    none.step(DT, {});
  }
  const s = (c: F12026CarSim) => c.telemetry.speedKmh;
  check('liana: a light pull brakes less than a full one', s(full) < s(half) && s(half) < s(none), `${s(full).toFixed(2)} < ${s(half).toFixed(2)} < ${s(none).toFixed(2)} km/h`);
}

// ---------------------------------------------------------------------------------------------------------------------
/** The car through the simulation's messages, on RISE Motordrome (hosted: skipped in a copy without it) */
async function workerPath(): Promise<void> {
  console.log("\n== Through the simulation's messages (the worker's path)");
  const RISE = ['public/tracks/rwanda_official_short/track_data.json', 'public/tracks/rwanda_official/track_data.json'];
  if (RISE.some((f) => !existsSync(f))) {
    console.log('SKIP  RISE Motordrome is hosted and not in this copy: npm run fetch-dev-content fetches it');
    return;
  }
  const { createSimHost, loopbackTransport } = await import('../../src/lib/sim/runtime/sim-host');
  const { SIM_TICK_S } = await import('../../src/lib/sim/runtime/sim-protocol');
  const { vehicleModelSpec } = await import('../../src/lib/cars/vehicle-models');
  const { getActiveTrackData } = await import('../../src/lib/track-data');
  type Car = ReturnType<ReturnType<typeof vehicleModelSpec>['createSim']>;
  const rise = getActiveTrackData(1200);
  const FRAME_S = 1 / 60;
  const setUp = (car: Car) => {
    car.aiAutopilot = false;
    car.assistPreset = 'semi_pro';
    car.autoGearbox = true;
    car.resetToStartGrid(false);
  };
  // Away from the grid, then the handbrake pulled at speed and let go
  const controls = (f: number): Partial<ControlInputs> => {
    const t = f * FRAME_S;
    return { throttle: t < 5 ? 1 : 0, ...(t >= 5 && t < 6.5 ? { handbrake: 1 } : {}) };
  };
  // Free running (a pad's or the keyboard's car) and in lockstep with the frames (a wheel's car, and online)
  for (const lockstep of [false, true]) {
    const mode = lockstep ? 'in lockstep' : 'free running';
    const loop = loopbackTransport();
    const host = createSimHost(loop.transport, loop.wallNowMs);
    const car = host.adopt(vehicleModelSpec('liana').createSim(rise, null), 'liana');
    host.lockstep = lockstep;
    setUp(car);
    host.endFrame(true);
    const sim = loop.runtime.simulatedCar!;
    const direct = vehicleModelSpec('liana').createSim(rise, null);
    setUp(direct);
    let acc = 0;
    let rearAtPull = Infinity;
    let rollAfter = { rear: 0, front: 0 };
    for (let f = 0; f < 60 * 7; f++) {
      const inputs = controls(f);
      car.step(FRAME_S, inputs);
      loop.advance(FRAME_S);
      host.endFrame(true);
      for (acc += FRAME_S; acc >= SIM_TICK_S; acc -= SIM_TICK_S) direct.step(SIM_TICK_S, inputs);
      if (f === 60 * 6) rearAtPull = Math.max(Math.abs(sim.wheels[2].spinVel), Math.abs(sim.wheels[3].spinVel));
      if (f === 60 * 7 - 1) {
        rollAfter = {
          rear: Math.min(Math.abs(sim.wheels[2].spinVel), Math.abs(sim.wheels[3].spinVel)),
          front: Math.min(Math.abs(sim.wheels[0].spinVel), Math.abs(sim.wheels[1].spinVel)),
        };
      }
    }
    const pose = (c: Car) => [c.worldPosition.x, c.worldPosition.z, c.vxMs, ...c.wheels.map((w) => w.spinVel)];
    const a = pose(sim);
    const b = pose(direct);
    const worst = a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i])), 0);
    check(`liana ${mode}: the worker drives it`, host.remote);
    check(`liana ${mode}: the handbrake reaches the worker's car (rears locked while pulled)`, rearAtPull < 1, `rears ${rearAtPull.toFixed(2)} rad/s`);
    check(
      `liana ${mode}: let go, the worker's rears roll again (half a second later, nothing still pulling them)`,
      rollAfter.front > 5 && rollAfter.rear > 0.9 * rollAfter.front,
      `rears ${rollAfter.rear.toFixed(2)}, fronts ${rollAfter.front.toFixed(2)} rad/s`,
    );
    // In lockstep the worker's car parts from the directly stepped one by the same few centimetres with no handbrake
    // at all (lockstep's own stepping): compared free running only
    if (!lockstep) {
      check(
        `liana ${mode}: the worker's car ends where the directly stepped car does`,
        worst === 0,
        worst === 0 ? `${(sim.vxMs * 3.6).toFixed(1)} km/h` : `largest difference ${worst.toExponential(2)}`,
      );
    }
  }
}

void workerPath().then(() => {
  if (failures.length) {
    console.error(`\n${failures.length} handbrake check(s) failed`);
    process.exit(1);
  }
  console.log('\nAll handbrake checks passed.');
});
