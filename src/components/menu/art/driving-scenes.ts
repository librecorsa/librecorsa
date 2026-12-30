import type { AssistLevel } from "@/components/settings/defs";
import type { CameraMode } from "@/types/f1";
import { formulaCar } from "./car";
import { along, path, road, roadPen, shadowOf, skyline, svg, type Road } from "./road";
import { type Camera, draw, type Face, patchesSvg, place, tone, type V3 } from "./scene";

/**
 * The pictures of the driving choices, as SVG text (`Picture` shows them): one car on one corner, in the menu's own dark
 * surfaces and flat tones. The colour is what the choice is about: the racing line, the help round the car.
 */
const W = 720;
const H = 352;
const HALF = 6.2;

/** Into a fast right, then a left */
const CORNER = road(150, [
  { length: 16, radius: 0 },
  { length: 34, radius: 42 },
  { length: 14, radius: 0 },
  { length: 60, radius: -70 },
  { length: 160, radius: 0 },
]);
/** The way through it, metres right of the middle */
const LINE = along([[-20, -2.6], [6, -3.4], [34, 4.4], [66, -1], [96, -4.2], [150, 0]]);
/** Up to a corner from further back: the starting views */
const STRAIGHT = road(40, [{ length: 46, radius: 0 }, { length: 40, radius: 60 }, { length: 30, radius: 0 }, { length: 60, radius: -80 }, { length: 100, radius: 0 }]);

type Kerb = readonly [from: number, to: number, side: 1 | -1];

/** The circuit in flat tones: sky, one line of hills, grass, run-off, asphalt, its white lines and kerbs, and the wall */
function circuit(r: Road, cam: Camera, kerbs: readonly Kerb[]) {
  const pen = roadPen(r, cam);
  const y = pen.horizon;
  const walls = [-1, 1].map((k) => k * (HALF + 8.5));
  const body = [
    `<rect width="${W}" height="${H}" fill="${tone("void")}"/>`,
    path(skyline(W, y + 2, 34, 1.7), tone("carbon")),
    `<rect y="${y}" width="${W}" height="${H - y + 1}" fill="${tone(["carbon", "void", 0.6])}"/>`,
    path(pen.strip(-HALF - 4, HALF + 4), tone(["titanium", "carbon", 0.6])),
    path(pen.strip(-HALF, HALF), tone(["line", "titanium", 0.75])),
    path(pen.strip(-HALF, -HALF + 0.24) + pen.strip(HALF - 0.24, HALF), tone("slate")),
    ...kerbs.flatMap(([a, b, k]) => [
      path(pen.strip(k * HALF, k * (HALF + 1.15), a, b), tone("fog")),
      path(pen.dashes(k * HALF, k * (HALF + 1.15), a, b, 1.5, 1.5), tone("crimson")),
    ]),
    path(walls.map((o) => pen.strip(o, o, undefined, undefined, 0, 1)).join(""), tone("line")),
    path(walls.map((o) => pen.strip(o, o, undefined, undefined, 0.88, 1)).join(""), tone("dim")),
  ];
  return { pen, body };
}

const withCar = (faces: readonly Face[], cam: Camera, pen: ReturnType<typeof roadPen>, heading = 0) =>
  path(shadowOf(faces, pen, heading), tone("carbon")) + patchesSvg(draw(faces, cam));

/** The corner with more or less help: the line and a guard round the car, the line, or neither and the tail stepping out */
export function assistScene(level: AssistLevel): string {
  const cam: Camera = { at: [-7.6, 4.1, -9.6], look: [-0.9, 0.35, 3.1], fov: 31, w: W, h: H, cy: 0.54 };
  const { pen, body } = circuit(CORNER, cam, [[20, 48, 1], [70, 104, -1]]);
  const sim = level === "sim";
  const spot = CORNER.place(0, LINE(0));
  // Sliding, the nose points into the corner early and the front wheels look back out of it
  const yaw = sim ? 0.95 : 0.02;
  if (sim) {
    for (const k of [-1, 1]) {
      // A rear tyre's mark, from where the car ran straight to where the wheel is now
      const x = spot[0] - Math.sin(yaw) * 1.7 + Math.cos(yaw) * 0.78 * k;
      const z = spot[2] - Math.cos(yaw) * 1.7 - Math.sin(yaw) * 0.78 * k;
      const o = along([[-20, spot[0] + 0.9 + k * 0.78], [z - 6, spot[0] + 0.6 + k * 0.78], [z, x]]);
      body.push(path(pen.strip((s) => o(s) - 0.17, (s) => o(s) + 0.17, -40, z), tone("void")));
    }
  } else {
    // Flat out, braking for the right, and back on the throttle from its apex
    for (const [a, b, c] of [[3.4, 13, "throttle"], [13, 29, "brake"], [29, 150, "throttle"]] as const) body.push(path(pen.chevrons(LINE, 0.5, a, b, 1.7), tone(c)));
    if (level === "beginner") {
      const oval = (r: number): V3[] => Array.from({ length: 73 }, (_, i): V3 => [spot[0] + Math.cos((i / 72) * 2 * Math.PI) * r * 0.62, 0, spot[2] + 0.1 + Math.sin((i / 72) * 2 * Math.PI) * r]);
      body.push(path(pen.ground(oval(3.5)), tone(["keyline", "line", 0.7])), path(pen.ground([...oval(3.62), ...oval(3.5).reverse()]), tone("chalk")));
    }
  }
  body.push(withCar(place(formulaCar({ steer: sim ? -0.55 : 0.05 }), spot, yaw), cam, pen, yaw));
  return svg(W, H, body.join(""));
}

/** The road up to a corner from the driver's eyes, the pod over the helmet, or a car's length behind */
export function cameraScene(mode: CameraMode): string {
  const cockpit = mode === "cockpit";
  const cam: Camera = cockpit
    ? { at: [0, 0.875, -0.13], look: [0.2, 0.7, 4], fov: 50, w: W, h: H, cy: 0.47 }
    : mode === "tv_pod"
      ? { at: [0, 1.5, -1.05], look: [0.15, 0.75, 3.2], fov: 50, w: W, h: H, cy: 0.42 }
      : { at: [0, 1.95, -6.9], look: [0.2, 0.72, 1], fov: 33, w: W, h: H, cy: 0.44 };
  const { pen, body } = circuit(STRAIGHT, cam, [[52, 86, 1], [28, 46, -1], [104, 150, -1]]);
  return svg(W, H, body.join("") + withCar(formulaCar({ steer: cockpit ? 0.1 : 0.05, driver: !cockpit, hands: cockpit }), cam, pen));
}
