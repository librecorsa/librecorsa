/**
 * Where each car's wheels lock on V4: what the controller's brake curve (v4-brake-map.ts) is made from.
 *
 * Generated from scripts/physics/v4-brake-windows.json by scripts/physics/v4-brake-map.ts: never edit it by hand. Measure again
 * when V4's physics or a car changes (`npx tsx scripts/physics/v4-brake-map.ts`); verify-v4-brake-table fails until then.
 */
import type { V4BrakeWindow } from "./v4-brake-map";

/** The V4 physics revision (`lc_sim::V4_PHYSICS_REVISION`) these were measured on */
export const V4_BRAKE_TABLE_REVISION = 7;

export const V4_BRAKE_WINDOWS: Readonly<Record<string, V4BrakeWindow>> = {
  "amg-gt3": { free: 0.455, from: 0.689, lock: 0.922, bias: 0.64, front: 0.508, rear: 0.323 },
  "aston-vantage-gte": { free: 0.338, from: 0.612, lock: 0.764, bias: 0.66, front: 0.462, rear: 0.329 },
  "audi-r8-hit": { free: 0.483, from: 0.744, lock: 0.96, bias: 0.61, front: 0.537, rear: 0.376 },
  "bmw-m1-procar": { free: 0.557, from: 0.825, lock: 0.998, bias: 0.66, front: 0.608, rear: 0.425 },
  "bmw-m6-gt3": { free: 0.514, from: 0.77, lock: 0.988, bias: 0.6608, front: 0.6, rear: 0.359 },
  "cat04": { free: 0.794, from: 0.941, lock: 0.987, bias: 0.62, front: 0.646, rear: null },
  "chaparral-2d": { free: 0.47, from: 0.812, lock: 0.909, bias: 0.63, front: 0.562, rear: 0.437 },
  "chaparral-2d-67": { free: 0.433, from: 0.815, lock: 0.896, bias: 0.63, front: 0.551, rear: null },
  "copa-montana": { free: 0.413, from: 0.682, lock: 0.906, bias: 0.635, front: 0.498, rear: 0.341 },
  "euronascar": { free: 0.332, from: 0.763, lock: 0.883, bias: 0.68, front: 0.569, rear: 0.337 },
  "f1-2007": { free: 0.292, from: 0.414, lock: 0.809, bias: 0.59, front: 0.344, rear: 0.298 },
  "f12026-car": { free: 0.424, from: 0.575, lock: 0.927, bias: 0.57, front: 0.45, rear: 0.382 },
  "ferrari-488-gte": { free: 0.393, from: 0.702, lock: 0.953, bias: 0.61, front: 0.524, rear: 0.357 },
  "fr35-2014": { free: 0.309, from: 0.419, lock: 0.782, bias: 0.57, front: 0.325, rear: 0.254 },
  "ka100": { free: 0.731, from: 0.871, lock: 0.935, bias: 0.001, front: null, rear: 0.934 },
  "lamborghini-diablo-se30-jota": { free: 0.299, from: 0.802, lock: 0.997, bias: 0.628, front: 0.569, rear: 0.427 },
  "lc-gt3": { free: 0.497, from: 0.751, lock: 0.948, bias: 0.635, front: 0.555, rear: 0.362 },
  "lc-lmdh": { free: 0.355, from: 0.504, lock: 0.838, bias: 0.58, front: 0.373, rear: 0.325 },
  "lc25": { free: 0.302, from: 0.423, lock: 0.805, bias: 0.58, front: 0.332, rear: 0.293 },
  "lc26": { free: 0.315, from: 0.445, lock: 0.856, bias: 0.56, front: 0.342, rear: 0.331 },
  "legends-car": { free: 0.275, from: 0.806, lock: 0.89, bias: 0.655, front: 0.575, rear: 0.344 },
  "liana": { free: 0.466, from: 0.807, lock: 0.952, bias: 0.75, front: null, rear: 0.225 },
  "ligier-jsp4": { free: 0.242, from: 0.564, lock: 0.749, bias: 0.57, front: 0.373, rear: 0.353 },
  "mclaren-mp4-13": { free: 0.27, from: 0.384, lock: 0.753, bias: 0.565, front: 0.3, rear: 0.275 },
  "mtr-496r": { free: 0.412, from: 0.592, lock: 0.959, bias: 0.58, front: 0.431, rear: 0.326 },
  "mx5-cup": { free: 0.146, from: 0.717, lock: 0.82, bias: 0.73, front: 0.573, rear: 0.292 },
  "mx5-gt4": { free: 0.541, from: 0.876, lock: 0.992, bias: 0.62, front: 0.683, rear: 0.387 },
  "nissan-gtr-gt1": { free: 1, from: 0.916, lock: null, bias: 0.65, front: 0.696, rear: 0.393 },
  "nissan-r32-jtcc": { free: 0.35, from: 0.688, lock: 0.857, bias: 0.7, front: 0.565, rear: 0.325 },
  "nissan-r33-jgtc": { free: 0.424, from: 0.529, lock: 0.895, bias: 0.59, front: 0.451, rear: 0.284 },
  "oreca-07": { free: 0.369, from: 0.561, lock: 0.88, bias: 0.58, front: 0.432, rear: 0.387 },
  "porsche-911-rsr": { free: 0.416, from: 0.696, lock: 0.959, bias: 0.67, front: 0.55, rear: 0.341 },
  "porsche-934-rsr": { free: 0.441, from: 0.839, lock: 0.985, bias: 0.6, front: 0.56, rear: 0.389 },
  "vanwall-680": { free: 0.566, from: 0.823, lock: 0.913, bias: 0.58, front: 0.574, rear: 0.412 },
  "vw-scirocco-gtx": { free: 0.404, from: 0.415, lock: 0.82, bias: 0.66, front: null, rear: 0.224 },
  "zonda-c12r": { free: 0.346, from: 0.482, lock: 0.646, bias: 0.673, front: 0.375, rear: 0.23 },
};
