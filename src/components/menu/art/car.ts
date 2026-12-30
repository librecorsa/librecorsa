import { steeringWheel, type OnWheel } from "./steering-wheel";
import { add, block, box, curve, type Face, type Ink, lerp, loft, mul, outward, type Ring, section, tube, type V3 } from "./scene";

/**
 * The formula car of the drawn pictures, as a solid: no particular car, about the size of a 2026 one (5.3 m long, 1.9 m
 * wide), its nose ahead (+z) and the ground at y 0. Built here from sections, so it owes nothing to any car's model.
 */
export const PAINT: Ink = { dark: ["keyline", "line", 0.6], light: "chalk" };
export const ACCENT: Ink = { dark: "volt-dim", light: "volt" };
export const CARBON: Ink = { dark: "void", light: "keyline" };
const RUBBER: Ink = { dark: "well", light: "line" };
const RIM: Ink = { dark: "titanium", light: "dim" };
const BLACK: Ink = { dark: "well", light: "well" };
const BAND: Ink = { dark: "dim", light: "slate" };
const GLASS: Ink = { dark: "line", light: "dim" };
const LAMP: Ink = { dark: "crimson", light: "crimson", flat: true };

const mirror = (faces: Face[]): Face[] => [...faces, ...faces.map((f) => ({ ...f, p: f.p.map(([x, y, z]): V3 => [-x, y, z]).reverse() }))];

/** A wheel standing at `at`, `turn` radians off straight ahead */
function wheel(at: V3, r: number, w: number, turn = 0): Face[] {
  const N = 32;
  const ring = (x: number, rr: number): Ring =>
    Array.from({ length: N }, (_, i) => {
      const a = (i / N) * Math.PI * 2;
      const p: V3 = [x, Math.sin(a) * rr, Math.cos(a) * rr];
      const s = Math.sin(turn);
      const k = Math.cos(turn);
      return add(at, [p[0] * k + p[2] * s, p[1], -p[0] * s + p[2] * k]);
    });
  const h = w / 2;
  const face = (sgn: number): Face[] => {
    const o = add(at, [0, 0, 0]);
    const disc = (x0: number, r0: number, x1: number, r1: number, ink: Ink | ((i: number) => Ink)) => {
      const a = ring(sgn * x0, r0);
      const b = ring(sgn * x1, r1);
      return a.map((_, i) => {
        const j = (i + 1) % N;
        return outward([a[i], a[j], b[j], b[i]], o, typeof ink === "function" ? ink(i) : ink);
      });
    };
    return [
      ...disc(h - 0.012, r * 0.985, h, r * 0.86, RUBBER),
      ...disc(h, r * 0.86, h + 0.001, r * 0.8, BAND),
      ...disc(h + 0.001, r * 0.8, h - 0.004, r * 0.7, RUBBER),
      ...disc(h - 0.004, r * 0.7, h - 0.02, r * 0.62, RIM),
      // The cover's blades, light and dark in turn
      ...disc(h - 0.02, r * 0.62, h - 0.055, r * 0.2, RIM),
      ...disc(h - 0.055, r * 0.2, h - 0.03, 0.001, RIM),
    ];
  };
  return [
    ...loft([ring(-h + 0.012, r * 0.985), ring(-h * 0.6, r), ring(h * 0.6, r), ring(h - 0.012, r * 0.985)], RUBBER),
    ...face(1),
    ...face(-1),
  ];
}

/** A wing's plate across the car: a leading and a trailing edge (y, z), in strips so far and near parts sort right */
function plate(x0: number, x1: number, le: [number, number], te: [number, number], thick: number, ink: Ink, droop = 0): Face[] {
  const out: Face[] = [];
  const strips = 8;
  for (let i = 0; i < strips; i++) {
    const a = lerp(x0, x1, i / strips);
    const b = lerp(x0, x1, (i + 1) / strips);
    const y = (x: number) => -droop * (1 - Math.abs(x) / Math.max(Math.abs(x0), Math.abs(x1)));
    out.push(
      ...block(
        [
          [a, te[0] - thick + y(a), te[1]], [b, te[0] - thick + y(b), te[1]], [b, le[0] - thick + y(b), le[1]], [a, le[0] - thick + y(a), le[1]],
          [a, te[0] + y(a), te[1]], [b, te[0] + y(b), te[1]], [b, le[0] + y(b), le[1]], [a, le[0] + y(a), le[1]],
        ],
        ink,
      ).filter((_, k) => k < 2 || k === 2 || k === 4 || (i === 0 && k === 5) || (i === strips - 1 && k === 3)),
    );
  }
  return out;
}

