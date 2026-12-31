import { withBasePath } from "@/lib/base-path";
import { carById, portedSkinFor } from "@/lib/cars/car-registry";
import { carSkinFor } from "@/lib/cars/car-skins";
import { hasDriveLink } from "@/lib/home/drive-link";
import { ktx2HiresModelUrl, ktx2ModelUrl, ktx2SceneryUrl, phoneSceneryUrl } from "@/lib/ktx2-models";
import { LC25_MODEL_URL, LC26_MODEL_URL } from "@/lib/lc26-car-model";
import { fetchEarly } from "@/lib/loading/early-files";
import { modelBuildUrl } from "@/lib/model-builds";
import { ktx2Expected } from "@/lib/render/ktx2";
import { loadCarChoice } from "@/lib/settings/car-choice";
import { loadOnboarded, loadPlayerSettings } from "@/lib/settings/player-settings";
import { roadBakeUrl } from "@/lib/road-bakes";
import { ACTIVE_TRACK_ID, getActiveTrackMetadata } from "@/lib/track-data";
import { isFreeRoamMap } from "@/lib/track-registry";
import { venueModelFiles } from "@/lib/venue-models";
import { mobileClassGpu } from "@/lib/vr/headset";

/** The file the player's car comes in (drive-session.ts createCarRig), or null for a body drawn without one */
function carFile(): string | null {
  const id = loadCarChoice(isFreeRoamMap(ACTIVE_TRACK_ID));
  const def = carById(id);
  if (def.modelUrl) return portedSkinFor(id, carSkinFor(id))?.modelUrl ?? def.modelUrl;
  if (def.classId !== "f1") return null;
  return def.physics === "lc25" ? LC25_MODEL_URL : LC26_MODEL_URL;
}

/** The files the active circuit comes in, in the order scene-builder.ts loadTrackGlb tries its builds */
function circuitFiles(): string[] {
  const mesh = getActiveTrackMetadata().mesh;
  const url = mesh?.url;
  if (!url) return [];
  const quality = loadPlayerSettings().graphics.quality;
  const split = venueModelFiles(ACTIVE_TRACK_ID);
  const ktx2 = ktx2Expected();
  const scenery = (mesh?.scenery ?? []).map((file) => (ktx2 ? ((mobileClassGpu() ? phoneSceneryUrl(file) : undefined) ?? ktx2SceneryUrl(file)) : undefined) ?? file);
  const road = roadBakeUrl(ACTIVE_TRACK_ID);
  if (road) scenery.push(road);
  if (ktx2) {
    const one = (quality === "high" || quality === "ultra" ? ktx2HiresModelUrl(url) : undefined) ?? ktx2ModelUrl(url);
    if (one) return [one, ...scenery];
    if (split?.ktx2) return [split.ktx2.layoutUrl, split.ktx2.sharedUrl, ...scenery];
  }
  if (split) return [split.layoutUrl, split.sharedUrl, ...scenery];
  return [modelBuildUrl(url) ?? url, ...scenery];
}

/**
 * The page's first load, its circuit just activated: the player's car, and with a drive waiting (the home page's
 * Drive) the circuit too, start downloading now, beside the simulator's own start. Heading for the menus only the car
 * does: it has the bandwidth to itself until it is in (scene-builder.ts earlyModelBytes)
 */
export function fetchStartFiles(): void {
  const straightOut = hasDriveLink() && loadOnboarded();
  const car = carFile();
  for (const url of [...(car ? [car] : []), ...(straightOut ? circuitFiles() : [])]) fetchEarly(withBasePath(url));
}
