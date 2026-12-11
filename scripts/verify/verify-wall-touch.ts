/**
 * Race control's barrier rule (issue #448, track-limits.ts): any barrier contact while moving deletes a circuit's lap,
 * and in a race is a strike.
 *
 *   npx tsx scripts/verify/verify-wall-touch.ts
 *
 * The contact it judges is the car's own (`wallContactS`, F12026CarSim.ts): the outline the barriers push back (the
 * body's plan and the tyres round it) in a face. On a straight wall over the flat test pad, for the F1 (the Prototype on
 * the rigid-body engine), the GT3 and the f12026-car model:
 *   - running alongside the wall a few centimetres clear of it, on flat ground and with the outer wheels on a serrated
 *     kerb beside it, is no contact, and race control deletes nothing; a car whose side is in the wall is contact, and
 *     the lap goes; the contact is counted only on steps where the outline really reached the wall
 *   - a shallow brush (1° at 60 m/s: no hard hit for the boards, wall-hit.ts) deletes the lap in practice and is a
 *     strike in a race
 * Then the clean laps: the F1 and the GT3 on their checked plans round RISE Motordrome, and round Riverside, Monaco,
 * Norisring and Las Vegas when this copy has them (hosted files), followed frame by frame by race control as the game
 * does: no contact, no deletion, no strike. scripts/ai/wall-hit-scan.ts runs the same over every circuit and car.
 */
import '../lib/use-procedural-track';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { getActiveTrackData, planCheckFor, setActiveTrack, type RawTrackJson } from '../../src/lib/track-data';
import { TrackWallQuery, type GroundHit, type GroundQuery } from '../../src/lib/sim/f12026-car/TrackColliderQuery';
import { F12026CarSim } from '../../src/lib/sim/f12026-car/F12026CarSim';
import { createAmgGt3Sim } from '../../src/lib/sim/gt3/AmgGt3Sim';
import { createLc26Sim } from '../../src/lib/sim/f12026-car/Lc26Sim';
import { DEFAULT_SURFACE_TABLE } from '../../src/lib/sim/track-surfaces';
import { TrackLimitsMonitor, type TrackLimitsEvent, type TrackLimitsFrame } from '../../src/lib/sim/track-limits';
import { aiLineOffsetM } from '../../src/lib/sim/speed-profile';
import { aiTrackFor } from '../../src/lib/sim/ai/ai-track';
import { createFlatTestTrack } from '../lib/flat-track';
import { loadGlbGeometry } from '../lib/glb-geometry';
import { missingCircuitFile, noteSkip } from '../lib/hosted-files';
import { physicsLap, physicsLapLine, physicsLapVehicle, type PhysicsLapCar } from '../ai/lib/physics-lap';

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failures.push(name);
};
const DT = 1 / 120;

// 1. Alongside a wall on the flat pad ---------------------------------------------------------------------------------
type CarKind = 'f1' | 'gt3' | 'f12026';
const CARS: CarKind[] = ['f1', 'gt3', 'f12026'];
const flat = createFlatTestTrack();
const Z0 = 2000;
/** The wall: the car's right of the pad (x = −4), 1.2 m tall, from 300 m before Z0 to 800 m after it */
const WALL_X = -4;
function wallMesh(): THREE.Mesh {
  const [ax, az, bx, bz] = [WALL_X, Z0 - 300, WALL_X, Z0 + 800];
  const [y0, y1] = [-0.5, 1.2];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([ax, y0, az, bx, y0, bz, bx, y1, bz, ax, y0, az, bx, y1, bz, ax, y1, az], 3));
  const m = new THREE.Mesh(g);
  m.name = 'Track_Collider_Wall_Props';
  return m;
}
/** Flat asphalt, or with a serrated kerb 1.2 m wide along the foot of the wall (up to 5 cm tall, a ridge every 0.8 m) */
function ground(kerb: boolean): GroundQuery {
  return {
    smooth: true,
    query(x: number, z: number, _probeY: number, out: GroundHit): boolean {
      const onKerb = kerb && x > WALL_X && x < WALL_X + 1.2;
      out.height = onKerb ? 0.025 + 0.025 * Math.sin((2 * Math.PI * z) / 0.8) : 0;
      out.nx = 0;
      out.ny = 1;
      out.nz = 0;
      out.surface = onKerb ? 'kerb' : 'road';
      out.props = onKerb ? DEFAULT_SURFACE_TABLE.kerb : DEFAULT_SURFACE_TABLE.road;
      out.grip = out.props.friction;
      out.source = onKerb ? 'Track_Surface_Kerb' : 'Track_Surface_Road';
      return true;
    },
  };
}
const makeCar = (kind: CarKind): F12026CarSim => {
  const car = kind === 'gt3' ? createAmgGt3Sim(flat, null) : kind === 'f12026' ? new F12026CarSim(flat, null) : createLc26Sim(flat, null);
  car.vehicle.setWalls(new TrackWallQuery([wallMesh()]));
  return car;
};
const contactS = (car: F12026CarSim) => (car.telemetry as unknown as { f12026?: { wallContactS?: number; wallHardHits?: number } }).f12026;

