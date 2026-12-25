import * as THREE from "three";
import { withBasePath } from "@/lib/base-path";
import { lightCarMemory } from "@/lib/render/car-memory";
import { decodeImageAt } from "@/lib/render/car-texture-budget";
import { LIVERY_FINISH_PROFILES } from "@/lib/render/f1-livery-painter";
import { liveryAtlasSize } from "@/lib/render/livery-atlas-size";
import { WornTextures, type TextureSource } from "@/lib/render/worn-textures";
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

/** A piece of a paint map: its outline, x and y in turn, in texels of a 4096 picture */
type MapShape = readonly number[];
const MAP_TEXELS = 4096;

/** Where some pieces of a body lie on its paint map: the mirror caps, and what plain paint leaves as bare carbon */
interface PaintMapPlaces {
  mirrorCaps: readonly MapShape[];
  carbon: readonly MapShape[];
}

/** The materials that wear a paint map */
export const PAINT_MAP_MATERIALS: Readonly<Record<string, PaintMapPlaces>> = {
  // LC-GT3, measured on the model, a few texels to spare on every side
  body_paint_primary: {
    mirrorCaps: [
      [3330, 449, 3333, 429, 3347, 419, 3417, 394, 3454, 386, 3478, 431, 3497, 518, 3507, 601, 3505, 628, 3495, 651, 3388, 630, 3364, 622, 3355, 610, 3338, 556, 3331, 515],
      [2050, 3497, 2070, 3437, 2082, 3429, 2171, 3407, 2207, 3402, 2219, 3435, 2216, 3481, 2207, 3548, 2189, 3625, 2166, 3667, 2114, 3655, 2051, 3630, 2044, 3621, 2042, 3604, 2043, 3538],
    ],
    // The tail's face, and the rear wing from above and from below
    carbon: [
      [1733, 0, 1744, 27, 1754, 87, 1758, 128, 1757, 221, 1752, 280, 1744, 321, 1737, 339, 593, 340, 45, 339, 37, 319, 29, 271, 23, 206, 24, 127, 39, 24, 48, 1],
      [2, 2234, 334, 2234, 334, 4090, 2, 4090],
      [346, 3858, 2202, 3858, 2202, 4094, 346, 4094],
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
/** Bare carbon under a satin lacquer, as on the car's floor and diffuser: its colour, lacquer, roughness and metal */
const CARBON = { colour: "#46464a", clearcoat: 0.25, roughness: 0.42, metalness: 0 } as const;

/** Colours and finish of the liveries on the cars, and of the last one taken off (85 MB for the player's car, 110 on the GPU) */
const pictures = new WornTextures(2);

function asPaintMap<T extends THREE.Texture>(tex: T, colours: boolean): T {
  tex.flipY = false;
  tex.colorSpace = colours ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/** A livery's picture at most `size` px wide, loaded once for every car that wears it */
const picture = (url: string, size: number, colours: boolean): TextureSource => ({
  key: `${url}@${size}`,
  load: () =>
    fetch(withBasePath(url))
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => decodeImageAt(blob, { width: size, height: size }))
      .then((image) => asPaintMap(new THREE.Texture(image), colours))
      .catch((err) => {
        console.warn(`Livery picture ${url} not loaded, keeping the model's paint`, err);
        return null;
      }),
});

/** A picture of plain paint: `base` all over, and other colours on some pieces */
const plainPicture = (base: string, pieces: readonly { style: string; at: readonly MapShape[] }[], colours: boolean): TextureSource => ({
  key: `${base}|${pieces.map((p) => p.style).join("|")}`,
  load: () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = PLAIN_SIZE;
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, PLAIN_SIZE, PLAIN_SIZE);
    for (const { style, at } of pieces) {
      ctx.fillStyle = style;
      for (const shape of at) {
        ctx.beginPath();
        for (let i = 0; i < shape.length; i += 2) ctx.lineTo((shape[i] / MAP_TEXELS) * PLAIN_SIZE, (shape[i + 1] / MAP_TEXELS) * PLAIN_SIZE);
        ctx.fill();
      }
    }
    return Promise.resolve(asPaintMap(new THREE.CanvasTexture(canvas), colours));
  },
});

/** How paint shines as a colour of a finish picture: lacquer in red, roughness in green, metal in blue */
function finishStyle(f: { clearcoat: number; roughness: number; metalness: number }): string {
  return `rgb(${[f.clearcoat, f.roughness, f.metalness].map((v) => Math.round(255 * v)).join(",")})`;
}

/** Drops every livery picture (`clearSkinTextureCache`) */
export function clearPaintMapPictures(): void {
  void pictures.clear();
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
  /** The pictures on the car now */
  let worn: string[] = [];
  const wear = (keys: string[]) => {
    const before = worn;
    worn = keys;
    for (const key of before) pictures.takeOff(key);
  };

  const size = () => (lightCarMemory() ? LIGHT_SIZE : liveryAtlasSize(opponent ? OTHERS_SIZE : PLAYER_SIZE));

  return {
    set: async (livery) => {
      const turn = ++latest;
      if (!livery) {
        materials.forEach((m, i) => {
          Object.assign(m, own[i]);
          m.needsUpdate = true;
        });
        wear([]);
        return;
      }
      const places = PAINT_MAP_MATERIALS[materials[0]?.name];
      const profile = LIVERY_FINISH_PROFILES["finish" in livery ? livery.finish : "gloss"];
      const sources: (TextureSource | null)[] =
        "picture" in livery
          ? [picture(livery.picture, size(), true), livery.finishPicture ? picture(livery.finishPicture, size() / 2, false) : null]
          : [
              plainPicture(
                livery.colour,
                [
                  { style: livery.mirrors ?? livery.colour, at: places?.mirrorCaps ?? [] },
                  { style: CARBON.colour, at: places?.carbon ?? [] },
                ],
                true
              ),
              plainPicture(finishStyle(profile), [{ style: finishStyle(CARBON), at: places?.carbon ?? [] }], false),
            ];
      const keys = sources.flatMap((s) => (s ? [s.key] : []));
      const [colours = null, finish = null] = await Promise.all(sources.map((s) => (s ? pictures.putOn(s) : null)));
      if (turn !== latest || !colours) {
        for (const key of keys) pictures.takeOff(key);
        return;
      }
      const painted = "picture" in livery && finish !== null;
      for (const m of materials) {
        m.map = colours;
        m.roughnessMap = m.metalnessMap = m.clearcoatMap = finish;
        m.roughness = finish ? 1 : profile.roughness;
        m.metalness = finish ? 1 : profile.metalness;
        m.clearcoat = finish ? 1 : profile.clearcoat;
        m.clearcoatRoughness = painted ? LACQUER_ROUGHNESS : profile.clearcoatRoughness;
        m.specularIntensity = painted ? 1 : profile.specularIntensity;
        m.needsUpdate = true;
      }
      wear(keys);
    },
    dispose: () => {
      latest++;
      wear([]);
      for (const m of materials) m.dispose();
    },
  };
}
