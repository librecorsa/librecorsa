/**
 * Where each car's wheels lock on V4: what the controller's brake curve (v4-brake-map.ts) is made from.
 *
 * Generated from scripts/physics/v4-brake-windows.json by scripts/physics/v4-brake-map.ts: never edit it by hand. Measure again
 * when V4's physics or a car changes (`npx tsx scripts/physics/v4-brake-map.ts`); verify-v4-brake-table fails until then.
 */
import type { V4BrakeWindow } from "./v4-brake-map";

/** The V4 physics revision (`lc_sim::V4_PHYSICS_REVISION`) these were measured on */
export const V4_BRAKE_TABLE_REVISION = 5;

export const V4_BRAKE_WINDOWS: Readonly<Record<string, V4BrakeWindow>> = {
  "amg-gt3": { free: 0.466, from: 0.681, lock: 0.931, bias: 0.64, front: 0.509, rear: 0.33, fullness: [0, 0] },
  "aston-vantage-gte": { free: 0.336, from: 0.592, lock: 0.758, bias: 0.66, front: 0.452, rear: 0.332, fullness: [0.17, 0.17] },
  "audi-r8-hit": { free: 0.543, from: 0.772, lock: 0.997, bias: 0.61, front: 0.559, rear: 0.395, fullness: [0.17, 0.17] },
  "bmw-m1-procar": { free: 0.525, from: 0.786, lock: 0.961, bias: 0.66, front: 0.586, rear: null, fullness: [0.27, 0.27] },
  "bmw-m6-gt3": { free: 0.508, from: 0.76, lock: 0.969, bias: 0.6608, front: 0.59, rear: 0.371, fullness: [0.17, 0.17] },
  "cat04": { free: 1, from: 0.956, lock: null, bias: 0.62, front: 0.661, rear: null, fullness: [0.25, 0.25] },
  "chaparral-2d": { free: 0.494, from: 0.788, lock: 0.875, bias: 0.63, front: 0.544, rear: 0.453, fullness: [0.2, 0.2] },
  "chaparral-2d-67": { free: 0.517, from: 0.799, lock: 0.889, bias: 0.63, front: 0.55, rear: null, fullness: [0.2, 0.2] },
  "copa-montana": { free: 0.404, from: 0.71, lock: 0.914, bias: 0.635, front: 0.505, rear: 0.357, fullness: [0.2, 0.2] },
  "f1-2007": { free: 0.283, from: 0.394, lock: 0.796, bias: 0.59, front: 0.329, rear: 0.303, fullness: [0.2, 0.2] },
  "f12026-car": { free: 0.395, from: 0.584, lock: 0.941, bias: 0.555, front: 0.441, rear: 0.459, fullness: [0, 0] },
  "ferrari-488-gte": { free: 0.394, from: 0.724, lock: 0.948, bias: 0.61, front: 0.526, rear: 0.375, fullness: [0.17, 0.17] },
  "ka100": { free: 0.778, from: 0.918, lock: 0.982, bias: 0.001, front: null, rear: 0.981, fullness: [0, 0] },
  "lc-gt3": { free: 0.516, from: 0.752, lock: 0.956, bias: 0.635, front: 0.556, rear: 0.372, fullness: [0, 0] },
  "lc-lmdh": { free: 0.359, from: 0.487, lock: 0.827, bias: 0.58, front: 0.364, rear: 0.361, fullness: [0, 0] },
  "lc25": { free: 0.29, from: 0.398, lock: 0.781, bias: 0.58, front: 0.315, rear: 0.329, fullness: [0, 0] },
  "lc26": { free: 0.303, from: 0.411, lock: 0.815, bias: 0.56, front: 0.319, rear: 0.368, fullness: [0, 0] },
  "liana": { free: 0.808, from: 0.91, lock: 0.994, bias: 0.75, front: null, rear: 0.272, fullness: [0.28, 0.28] },
  "ligier-jsp4": { free: 0.255, from: 0.571, lock: 0.751, bias: 0.57, front: 0.379, rear: 0.369, fullness: [0.2, 0.2] },
  "mtr-496r": { free: 0.42, from: 0.601, lock: 0.94, bias: 0.58, front: 0.429, rear: 0.343, fullness: [0, 0] },
  "mx5-gt4": { free: 1, from: 0.908, lock: null, bias: 0.62, front: 0.671, rear: 0.425, fullness: [0.2, 0.2] },
  "nissan-gtr-gt1": { free: 0.807, from: 0.928, lock: 0.997, bias: 0.65, front: 0.682, rear: 0.406, fullness: [0.17, 0.17] },
  "nissan-r32-jtcc": { free: 0.34, from: 0.66, lock: 0.835, bias: 0.7, front: 0.549, rear: 0.338, fullness: [0.25, 0.25] },
  "nissan-r33-jgtc": { free: 0.48, from: 0.545, lock: 0.923, bias: 0.59, front: 0.448, rear: 0.294, fullness: [0, 0] },
  "oreca-07": { free: 0.378, from: 0.556, lock: 0.859, bias: 0.58, front: 0.423, rear: 0.394, fullness: [0.2, 0.2] },
  "porsche-911-rsr": { free: 0.429, from: 0.699, lock: 0.971, bias: 0.67, front: 0.552, rear: 0.345, fullness: [0.17, 0.17] },
  "porsche-934-rsr": { free: 0.424, from: 0.835, lock: 0.965, bias: 0.6, front: 0.55, rear: 0.419, fullness: [0.27, 0.2] },
  "vanwall-680": { free: 0.586, from: 0.841, lock: 0.94, bias: 0.58, front: 0.572, rear: 0.426, fullness: [0.2, 0.2] },
  "vw-scirocco-gtx": { free: 0.47, from: 0.62, lock: 0.946, bias: 0.66, front: null, rear: 0.275, fullness: [0.28, 0.28] },
  "zonda-c12r": { free: 0.338, from: 0.483, lock: 0.639, bias: 0.673, front: 0.372, rear: 0.238, fullness: [0.22, 0.22] },
};
