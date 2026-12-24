import * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { MOST_DRAWN, peoplePerKm } from "@/lib/people/level";
import { PeopleSim, type Threat } from "@/lib/people/sim";
import { type PeopleJson, parseWalks, type Walks } from "@/lib/people/walks";
import { STRUCK } from "@/lib/traffic/car";
import type { TrafficLevel } from "@/lib/traffic/level";
import type { TrafficSim } from "@/lib/traffic/sim";
import { STEP_S } from "@/lib/traffic/state";
import { PeopleDraw } from "./people-draw";
import { createPeopleMaterial } from "./people-material";
import { type PeopleModels, readPeopleModels } from "./people-models";
import { loadSceneryInstances } from "./scenery-instances";

/**
 * The people on a free-roam city's pavements as a session has them: who is where (people/sim.ts) and their drawing
 * (people-draw.ts). Loaded beside the map and never waited for; no circuit downloads any of it.
 */

/** So much of the murmur's sum is a crowd */
const CROWD = 4;
/** A car drawn further than this from where it was, and more than it could drive, was put there (m) */
const JUMP_M = 6;
const FASTEST_MS = 150;

/** Where a car was drawn last: its speed and turning are what it did since */
interface Seen {
  x: number;
  z: number;
  heading: number;
  vx: number;
  vz: number;
  turnRate: number;
}

const _nose = new THREE.Vector3();

export class CityPeople {
  readonly sim: PeopleSim;
  readonly draw: PeopleDraw;
  private readonly seen = new WeakMap<THREE.Object3D, Seen>();

  /** `share`: what the graphics leave of them (people/level.ts) */
  constructor(
    walks: Walks,
    models: PeopleModels,
    seed: number,
    public share: number,
  ) {
    this.sim = new PeopleSim(walks, models.figures, seed);
    this.draw = new PeopleDraw(models, createPeopleMaterial(models));
  }

  /** A frame's cars are named afresh: after this, keepClear() for each */
  begin(): void {
    this.sim.threatCount = 0;
  }

  /** A car as it is drawn: its rig's root, nose along +z. `dtS` of the world's time since the last frame */
  keepClearOfRig(root: THREE.Object3D, box: { halfLengthM: number; halfWidthM: number; centreAheadM: number }, dtS: number): void {
    const { position } = root;
    _nose.set(0, 0, 1).applyQuaternion(root.quaternion);
    const flat = Math.hypot(_nose.x, _nose.z) || 1;
    const [dirX, dirZ] = [_nose.x / flat, _nose.z / flat];
    const heading = Math.atan2(dirZ, dirX);
    let was = this.seen.get(root);
    if (!was) this.seen.set(root, (was = { x: position.x, z: position.z, heading, vx: 0, vz: 0, turnRate: 0 }));
    else if (dtS > 1e-4) {
      const [dx, dz] = [position.x - was.x, position.z - was.z];
      const put = Math.hypot(dx, dz) > JUMP_M + FASTEST_MS * dtS;
      was.vx = put ? 0 : dx / dtS;
      was.vz = put ? 0 : dz / dtS;
      was.turnRate = put ? 0 : Math.atan2(Math.sin(heading - was.heading), Math.cos(heading - was.heading)) / dtS;
      was.x = position.x;
      was.z = position.z;
      was.heading = heading;
    }
    this.keepClear(position.x + dirX * box.centreAheadM, position.y, position.z + dirZ * box.centreAheadM, dirX, dirZ, was.vx, was.vz, was.turnRate, box.halfLengthM, box.halfWidthM);
  }

  /** The traffic keeps to the road; a car that has been knocked about may not */
  keepClearOfTraffic(sim: TrafficSim): void {
    for (let i = 0; i < sim.used; i++) {
      const car = sim.cars[i];
      if (!car.on || car.mode !== STRUCK) continue;
      this.keepClear(car.x, car.y, car.z, car.dirX, car.dirZ, (car.x - car.lastX) / STEP_S, (car.z - car.lastZ) / STEP_S, 0, car.lengthM / 2, car.halfWidthM);
    }
  }

  /** A car nobody may be near: where it is, the way its nose looks, its speed (m/s) and turning, its half size */
  keepClear(x: number, y: number, z: number, dirX: number, dirZ: number, vx: number, vz: number, turnRate: number, halfLengthM: number, halfWidthM: number): void {
    const { sim } = this;
    const t: Threat = (sim.threats[sim.threatCount] ??= { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, vx: 0, vz: 0, turnRate: 0, halfLengthM: 0, halfWidthM: 0 });
    t.x = x;
    t.y = y;
    t.z = z;
    t.dirX = dirX;
    t.dirZ = dirZ;
    t.vx = vx;
    t.vz = vz;
    t.turnRate = turnRate;
    t.halfLengthM = halfLengthM;
    t.halfWidthM = halfWidthM;
    sim.threatCount++;
  }

  /** Once a drawn frame. `dtS`: the world's time since the last (0 while it stands still) */
  frame(camera: THREE.PerspectiveCamera, dtS: number, level: TrafficLevel, hour: number, rain: number): void {
    const { sim } = this;
    sim.perKm = peoplePerKm(level, hour, rain) * this.share;
    sim.most = Math.round(MOST_DRAWN * this.share);
    // (the setting is changed in a menu: nobody is left to walk off)
    if (sim.perKm <= 0 && sim.count) sim.clear();
    camera.updateMatrixWorld();
    sim.eyeX = camera.matrixWorld.elements[12];
    sim.eyeZ = camera.matrixWorld.elements[14];
    sim.advance(dtS);
    this.draw.update(sim, camera, dtS);
  }

  /** How much of a crowd is round a place, 0..1: for the city's sound */
  crowd(x: number, z: number): number {
    return Math.min(this.sim.murmur(x, z) / CROWD, 1);
  }

  dispose(): void {
    this.draw.dispose();
    this.sim.clear();
  }
}

/** The people of the map, from its files (track_data.json `people`), or null when they do not load: the pavements stay empty */
export async function loadCityPeople(files: { url: string; figures: string }, seed: number, share: number): Promise<CityPeople | null> {
  try {
    const [json, file] = await Promise.all([
      fetch(withBasePath(files.url)).then((r) => {
        if (!r.ok) throw new Error(`${r.status} for ${files.url}`);
        return r.json() as Promise<PeopleJson>;
      }),
      loadSceneryInstances(files.figures),
    ]);
    const models = file && readPeopleModels(file);
    if (!models) return null;
    return new CityPeople(parseWalks(json), models, seed, share);
  } catch (err) {
    console.warn("[people] the pavements stay empty:", err);
    return null;
  }
}
