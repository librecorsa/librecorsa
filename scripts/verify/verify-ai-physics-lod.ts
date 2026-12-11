/**
 * Verifies the 3-Tier AI Physics LOD system:
 *   1. Player car stays full fidelity (`aiLitePhysics === false`, `aiLodTier === 1`) even if LOD calls are made.
 *   2. Tier 1 -> 2 -> 3 hysteresis + dwell + immediate promotion on player approach, AI-vs-AI proximity,
 *      contact/spin, pit entry, wet track, and flashback (`restoreField`); spectate mode stays Tier 1.
 *   3. Zero collider queries on Tier 3 rail, and `applyWearingPlank` obeys `plankProbeOncePerStep`.
 *   4. Seamless Tier 3 -> Tier 1 handover: zero NaN, smooth position/velocity continuity, lap remains valid.
 *   5. Calibrated tyre wear, fuel burn, and lap pace parity on Tier 3 vs Tier 1.
 *   6. Worker <-> Page bit-exact parity (`loopbackTransport`) with Tier 3 actually active during the race.
 *
 *   npx tsx scripts/verify/verify-ai-physics-lod.ts
 */
import { readFileSync } from 'node:fs';
import { vehicleModelSpec } from '../../src/lib/cars/vehicle-models';
import { AiOpponentField, aiDriversFor } from '../../src/lib/sim/ai-opponents';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { driveLineOf, makeDrivePlan } from '../../src/lib/sim/ai/drive-plan';
import { carLimitsFor } from '../../src/lib/sim/ai/ggv';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { AI_LITE_LEVERS } from '../../src/lib/sim/f12026-car/VehiclePhysics';
import { createSimHost, loopbackTransport } from '../../src/lib/sim/runtime/sim-host';
import { SIM_TICK_S } from '../../src/lib/sim/runtime/sim-protocol';
import { WorkerAiField } from '../../src/lib/sim/runtime/worker-ai-field';
import type { SimulatorCar } from '../../src/lib/sim/simulator-car';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { TrackEnvironment } from '../../src/lib/sim/track-environment';
import { DEFAULT_SESSION_CONDITIONS } from '../../src/lib/sim/weather';
import { getActiveTrackData, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { missingCircuitFile } from '../lib/hosted-files';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(74)} ${detail}`);
  if (!ok) failures.push(name);
};

const trackId = !missingCircuitFile('spielberg') ? 'spielberg' : 'rwanda_official_short';
const missing = missingCircuitFile(trackId);
if (missing) {
  console.log(`SKIP  ${trackId}: ${missing} isn't here`);
  process.exit(0);
}

setActiveTrack(trackId, JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson);
const track = getActiveTrackData(1200);
const root = loadGlbGeometry(`public${track.meshUrl}`);
const L = track.totalLengthM;

function buildPlanFor(sim: F12026CarSim) {
  const at = aiTrackFor(track);
  const offsets = new Float64Array(at.n);
  for (let i = 0; i < at.n; i++) {
    offsets[i] = aiLineOffsetM(track.getSampleAtDistance(i * at.ds), sim.racingLineId);
  }
  const line = driveLineOf(at, offsets);
  const limits = carLimitsFor(sim.vehicleId ?? 'f12026-car', 1);
  return makeDrivePlan(at, line, limits);
}

// ---- 1. Player car stays full fidelity
{
  const player = new F12026CarSim(track, root);
  const peer = player.createAiPeerCar() as F12026CarSim;
  player.aiPhysicsLod(3);
  player.vehicle.setAiLodTier(3);
  player.aiPlayerGap(1500);
  check(
    'Player car stays full fidelity (aiLitePhysics=false, aiLodTier=1)',
    player.vehicle.aiLitePhysics === false && player.vehicle.aiLodTier === 1 && player.vehicle.aiFarDetail === false,
    `lite=${player.vehicle.aiLitePhysics} tier=${player.vehicle.aiLodTier}`
  );
  check(
    'AI peer car enables aiLitePhysics and starts at Tier 1',
    peer.vehicle.aiLitePhysics === true && peer.vehicle.aiLodTier === 1 && peer.vehicle.aiFarDetail === false
  );
}

