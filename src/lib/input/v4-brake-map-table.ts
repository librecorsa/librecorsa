/**
 * Where each car's wheels lock on V4: what the controller's brake curve (v4-brake-map.ts) is made from.
 *
 * Generated from scripts/physics/v4-brake-windows.json by scripts/physics/v4-brake-map.ts: never edit it by hand. Measure again
 * when V4's physics or a car changes (`npx tsx scripts/physics/v4-brake-map.ts`); verify-v4-brake-table fails until then.
 */
import type { V4BrakeWindow } from "./v4-brake-map";

/** The V4 physics revision (`lc_sim::V4_PHYSICS_REVISION`) these were measured on */
export const V4_BRAKE_TABLE_REVISION = 10;

export const V4_BRAKE_WINDOWS: Readonly<Record<string, V4BrakeWindow>> = {
  "amg-gt3": { free: 0.457, from: 0.827, lock: 0.96, bias: 0.64, front: 0.603, rear: 0.378 },
  "aston-vantage-gte": { free: 0.51, from: 0.865, lock: 0.952, bias: 0.66, front: 0.643, rear: 0.417 },
  "audi-r8-hit": { free: 0.335, from: 0.728, lock: 0.938, bias: 0.61, front: 0.555, rear: 0.392 },
  "bmw-m1-procar": { free: 0.29, from: 0.752, lock: 0.958, bias: 0.66, front: 0.571, rear: 0.402 },
  "bmw-m6-gt3": { free: 0.446, from: 0.804, lock: 0.967, bias: 0.6608, front: 0.625, rear: 0.364 },
  "cat04": { free: 0.649, from: 0.861, lock: 0.898, bias: 0.62, front: 0.619, rear: null },
  "chaparral-2d": { free: 0.4, from: 0.796, lock: 0.885, bias: 0.63, front: 0.551, rear: 0.434 },
  "chaparral-2d-67": { free: 0.375, from: 0.795, lock: 0.872, bias: 0.63, front: 0.541, rear: null },
  "copa-montana": { free: 0.298, from: 0.666, lock: 0.871, bias: 0.635, front: 0.487, rear: 0.33 },
  "euronascar": { free: 0.3, from: 0.721, lock: 0.826, bias: 0.705, front: 0.553, rear: 0.32 },
  "f1-2007": { free: 0.235, from: 0.407, lock: 0.786, bias: 0.59, front: 0.336, rear: 0.28 },
  "f12026-car": { free: 0.34, from: 0.573, lock: 0.922, bias: 0.57, front: 0.447, rear: 0.373 },
  "ferrari-488-gte": { free: 0.5, from: 0.856, lock: 0.957, bias: 0.65, front: 0.631, rear: 0.386 },
  "fr35-2014": { free: 0.194, from: 0.399, lock: 0.754, bias: 0.57, front: 0.313, rear: 0.242 },
  "ka100": { free: 0.789, from: 0.882, lock: 0.965, bias: 0.001, front: null, rear: 0.964 },
  "koenigsegg-agera-rs": { free: 0.662, from: 0.813, lock: 0.939, bias: 0.6, front: 0.644, rear: 0.387 },
  "lamborghini-diablo-se30-jota": { free: 0.69, from: 0.904, lock: 0.995, bias: 0.628, front: 0.627, rear: 0.481 },
  "lc-gt3": { free: 0.453, from: 0.821, lock: 0.958, bias: 0.635, front: 0.596, rear: 0.385 },
  "lc-lmdh": { free: 0.268, from: 0.506, lock: 0.831, bias: 0.58, front: 0.371, rear: 0.32 },
  "lc25": { free: 0.248, from: 0.422, lock: 0.799, bias: 0.58, front: 0.33, rear: 0.291 },
  "lc26": { free: 0.254, from: 0.446, lock: 0.849, bias: 0.56, front: 0.341, rear: 0.329 },
  "legends-car": { free: 0.269, from: 0.776, lock: 0.874, bias: 0.655, front: 0.562, rear: 0.319 },
  "liana": { free: 0.41, from: 0.796, lock: 0.937, bias: 0.75, front: null, rear: 0.221 },
  "ligier-jsp4": { free: 0.252, from: 0.553, lock: 0.73, bias: 0.57, front: 0.365, rear: 0.349 },
  "mclaren-mp4-13": { free: 0.176, from: 0.375, lock: 0.718, bias: 0.565, front: 0.286, rear: 0.261 },
  "mtr-496r": { free: 0.305, from: 0.592, lock: 0.95, bias: 0.58, front: 0.429, rear: 0.322 },
  "mx5-cup": { free: 0.405, from: 0.754, lock: 0.849, bias: 0.73, front: 0.595, rear: 0.318 },
  "mx5-gt4": { free: 0.54, from: 0.872, lock: 0.981, bias: 0.62, front: 0.679, rear: 0.383 },
  "nissan-gtr-gt1": { free: 0.568, from: 0.901, lock: 0.987, bias: 0.65, front: 0.68, rear: 0.375 },
  "nissan-r32-jtcc": { free: 0.35, from: 0.673, lock: 0.829, bias: 0.7, front: 0.547, rear: 0.318 },
  "nissan-r33-jgtc": { free: 0.412, from: 0.529, lock: 0.884, bias: 0.59, front: 0.449, rear: 0.283 },
  "oreca-07": { free: 0.265, from: 0.551, lock: 0.856, bias: 0.58, front: 0.422, rear: 0.377 },
  "porsche-911-rsr": { free: 0.483, from: 0.868, lock: 0.973, bias: 0.69, front: 0.68, rear: 0.382 },
  "porsche-934-rsr": { free: 0.316, from: 0.837, lock: 0.966, bias: 0.6, front: 0.554, rear: 0.412 },
  "vanwall-680": { free: 0.452, from: 0.815, lock: 0.903, bias: 0.58, front: 0.566, rear: 0.407 },
  "vw-scirocco-gtx": { free: 0.399, from: 0.431, lock: 0.823, bias: 0.66, front: null, rear: 0.227 },
  "zonda-c12r": { free: 0.196, from: 0.455, lock: 0.623, bias: 0.673, front: 0.36, rear: 0.214 },
};