interface CarPose {
  /** The front wheels' angle, radians to the right */
  steer?: number;
  /** Leave the driver's head out (the camera is where it is) */
  driver?: boolean;
  /** The steering wheel in the driver's hands (only seen from the cockpit) */
  hands?: boolean;
}

const GLOVE: Ink = { dark: "keyline", light: "fog" };

/** The wheel in front of the driver, turned with the front wheels, and the two gloves on it */
function cockpitWheel(turn: number): Face[] {
  const at: V3 = [0, 0.682, 0.37];
  const lean = 0.42;
  const a = -turn * 2.2;
  const on: OnWheel = (x, y, d = 0) => {
    const u = x * Math.cos(a) - y * Math.sin(a);
    const v = x * Math.sin(a) + y * Math.cos(a);
    return add(at, [u, v * Math.cos(lean) + d * Math.sin(lean), v * Math.sin(lean) - d * Math.cos(lean)]);
  };
  const near = (faces: Face[], bias: number) => faces.map((f) => ({ ...f, bias }));
  return [
    // The wheel's parts are listed back to front
    ...steeringWheel(on).map((f, i) => ({ ...f, bias: 0.3 + i * 0.001 })),
    ...[-1, 1].flatMap((s) => {
      const fingers = [0.034, 0.012, -0.011, -0.034].flatMap((y) => tube(curve([on(s * 0.15, y, -0.012), on(s * 0.158, y - 0.002, 0.014), on(s * 0.138, y - 0.003, 0.034), on(s * 0.116, y - 0.002, 0.024)], 3), 0.0118, GLOVE, 8));
      const thumb = tube(curve([on(s * 0.15, 0.004, 0.022), on(s * 0.126, 0.03, 0.034), on(s * 0.1, 0.047, 0.026)], 3), 0.0135, GLOVE, 8);
      const arm = tube(curve([on(s * 0.158, -0.004, 0.006), on(s * 0.195, -0.045, 0.03), add(on(s * 0.27, -0.11, 0.1), [0, -0.06, 0])], 4), 0.036, GLOVE, 12);
      const cuff = tube([on(s * 0.196, -0.046, 0.031), on(s * 0.208, -0.055, 0.041)], 0.0385, ACCENT, 12);
      return [...near(arm, 0.7), ...near(cuff, 0.71), ...near(fingers, 0.74), ...near(thumb, 0.76)];
    }),
  ];
}