interface Run {
  /** Contact while moving the car counted (s) */
  contactS: number;
  /** The closest the outline came to the wall, and the steps contact was counted on with the outline still clear of it (> 1 cm) */
  minGapM: number;
  phantomSteps: number;
  hardHits: number;
  /** Race control on that run: practice (strict) and a race on the classic ladder */
  practice: TrackLimitsEvent[];
  race: TrackLimitsEvent[];
}
/**
 * The car's right side `gapM` clear of the wall (negative: in it), turned `deg` toward it, at `speed` m/s for `seconds`,
 * holding its speed; race control follows it from a clean start. Driven straight at the wall (`deg` > 0) it is left to
 * run in; alongside it (`deg` 0) the driver holds the line it started on (the kerb's ridges would walk it sideways)
 */
function alongside(car: F12026CarSim, gapM: number, deg: number, speed: number, seconds: number, kerb: boolean): Run {
  car.vehicle.setGround(ground(kerb));
  const v = car.vehicle;
  // The outline's right side (body x is to the left; the car heads +z, so its right is world −x)
  const rightM = -Math.min(...v.wallProbePoints.map((p) => p.x));
  const th = (deg * Math.PI) / 180;
  const lead = deg > 0 ? (gapM + 0.5) / Math.sin(th) : 0;
  const x0 = WALL_X + rightM + gapM + (deg > 0 ? 0.5 : 0);
  car.restorePose({ x: x0, z: Z0 - lead * Math.cos(th), yawRad: -th, speedMs: speed, s: Z0 });
  const practice = new TrackLimitsMonitor();
  practice.reset('practice');
  const race = new TrackLimitsMonitor();
  race.reset('race');
  const out: Run = { contactS: 0, minGapM: Infinity, phantomSteps: 0, hardHits: 0, practice: [], race: [] };
  const p = new THREE.Vector3();
  let prev = contactS(car)?.wallContactS ?? 0;
  for (let k = 0; k < seconds / DT; k++) {
    // Steering right is +1, toward the wall (−x): too close or closing on it, steer away
    const steer = deg > 0 ? 0 : Math.max(-0.2, Math.min(0.2, 0.6 * (v.position.x - x0) + 0.25 * v.velocity.x));
    const tel = car.step(DT, { throttle: car.vehicle.speedMs < speed ? 0.6 : 0.2, brake: 0, analogSteer: steer });
    const now = contactS(car)?.wallContactS ?? 0;
    let gap = Infinity;
    for (const q of v.wallProbePoints) {
      p.copy(q).applyQuaternion(v.quaternion).add(v.position);
      gap = Math.min(gap, p.x - WALL_X);
    }
    out.minGapM = Math.min(out.minGapM, gap);
    if (now > prev && gap > 0.01) out.phantomSteps++;
    prev = now;
    const frame: TrackLimitsFrame = {
      nowMs: k * DT * 1000,
      dtS: DT,
      lapCount: 1,
      distM: car.sMeters,
      offTrack: false,
      throttle: 0.6,
      brake: 0,
      lateralM: 0,
      curvature: 0,
      deltaS: 0,
      active: true,
      sector: 1,
      wallContactS: tel.f12026?.wallContactS,
      wallRule: 'lap',
    };
    const a = practice.update(frame);
    if (a) out.practice.push(a);
    const b = race.update(frame);
    if (b) out.race.push(b);
  }
  out.contactS = contactS(car)?.wallContactS ?? 0;
  out.hardHits = contactS(car)?.wallHardHits ?? 0;
  return out;
}

