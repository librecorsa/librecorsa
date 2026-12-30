import { curve, type Face, type Ink, tube, type V3 } from "./scene";

/** A place on the wheel: across, up, and out towards the driver, in metres from its middle */
export type OnWheel = (x: number, y: number, d?: number) => V3;

const plain = (light: Ink["light"]): Ink => ({ dark: light, light, flat: true });
const GRIP: Ink = { dark: "void", light: "dim" };
const PLATE = [[-0.1, 0.072], [0.1, 0.072], [0.122, 0.05], [0.118, -0.01], [0.085, -0.055], [0.05, -0.08], [-0.05, -0.08], [-0.085, -0.055], [-0.118, -0.01], [-0.122, 0.05]] as const;

/** A formula wheel, its parts back to front: grips, plate, screen with the gear, shift lights, buttons and rotaries */
export function steeringWheel(on: OnWheel): Face[] {
  const flat = (pts: readonly (readonly [number, number])[], ink: Ink, d: number): Face => ({ p: pts.map(([x, y]) => on(x, y, d)), ink, two: true });
  const rect = (x: number, y: number, w: number, h: number, ink: Ink) => flat([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], ink, 0.014);
  const dot = (x: number, y: number, r: number, ink: Ink) => flat(Array.from({ length: 20 }, (_, i) => [x + Math.cos((i / 20) * 6.2832) * r, y + Math.sin((i / 20) * 6.2832) * r] as const), ink, 0.018);
  return [
    ...[-1, 1].flatMap((s) => tube(curve([on(s * 0.106, 0.062), on(s * 0.134, 0.036, 0.008), on(s * 0.139, -0.01, 0.01), on(s * 0.126, -0.056, 0.006), on(s * 0.104, -0.074)], 4), 0.0165, GRIP, 10)),
    flat(PLATE, plain("keyline"), 0),
    flat(PLATE.map(([x, y]) => [x * 0.965, y * 0.95] as const), plain("titanium"), 0.006),
    rect(-0.054, -0.014, 0.108, 0.06, plain("void")),
    // Two readouts either side of the gear, a 4
    ...[-0.048, 0.022].flatMap((x) => [rect(x, 0.03, 0.026, 0.008, plain("slate")), rect(x, 0.008, 0.026, 0.017, plain("line")), rect(x, -0.008, 0.026, 0.011, plain("line"))]),
    flat([[-0.012, 0.006], [0.0035, 0.032], [0.0095, 0.032], [-0.005, 0.006]], plain("chalk"), 0.015),
    rect(-0.012, 0.0015, 0.024, 0.0055, plain("chalk")),
    rect(0.0025, -0.007, 0.0055, 0.024, plain("chalk")),
    ...Array.from({ length: 11 }, (_, i) => rect(-0.053 + i * 0.0098, 0.053, 0.0072, 0.007, plain(i < 7 ? "chalk" : "dim"))),
    ...([[-0.076, 0.046, "volt"], [0.076, 0.046, "chalk"], [-0.08, 0.022, "slate"], [0.08, 0.022, "slate"], [-0.077, -0.003, "slate"], [0.077, -0.003, "slate"]] as const).map(([x, y, t]) => dot(x, y, 0.0075, plain(t))),
    ...([[-0.04, -0.043, 0.5], [0, -0.05, 0], [0.04, -0.043, -0.7]] as const).flatMap(([x, y, a]) => [
      dot(x, y, 0.0155, plain("keyline")),
      dot(x, y, 0.0105, plain("void")),
      flat([[-0.0016, 0], [0.0016, 0], [0.0016, 0.0095], [-0.0016, 0.0095]].map(([u, v]) => [x + u * Math.cos(a) - v * Math.sin(a), y + u * Math.sin(a) + v * Math.cos(a)] as const), plain("chalk"), 0.02),
    ]),
  ];
}
