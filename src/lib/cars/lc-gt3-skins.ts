import type { CarSkin } from "./car-registry";
import { LC_GT3_LIVERIES } from "@/lib/render/lc-gt3-livery-painter";

/** Where the liveries' pictures are, beside the car's model */
const PICTURES = "/cars/lc-gt3/liveries";

/**
 * The LC-GT3's liveries, all LibreCorsa's own, on the car's paint map (`src/lib/render/paint-map-livery.ts`). #88 is
 * drawn for this body (scripts/cars/lc_gt3_v3/livery_dornvek.py). #3 waits for its design: plain white with teal mirrors.
 * The other five were drawn in code for the car's first body and don't fit this one, so they wear plain paint in their
 * main colours until they're drawn again.
 */
export const LC_GT3_SKINS: readonly CarSkin[] = [
  {
    id: "lc_gt3_factory",
    name: "#3 LibreCorsa Factory",
    swatch: ["#e9ecef", "#007f8c", "#14171c"],
    paint: { colour: "#e9ecef", mirrors: "#007f8c", finish: "gloss" },
  },
  ...LC_GT3_LIVERIES.map(
    (l) =>
      ({
        id: l.id,
        name: l.name,
        swatch: l.swatch,
        paint:
          l.id === "lc_gt3_obsidian_volt"
            ? { picture: `${PICTURES}/dornvek.webp`, finishPicture: `${PICTURES}/dornvek_finish.webp` }
            : { colour: l.swatch[0], mirrors: l.swatch[1], finish: l.finish },
      }) satisfies CarSkin
  ),
];
