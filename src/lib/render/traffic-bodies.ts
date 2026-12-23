import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { TrafficKind } from "@/lib/traffic/car";

/**
 * Plain bodies for the city's traffic, made here: what is driven until a map brings car models of its own, in the same
 * layout as such a file (traffic-cars.ts reads both). One node per model and level of detail with its sizes in
 * `userData`, the origin on the ground under the middle of the car, +Z ahead, Y up, metres; the surfaces are known by
 * their material's name, and level 0 has its wheels as nodes of their own.
 */

type Part = "Paint" | "Body" | "Glass" | "Head" | "Tail" | "Brake" | "Indicator_L" | "Indicator_R";
type V3 = [number, number, number];

/** Rubber, plastic, metal, and the white of a lorry's box (linear) */
const DARK: V3 = [0.012, 0.012, 0.013];
const GREY: V3 = [0.09, 0.09, 0.095];
const RIM: V3 = [0.32, 0.33, 0.35];
const WHITE: V3 = [0.72, 0.72, 0.7];
const YELLOW: V3 = [0.9, 0.55, 0.04];

const MATERIALS: Record<Part, THREE.MeshStandardMaterial> = {
  Paint: named("Paint", { color: 0xffffff, roughness: 0.34, metalness: 0.1 }),
  Body: named("Body", { color: 0xffffff, roughness: 0.62, metalness: 0, vertexColors: true }),
  Glass: named("Glass", { color: 0x0a0d0f, roughness: 0.08, metalness: 0 }),
  Head: named("Head", { color: 0xd9dee2, roughness: 0.15, metalness: 0.3 }),
  Tail: named("Tail", { color: 0x5a0606, roughness: 0.2, metalness: 0 }),
  Brake: named("Brake", { color: 0x650707, roughness: 0.2, metalness: 0 }),
  Indicator_L: named("Indicator_L", { color: 0x7a3c08, roughness: 0.2, metalness: 0 }),
  Indicator_R: named("Indicator_R", { color: 0x7a3c08, roughness: 0.2, metalness: 0 }),
};

function named(name: Part, values: THREE.MeshStandardMaterialParameters): THREE.MeshStandardMaterial {
  return Object.assign(new THREE.MeshStandardMaterial(values), { name });
}

/** The surfaces of one level, gathered by material */
class Shell {
  private readonly parts = new Map<Part, THREE.BufferGeometry[]>();

  add(part: Part, geometry: THREE.BufferGeometry, color: V3 = DARK): void {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.deleteAttribute("uv");
    if (part === "Body") {
      const n = g.getAttribute("position").count;
      g.setAttribute("color", new THREE.BufferAttribute(Float32Array.from({ length: n * 3 }, (_, i) => color[i % 3]), 3));
    }
    const list = this.parts.get(part);
    if (list) list.push(g);
    else this.parts.set(part, [g]);
  }

  box(part: Part, [w, h, l]: V3, [x, y, z]: V3, color?: V3): void {
    this.add(part, new THREE.BoxGeometry(w, h, l).translate(x, y, z), color);
  }

  /** A flat face through four points, counter-clockwise from outside */
  face(part: Part, a: V3, b: V3, c: V3, d: V3, color?: V3): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from([...a, ...b, ...c, ...a, ...c, ...d]), 3));
    g.computeVertexNormals();
    this.add(part, g, color);
  }

  into(node: THREE.Object3D): void {
    for (const [part, list] of this.parts) {
      const merged = mergeGeometries(list);
      if (!merged) throw new Error(`traffic bodies: ${part} does not merge`);
      node.add(new THREE.Mesh(merged, MATERIALS[part]));
    }
  }
}

/** A cross-section of the lower body: how far along (m from the middle), half its width, its sill and its shoulder */
type Station = [z: number, half: number, low: number, top: number];

