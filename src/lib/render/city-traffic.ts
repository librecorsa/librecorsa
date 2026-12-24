import type * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { parseTraffic, type TrafficJson } from "@/lib/traffic/net";
import { TrafficPlay } from "@/lib/traffic/play";
import { CrashPieces } from "./crash-pieces";
import { loadSceneryInstances } from "./scenery-instances";
import { plainTrafficBodies } from "./traffic-bodies";
import { TrafficCars } from "./traffic-cars";
import { createTrafficMaterial } from "./traffic-material";
import { type DrawnModel, readTrafficModels } from "./traffic-models";

/**
 * A free-roam city's traffic as a session has it: the simulation (traffic/play.ts) and its drawing (traffic-cars.ts).
 * Loaded beside the map and never waited for; no circuit downloads any of it.
 */
export class CityTraffic {
  readonly play: TrafficPlay;
  readonly cars: TrafficCars;
  /** What flies off its cars when they are hit */
  readonly pieces = new CrashPieces();

  constructor(json: TrafficJson, models: DrawnModel[], map: THREE.Texture | null, seed: number) {
    this.play = new TrafficPlay(parseTraffic(json), models, seed);
    this.cars = new TrafficCars(models, createTrafficMaterial(map));
  }

  dispose(): void {
    this.cars.dispose();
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