console.log('\n== Alongside a wall (flat pad): contact only where the car really touches it');
for (const kind of CARS) {
  const car = makeCar(kind);
  const say = (r: Run) => `contact ${r.contactS.toFixed(3)} s, closest ${(r.minGapM * 100).toFixed(1)} cm, ${r.practice.length} deleted, ${r.race.length} race calls`;
  const clear = alongside(car, 0.04, 0, 55, 3, false);
  check(`${kind}: 4 cm clear of the wall at 200 km/h: no contact, nothing deleted`, clear.contactS === 0 && clear.minGapM > 0 && clear.practice.length === 0 && clear.race.length === 0, say(clear));
  const kerb = alongside(car, 0.08, 0, 40, 3, true);
  check(`${kind}: outer wheels on a serrated kerb, 8 cm clear of the wall: no contact`, kerb.contactS === 0 && kerb.minGapM > 0 && kerb.practice.length === 0, say(kerb));
  const onKerbIn = alongside(car, -0.02, 0, 40, 3, true);
  check(
    `${kind}: on the kerb with its side 2 cm in the wall: contact, the lap deleted`,
    onKerbIn.contactS > 0 && onKerbIn.practice.length === 1 && onKerbIn.practice[0].reason === 'wall_contact',
    say(onKerbIn),
  );
  const brush = alongside(car, 0.3, 1, 60, 3, false);
  check(
    `${kind}: a 1° brush at 216 km/h: no hard hit (boards) yet the lap is deleted, and a race strike`,
    brush.contactS > 0 && brush.hardHits === 0 && brush.practice.length === 1 && brush.practice[0].reason === 'wall_contact' && brush.race.length === 1 && brush.race[0].kind === 'warning' && brush.race[0].reason === 'wall_contact',
    `${say(brush)}, hard hits ${brush.hardHits}`,
  );
  const phantom = [clear, kerb, onKerbIn, brush].reduce((n, r) => n + r.phantomSteps, 0);
  check(`${kind}: contact is never counted with the outline clear of the wall`, phantom === 0, `${phantom} steps`);
}

// 2. Clean laps, followed by race control -------------------------------------------------------------------------
console.log('\n== Clean laps on the checked plans: race control deletes nothing');
const CIRCUITS = ['rwanda_official_short', 'riverside', 'monaco', 'norisring', 'las_vegas'];
const LAP_CARS: PhysicsLapCar[] = ['f12026-car', 'amg-gt3'];
let laps = 0;
for (const trackId of CIRCUITS) {
  const missing = missingCircuitFile(trackId);
  if (missing !== null) {
    noteSkip(`${trackId}'s clean laps`, missing);
    continue;
  }
  const raw = JSON.parse(readFileSync(`public/tracks/${trackId}/track_data.json`, 'utf8')) as RawTrackJson;
  setActiveTrack(trackId, raw);
  const track = getActiveTrackData(1200);
  const t = aiTrackFor(track);
  const root = loadGlbGeometry(`public${track.meshUrl}`);
  for (const car of LAP_CARS) {
    const line = physicsLapLine(car, track);
    if (planCheckFor(physicsLapVehicle(car), line)?.ok !== true) {
      console.log(`  SKIP  ${trackId} · ${car}: no passing plan check on the ${line} line here`);
      continue;
    }
    const offsets = new Float64Array(t.n);
    for (let i = 0; i < t.n; i++) offsets[i] = aiLineOffsetM(track.getSampleAtDistance(i * t.ds), line);
    const practice = new TrackLimitsMonitor();
    practice.reset('practice');
    const race = new TrackLimitsMonitor();
    race.reset('race');
    const calls: TrackLimitsEvent[] = [];
    let clockMs = 0;
    const lap = physicsLap(track, root, car, offsets, 0.95, undefined, {
      line,
      plan: true,
      onFrame: (sim, done, dtS) => {
        clockMs += dtS * 1000;
        // From the line on (the timed lap), as the player would drive it
        if (done < 1) return;
        const tel = sim.telemetry;
        const frame: TrackLimitsFrame = {
          nowMs: clockMs,
          dtS,
          lapCount: done,
          lapTimeMs: tel.currentLapTimeMs,
          distM: sim.sMeters,
          lapLengthM: track.totalLengthM,
          offTrack: false,
          throttle: tel.throttle,
          brake: tel.brake,
          lateralM: sim.lateralOffsetM,
          curvature: 0,
          deltaS: null,
          active: true,
          sector: tel.currentSector,
          wallContactS: tel.f12026?.wallContactS,
          wallRule: 'lap',
        };
        for (const ev of [practice.update(frame), race.update(frame)]) if (ev?.reason === 'wall_contact') calls.push(ev);
      },
    });
    laps++;
    check(
      `${trackId} · ${car}: a clean lap touches no barrier, race control deletes nothing`,
      Number.isFinite(lap.lapS) && lap.wallContactS === 0 && calls.length === 0 && race.strikes === 0,
      `${lap.lapS.toFixed(2)} s, contact ${lap.wallContactS.toFixed(3)} s, ${calls.length} calls`,
    );
  }
}
check('at least one clean lap was driven', laps > 0, `${laps} laps`);

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log('\nAll wall-touch checks passed');
process.exit(0);
