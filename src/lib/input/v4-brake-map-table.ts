/**
 * Where each car's wheels lock on V4: what the controller's brake curve (v4-brake-map.ts) is made from.
 *
 * Generated from scripts/physics/v4-brake-windows.json by scripts/physics/v4-brake-map.ts: never edit it by hand. Measure again
 * when V4's physics or a car changes (`npx tsx scripts/physics/v4-brake-map.ts`); verify-v4-brake-table fails until then.
 */
import type { V4BrakeWindow } from "./v4-brake-map";

/** The V4 physics revision (`lc_sim::V4_PHYSICS_REVISION`) these were measured on */
export const V4_BRAKE_TABLE_REVISION = 8;

export const V4_BRAKE_WINDOWS: Readonly<Record<string, V4BrakeWindow>> = {
  "amg-gt3": { free: 0.249, from: 0.695, lock: 0.921, bias: 0.64, front: 0.511, rear: 0.323 },
  "aston-vantage-gte": { free: 0.19, from: 0.622, lock: 0.761, bias: 0.66, front: 0.463, rear: 0.327 },
  "audi-r8-hit": { free: 0.272, from: 0.747, lock: 0.947, bias: 0.61, front: 0.534, rear: 0.373 },
  "bmw-m1-procar": { free: 0.236, from: 0.787, lock: 0.978, bias: 0.66, front: 0.588, rear: 0.408 },
  "bmw-m6-gt3": { free: 0.314, from: 0.775, lock: 0.987, bias: 0.6608, front: 0.601, rear: 0.361 },
  "cat04": { free: 0.623, from: 0.948, lock: 0.989, bias: 0.62, front: 0.649, rear: null },
  "chaparral-2d": { free: 0.394, from: 0.812, lock: 0.901, bias: 0.63, front: 0.558, rear: 0.438 },
  "chaparral-2d-67": { free: 0.37, from: 0.81, lock: 0.888, bias: 0.63, front: 0.548, rear: null },
  "copa-montana": { free: 0.229, from: 0.686, lock: 0.898, bias: 0.635, front: 0.498, rear: 0.335 },
  "euronascar": { free: 0.274, from: 0.779, lock: 0.883, bias: 0.68, front: 0.573, rear: 0.341 },
  "f1-2007": { free: 0.207, from: 0.415, lock: 0.803, bias: 0.59, front: 0.343, rear: 0.293 },
  "f12026-car": { free: 0.274, from: 0.582, lock: 0.924, bias: 0.57, front: 0.45, rear: 0.381 },
  "ferrari-488-gte": { free: 0.273, from: 0.712, lock: 0.953, bias: 0.61, front: 0.526, rear: 0.361 },
  "fr35-2014": { free: 0.177, from: 0.407, lock: 0.772, bias: 0.57, front: 0.32, rear: 0.247 },
  "ka100": { free: 0.819, from: 0.887, lock: 0.973, bias: 0.001, front: null, rear: 0.972 },
  "lamborghini-diablo-se30-jota": { free: 0.74, from: 0.906, lock: 0.999, bias: 0.628, front: 0.629, rear: 0.483 },
  "lc-gt3": { free: 0.298, from: 0.76, lock: 0.948, bias: 0.635, front: 0.557, rear: 0.363 },
  "lc-lmdh": { free: 0.211, from: 0.512, lock: 0.831, bias: 0.58, front: 0.373, rear: 0.321 },
  "lc25": { free: 0.208, from: 0.423, lock: 0.8, bias: 0.58, front: 0.332, rear: 0.293 },
  "lc26": { free: 0.216, from: 0.449, lock: 0.85, bias: 0.56, front: 0.342, rear: 0.33 },
  "legends-car": { free: 0.256, from: 0.799, lock: 0.886, bias: 0.655, front: 0.573, rear: 0.343 },
  "liana": { free: 0.432, from: 0.804, lock: 0.95, bias: 0.75, front: null, rear: 0.224 },
  "ligier-jsp4": { free: 0.196, from: 0.564, lock: 0.743, bias: 0.57, front: 0.373, rear: 0.354 },
  "mclaren-mp4-13": { free: 0.153, from: 0.385, lock: 0.739, bias: 0.565, front: 0.296, rear: 0.267 },
  "mtr-496r": { free: 0.215, from: 0.598, lock: 0.95, bias: 0.58, front: 0.431, rear: 0.324 },
  "mx5-cup": { free: 0.294, from: 0.747, lock: 0.831, bias: 0.73, front: 0.586, rear: 0.302 },
  "mx5-gt4": { free: 0.527, from: 0.878, lock: 0.99, bias: 0.62, front: 0.673, rear: 0.401 },
  "nissan-gtr-gt1": { free: 1, from: 0.909, lock: null, bias: 0.65, front: 0.696, rear: 0.388 },
  "nissan-r32-jtcc": { free: 0.218, from: 0.695, lock: 0.849, bias: 0.7, front: 0.564, rear: 0.322 },
  "nissan-r33-jgtc": { free: 0.335, from: 0.533, lock: 0.882, bias: 0.59, front: 0.452, rear: 0.284 },
  "oreca-07": { free: 0.207, from: 0.56, lock: 0.872, bias: 0.58, front: 0.43, rear: 0.383 },
  "porsche-911-rsr": { free: 0.239, from: 0.699, lock: 0.956, bias: 0.67, front: 0.55, rear: 0.34 },
  "porsche-934-rsr": { free: 0.307, from: 0.817, lock: 0.968, bias: 0.6, front: 0.56, rear: 0.385 },
  "vanwall-680": { free: 0.436, from: 0.832, lock: 0.914, bias: 0.58, front: 0.574, rear: 0.413 },
  "vw-scirocco-gtx": { free: 0.403, from: 0.418, lock: 0.829, bias: 0.66, front: null, rear: 0.227 },
  "zonda-c12r": { free: 0.154, from: 0.469, lock: 0.639, bias: 0.673, front: 0.369, rear: 0.219 },
};