export function formulaCar({ steer = 0, driver = true, hands = false }: CarPose = {}): Face[] {
  const f: Face[] = [];
  // Tub and nose: the top stripe in the accent
  const tub: [number, number, number, number, number][] = [
    // z, cy, half width, half height, squareness
    [2.72, 0.2, 0.075, 0.03, 2.4],
    [2.6, 0.225, 0.105, 0.055, 2.6],
    [2.3, 0.275, 0.135, 0.08, 2.8],
    [1.95, 0.33, 0.165, 0.105, 3],
    [1.55, 0.385, 0.195, 0.135, 3.4],
    [1.15, 0.43, 0.23, 0.165, 3.6],
    [0.8, 0.46, 0.275, 0.19, 3.8],
    [0.45, 0.47, 0.32, 0.2, 3.8],
    [0.1, 0.47, 0.35, 0.2, 3.8],
    [-0.35, 0.47, 0.36, 0.2, 3.6],
    [-0.8, 0.44, 0.33, 0.21, 3.2],
  ];
  f.push(
    ...loft(
      tub.map(([z, cy, w, h, n]) => section(z, 0, cy, w, h, n, 24)),
      (r, i) => (i > 13 && i < 22 ? CARBON : r < 7 && (i === 5 || i === 6) ? ACCENT : PAINT),
      { front: PAINT },
    ),
  );
  // Cockpit: the opening, its padded rim, and the seat's dark
  const rim = (x: number, z: number, y = 0.675): V3 => [x, y, z];
  const hole: V3[] = [rim(0.1, 0.62, 0.66), rim(0.2, 0.5), rim(0.245, 0.2), rim(0.25, -0.15), rim(0.2, -0.36), rim(-0.2, -0.36), rim(-0.25, -0.15), rim(-0.245, 0.2), rim(-0.2, 0.5), rim(-0.1, 0.62, 0.66)];
  f.push({ p: hole, ink: BLACK, two: true, bias: 0.12 });
  f.push(...mirror(tube([[0.24, 0.69, 0.3], [0.275, 0.71, 0.05], [0.27, 0.73, -0.2], [0.2, 0.75, -0.38]], 0.045, CARBON, 8)).map((x) => ({ ...x, bias: 0.14 })));
  // Airbox and engine cover, running back into the shark fin
  const cover: [number, number, number, number, number][] = [
    [-0.36, 0.86, 0.12, 0.13, 2.6],
    [-0.45, 0.85, 0.135, 0.15, 2.6],
    [-0.8, 0.74, 0.17, 0.24, 2.4],
    [-1.25, 0.61, 0.18, 0.28, 2.3],
    [-1.7, 0.5, 0.14, 0.24, 2.2],
    [-2.1, 0.41, 0.08, 0.15, 2.2],
    [-2.3, 0.38, 0.05, 0.09, 2.2],
  ];
  f.push(...loft(cover.map(([z, cy, w, h, n]) => section(z, 0, cy, w, h, n, 22)), PAINT, { front: BLACK }));
  f.push(...tube([[0, 0.86, -0.345]], 0.1, BLACK));
  f.push({ p: [[0, 0.97, -0.62], [0, 0.93, -1.0], [0, 0.86, -1.9], [0, 0.6, -2.0], [0, 0.78, -1.2]], ink: PAINT, two: true });
  // Sidepods, undercut and swept in to the gearbox
  const pod: [number, number, number, number, number, number][] = [
    // z, cx, cy, half width, half height, squareness
    [0.42, 0.56, 0.49, 0.18, 0.11, 4],
    [0.32, 0.56, 0.48, 0.215, 0.135, 4],
    [0.0, 0.54, 0.46, 0.24, 0.155, 3.6],
    [-0.45, 0.5, 0.42, 0.24, 0.16, 3.2],
    [-0.95, 0.42, 0.36, 0.21, 0.15, 3],
    [-1.4, 0.32, 0.29, 0.15, 0.11, 2.8],
    [-1.8, 0.22, 0.24, 0.08, 0.07, 2.6],
  ];
  f.push(...mirror(loft(pod.map(([z, x, y, w, h, n]) => section(z, x, y, w, h, n, 20)), (r, i) => (i > 10 && i < 19 ? CARBON : PAINT), { front: BLACK })));
  // Floor, in tiles so it sorts under what stands on it
  const half = (z: number) => (z > 0.5 ? lerp(0.72, 0.42, (z - 0.5) / 0.6) : z < -1.1 ? lerp(0.72, 0.5, (-1.1 - z) / 0.6) : 0.72);
  for (let i = 0; i < 9; i++) {
    const z0 = 1.1 - i * 0.311;
    const z1 = z0 - 0.311;
    for (const s of [-1, 1]) {
      for (const [k0, k1] of [[0.35, 0.7], [0.7, 1]] as const) {
        f.push({ p: [[s * half(z0) * k0, 0.09, z0], [s * half(z0) * k1, 0.09, z0], [s * half(z1) * k1, 0.09, z1], [s * half(z1) * k0, 0.09, z1]], ink: CARBON, two: true, bias: -0.25 });
      }
      f.push({ p: [[s * half(z0), 0.03, z0], [s * half(z0), 0.1, z0], [s * half(z1), 0.1, z1], [s * half(z1), 0.03, z1]], ink: CARBON, two: true });
    }
  }
  // Front wing: three planes, their tips in the accent, and the endplates
  for (const [i, [ly, lz, ty, tz]] of ([[0.085, 2.72, 0.105, 2.48], [0.12, 2.52, 0.16, 2.34], [0.17, 2.37, 0.235, 2.22]] as const).entries()) {
    const inner = i === 0 ? 0 : 0.14;
    for (const s of [-1, 1]) {
      f.push(...plate(s * inner, s * 0.7, [ly, lz], [ty, tz], 0.014, i === 1 ? PAINT : CARBON));
      f.push(...plate(s * 0.7, s * 0.92, [ly, lz], [ty, tz], 0.014, ACCENT));
    }
  }
  f.push(...mirror(block([[0.915, 0.04, 2.2], [0.935, 0.04, 2.2], [0.925, 0.04, 2.74], [0.905, 0.04, 2.74], [0.93, 0.27, 2.18], [0.95, 0.27, 2.18], [0.93, 0.15, 2.72], [0.91, 0.15, 2.72]], PAINT)));
  // Rear wing: beam, two planes, endplates and the pylon
  f.push(...plate(-0.48, 0.48, [0.88, -2.1], [0.9, -2.36], 0.03, CARBON, 0.02));
  f.push(...plate(-0.48, 0.48, [0.92, -2.32], [1.02, -2.48], 0.022, PAINT));
  f.push(...plate(-0.42, 0.42, [0.5, -2.2], [0.55, -2.4], 0.02, CARBON));
  f.push(...mirror(block([[0.47, 0.42, -2.42], [0.495, 0.42, -2.42], [0.495, 0.46, -2.12], [0.47, 0.46, -2.12], [0.485, 1.05, -2.5], [0.51, 1.05, -2.5], [0.51, 0.97, -2.04], [0.485, 0.97, -2.04]], PAINT)));
  f.push(...mirror(box([0.05, 0.42, -2.24], [0.075, 0.88, -2.14], CARBON)));
  // Crash structure, diffuser and the rain light
  f.push(...loft([section(-2.15, 0, 0.32, 0.1, 0.09, 3, 12), section(-2.5, 0, 0.33, 0.06, 0.06, 3, 12)], CARBON, { back: CARBON }));
  f.push({ p: [[-0.035, 0.29, -2.51], [0.035, 0.29, -2.51], [0.035, 0.37, -2.51], [-0.035, 0.37, -2.51]], ink: LAMP, two: true, bias: 0.05 });
  for (let i = 0; i < 6; i++) {
    const x = -0.5 + i * 0.2;
    f.push({ p: [[x, 0.07, -1.75], [x, 0.17, -2.33], [x, 0.29, -2.38], [x, 0.12, -1.8]], ink: CARBON, two: true });
  }
  f.push({ p: [[-0.5, 0.11, -1.75], [0.5, 0.11, -1.75], [0.5, 0.29, -2.38], [-0.5, 0.29, -2.38]], ink: BLACK, two: true });
  // Halo: the hoop round the opening and its pillar ahead
  const hoop: V3[] = [[-0.3, 0.76, -0.42], [-0.335, 0.86, -0.22], [-0.325, 0.93, 0.05], [-0.25, 0.965, 0.3], [-0.13, 0.975, 0.45], [0, 0.975, 0.5], [0.13, 0.975, 0.45], [0.25, 0.965, 0.3], [0.325, 0.93, 0.05], [0.335, 0.86, -0.22], [0.3, 0.76, -0.42]];
  f.push(...tube(curve(hoop, 3), 0.032, CARBON, 12, 0.8).map((x) => ({ ...x, bias: 0.1 })));
  f.push(...tube([[0, 0.96, 0.5], [0, 0.84, 0.62], [0, 0.63, 0.8]], 0.026, CARBON, 8).map((x) => ({ ...x, bias: 0.05 })));
  // Helmet and its visor
  if (driver) {
    const at: V3 = [0, 0.78, -0.02];
    const rings = Array.from({ length: 17 }, (_, i): Ring => {
      const a = (i / 16) * Math.PI;
      const r = Math.max(0.004, Math.sin(a)) * 0.135;
      return Array.from({ length: 28 }, (_, k): V3 => {
        const b = (k / 28) * Math.PI * 2;
        return add(at, [Math.cos(b) * r, Math.cos(a) * 0.145, Math.sin(b) * r * 1.12]);
      });
    });
    f.push(...loft(rings, (r, k) => (r >= 6 && r <= 8 && k >= 1 && k <= 12 ? BLACK : r === 2 || r === 3 ? ACCENT : PAINT)).map((x) => ({ ...x, bias: 0.16 })));
  }
  if (hands) f.push(...cockpitWheel(steer));
  // Mirrors on their stalks, the glass facing back
  f.push(...mirror([...box([0.5, 0.735, 0.53], [0.67, 0.805, 0.6], PAINT), { p: [[0.51, 0.742, 0.528], [0.66, 0.742, 0.528], [0.66, 0.798, 0.528], [0.51, 0.798, 0.528]], ink: GLASS, two: true, bias: 0.05 }, ...tube([[0.3, 0.64, 0.5], [0.52, 0.76, 0.56]], 0.012, CARBON, 6)]));
  // Suspension and wheels
  const arms = (z: number, hub: V3, y0: number): Face[] =>
    [
      [[0.18, y0 + 0.14, z + 0.3], add(hub, [-0.12, 0.13, 0])],
      [[0.18, y0 + 0.12, z - 0.34], add(hub, [-0.12, 0.13, 0])],
      [[0.18, y0 - 0.07, z + 0.32], add(hub, [-0.12, -0.12, 0])],
      [[0.18, y0 - 0.07, z - 0.34], add(hub, [-0.12, -0.12, 0])],
      [[0.18, y0 + 0.02, z + 0.1], add(hub, [-0.12, 0, 0.1])],
    ].flatMap(([a, b]) => {
      const p = a as V3;
      const q = b as V3;
      return tube([p, mul(add(p, q), 0.5), q], 0.017, CARBON, 6, 0.6);
    });
  f.push(...mirror(arms(1.7, [0.8, 0.355, 1.7], 0.36)), ...mirror(arms(-1.7, [0.76, 0.36, -1.7], 0.32)));
  for (const s of [-1, 1]) {
    f.push(...wheel([s * 0.81, 0.355, 1.7], 0.355, 0.3, steer));
    f.push(...wheel([s * 0.775, 0.36, -1.7], 0.36, 0.385));
  }
  return f;
}