/** The skin over cross-sections from the tail to the nose, rounded over the shoulders, with both ends closed */
function skin(stations: readonly Station[], fine: boolean): THREE.BufferGeometry {
  const ring = ([z, half, low, top]: Station): V3[] => {
    const h = top - low;
    const side: [number, number][] = fine
      ? [
          [half * 0.93, low],
          [half * 0.995, low + h * 0.2],
          [half, low + h * 0.5],
          [half * 0.985, top - h * 0.17],
          [half * 0.93, top - h * 0.045],
          [half * 0.8, top],
          [half * 0.42, top + 0.012],
        ]
      : [
          [half * 0.96, low],
          [half, low + h * 0.6],
          [half * 0.88, top],
        ];
    return [...side.map(([x, y]): V3 => [x, y, z]), ...side.map(([x, y]): V3 => [-x, y, z]).reverse()];
  };
  const rings = stations.map(ring);
  const n = rings[0].length;
  const positions = rings.flat(2);
  const index: number[] = [];
  for (let i = 0; i + 1 < rings.length; i++) {
    for (let k = 0; k + 1 < n; k++) {
      const [a, b, c, d] = [i * n + k, i * n + k + 1, (i + 1) * n + k, (i + 1) * n + k + 1];
      index.push(a, b, c, b, d, c);
    }
  }
  const last = (rings.length - 1) * n;
  for (let k = 1; k + 1 < n; k++) {
    index.push(0, k + 1, k);
    index.push(last, last + k, last + k + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** What stands on the lower body: its outline at the belt and at the roof, as [front z, rear z, half width, height] */
interface Cabin {
  belt: [front: number, rear: number, half: number, y: number];
  roof: [front: number, rear: number, half: number, y: number];
  /** Where the side windows are, along the side from the front (0..1): the rest is painted */
  windows: [from: number, to: number][];
  rearWindow: boolean;
}

function cabin(shell: Shell, c: Cabin): void {
  const corner = ([front, rear, half, y]: Cabin["belt"]): V3[] => [
    [half, y, front],
    [-half, y, front],
    [-half, y, rear],
    [half, y, rear],
  ];
  const [b, t] = [corner(c.belt), corner(c.roof)];
  const at = (i: number, k: number, u: number, v: number, out: number): V3 => {
    const p = [0, 1, 2].map((m) => (b[i][m] * (1 - u) + b[k][m] * u) * (1 - v) + (t[i][m] * (1 - u) + t[k][m] * u) * v) as V3;
    // (a finger's breadth off the painted wall behind it)
    const away: V3 = i === 0 && k === 1 ? [0, 0.35, 1] : i === 2 && k === 3 ? [0, 0.35, -1] : i === 1 ? [-1, 0.25, 0] : [1, 0.25, 0];
    return p.map((q, m) => q + away[m] * out) as V3;
  };
  // Walls and roof in the car's colour, then the glass
  for (const [i, k] of [[0, 1], [1, 2], [2, 3], [3, 0]]) shell.face("Paint", b[k], b[i], t[i], t[k]);
  const crown = c.roof[3] + 0.035;
  const top: V3[] = t.map(([x, , z]) => [x * 0.82, crown, z + (z > (c.roof[0] + c.roof[1]) / 2 ? -0.16 : 0.16)]);
  for (const [i, k] of [[0, 1], [1, 2], [2, 3], [3, 0]]) shell.face("Paint", t[k], t[i], top[i], top[k]);
  shell.face("Paint", top[1], top[0], top[3], top[2]);
  const pane = (i: number, k: number, u0: number, u1: number, v0 = 0.06, v1 = 0.93) => shell.face("Glass", at(i, k, u1, v0, 0.006), at(i, k, u0, v0, 0.006), at(i, k, u0, v1, 0.006), at(i, k, u1, v1, 0.006));
  pane(0, 1, 0.05, 0.95, 0.02);
  if (c.rearWindow) pane(2, 3, 0.07, 0.93, 0.12);
  for (const [from, to] of c.windows) {
    pane(1, 2, from, to);
    pane(3, 0, 1 - to, 1 - from);
  }
}

interface Wheels {
  radius: number;
  width: number;
  /** Half the track, to the tyre's outer face (m), and where the axles are */
  out: number;
  front: number;
  rear: number;
}

/** One wheel round the origin, its outer face to +X */
function wheel({ radius, width }: Wheels, level: number): Shell {
  const shell = new Shell();
  const sides = [20, 9, 6][level];
  // (from far away there is only its outside)
  const turned = (r0: number, r1: number, w: number, x: number) => new THREE.CylinderGeometry(r0, r1, w, sides, 1, level === 2).rotateZ(-Math.PI / 2).translate(x, 0, 0);
  shell.add("Body", turned(radius, radius, width, -width / 2), DARK);
  if (level > 0) {
    shell.add("Body", new THREE.CircleGeometry(radius * (level === 1 ? 0.64 : 1), sides).rotateY(Math.PI / 2).translate(0.006, 0, 0), level === 1 ? RIM : GREY);
    return shell;
  }
  shell.add("Body", new THREE.CircleGeometry(radius * 0.66, sides).rotateY(Math.PI / 2).translate(0.004, 0, 0), GREY);
  for (let i = 0; i < 5; i++) {
    shell.add("Body", new THREE.BoxGeometry(0.02, radius * 0.6, radius * 0.17).translate(0.008, radius * 0.33, 0).rotateX((i * 2 * Math.PI) / 5), RIM);
  }
  shell.add("Body", turned(radius * 0.16, radius * 0.16, 0.03, 0.008), RIM);
  return shell;
}

interface Build {
  id: string;
  kind: TrafficKind;
  length: number;
  width: number;
  height: number;
  wheels: Wheels;
  body(shell: Shell, level: number): void;
}

/** The lamps every car has: at the front, at the back, the indicators outside them. `flat`: for the furthest level */
function lamps(shell: Shell, w: number, front: { x: number; y: number; z: number; w: number; h: number }, back: { x: number; y: number; z: number; w: number; h: number }, flat: boolean): void {
  const lamp = (part: Part, [w, h, l]: V3, [x, y, z]: V3): void => {
    if (!flat) return shell.box(part, [w, h, l], [x, y, z]);
    const out = Math.sign(z);
    const [a, b] = [x - (out * w) / 2, x + (out * w) / 2];
    shell.face(part, [a, y - h / 2, z + (out * l) / 2], [b, y - h / 2, z + (out * l) / 2], [b, y + h / 2, z + (out * l) / 2], [a, y + h / 2, z + (out * l) / 2]);
  };
  for (const side of [1, -1]) {
    const [head, tail] = [side * front.x, side * back.x];
    const turn: Part = side > 0 ? "Indicator_L" : "Indicator_R";
    lamp("Head", [front.w, front.h, 0.1], [head, front.y, front.z]);
    lamp(turn, [0.09, front.h, 0.12], [side * Math.min(front.x + front.w / 2 + 0.045, w / 2 - 0.02), front.y, front.z - 0.05]);
    lamp("Tail", [back.w * 0.55, back.h, 0.08], [tail + side * back.w * 0.22, back.y, back.z]);
    lamp("Brake", [back.w * 0.42, back.h, 0.08], [tail - side * back.w * 0.28, back.y, back.z]);
    lamp(turn, [0.08, back.h, 0.12], [side * Math.min(back.x + back.w / 2 + 0.03, w / 2 - 0.02), back.y, back.z + 0.05]);
  }
}

/** The dark hollow a wheel stands in, on the body's side */
function arches(shell: Shell, half: number, { radius, front, rear }: Wheels): void {
  for (const z of [front, rear]) {
    for (const side of [1, -1]) {
      const g = new THREE.CircleGeometry(radius * 1.16, 14, 0, Math.PI).rotateY((side * Math.PI) / 2).translate(side * (half + 0.004), radius * 0.98, z);
      shell.add("Body", g, DARK);
    }
  }
}

interface CarShape {
  id: string;
  kind: TrafficKind;
  length: number;
  width: number;
  height: number;
  base: number;
  radius: number;
  /** Heights of the sill, the bonnet's front edge, the bonnet at the windscreen, the belt and the boot (m) */
  low: number;
  nose: number;
  cowl: number;
  belt: number;
  tail: number;
  /** Where the windscreen and the rear window start and end (m from the middle) */
  screen: [foot: number, head: number];
  back: [head: number, foot: number];
  windows: [number, number][];
  sign?: boolean;
}

function car(c: CarShape): Build {
  const half = c.width / 2;
  const end = c.length / 2;
  const front = end - (c.length - c.base) * 0.45;
  const wheels: Wheels = { radius: c.radius, width: 0.22, out: half + 0.006, front, rear: front - c.base };
  return {
    ...c,
    wheels,
    body(shell, level) {
      const s = (z: number, w: number, low: number, top: number): Station => [z, half * w, low, top];
      const stations: Station[] =
        level < 2
          ? [
              s(-end, 0.8, c.low + 0.16, c.tail - 0.1),
              s(-end + 0.06, 0.89, c.low + 0.08, c.tail - 0.03),
              s(-end + 0.35, 0.97, c.low + 0.02, c.tail),
              s(wheels.rear, 1, c.low, Math.max(c.tail, c.belt - 0.02)),
              s(0, 1, c.low, c.belt),
              s(c.screen[0] - 0.05, 1, c.low, c.cowl),
              s(wheels.front, 0.99, c.low, (c.cowl + c.nose) / 2 + 0.03),
              s(end - 0.38, 0.95, c.low + 0.02, c.nose + 0.02),
              s(end - 0.1, 0.86, c.low + 0.06, c.nose - 0.05),
              s(end, 0.74, c.low + 0.13, c.nose - 0.17),
            ]
          : [s(-end, 0.92, c.low + 0.05, c.tail - 0.03), s(0, 1, c.low, c.belt), s(c.screen[0], 1, c.low, c.cowl), s(end, 0.84, c.low + 0.06, c.nose - 0.06)];
      shell.add("Paint", skin(stations, level === 0));
      cabin(shell, {
        belt: [c.screen[0], c.back[1], half * 0.9, c.belt - 0.02],
        roof: [c.screen[1], c.back[0], half * 0.7, c.height - 0.035],
        windows: c.windows,
        rearWindow: true,
      });
      lamps(shell, c.width, { x: half * 0.62, y: c.nose - 0.21, z: end - 0.035, w: 0.34, h: 0.12 }, { x: half * 0.64, y: c.tail - 0.185, z: -end + 0.02, w: 0.34, h: 0.14 }, level === 2);
      if (level === 2) return;
      // The bumpers' dark lower half, the grille and the plates
      shell.box("Body", [c.width * 0.62, 0.15, 0.1], [0, c.nose - 0.36, end - 0.045], DARK);
      shell.box("Body", [c.width * 0.7, 0.12, 0.1], [0, c.low + 0.2, -end + 0.03], DARK);
      shell.box("Body", [0.31, 0.15, 0.02], [0, c.tail - 0.24, -end - 0.005], WHITE);
      shell.box("Brake", [0.3, 0.03, 0.03], [0, c.height - 0.09, c.back[0] - 0.05]);
      if (c.sign) shell.box("Body", [0.62, 0.16, 0.24], [0, c.height + 0.08, (c.screen[1] + c.back[0]) / 2 + 0.2], YELLOW);
      if (level === 1) return;
      arches(shell, half, wheels);
      shell.box("Body", [c.width * 0.78, 0.2, c.length * 0.86], [0, c.low + 0.08, 0], DARK);
      for (const side of [1, -1]) {
        shell.box("Paint", [0.17, 0.12, 0.1], [side * (half + 0.05), c.belt + 0.08, c.screen[0] - 0.42]);
        shell.box("Body", [0.02, 0.06, c.base - c.radius * 2.6], [side * (half + 0.002), c.low + 0.04, 0], DARK);
        for (const z of [0.12, -0.78]) shell.box("Body", [0.012, 0.03, 0.17], [side * (half + 0.004), c.belt - 0.14, z], GREY);
      }
    },
  };
}

/** A box of a body with rounded edges: a van's, a lorry's cab, a bus */
function tall(shell: Shell, part: Part, half: number, low: number, top: number, rear: number, front: number, round: number, rake: number, color?: V3): void {
  const steps = 3;
  const outline: V3[] = [];
  for (const [sx, sz] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
    for (let i = 0; i <= steps; i++) {
      const a = ((sz > 0 ? (sx > 0 ? 0 : 1) : sx < 0 ? 2 : 3) + i / steps) * (Math.PI / 2);
      outline.push([sx * (half - round) + Math.cos(a) * round, 0, (sz > 0 ? front - round : rear + round) + Math.sin(a) * round]);
    }
  }
  const n = outline.length;
  const levels: [y: number, inset: number][] = [[low, 0.02], [low + 0.12, 0], [top - round * 0.9, 0], [top - round * 0.25, round * 0.35], [top, round * 0.95]];
  const positions: number[] = [];
  for (const [y, inset] of levels) {
    for (const [x, , z] of outline) {
      const k = z > 0 ? Math.max(0, y - (low + (top - low) * 0.42)) * rake : 0;
      positions.push(x * (1 - inset / half), y, z - Math.sign(z) * inset - k);
    }
  }
  const index: number[] = [];
  for (let i = 0; i + 1 < levels.length; i++) {
    for (let k = 0; k < n; k++) {
      const [a, b] = [i * n + k, i * n + ((k + 1) % n)];
      index.push(a, a + n, b, b, a + n, b + n);
    }
  }
  const last = (levels.length - 1) * n;
  for (let k = 1; k + 1 < n; k++) index.push(last, last + k + 1, last + k);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(Float32Array.from(positions), 3));
  g.setIndex(index);
  g.computeVertexNormals();
  shell.add(part, g, color);
}

/** Glass on both sides of an upright body, from `z0` back to `z1` */
function sideGlass(shell: Shell, half: number, y0: number, y1: number, z0: number, z1: number): void {
  const x = half + 0.006;
  shell.face("Glass", [x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]);
  shell.face("Glass", [-x, y0, z1], [-x, y0, z0], [-x, y1, z0], [-x, y1, z1]);
}

function van(): Build {
  const [length, width, height, base] = [5.5, 2, 2.35, 3.4];
  const [half, end] = [width / 2, length / 2];
  const front = end - 0.88;
  const wheels: Wheels = { radius: 0.35, width: 0.23, out: half + 0.006, front, rear: front - base };
  return {
    id: "van",
    kind: "van",
    length,
    width,
    height,
    wheels,
    body(shell, level) {
      // The bonnet, then the box with its raked windscreen
      shell.add("Paint", skin([[front - 0.5, half, 0.3, 1.2], [front + 0.2, half * 0.98, 0.3, 1.12], [end - 0.12, half * 0.92, 0.34, 0.98], [end, half * 0.8, 0.44, 0.84]], level === 0));
      tall(shell, "Paint", half, 0.3, height, -end, end - 0.62, 0.16, 0.62);
      const [y0, y1] = [1.22, 2.06];
      const z = (y: number) => end - 0.62 - Math.max(0, y - (0.3 + (height - 0.3) * 0.42)) * 0.62 + 0.012;
      shell.face("Glass", [-0.82, y0, z(y0)], [0.82, y0, z(y0)], [0.76, y1, z(y1)], [-0.76, y1, z(y1)]);
      sideGlass(shell, half, 1.28, 1.98, z(1.98) - 0.12, z(1.98) - 0.98);
      shell.face("Glass", [0.78, 1.3, -end - 0.006], [-0.78, 1.3, -end - 0.006], [-0.76, 1.95, -end - 0.006], [0.76, 1.95, -end - 0.006]);
      lamps(shell, width, { x: 0.66, y: 0.76, z: end - 0.035, w: 0.27, h: 0.16 }, { x: 0.88, y: 1.05, z: -end + 0.03, w: 0.14, h: 0.34 }, level === 2);
      if (level === 2) return;
      shell.box("Body", [0.96, 0.18, 0.1], [0, 0.62, end - 0.035], DARK);
      shell.box("Body", [width * 0.94, 0.14, 0.12], [0, 0.42, -end], DARK);
      shell.box("Body", [0.31, 0.15, 0.02], [0, 0.72, -end - 0.01], WHITE);
      if (level === 1) return;
      arches(shell, half, wheels);
      shell.box("Body", [width * 0.8, 0.22, length * 0.88], [0, 0.36, 0], DARK);
      for (const side of [1, -1]) {
        shell.box("Body", [0.16, 0.24, 0.09], [side * (half + 0.09), 1.4, z(1.4) - 0.26], DARK);
        shell.box("Body", [0.012, 0.035, length * 0.5], [side * (half + 0.004), 1.18, -0.75], GREY);
      }
    },
  };
}

function truck(): Build {
  const [length, width, height, base] = [7.4, 2.4, 3.15, 4.1];
  const [half, end] = [width / 2, length / 2];
  const front = end - 1.1;
  const wheels: Wheels = { radius: 0.46, width: 0.28, out: half - 0.02, front, rear: front - base };
  return {
    id: "truck",
    kind: "truck",
    length,
    width,
    height,
    wheels,
    body(shell, level) {
      const cab = end - 1.85;
      tall(shell, "Paint", half - 0.07, 0.5, 2.42, cab, end, 0.2, 0.16);
      const z = (y: number) => end - Math.max(0, y - (0.5 + 1.92 * 0.42)) * 0.16 + 0.012;
      shell.face("Glass", [-0.98, 1.36, z(1.36)], [0.98, 1.36, z(1.36)], [0.95, 2.12, z(2.12)], [-0.95, 2.12, z(2.12)]);
      sideGlass(shell, half - 0.07, 1.42, 2.08, end - 0.32, end - 1.2);
      // The box behind it
      shell.box("Body", [width, height - 0.98, cab + end - 0.12], [0, (height + 0.98) / 2, (cab - end - 0.12) / 2 + 0.06], WHITE);
      shell.box("Body", [0.9, 0.22, length - 0.5], [0, 0.72, -0.1], DARK);
      shell.box("Body", [width * 0.96, 0.26, 0.14], [0, 0.5, end - 0.02], GREY);
      lamps(shell, width, { x: 0.8, y: 0.86, z: end - 0.02, w: 0.34, h: 0.18 }, { x: 0.92, y: 0.78, z: -end + 0.06, w: 0.36, h: 0.14 }, level === 2);
      if (level === 2) return;
      shell.box("Body", [1.1, 0.28, 0.05], [0, 0.98, end + 0.005], DARK);
      shell.box("Body", [width * 0.9, 0.1, 0.08], [0, 0.55, -end + 0.05], GREY);
      if (level === 1) return;
      for (const side of [1, -1]) {
        shell.box("Body", [0.14, 0.5, 0.1], [side * (half + 0.12), 1.85, end - 0.15], DARK);
        shell.box("Body", [0.05, 0.34, 1.5], [side * (half - 0.06), 0.66, -0.35], GREY);
        shell.box("Body", [0.34, 0.06, 1.15], [side * (half - 0.2), 0.98, wheels.rear], DARK);
      }
      shell.box("Body", [0.02, height - 1.2, 0.02], [0, (height + 0.98) / 2, -end - 0.01], GREY);
    },
  };
}

function bus(): Build {
  const [length, width, height, base] = [11.2, 2.5, 3.05, 5.8];
  const [half, end] = [width / 2, length / 2];
  const front = end - 2.55;
  const wheels: Wheels = { radius: 0.48, width: 0.29, out: half - 0.01, front, rear: front - base };
  return {
    id: "bus",
    kind: "bus",
    length,
    width,
    height,
    wheels,
    body(shell, level) {
      tall(shell, "Paint", half, 0.34, height, -end, end, 0.2, 0.05);
      const z = (y: number) => end - Math.max(0, y - (0.34 + (height - 0.34) * 0.42)) * 0.05 + 0.012;
      shell.face("Glass", [-1.08, 1.05, z(1.05)], [1.08, 1.05, z(1.05)], [1.06, 2.42, z(2.42)], [-1.06, 2.42, z(2.42)]);
      shell.face("Glass", [1.02, 1.5, -end - 0.006], [-1.02, 1.5, -end - 0.006], [-1.02, 2.4, -end - 0.006], [1.02, 2.4, -end - 0.006]);
      // (the line's number over the windscreen, and the band of windows)
      shell.box("Body", [1.7, 0.28, 0.02], [0, 2.66, z(2.66)], DARK);
      const bays = level === 2 ? 1 : 7;
      const [from, to] = [end - 0.3, -end + 0.35];
      for (let i = 0; i < bays; i++) sideGlass(shell, half, 1.32, 2.42, from + ((to - from) * i) / bays - 0.04, from + ((to - from) * (i + 1)) / bays + 0.04);
      lamps(shell, width, { x: 0.92, y: 0.72, z: end - 0.03, w: 0.3, h: 0.2 }, { x: 1.02, y: 0.95, z: -end + 0.03, w: 0.2, h: 0.4 }, level === 2);
      if (level === 2) return;
      shell.box("Body", [width * 0.92, 0.2, 0.08], [0, 0.44, end - 0.01], DARK);
      // (the doors are on the kerb's side, the right)
      const x = -half - 0.008;
      for (const at of [end - 0.35, 0.35]) shell.face("Glass", [x, 0.5, at - 1.15], [x, 0.5, at], [x, 2.4, at], [x, 2.4, at - 1.15]);
      if (level === 1) return;
      arches(shell, half, wheels);
      shell.box("Body", [width * 0.86, 0.2, length * 0.9], [0, 0.42, 0], DARK);
      for (const side of [1, -1]) shell.box("Body", [0.14, 0.42, 0.12], [side * (half + 0.14), 2.2, end - 0.05], DARK);
    },
  };
}

const HATCH: CarShape = {
  id: "hatch",
  kind: "car",
  length: 4.1,
  width: 1.78,
  height: 1.48,
  base: 2.56,
  radius: 0.31,
  low: 0.2,
  nose: 0.8,
  cowl: 0.95,
  belt: 0.97,
  tail: 0.98,
  screen: [0.92, 0.2],
  back: [-1.42, -1.93],
  windows: [[0.17, 0.5], [0.53, 0.86]],
};
const SALOON: CarShape = {
  id: "saloon",
  kind: "car",
  length: 4.75,
  width: 1.84,
  height: 1.45,
  base: 2.82,
  radius: 0.33,
  low: 0.2,
  nose: 0.76,
  cowl: 0.93,
  belt: 0.95,
  tail: 1.0,
  screen: [0.98, 0.18],
  back: [-1.0, -1.72],
  windows: [[0.2, 0.5], [0.53, 0.82]],
};
const SUV: CarShape = {
  id: "suv",
  kind: "car",
  length: 4.72,
  width: 1.92,
  height: 1.72,
  base: 2.78,
  radius: 0.37,
  low: 0.27,
  nose: 0.98,
  cowl: 1.12,
  belt: 1.13,
  tail: 1.12,
  screen: [1.02, 0.34],
  back: [-1.92, -2.24],
  windows: [[0.15, 0.42], [0.45, 0.68], [0.71, 0.92]],
};
const TAXI: CarShape = { ...SALOON, id: "taxi", kind: "taxi", length: 4.9, height: 1.5, sign: true };

/** How far away each level of detail takes over (m) */
const FROM_M = [0, 32, 105];

/** The whole set, as a map's own file would bring it */
export function plainTrafficBodies(): THREE.Group {
  const group = new THREE.Group();
  for (const build of [car(HATCH), car(SALOON), car(SUV), car(TAXI), van(), truck(), bus()]) {
    const { wheels } = build;
    for (let level = 0; level < FROM_M.length; level++) {
      const node = new THREE.Group();
      node.name = `${build.id}_${level}`;
      node.userData = {
        trafficCar: build.id,
        level,
        from: FROM_M[level],
        kind: build.kind,
        length: build.length,
        width: build.width,
        height: build.height,
        wheelbase: wheels.front - wheels.rear,
        wheelRadius: wheels.radius,
      };
      const shell = new Shell();
      build.body(shell, level);
      shell.into(node);
      for (const [name, side, z] of [["FL", 1, wheels.front], ["FR", -1, wheels.front], ["RL", 1, wheels.rear], ["RR", -1, wheels.rear]] as const) {
        const own = new THREE.Group();
        own.name = `Wheel_${name}`;
        own.position.set(side * wheels.out, wheels.radius, z);
        own.rotation.y = side > 0 ? 0 : Math.PI;
        wheel(wheels, level).into(own);
        node.add(own);
      }
      group.add(node);
    }
  }
  return group;
}