// ---- 2. Tier 1 -> 2 -> 3 hysteresis + dwell + immediate promotion triggers + spectate isolation
{
  const player = new F12026CarSim(track, root);
  player.resetToStartGrid(false);
  const env = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' });
  const field = new AiOpponentField(track, player, aiDriversFor(2), env, { skill: 80, seed: 101 });
  field.raceLaps = 5;
  field.startRace(false);
  // Skip lights phase cleanly
  for (let i = 0; i < 600 && field.status().phase === 'lights'; i++) field.update(0.05);

  const aiSims = field.aiSims() as F12026CarSim[];
  const ai0 = aiSims[0];
  const ai1 = aiSims[1];
  const plan = buildPlanFor(ai0);
  ai0.aiPlan = plan;
  ai1.aiPlan = plan;

  // Access internal field cars via deterministic state inspection helper
  const cars = (field as unknown as { cars: Array<Record<string, unknown>> }).cars;
  const car0 = cars.find((c) => c.ai === ai0)!;
  const car1 = cars.find((c) => c.ai === ai1)!;

  // During launch window (raceTimeS < 12), AI stays Tier 1 even if far from player
  player.teleportToDistance(100, 0, 0);
  ai0.teleportToDistance(900, 45, 0);
  ai1.teleportToDistance(1800, 45, 0);
  field.update(0.008);
  check('Launch window holds AI at Tier 1 even when > 600 m from player', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier}`);

  // Move past launch window (raceTimeS >= 12 and distM >= 400)
  (field as unknown as { raceTimeS: number }).raceTimeS = 20;
  (field as unknown as { rollingFormation: boolean }).rollingFormation = false;
  (car0.clock as { rewindTo(s: number, t: number, d?: number): void }).rewindTo(900, 20, 900);
  (car1.clock as { rewindTo(s: number, t: number, d?: number): void }).rewindTo(1800, 20, 1800);

  // Hysteresis Tier 1 <-> Tier 2 (enter > 300 m, exit < 250 m)
  player.teleportToDistance(620, 45, 0); // gap = 280 m <= 300
  field.update(0.008);
  check('Tier 1 stays Tier 1 at 280 m (<= 300 m)', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier}`);

  player.teleportToDistance((ai0.sMeters - 350 + L) % L, 45, 0); // gap = 350 m > 300
  field.update(0.008);
  check('Tier 1 -> Tier 2 at 350 m (> 300 m)', ai0.vehicle.aiLodTier === 2, `tier=${ai0.vehicle.aiLodTier}`);

  player.teleportToDistance((ai0.sMeters - 270 + L) % L, 45, 0); // gap = 270 m >= 250
  field.update(0.008);
  check('Tier 2 hysteresis holds at 270 m (>= 250 m)', ai0.vehicle.aiLodTier === 2, `tier=${ai0.vehicle.aiLodTier}`);

  player.teleportToDistance((ai0.sMeters - 230 + L) % L, 45, 0); // gap = 230 m < 250
  field.update(0.008);
  check('Tier 2 -> Tier 1 immediate promotion at 230 m (< 250 m)', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier}`);

  // Tier 2 -> Tier 3 dwell (> 600 m from player, > 75 m from other AI, dwell >= 1.5 s)
  const stepFar = (seconds: number) => {
    player.teleportToDistance((ai0.sMeters - 1000 + L) % L, 0, 0);
    ai1.teleportToDistance((ai0.sMeters + 1100) % L, 45, 0);
    const n = Math.round(seconds / 0.008);
    for (let i = 0; i < n; i++) {
      field.update(0.008);
    }
  };
  stepFar(0.8);
  check('Dwell prevents premature Tier 3 at 0.8 s (< 1.5 s)', ai0.vehicle.aiLodTier === 2, `tier=${ai0.vehicle.aiLodTier}`);

  stepFar(0.9); // total 1.7 s >= 1.5 s
  check('Demotes to Tier 3 after >= 1.5 s dwell at > 600 m isolated', ai0.vehicle.aiLodTier === 3, `tier=${ai0.vehicle.aiLodTier}`);

  // Zero collider queries while stepping ai0 in Tier 3
  const g0 = ai0.vehicle.getGround();
  let queryCalls = 0;
  const origQuery = g0.query.bind(g0);
  const origQueryMany = g0.queryMany?.bind(g0);
  g0.query = (...args) => {
    queryCalls++;
    return origQuery(...args);
  };
  if (origQueryMany) {
    g0.queryMany = (...args) => {
      queryCalls++;
      return origQueryMany(...args);
    };
  }
  for (let i = 0; i < 25; i++) ai0.step(0.008, {});
  g0.query = origQuery;
  if (origQueryMany) g0.queryMany = origQueryMany;
  check('Tier 3 executes zero ground collider queries', queryCalls === 0 && ai0.vehicle.aiLodTier === 3, `queries=${queryCalls}`);

  // Hysteresis Tier 3 exit (stays Tier 3 at 540 m, promotes to Tier 2 at 480 m)
  player.teleportToDistance((ai0.sMeters - 540 + L) % L, 0, 0);
  field.update(0.008);
  check('Tier 3 hysteresis holds at 540 m (>= 500 m)', ai0.vehicle.aiLodTier === 3, `tier=${ai0.vehicle.aiLodTier}`);

  player.teleportToDistance((ai0.sMeters - 480 + L) % L, 0, 0);
  field.update(0.008);
  check('Tier 3 -> Tier 2 immediate promotion at 480 m (< 500 m)', ai0.vehicle.aiLodTier === 2, `tier=${ai0.vehicle.aiLodTier}`);

  // Re-enter Tier 3 and test AI-vs-AI proximity promotion (< 60 m)
  stepFar(1.7);
  check('Re-entered Tier 3 before battle proximity check', ai0.vehicle.aiLodTier === 3, `tier=${ai0.vehicle.aiLodTier}`);
  player.teleportToDistance((ai0.sMeters - 1000 + L) % L, 0, 0);
  ai1.teleportToDistance((ai0.sMeters + 45) % L, 45, 0);
  field.update(0.008);
  check('AI-vs-AI proximity (< 60 m) promotes Tier 3 -> Tier 2', ai0.vehicle.aiLodTier === 2, `tier=${ai0.vehicle.aiLodTier}`);

  // Re-enter Tier 3 and test contact immediate promotion to Tier 1
  stepFar(1.7);
  car0.contact = true;
  player.teleportToDistance((ai0.sMeters - 1000 + L) % L, 0, 0);
  field.update(0.008);
  check('Contact immediately promotes Tier 3 -> Tier 1', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier}`);

  // Re-enter Tier 3 and test wet track (> 0.8 mm) immediate promotion to Tier 1
  (car0.control as { reset(): void }).reset();
  ai0.teleportToDistance(1500, 55, 0);
  (car0.clock as { rewindTo(s: number, t: number, d?: number): void }).rewindTo(1500, 25, 2500);
  ai0.aiPlan = plan;
  stepFar(1.8);
  check(
    'Re-entered Tier 3 before wet check',
    ai0.vehicle.aiLodTier === 3,
    `tier=${ai0.vehicle.aiLodTier} dwell=${(car0.lodDwellS as number).toFixed(2)}`
  );
  (env.weather as { waterMm: number }).waterMm = 1.4;
  player.teleportToDistance((ai0.sMeters - 1000 + L) % L, 0, 0);
  field.update(0.008);
  check('Wet track (lineWaterMm > 0.8) promotes Tier 3 -> Tier 1', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier} water=${env.weather.lineWaterMm.toFixed(2)}`);
  (env.weather as { waterMm: number }).waterMm = 0;

  // Re-enter Tier 3 and test pit entry promotion to Tier 1
  if (track.pitLane) {
    ai0.aiPlan = plan;
    stepFar(2.0);
    const entryS = (track.pitLane.entryTrackS(25) - 120 + L) % L;
    ai0.teleportToDistance(entryS, 45, 0);
    (car0.clock as { rewindTo(s: number, t: number, d?: number): void }).rewindTo(entryS, 30, 3000);
    car0.pitWant = { compound: 'hard', repairS: 0 };
    player.teleportToDistance((entryS - 1000 + L) % L, 0, 0);
    field.update(0.008);
    check('Near pit entry with pitWant promotes to Tier 1', ai0.vehicle.aiLodTier === 1, `tier=${ai0.vehicle.aiLodTier}`);
    car0.pitWant = null;
  }

  // Re-enter Tier 3 and test Flashback (`restoreField`) reset to Tier 1
  ai0.teleportToDistance(1200, 45, 0);
  (car0.clock as { rewindTo(s: number, t: number, d?: number): void }).rewindTo(1200, 35, 3500);
  ai0.aiPlan = plan;
  stepFar(2.0);
  check('Re-entered Tier 3 before flashback check', ai0.vehicle.aiLodTier === 3, `tier=${ai0.vehicle.aiLodTier}`);
  field.restoreField(
    [
      {
        id: car0.id as string,
        x: ai0.worldPosition.x,
        y: ai0.worldPosition.y,
        z: ai0.worldPosition.z,
        qx: ai0.worldQuaternion.x,
        qy: ai0.worldQuaternion.y,
        qz: ai0.worldQuaternion.z,
        qw: ai0.worldQuaternion.w,
        yawRad: 0,
        speedMs: 40,
        s: ai0.sMeters,
      },
    ],
    2
  );
  check('Flashback (restoreField) resets AI LOD to Tier 1', ai0.vehicle.aiLodTier === 1 && car0.lodTier === 1 && car0.lodDwellS === 0);

  // Spectate mode keeps all AI cars at Tier 1 regardless of separation
  const specEnv = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' });
  const specField = new AiOpponentField(track, player, aiDriversFor(2), specEnv, { skill: 80, seed: 101, spectate: true });
  specField.startRace(false);
  for (let i = 0; i < 600 && specField.status().phase === 'lights'; i++) specField.update(0.05);
  (specField as unknown as { raceTimeS: number }).raceTimeS = 30;
  (specField as unknown as { rollingFormation: boolean }).rollingFormation = false;
  const specSims = specField.aiSims() as F12026CarSim[];
  specSims[0].aiPlan = buildPlanFor(specSims[0]);
  specSims[0].teleportToDistance(1000, 45, 0);
  player.teleportToDistance(100, 0, 0);
  for (let i = 0; i < 250; i++) specField.update(0.008);
  check('Spectated field keeps AI at Tier 1 even when > 800 m from player', specSims[0].vehicle.aiLodTier === 1, `tier=${specSims[0].vehicle.aiLodTier}`);
}

// ---- 3. Seamless Tier 3 -> Tier 1 handover (continuity, zero NaN, lap validity preserved)
{
  const host = new F12026CarSim(track, root);
  const ai = host.createAiPeerCar() as F12026CarSim;
  ai.aiAutopilot = true;
  ai.aiPaceScale = 0.98;
  ai.aiPlan = buildPlanFor(ai);
  ai.resetToStartGrid(true);
  // Step across S/F on Tier 1 first so a timed valid lap is underway, then demote to Tier 3 and hand back to Tier 1
  for (let i = 0; i < 200; i++) ai.step(0.008, {});
  ai.aiPhysicsLod(3);
  for (let i = 0; i < 400; i++) ai.step(0.008, {});
  const prePos = ai.worldPosition.clone();
  const preVel = ai.worldVelocity.clone();
  const preValid = !ai.telemetry.lapInvalid;

  ai.aiPhysicsLod(1);
  const postHandoverPos = ai.worldPosition.clone();
  const handoverShiftM = prePos.distanceTo(postHandoverPos);
  ai.step(0.008, {});
  const postStepVel = ai.worldVelocity.clone();
  const velJumpMs = preVel.distanceTo(postStepVel);

  let anyNaN = false;
  for (let i = 0; i < 250; i++) {
    ai.step(0.008, {});
    if (
      !Number.isFinite(ai.worldPosition.x) ||
      !Number.isFinite(ai.worldPosition.y) ||
      !Number.isFinite(ai.worldPosition.z) ||
      !Number.isFinite(ai.vxMs)
    ) {
      anyNaN = true;
      break;
    }
  }
  check('Tier 3 -> Tier 1 handover stays finite with zero NaN over 2 s', !anyNaN, `v=${ai.vxMs.toFixed(1)} m/s`);
  check(
    'Tier 3 -> Tier 1 handover position & velocity continuity',
    handoverShiftM < 0.35 && velJumpMs < 3.0,
    `posShift=${handoverShiftM.toFixed(3)} m, velJump=${velJumpMs.toFixed(2)} m/s`
  );
  check('Tier 3 -> Tier 1 handover preserves lap validity', preValid && !ai.telemetry.lapInvalid, `preValid=${preValid} lapInvalid=${ai.telemetry.lapInvalid}`);
}

// ---- 4. Tyre wear, fuel burn, and lap pace parity on Tier 3 vs Tier 1 (+ wearing plank probe reuse)
{
  const host = new F12026CarSim(track, root);
  const carT1 = host.createAiPeerCar() as F12026CarSim;
  const carT3 = host.createAiPeerCar() as F12026CarSim;
  const plan = buildPlanFor(carT1);
  for (const c of [carT1, carT3]) {
    c.aiAutopilot = true;
    c.aiPaceScale = 1.0;
    c.aiPlan = plan;
    c.inRace = true;
    c.setSimRealism({ ...c.vehicle.realism, fuelUse: true });
    c.teleportToDistance(L - 40, 55, 0);
  }
  carT1.aiPhysicsLod(1);
  carT3.aiPhysicsLod(3);

  const fuel0T1 = carT1.telemetry.fuelKg;
  const fuel0T3 = carT3.telemetry.fuelKg;
  let lapT1Ms = 0;
  let lapT3Ms = 0;
  // The yaw rate each car reports through the corners, as the field's spin judge reads it (`controlState`: against
  // the road's own, speed × curvature, + right; a gap past 1.6 rad/s is a spin)
  const yawSeen = { t1: { corner: 0, agree: 0, maxErr: 0 }, t3: { corner: 0, agree: 0, maxErr: 0 } };
  const noteYaw = (c: F12026CarSim, seen: { corner: number; agree: number; maxErr: number }) => {
    const k = track.getSampleAtDistance(c.sMeters).curvature;
    if (Math.abs(k) < 0.008 || c.vxMs < 15) return;
    seen.corner++;
    if (Math.sign(c.yawRateRadS) === Math.sign(k)) seen.agree++;
    seen.maxErr = Math.max(seen.maxErr, Math.abs(c.yawRateRadS - c.vxMs * k));
  };
  const maxSteps = Math.ceil(160 / 0.008);
  for (let i = 0; i < maxSteps && (lapT1Ms === 0 || lapT3Ms === 0); i++) {
    if (lapT1Ms === 0) {
      carT1.step(0.008, {});
      noteYaw(carT1, yawSeen.t1);
      if (carT1.telemetry.lapCount >= 1 && carT1.telemetry.lastLapTimeMs) lapT1Ms = carT1.telemetry.lastLapTimeMs;
    }
    if (lapT3Ms === 0) {
      carT3.step(0.008, {});
      noteYaw(carT3, yawSeen.t3);
      if (carT3.telemetry.lapCount >= 1 && carT3.telemetry.lastLapTimeMs) lapT3Ms = carT3.telemetry.lastLapTimeMs;
    }
  }
  const agreeShare = (s: { corner: number; agree: number }) => (s.corner > 0 ? s.agree / s.corner : 0);
  check(
    'Tier 3 reports its yaw rate turning with the road, as Tier 1 does (+ right)',
    yawSeen.t3.corner > 100 && agreeShare(yawSeen.t3) > 0.95,
    `T1 ${(100 * agreeShare(yawSeen.t1)).toFixed(0)}% T3 ${(100 * agreeShare(yawSeen.t3)).toFixed(0)}% of ${yawSeen.t3.corner} corner frames`
  );
  check(
    "Tier 3's yaw rate stays inside the spin judge's 1.6 rad/s of the road's through a lap",
    yawSeen.t3.maxErr < 1.6,
    `T1 max ${yawSeen.t1.maxErr.toFixed(2)} rad/s, T3 max ${yawSeen.t3.maxErr.toFixed(2)} rad/s`
  );
  const fuelBurnT1 = fuel0T1 - carT1.telemetry.fuelKg;
  const fuelBurnT3 = fuel0T3 - carT3.telemetry.fuelKg;
  const meanWear = (c: F12026CarSim) => c.vehicle.wheels.reduce((s, w) => s + w.wear, 0) / 4;
  const wearT1 = meanWear(carT1);
  const wearT3 = meanWear(carT3);
  const paceRatio = lapT1Ms > 0 && lapT3Ms > 0 ? lapT3Ms / lapT1Ms : 0;
  const fuelRatio = fuelBurnT1 > 0 ? fuelBurnT3 / fuelBurnT1 : 0;
  const wearRatio = wearT1 > 0 ? wearT3 / wearT1 : 0;

  check(
    'Tier 3 lap pace stays tightly matched vs Tier 1 (within 1.5%)',
    lapT1Ms > 0 && lapT3Ms > 0 && Math.abs(paceRatio - 1) < 0.015,
    `T1=${(lapT1Ms / 1000).toFixed(2)}s T3=${(lapT3Ms / 1000).toFixed(2)}s ratio=${paceRatio.toFixed(3)}`
  );
  check(
    'Tier 3 burns realistic fuel vs Tier 1 (within 15%)',
    fuelBurnT3 > 0 && fuelRatio > 0.85 && fuelRatio < 1.15,
    `T1=${fuelBurnT1.toFixed(2)}kg T3=${fuelBurnT3.toFixed(2)}kg ratio=${fuelRatio.toFixed(2)}`
  );
  check(
    'Tier 3 wears tyres realistically vs Tier 1 (within 20%)',
    wearT3 > 0 && wearRatio > 0.8 && wearRatio < 1.2,
    `T1=${(wearT1 * 100).toFixed(2)}% T3=${(wearT3 * 100).toFixed(2)}% ratio=${wearRatio.toFixed(2)}`
  );

  // Human guest (`other.remote`) in a private room keeps nearby AI at Tier 1 even when host is > 600 m away
  {
    const guestHost = new F12026CarSim(track, root);
    guestHost.resetToStartGrid(false);
    const guestEnv = new TrackEnvironment(track, { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' });
    const guestField = new AiOpponentField(track, guestHost, aiDriversFor(2), guestEnv, { skill: 80, seed: 202 });
    guestField.raceLaps = 5;
    guestField.startRace(false);
    for (let i = 0; i < 600 && guestField.status().phase === 'lights'; i++) guestField.update(0.05);
    const gSims = guestField.aiSims() as F12026CarSim[];
    const gPlan = buildPlanFor(gSims[0]);
    for (const s of gSims) s.aiPlan = gPlan;
    (guestField as unknown as { raceTimeS: number }).raceTimeS = 30;
    const gCars = (guestField as unknown as { cars: Array<Record<string, unknown>> }).cars;
    // Mark second car slot as a remote human guest (`ai: null, remote: {}`)
    const guestSlot = gCars.find((c) => c.ai === gSims[1])!;
    guestSlot.ai = null;
    guestSlot.remote = {};
    const aiCar = gCars.find((c) => c.ai === gSims[0])!;
    (aiCar.clock as { lapsDone: number }).lapsDone = 1;
    // Host is 900 m away, but remote human guest is 40 m away from AI car 0
    guestHost.teleportToDistance(100, 45, 0);
    gSims[0].teleportToDistance(1000, 45, 0);
    (guestSlot.sim as F12026CarSim).teleportToDistance(1040, 45, 0);
    for (let i = 0; i < 250; i++) guestField.update(0.008);
    check(
      'Human guest (other.remote) keeps nearby AI at Tier 1 when host is > 600 m away',
      gSims[0].vehicle.aiLodTier === 1,
      `tier=${gSims[0].vehicle.aiLodTier}`
    );
  }

  // Non-LC26 cars (GT3, kart, classic) survive Tier 3 rail + seamless handover to Tier 1 with zero NaN
  for (const vid of ['amg-gt3', 'ka100', 'f1-2007'] as const) {
    const pCar = vehicleModelSpec(vid).createSim(track, root) as F12026CarSim;
    const aiPeer = pCar.createAiPeerCar() as F12026CarSim;
    aiPeer.aiAutopilot = true;
    aiPeer.aiPlan = buildPlanFor(aiPeer);
    aiPeer.teleportToDistance(500, 25, 0);
    aiPeer.aiPhysicsLod(3);
    for (let i = 0; i < 200; i++) aiPeer.step(0.008, {});
    const pBefore = aiPeer.worldPosition.clone();
    aiPeer.aiPhysicsLod(1);
    aiPeer.step(0.008, {});
    const jumpM = aiPeer.worldPosition.distanceTo(pBefore);
    for (let i = 0; i < 100; i++) aiPeer.step(0.008, {});
    const finite =
      Number.isFinite(aiPeer.worldPosition.x) &&
      Number.isFinite(aiPeer.worldPosition.y) &&
      Number.isFinite(aiPeer.worldPosition.z) &&
      Number.isFinite(aiPeer.vxMs) &&
      aiPeer.vxMs > 5;
    check(`Non-LC26 (${vid}) Tier 3 rail + handover stays finite & smooth`, finite && jumpM < 2.0, `v=${aiPeer.vxMs.toFixed(1)} m/s jump=${jumpM.toFixed(2)} m`);
  }

  // Verify applyWearingPlank obeys AI_LITE_LEVERS.plankProbeOncePerStep
  const savedPlankLever = AI_LITE_LEVERS.plankProbeOncePerStep;
  const measureProbes = (reuse: boolean) => {
    AI_LITE_LEVERS.plankProbeOncePerStep = reuse;
    const c = host.createAiPeerCar() as F12026CarSim;
    c.aiAutopilot = true;
    c.teleportToDistance(200, 60, 0);
    c.aiPhysicsLod(1); // 2 substeps
    const g = c.vehicle.getGround();
    let calls = 0;
    const oq = g.query.bind(g);
    const oqm = g.queryMany?.bind(g);
    g.query = (...a) => {
      calls++;
      return oq(...a);
    };
    if (oqm) {
      g.queryMany = (...a) => {
        calls++;
        return oqm(...a);
      };
    }
    for (let i = 0; i < 20; i++) c.step(0.008, {});
    g.query = oq;
    if (oqm) g.queryMany = oqm;
    return calls;
  };
  const probesReuse = measureProbes(true);
  const probesFull = measureProbes(false);
  AI_LITE_LEVERS.plankProbeOncePerStep = savedPlankLever;
  check(
    'applyWearingPlank obeys plankProbeOncePerStep (reduces collider probes)',
    probesReuse < probesFull,
    `reuse=${probesReuse} vs full=${probesFull}`
  );
}

// ---- 5. Worker <-> Page bit-exact parity with Tier 3 active
{
  const vehicle = 'amg-gt3' as const;
  const conditions = { ...DEFAULT_SESSION_CONDITIONS, weather: 'clear' as const };
  // One AI car: a field of three runs nose to tail (8 to 30 m apart through the first 35 s at Rwanda and Spielberg
  // alike), and cars that close are battling, so the field rightly keeps every one of them off the rail (Tier 2 inside
  // `battlePromoteM` + 15 m of another AI car) and Tier 3 never comes up. A lone car is isolated by construction.
  const OPPONENTS = 1;
  const SKILL = 80;
  const SEED = 777;
  // The player parks on the grid after lights out, so the AI car pulls > 600 m away (at about 15 s) and, 1.5 s on,
  // goes onto the Tier 3 rail for the rest of the race
  const RACE_S = 35;

  const setUpCar = (car: SimulatorCar) => {
    car.aiAutopilot = false;
    car.assistPreset = 'semi_pro';
    car.autoGearbox = true;
    car.aeroPreset = 'balanced';
    car.tireCompound = 'medium';
    car.resetToStartGrid(false);
  };

  // Page side
  const pagePlayer = vehicleModelSpec(vehicle).createSim(track, root);
  setUpCar(pagePlayer);
  const pageEnv = new TrackEnvironment(track, conditions);
  const pageField = new AiOpponentField(track, pagePlayer, aiDriversFor(OPPONENTS), pageEnv, { skill: SKILL, seed: SEED });
  pageField.raceLaps = 3;
  pageField.gridOrder = 'qualifying';
  pageField.playerGrid = 'back';
  pageField.startRace(true);

  let pageSawTier3 = false;
  const blocks = Math.round(RACE_S / (2 * SIM_TICK_S));
  for (let b = 0; b < blocks; b++) {
    pageEnv.update(2 * SIM_TICK_S, pageField.sims());
    for (let t = 0; t < 2; t++) if (!pageField.playerFrozen) pagePlayer.step(SIM_TICK_S, { brake: 1 });
    pageField.update(2 * SIM_TICK_S);
    for (const s of pageField.aiSims()) {
      if ((s as F12026CarSim).vehicle.aiLodTier === 3) pageSawTier3 = true;
    }
  }

  // Worker side
  const loop = loopbackTransport();
  const host = createSimHost(loop.transport, loop.wallNowMs);
  const twin = vehicleModelSpec(vehicle).createSim(track, root);
  const car = host.adopt(twin, vehicle, root);
  setUpCar(car);
  host.endFrame(true);
  const link = host.raceLink()!;
  const workerEnv = new TrackEnvironment(track, conditions);
  const race = new WorkerAiField(link, workerEnv, car, OPPONENTS, SKILL, () => car.groundQuery ?? null);
  race.seed = SEED;
  race.raceLaps = 3;
  race.gridOrder = 'qualifying';
  race.playerGrid = 'back';
  race.startRace(true);

  let workerSawTier3 = false;
  for (let tick = 0; tick < blocks * 2; tick++) {
    car.step(SIM_TICK_S, { brake: 1 });
    loop.advance(SIM_TICK_S);
    host.endFrame(true);
    race.update();
    const wf = loop.runtime.raceField;
    if (wf) {
      for (const s of wf.aiSims()) {
        if ((s as F12026CarSim).vehicle.aiLodTier === 3) workerSawTier3 = true;
      }
    }
  }

  const pageReport = JSON.stringify(pageField.report());
  const workerReport = JSON.stringify(loop.runtime.raceField?.report());
  const pagePositions = pageField.aiSims().map((s) => [s.worldPosition.x, s.worldPosition.y, s.worldPosition.z, s.vxMs]);
  const workerPositions = loop.runtime.raceField!.aiSims().map((s) => [s.worldPosition.x, s.worldPosition.y, s.worldPosition.z, s.vxMs]);

  check('Tier 3 actually activated during worker/page parity race', pageSawTier3 && workerSawTier3, `page=${pageSawTier3} worker=${workerSawTier3}`);
  check('Worker <-> Page race report is bit-exact with Tier 3 active', pageReport === workerReport);
  check(
    'Worker <-> Page AI positions & speeds are bit-exact with Tier 3 active',
    JSON.stringify(pagePositions) === JSON.stringify(workerPositions)
  );
}

console.log('');
if (failures.length > 0) {
  console.error(`FAILED (${failures.length}): ${failures.join(', ')}`);
  process.exit(1);
}
console.log('ALL AI PHYSICS LOD CHECKS PASSED');
