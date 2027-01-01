/**
 * Circuit models with GPU-compressed textures (phones, and desktops through the BC formats). scripts/tracks/ktx2-track-textures.mjs converts a circuit GLB's
 * WebP textures to KTX2 (Basis Universal), which a phone's GPU keeps compressed at an eighth to a quarter of the
 * memory, in a file about the WebP one's size; geometry and physics keep their bytes. The converted model is a new
 * file next to the original: `/tracks/<id>/<id>.ktx2.<build>.glb`, where `<build>` is the first 8 hex digits of its
 * sha256, so a new conversion gets a new name and the old file can stay on R2 for an older deploy.
 *
 * This list is the pointer, as venue-models.ts is for the venues: which file the game loads is decided here, in code,
 * and never in track_data.json on R2 (`metadata.mesh.url` stays the WebP model, what desktops and older deploys load,
 * and the fallback). It is keyed by that url, so layouts that share a model (RISE's two) share its conversion.
 * render/ktx2.ts decides who loads it (phones, tablets and desktops with BC); anyone else, `?ktx2=off`, and a
 * conversion that can't load (a local copy without it) load the WebP model. Upload a conversion before deploying code
 * that names it.
 *
 * A circuit may also have a desktop set with 4K textures (`hires`): the WebP model's images replaced by the mod's
 * own at up to 4096 px (scripts/tracks/hires_track_textures.py), converted with `--desktop` (sizes BC's blocks take):
 * `/tracks/<id>/<id>.ktx2-4k.<build>.glb`. Desktops on High or Ultra load it first, then the standard conversion.
 *
 * The layouts of a venue with a shared model are not listed here: venue-models.ts names their KTX2 pair (`ktx2Build`).
 *
 * A circuit's scenery files (track data `mesh.scenery`) are listed apart (KTX2_SCENERY), on the same terms: the
 * conversion is `<name>.ktx2.<build>.glb` beside the WebP file, which stays the fallback and what track data names.
 */

export interface Ktx2Model {
  /** The WebP model's url (track data `metadata.mesh.url`) */
  model: string;
  /** The conversion (scripts/tracks/ktx2-track-textures.mjs prints it): the first 8 hex digits of its sha256 */
  build: string;
  /** The 4K desktop conversion's build, if the circuit has one (desktops on High and Ultra) */
  hires?: string;
}

export const KTX2_MODELS: readonly Ktx2Model[] = [
  { model: "/tracks/barbagallo/barbagallo.glb", build: "44de8787" },
  { model: "/tracks/bathurst/bathurst.glb", build: "89c03cb6" },
  { model: "/tracks/borgloh/borgloh.glb", build: "92f0fafa" },
  { model: "/tracks/bridgehampton/bridgehampton.glb", build: "51ba1559" },
  { model: "/tracks/chang/chang.glb", build: "563a4258" },
  { model: "/tracks/dunsfold/dunsfold.glb", build: "801d33ca" },
  { model: "/tracks/goodwood/goodwood.glb", build: "11024313" },
  { model: "/tracks/grobnik/grobnik.glb", build: "82f33709", hires: "aaf7d27a" },
  { model: "/tracks/istanbul_park/istanbul_park.glb", build: "dcbe1f52" },
  { model: "/tracks/jeddah/jeddah.glb", build: "9f9789df" },
  { model: "/tracks/las_vegas/las_vegas.glb", build: "84e1f919" },
  { model: "/tracks/le_mans_82/le_mans_82.glb", build: "6b85979b" },
  { model: "/tracks/monaco/monaco.glb", build: "60cb8a7b" },
  { model: "/tracks/nordschleife/nordschleife.glb", build: "de123a9c" },
  { model: "/tracks/norisring/norisring.glb", build: "243ef1c7" },
  { model: "/tracks/oschersleben/oschersleben.glb", build: "eadf95c6" },
  { model: "/tracks/rwanda_official/rwanda_official.glb", build: "7765eb79" },
  { model: "/tracks/sebring/sebring.glb", build: "05afd930" },
  { model: "/tracks/speedvegas/speedvegas.glb", build: "8c9ab5b8" },
  { model: "/tracks/willow_springs/willow_springs.glb", build: "84f6fa41" },
];

/** The KTX2 model that stands in for a circuit model, if it has one (relative to the base path) */
export function ktx2ModelUrl(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const entry = KTX2_MODELS.find((m) => m.model === model);
  return entry ? model.replace(/\.glb$/, `.ktx2.${entry.build}.glb`) : undefined;
}

/** The 4K desktop model that stands in for a circuit model on High and Ultra, if it has one (relative to the base path) */
export function ktx2HiresModelUrl(model: string | undefined): string | undefined {
  if (!model) return undefined;
  const entry = KTX2_MODELS.find((m) => m.model === model);
  return entry?.hires ? model.replace(/\.glb$/, `.ktx2-4k.${entry.hires}.glb`) : undefined;
}

export interface Ktx2Scenery extends Ktx2Model {
  /**
   * A phone's own version, if the file has one (scripts/tracks/phone-foliage.mjs): `<name>.phone.<build>.glb`, KTX2 as
   * well, with fewer trees in fewer and larger tiles. For files a phone's browser has no room to load whole
   */
  phone?: string;
}

export const KTX2_SCENERY: readonly Ktx2Scenery[] = [
  // the trees of the Nordschleife
  { model: "/tracks/nordschleife/scenery/foliage.glb", build: "445b4b2f", phone: "b44806f7" },
];

/** The KTX2 file that stands in for a scenery file, if it has one (relative to the base path) */
export function ktx2SceneryUrl(file: string): string | undefined {
  const entry = KTX2_SCENERY.find((m) => m.model === file);
  return entry ? file.replace(/\.glb$/, `.ktx2.${entry.build}.glb`) : undefined;
}

/** The phones' version of a scenery file, if it has one (relative to the base path); the KTX2 file is its fallback */
export function phoneSceneryUrl(file: string): string | undefined {
  const entry = KTX2_SCENERY.find((m) => m.model === file);
  return entry?.phone ? file.replace(/\.glb$/, `.phone.${entry.phone}.glb`) : undefined;
}
