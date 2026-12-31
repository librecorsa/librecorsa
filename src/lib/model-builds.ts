/**
 * Circuit models rebuilt after their track data went up. A circuit's track_data.json on R2 names its model
 * (`metadata.mesh.url`), the file every deployed copy of the game loads, so a rebuild never replaces it: the new file
 * goes up next to it as `/tracks/<id>/<id>.<build>.glb`, `<build>` being the first 8 hex digits of its sha256, and this
 * list points the game at it. Upload the file before deploying code that names it; until then, and in a copy without
 * it, the game falls back to the track data's model.
 *
 * Keyed by the track data's url, as ktx2-models.ts is (a phone's KTX2 conversion of the rebuilt model stays listed
 * there under the same url).
 */

import { withBasePath } from "@/lib/base-path";

export interface ModelBuild {
  /** The model the track data names (`metadata.mesh.url`) */
  model: string;
  /** The first 8 hex digits of the rebuilt file's sha256 */
  build: string;
  /** Its lap walls were moved in height: their segments' heights may differ from the track data's model's, nothing else */
  walls?: true;
}

export const MODEL_BUILDS: readonly ModelBuild[] = [
  // Site-wide chunks split into 500 m cells (scripts/tracks/split-track-chunks.mjs): the Strip's lag
  { model: "/tracks/las_vegas/las_vegas.glb", build: "25c79e3f" },
  // RISE Motordrome v0.5, both laps; its track data has a new name too (TRACK_DATA_BUILDS)
  { model: "/tracks/rwanda_official/rwanda_official.glb", build: "73a58488" },
  // Lap walls put back on the ground: buried ones the cars drove over, hovering ones they drove under. Only the wall
  // heights differ from the track data's model
  { model: "/tracks/borgloh/borgloh.glb", build: "9dbe2792", walls: true },
  { model: "/tracks/bridgehampton/bridgehampton.glb", build: "6c123a72", walls: true },
  { model: "/tracks/daytona/daytona.glb", build: "8620f6b1", walls: true },
  { model: "/tracks/daytona_oval/daytona_oval.glb", build: "05dd6456", walls: true },
  { model: "/tracks/grobnik/grobnik.glb", build: "26990f78", walls: true },
  { model: "/tracks/qiddiya/qiddiya.glb", build: "c931ae51", walls: true },
  { model: "/tracks/riverside/riverside.glb", build: "6124a660", walls: true },
  { model: "/tracks/riverside_nascar/riverside_nascar.glb", build: "70a22549", walls: true },
  { model: "/tracks/riverside_short/riverside_short.glb", build: "a6953fd5", walls: true },
  { model: "/tracks/sachsenring/sachsenring.glb", build: "56e12034", walls: true },
  { model: "/tracks/sachsenring_short/sachsenring_short.glb", build: "d3b737e0", walls: true },
  { model: "/tracks/vir/vir.glb", build: "2b8938c1", walls: true },
  { model: "/tracks/vir_grand_east/vir_grand_east.glb", build: "3fc6a85d", walls: true },
  { model: "/tracks/vir_grand_west/vir_grand_west.glb", build: "a1d97797", walls: true },
  { model: "/tracks/vir_north/vir_north.glb", build: "cb884f9e", walls: true },
  { model: "/tracks/vir_patriot/vir_patriot.glb", build: "fc174e9e", walls: true },
  { model: "/tracks/vir_patriot_reverse/vir_patriot_reverse.glb", build: "08f1b5f8", walls: true },
  { model: "/tracks/vir_south/vir_south.glb", build: "8721f5a5", walls: true },
  { model: "/tracks/willow_springs/willow_springs.glb", build: "27bf0292", walls: true },
];

/** The rebuilt model that stands in for a circuit model, if there is one (relative to the base path) */
export function modelBuildUrl(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const entry = MODEL_BUILDS.find((m) => m.model === model);
  return entry ? model.replace(/\.glb$/, `.${entry.build}.glb`) : undefined;
}

/**
 * The same for a circuit's track data, when a circuit itself is rebuilt: its new samples, lines and walls belong to its
 * new model, and an older deployed copy would load them with the old one. The new file goes up next to the old one as
 * `/tracks/<id>/track_data.<build>.json`, `<build>` being the first 8 hex digits of its sha256.
 */
export const TRACK_DATA_BUILDS: Readonly<Record<string, string>> = {
  // RISE Motordrome v0.5
  "/tracks/rwanda_official/track_data.json": "b52db7ce",
  "/tracks/rwanda_official_short/track_data.json": "8c6af39c",
};

/** The track data the game loads for a circuit's `dataUrl` (relative to the base path) */
export function trackDataUrl(dataUrl: string): string {
  const build = TRACK_DATA_BUILDS[dataUrl];
  return build ? dataUrl.replace(/\.json$/, `.${build}.json`) : dataUrl;
}

/** Fetches a circuit's track data; the plain file in a copy without the rebuilt one */
export async function fetchTrackData(dataUrl: string, init?: RequestInit): Promise<Response> {
  const url = trackDataUrl(dataUrl);
  const res = await fetch(withBasePath(url), init);
  if (res.ok || url === dataUrl) return res;
  console.warn("Track data %s not available (HTTP %d), loading %s", url, res.status, dataUrl);
  return fetch(withBasePath(dataUrl), init);
}
