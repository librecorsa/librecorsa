import * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { lightCarMemory } from "@/lib/render/car-memory";
import { decodeImageAt } from "@/lib/render/car-texture-budget";
import { LIVERY_FINISH_PROFILES } from "@/lib/render/f1-livery-painter";
import { liveryAtlasSize } from "@/lib/render/livery-atlas-size";
import type { LiveryFinish } from "@/types/f1";

/**
 * Liveries drawn on a car's own paint map: the model's texture coordinates say where each point of the bodywork lies on
 * one square picture, so nothing is projected onto the body and a line runs on over the shut lines (LC-GT3:
 * scripts/cars/lc_gt3_v3/paint_map.py lays the map out). A livery is a picture of its colours and one of its finish, or
 * just plain paint.
 */
export type PaintMapLivery =
  | {
      /** The colours, up to 4096 px square */
      picture: string;
      /** What the paint is like, point by point: lacquer in red, roughness in green, metal in blue. Absent: gloss */
      finishPicture?: string;
    }
  | {
      /** One colour all over (CSS) */
      colour: string;
      /** The mirror caps, when they have a colour of their own */
      mirrors?: string;
      finish: LiveryFinish;
    };

/** A piece of a paint map: left, top, width, height, as shares of the picture */
type MapRect = readonly [number, number, number, number];

/** The materials that wear a paint map, and where the mirror caps lie on it */
export const PAINT_MAP_MATERIALS: Readonly<Record<string, { mirrorCaps: readonly MapRect[] }>> = {
  // LC-GT3, measured on the model (texels of 4096, two to spare on every side)
  body_paint_primary: {
    mirrorCaps: [
      [18 / 4096, 738 / 4096, 176 / 4096, 264 / 4096],
      [642 / 4096, 754 / 4096, 176 / 4096, 264 / 4096],
    ],
  },
};

/** The lacquer over a livery with a finish picture (the picture has no channel left for it) */
const LACQUER_ROUGHNESS = 0.05;
/** The picture's size for the player's car, the other cars, and where cars are kept light (px) */
const PLAYER_SIZE = 4096;
const OTHERS_SIZE = 2048;
const LIGHT_SIZE = 1024;
/** Plain paint's picture: big enough for the mirror caps' edges */
const PLAIN_SIZE = 1024;

const pictures = new Map<string, Promise<THREE.Texture | null>>();

function asPaintMap<T extends THREE.Texture>(tex: T, colours: boolean): T {
  tex.flipY = false;
  tex.colorSpace = colours ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** A livery's picture at most `size` px wide, loaded once for every car that wears it */
function loadPicture(url: string, size: number, colours: boolean): Promise<THREE.Texture | null> {
  const key = `${url}@${size}`;
  let tex = pictures.get(key);
  if (!tex) {
    tex = fetch(withBasePath(url))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => decodeImageAt(blob, { width: size, height: size }))
      .then((image) => asPaintMap(new THREE.Texture(image), colours))
      .catch((err) => {
        console.warn(`Livery picture ${url} not loaded, keeping the model's paint`, err);
        return null;
      });
    pictures.set(key, tex);
  }
  return tex;
}

/** Plain paint as a picture: one colour, the mirror caps in theirs */
function plainPicture(colour: string, mirrors: string, caps: readonly MapRect[]): Promise<THREE.Texture | null> {
  const key = `${colour}|${mirrors}`;
  let tex = pictures.get(key);
  if (!tex) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = PLAIN_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.fillStyle = colour;
    ctx.fillRect(0, 0, PLAIN_SIZE, PLAIN_SIZE);
    ctx.fillStyle = mirrors;
    for (const [x, y, w, h] of caps) ctx.fillRect(x * PLAIN_SIZE, y * PLAIN_SIZE, w * PLAIN_SIZE, h * PLAIN_SIZE);
    tex = Promise.resolve(asPaintMap(new THREE.CanvasTexture(canvas), true));
    pictures.set(key, tex);
  }
  return tex;
}

/** Drops every livery picture (`clearSkinTextureCache`) */
export function clearPaintMapPictures(): void {
  const all = [...pictures.values()];
  pictures.clear();
  for (const p of all) void p.then((tex) => tex?.dispose());
}

export interface PaintMapController {
  /** Puts a livery on (null: the paint the model was made in); settles once its pictures are on the car */
  set: (livery: PaintMapLivery | null) => Promise<void>;
  dispose: () => void;
}

/** Lets one car wear paint map liveries on `materials`, its own copies of the materials `PAINT_MAP_MATERIALS` names */
export function installPaintMap(materials: readonly THREE.MeshPhysicalMaterial[], opponent: boolean): PaintMapController {
  const own = materials.map((m) => ({
    map: m.map,
    roughness: m.roughness,
    roughnessMap: m.roughnessMap,
    metalness: m.metalness,
    metalnessMap: m.metalnessMap,
    clearcoat: m.clearcoat,
    clearcoatMap: m.clearcoatMap,
    clearcoatRoughness: m.clearcoatRoughness,
    specularIntensity: m.specularIntensity,
  }));
  let latest = 0;

  const size = () => (lightCarMemory() ? LIGHT_SIZE : liveryAtlasSize(opponent ? OTHERS_SIZE : PLAYER_SIZE));

  return {
    set: async (livery) => {
      const turn = ++latest;
      if (!livery) {
        materials.forEach((m, i) => {
          Object.assign(m, own[i]);
          m.needsUpdate = true;
        });
        return;
      }
      const caps = PAINT_MAP_MATERIALS[materials[0]?.name]?.mirrorCaps ?? [];
      const [colours, finish] = await Promise.all(
        "picture" in livery
          ? [
              loadPicture(livery.picture, size(), true),
              livery.finishPicture ? loadPicture(livery.finishPicture, size() / 2, false) : null,
            ]
          : [plainPicture(livery.colour, livery.mirrors ?? livery.colour, caps), null]
      );
      if (turn !== latest || !colours) return;
      const profile = LIVERY_FINISH_PROFILES["finish" in livery ? livery.finish : "gloss"];
      for (const m of materials) {
        m.map = colours;
        m.roughnessMap = m.metalnessMap = m.clearcoatMap = finish;
        m.roughness = finish ? 1 : profile.roughness;
        m.metalness = finish ? 1 : profile.metalness;
        m.clearcoat = finish ? 1 : profile.clearcoat;
        m.clearcoatRoughness = finish ? LACQUER_ROUGHNESS : profile.clearcoatRoughness;
        m.specularIntensity = finish ? 1 : profile.specularIntensity;
        m.needsUpdate = true;
      }
    },
    dispose: () => {
      latest++;
      for (const m of materials) m.dispose();
    },
  };
}
