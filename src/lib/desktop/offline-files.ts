/**
 * The hosted files "Download all" keeps (the desktop app's Settings > Display > Desktop app, lc-desktop's
 * `/__launcher/offline`): every listed car and circuit with its sounds, liveries and pictures, and the music.
 *
 * Nothing on the site lists them all, so this reads the game's own catalogues, and the hosted files those point to: a
 * circuit's track_data.json (its model and scenery), a sound bank's manifest.json and a dashboard's dash.json. A new
 * kind of hosted file has to be added here (offline-files-test.ts looks after the liveries).
 *
 * The circuits are the ones a computer loads: the KTX2 builds (with the 4K set where there is one) rather than the
 * WebP fallbacks. Files of a player's mods are not the site's and are left out.
 */
import { MUSIC_TRACKS, musicUrl } from "@/lib/audio/music-catalog";
import { CARS, carById, carLiveryThumbUrl, carSkinBaseUrl, carSkinThumbUrl, carThumbUrl, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import carLiveries from "@/lib/home/car-liveries.json";
import { ktx2HiresModelUrl, ktx2ModelUrl, ktx2SceneryUrl } from "@/lib/ktx2-models";
import { LC25_MODEL_URL, LC26_MODEL_URL } from "@/lib/lc26-car-model";
import { modelBuildUrl, trackDataUrl } from "@/lib/model-builds";
import { CIRCUIT_SCREENS } from "@/lib/render/circuit-screens";
import { GT_TYRE_PACKS } from "@/lib/render/gt-tyre-sidewall";
import { F1_UNFOLD_ENVELOPE_FILES } from "@/lib/render/livery-envelope-files";
import { PIRELLI_SIDEWALL_URL } from "@/lib/render/pirelli-sidewall";
import { BODY_DASHES } from "@/lib/render/ported-wheel-dash";
import { SHARED_DRIVER_URL } from "@/lib/render/shared-driver-hands";
import { F1_WHEEL_DASH_URLS } from "@/lib/render/simhub-dash/choices";
import { TYRE_WRAP_FILES } from "@/lib/render/tyre-wrap";
import { CIRCUIT_VENUES, TRACKS, VENUE_HERO_WIDTHS, venueHeroUrl } from "@/lib/track-registry";
import { roadBakeUrl } from "@/lib/road-bakes";
import { venueModelFiles } from "@/lib/venue-models";

/** The site's hosted folders (crates/lc-desktop `HOSTED_FOLDERS`): everything else comes with the pages */
const HOSTED = /^\/(cars|tracks|lc26|gt3|music)\//;

/** The models of the cars that don't name one */
const OWN_MODELS: Partial<Record<CarId, string>> = { lc26: LC26_MODEL_URL, lc25: LC25_MODEL_URL };

/**
 * The livery files of the skins that don't list theirs: the game takes those from the model's `skinMaps`, which only
 * the model itself says. A car added without `files` has to be named here (offline-files-test.ts)
 */
export const SKIN_FILES: Partial<Record<CarId, readonly string[]>> = {
  "mtr-496r": ["decals.png", "paint.jpg", "sunstrip.png"],
};

/** Reads one of the site's JSON files; null when it can't be */
export type ReadJson = (path: string) => Promise<unknown>;

export interface OfflineFiles {
  /** Site paths, as a page writes them (percent-encoded), each once */
  files: string[];
  /** The hosted JSON files that couldn't be read: what they name is missing from `files` */
  unreadable: string[];
}

const fetchJson: ReadJson = async (path) => {
  try {
    const res = await fetch(path);
    return res.ok ? ((await res.json()) as unknown) : null;
  } catch {
    return null;
  }
};

const BASE = "http://librecorsa.invalid";
/** `ref` as a page at `from` would ask for it */
const resolve = (ref: string, from = "/"): string => new URL(ref, new URL(from, BASE)).pathname;

/** Every string in a JSON value that ends the way `ending` says */
function strings(value: unknown, ending: RegExp, found: string[] = []): string[] {
  if (typeof value === "string") {
    if (ending.test(value)) found.push(value);
  } else if (value && typeof value === "object") {
    for (const v of Object.values(value)) strings(v, ending, found);
  }
  return found;
}

/** What to do with each hosted JSON file: read it and add what it names */
interface Manifest {
  url: string;
  named: (json: unknown) => string[];
}

const soundBank = (dir: string): Manifest => ({
  url: `${dir}manifest.json`,
  // The names in a bank are beside its manifest
  named: (json) => strings(json, /\.(ogg|mp3|wav)$/i).map((f) => dir + f),
});

const dash = (url: string): Manifest => ({
  url,
  // Its fonts are site paths, its images beside it
  named: (json) => strings(json, /\.(woff2?|png|jpe?g|webp)$/i).map((f) => resolve(f, url)),
});

const circuit = (dataUrl: string): Manifest => ({
  url: dataUrl,
  named: (json) => {
    const mesh = (json as { metadata?: { mesh?: { url?: string; scenery?: string[] } } } | null)?.metadata?.mesh;
    const out = (mesh?.scenery ?? []).map((file) => ktx2SceneryUrl(file) ?? file);
    const url = mesh?.url;
    if (url) {
      const ktx2 = ktx2ModelUrl(url);
      if (ktx2) out.push(ktx2, ktx2HiresModelUrl(url) ?? ktx2);
      else out.push(modelBuildUrl(url) ?? url);
    }
    return out;
  },
});

/** The files of one car, and the JSON files that name more of them */
function carFiles(car: CarDefinition, add: (url: string | undefined) => void, read: (m: Manifest) => void): void {
  add(car.modelUrl ?? OWN_MODELS[car.id]);
  add(carThumbUrl(car.id));
  const bank = (source: CarDefinition["sound"] | undefined) => {
    if (!source) return;
    read(soundBank(source.assetDir));
    if (source.outsideAssetDir) read(soundBank(source.outsideAssetDir));
  };
  bank(car.sound);
  for (const skin of car.skins ?? []) {
    add(carSkinThumbUrl(car.id, skin.id));
    add(skin.modelUrl);
    add(skin.atlas);
    bank(skin.sound);
    // A livery on the car's own paint map: its colours and its finish (plain paint has no files)
    if (skin.paint && "picture" in skin.paint) {
      add(skin.paint.picture);
      add(skin.paint.finishPicture);
    }
    if (skin.atlas || skin.procedural || skin.paint || skin.useModelPaint) continue;
    const dir = skin.baseUrl ?? carSkinBaseUrl(car.id, skin.id);
    for (const file of skin.files ?? SKIN_FILES[car.id] ?? []) add(`${dir}/${file}`);
  }
}

/** Every hosted file of the listed cars and circuits, and the music */
export async function offlineFiles(readJson: ReadJson = fetchJson): Promise<OfflineFiles> {
  const files = new Set<string>();
  const unreadable: string[] = [];
  const add = (url: string | undefined) => {
    if (!url) return;
    const path = resolve(url);
    if (HOSTED.test(path)) files.add(path);
  };
  const manifests = new Map<string, Manifest>();
  const read = (m: Manifest) => manifests.set(m.url, m);

  for (const car of CARS) {
    if (!car.mod) carFiles(carById(car.id), add, read);
  }
  // The liveries the two Prototypes are painted in have pictures of their own
  for (const car of ["lc26", "lc25"] as const) {
    for (const livery of carLiveries.lc26) add(carLiveryThumbUrl(car, livery.id));
  }
  for (const list of Object.values(carLiveries)) for (const livery of list) add(livery.thumb);
  for (const envelope of Object.values(F1_UNFOLD_ENVELOPE_FILES)) add(`/${envelope}`);

  for (const track of TRACKS) {
    if (track.mod) continue;
    if (track.dataUrl) read(circuit(trackDataUrl(track.dataUrl)));
    const venue = venueModelFiles(track.id);
    if (venue) {
      const pair = venue.ktx2 ?? venue;
      add(pair.layoutUrl);
      add(pair.sharedUrl);
    }
    add(roadBakeUrl(track.id));
    for (const screen of CIRCUIT_SCREENS[track.id] ?? []) {
      add(screen.webm);
      add(screen.mp4);
      add(screen.still);
    }
  }
  for (const venue of CIRCUIT_VENUES) {
    for (const width of VENUE_HERO_WIDTHS) add(venueHeroUrl(venue.id, width));
  }

  add(SHARED_DRIVER_URL);
  add(PIRELLI_SIDEWALL_URL);
  TYRE_WRAP_FILES.forEach(add);
  for (const pack of Object.values(GT_TYRE_PACKS)) {
    add(pack.url);
    add(pack.wetUrl);
  }
  for (const url of [...Object.values(F1_WHEEL_DASH_URLS), ...Object.values(BODY_DASHES).map((d) => d.url)]) read(dash(url));
  for (const track of MUSIC_TRACKS) add(musicUrl(track));

  // The named JSON files are part of the set too; four at a time, as the launcher downloads
  const queue = [...manifests.values()];
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let m = queue.shift(); m; m = queue.shift()) {
        add(m.url);
        const json = await readJson(resolve(m.url));
        if (json === null || json === undefined) unreadable.push(m.url);
        else m.named(json).forEach(add);
      }
    }),
  );
  // A circuit of a venue with a shared model loads that pair; its own model is only the fallback
  for (const track of TRACKS) {
    if (!venueModelFiles(track.id)) continue;
    for (const url of [...files]) {
      if (url.startsWith(`/tracks/${track.id}/${track.id}.`) && url.endsWith(".glb") && !url.includes(".layout.") && !url.includes(".shared.") && !url.includes(".road.")) files.delete(url);
    }
  }
  return { files: [...files], unreadable };
}
