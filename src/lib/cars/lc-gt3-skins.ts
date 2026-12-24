import type { CarSkin } from "./car-registry";

/** A livery drawn on the car's paint map (`src/lib/render/paint-map-livery.ts`): its picture and its finish are beside the car's model */
const painted = (id: string, name: string, swatch: CarSkin["swatch"], picture: string): CarSkin => ({
  id,
  name,
  swatch,
  paint: { picture: `/cars/lc-gt3-r3/liveries/${picture}.webp`, finishPicture: `/cars/lc-gt3-r3/liveries/${picture}_finish.webp` },
});

/** The LC-GT3's liveries, all LibreCorsa's own, each drawn for this body (scripts/cars/build_lc_gt3_liveries.py) */
export const LC_GT3_SKINS: readonly CarSkin[] = [
  painted("lc_gt3_factory", "#3 LibreCorsa Factory", ["#f5f7fa", "#ccff00", "#08090d"], "handover"),
  painted("lc_gt3_works_alt", "#4 LibreCorsa Crest", ["#f1f3f4", "#007f8c", "#00414b"], "crest"),
  painted("lc_gt3_echo", "#5 LibreCorsa Echo", ["#f1f3f4", "#007f8c", "#3aadb5"], "echo"),
  painted("lc_gt3_alp", "#24 Alp Yalay", ["#2ecc71", "#0a0e0c", "#f0f0ec"], "alp_green"),
  painted("lc_gt3_alp_dark", "#24 Alp Yalay Dark", ["#0d1712", "#2ecc71", "#f0f0ec"], "alp_dark"),
  painted("lc_gt3_nord_cobalt", "#17 Svalbrik Racing", ["#0044a2", "#f1f3f4", "#ffc91f"], "svalbrik"),
  painted("lc_gt3_vermilion", "#28 Roscorvo GT", ["#b00f16", "#f2e8d2", "#f0b545"], "roscorvo"),
  painted("lc_gt3_halvorn_dusk", "#44 Halvorn Endurance", ["#e05319", "#131b2e", "#f1eee6"], "halvorn"),
  painted("lc_gt3_pine_heritage", "#62 Keldberg GT", ["#15452b", "#e9dabb", "#c87d42"], "keldberg"),
  painted("lc_gt3_obsidian_volt", "#88 Dornvek Carbon", ["#141820", "#b34dff", "#8d98a8"], "dornvek_violet"),
];
