import { formulaCar } from "./car";
import { path, road, roadPen, shadowOf, skyline, svg, type Road } from "./road";
import { type Camera, draw, type Face, patchesSvg, tone } from "./scene";

/** The road up to a corner from behind the car, on the drawn phone's screen (`device-scenes.ts`), as SVG text */
const W = 720;
const H = 352;
const HALF = 6.2;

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

const withCar = (faces: readonly Face[], cam: Camera, pen: ReturnType<typeof roadPen>) =>
  path(shadowOf(faces, pen), tone("carbon")) + patchesSvg(draw(faces, cam));

export function chaseScene(): string {
  const cam: Camera = { at: [0, 1.95, -6.9], look: [0.2, 0.72, 1], fov: 33, w: W, h: H, cy: 0.44 };
  const { pen, body } = circuit(STRAIGHT, cam, [[52, 86, 1], [28, 46, -1], [104, 150, -1]]);
  return svg(W, H, body.join("") + withCar(formulaCar(0.05), cam, pen));
}
