import type * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { type HornCar, TrafficHorns } from "@/lib/audio/traffic-horn";
import type { TrafficCar } from "@/lib/traffic/car";
import { parseTraffic, type TrafficJson } from "@/lib/traffic/net";
import { TrafficPlay } from "@/lib/traffic/play";
import { loadSceneryInstances } from "./scenery-instances";
import { plainTrafficBodies } from "./traffic-bodies";
import { TrafficCars } from "./traffic-cars";
import { createTrafficMaterial } from "./traffic-material";
import { type DrawnModel, readTrafficModels } from "./traffic-models";

/**
 * A free-roam city's traffic as a session has it: the simulation (traffic/play.ts), its drawing (traffic-cars.ts) and
 * its horns. Loaded beside the map and never waited for; no circuit downloads any of it.
 */
export class CityTraffic {
  readonly play: TrafficPlay;
  readonly cars: TrafficCars;
  private readonly horns = new TrafficHorns();
  private readonly sounding: HornCar[] = [];
  private readonly near: TrafficCar[] = [];

  constructor(json: TrafficJson, models: DrawnModel[], map: THREE.Texture | null, seed: number) {
    this.play = new TrafficPlay(parseTraffic(json), models, seed);
    this.cars = new TrafficCars(models, createTrafficMaterial(map));
  }

  /** Once a frame: what the drivers near the camera have to say */
  hear(context: AudioContext | null, output: AudioNode | null, camera: THREE.PerspectiveCamera, inside: boolean): void {
    const { sim } = this.play;
    const e = camera.matrixWorld.elements;
    let n = 0;
    const count = sim.near(e[12], e[14], 110, this.near);
    for (let i = 0; i < count; i++) {
      const car = this.near[i];
      if (car.hornUntil <= sim.timeS) continue;
      const horn = (this.sounding[n++] ??= { id: 0, x: 0, y: 0, z: 0, paint: 0, heavy: false });
      horn.id = car.id;
      horn.x = car.x;
      horn.y = car.y + 0.7;
      horn.z = car.z;
      horn.paint = car.paint;
      horn.heavy = car.kind === "truck" || car.kind === "bus";
    }
    const long = Math.hypot(e[0], e[2]) || 1;
    this.horns.update(context, output, this.sounding, n, e[12], e[13], e[14], e[0] / long, e[2] / long, inside);
  }

  dispose(): void {
    this.cars.dispose();
    this.horns.dispose();
  }
}

/** The traffic of the map, from its files (track_data.json `traffic`), or null when they do not load: the streets stay empty */
export async function loadCityTraffic(files: { url: string; cars?: string }, seed: number): Promise<CityTraffic | null> {
  try {
    const [json, own] = await Promise.all([
      fetch(withBasePath(files.url)).then((r) => {
        if (!r.ok) throw new Error(`${r.status} for ${files.url}`);
        return r.json() as Promise<TrafficJson>;
      }),
      files.cars ? loadSceneryInstances(files.cars) : null,
    ]);
    let read = own ? readTrafficModels(own) : null;
    // (a file without cars in it is no better than none)
    if (!read?.models.length) read = readTrafficModels(plainTrafficBodies());
    return new CityTraffic(json, read.models, read.map, seed);
  } catch (err) {
    console.warn("[traffic] the streets stay empty:", err);
    return null;
  }
}
