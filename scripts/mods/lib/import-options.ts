/**
 * What a player may choose for an import, and which version of each importer this is: the launcher reads both from
 * converter.json (launcher/converter/build.mjs asks `mod-tool options`), checks a choice against the lists before it
 * runs the importer with it, and offers the mods an older version made for importing again.
 */
import { BUILT_IN_CAR_IDS } from "../../../src/lib/cars/car-registry";
import { MOD_CAR_CLASSES } from "../../../src/lib/mods/mod-manifest";
import { BASE_MODELS, FIX_KINDS } from "../../cars/ac-physics-patch";
import { carTitle } from "../importers/ac-car";
import { classLabel } from "./car-classes";

/**
 * Each importer's version. It goes up when an import of the same mod, with nothing chosen, comes out different in a way
 * a player would want an installed mod for: the panel then offers those an older version made for importing again. An
 * importer that isn't listed is at 1, which is also what a package with no record of its import counts as.
 *
 * - ac-car 2: engines whose idle is near 0 rpm pull away; missing textures and sounds stood in for
 * - ac-car 3: single-seaters keep their DRS
 * - ac-car 4, sd-car 2: road cars get brake discs of their own size
 */
export const IMPORTER_REVISIONS: Readonly<Record<string, number>> = { "ac-car": 4, "sd-car": 2 };

interface Choice {
  id: string;
  title: string;
}

export interface ImportOptions {
  revisions: Readonly<Record<string, number>>;
  /** What an Assetto Corsa car's import takes: `--class`, `--base`, `--sound` (a game car), `--skip-fixes` */
  car: { classes: Choice[]; bases: Choice[]; sounds: Choice[]; fixes: string[] };
}

const byTitle = (a: Choice, b: Choice) => a.title.localeCompare(b.title, "en");

export const importOptions = (): ImportOptions => ({
  revisions: IMPORTER_REVISIONS,
  car: {
    classes: MOD_CAR_CLASSES.map((id) => ({ id, title: classLabel(id) })),
    // The 2026 F1 car's model carries no car's name of its own: the LC26 drives on it
    bases: BASE_MODELS.map((id) => ({ id, title: carTitle(id === "f12026-car" ? "lc26" : id) })).sort(byTitle),
    sounds: [...BUILT_IN_CAR_IDS].map((id) => ({ id, title: carTitle(id) })).sort(byTitle),
    fixes: [...FIX_KINDS],
  },
});
