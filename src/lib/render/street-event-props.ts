/**
 * What a free-roam map's speed traps and sprints (street-events/) have standing in the street: what a town and a street
 * event would really put there. A sprint's start and finish are a painted line from kerb to kerb and a feather flag on
 * each side of it; a speed trap is a radar speed sign on a post for each direction, lit with the player's own speed as
 * they come up to it, and two thin lines where it reads.
 *
 * Three draws for the whole city: all that stands (one mesh, one texture), all that is painted, and the signs' digits.
 * Only the digits ever change, a few times a second, for the one sign the player is coming up to. After dark each flag
 * is lit from a small lamp at its foot, as such flags are at night events: a glow of its own and a pool of light on the
 * pavement (one draw more), no light in the scene. Nothing here is solid.
 */
import * as THREE from "three";
import { createGroundHit, type GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import type { StreetEvents, StreetGate } from "@/lib/street-events/data";
import { applyTracksideWetness } from "./trackside-wet";

export interface StreetEventProps {
  readonly group: THREE.Group;
  /** The player's car now, and its speed in the unit they read; the sign it is coming up to shows it */
  update(x: number, z: number, vx: number, vz: number, shownSpeed: number, nowMs: number): void;
  /** The sun's height (deg): the flags' lamps come on as it sets */
  setSun(elevationDeg: number): void;
  dispose(): void;
}

/** From the kerb's edge to a flag's or a sign's post (m) */
const POST_OUT_M = 0.45;
/** The pavement over the road beside it (m): the same all over the city. The physics has the road's height there too */
const KERB_M = 0.152;
/** How far inside the kerb the road's height is read for it (m) */
const GUTTER_M = 0.5;
/** A feather flag: its sail from here up to here, and how wide (m) */
const SAIL_FROM_M = 0.6;
const SAIL_TO_M = 4.3;
const SAIL_BENDS_M = 3.1;
const SAIL_W_M = 0.95;
/** A speed sign: the middle of its board, its size, and the lit window in it (m) */
const BOARD_Y_M = 2.6;
const BOARD_W_M = 0.88;
const BOARD_H_M = 1.1;
const WINDOW_Y_M = -0.14;
const DIGIT_W_M = 0.22;
const DIGIT_H_M = 0.39;
const DIGITS = 3;
/** The sign is lit from this far off (m), and its number changes this often (ms) */
const SIGN_LIT_M = 140;
const SIGN_EVERY_MS = 200;
/** The flags' glow in full dark, the pool's under them, and the sun's height both start and are full at (deg) */
const LAMP_GLOW = 0.34;
const POOL_GLOW = 0.07;
/** How far the pool reaches from the flag's middle (m) */
const POOL_M = 1.7;
const LAMP_FROM_DEG = 3;
const LAMP_FULL_DEG = -5;
/** Paint: over the ground (m), and how far short of the kerbs it ends */
const PAINT_LIFT_M = 0.012;
const PAINT_SHORT_M = 0.3;
/** The painted texture repeats over this much street (m) */
const PAINT_TILE_M = 3.2;

/** The first texture: a cell for each flag, the signs' face, and a white one for what only has a colour (u, v, w, h) */
const ATLAS_PX = 1024;
const CELL = {
  start: [0, 0, 0.25, 1],
  finish: [0.25, 0, 0.25, 1],
  sign: [0.5, 0.5, 0.4, 0.5],
  white: [0.92, 0.05, 0.02, 0.02],
  // White too, up a flag's pole: only its foot is lit at night
  pole: [0.96, 0, 0.02, 1],
} as const;
/** The paint's: a plain line, and two rows of squares */
const PAINT = { line: [0.06, 0.38], squares: [0.55, 0.95] } as const;

const VOLT = "#c4ec12";
const GREY = [0.16, 0.165, 0.17] as const;
const STEEL = [0.42, 0.43, 0.44] as const;
const PLAIN = [1, 1, 1] as const;
const SOLAR = [0.02, 0.03, 0.07] as const;

type Vec = readonly [number, number, number];

/** Triangles with a normal, a place in the texture and a colour each */
class Shape {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly uv: number[] = [];
  readonly col: number[] = [];

  /** a, b, c, d round a flat or nearly flat face; turned to face along its normal */
  quad(corners: readonly [Vec, Vec, Vec, Vec], n: Vec, uv: readonly (readonly [number, number])[], rgb: Vec): void {
    const [a, b, c] = corners;
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const faces = (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] >= 0;
    for (const i of faces ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]) {
      this.pos.push(...corners[i]);
      this.nrm.push(...n);
      this.uv.push(...uv[i]);
      this.col.push(...rgb);
    }
  }

  geometry(): THREE.BufferGeometry {
    const out = new THREE.BufferGeometry();
    out.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    out.setAttribute("normal", new THREE.Float32BufferAttribute(this.nrm, 3));
    out.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.col.length > 0) out.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    out.computeBoundingSphere();
    return out;
  }
}

/** A post's foot in the street, and its axes: out from the road, up, and on in the direction it is read from */
class Post {
  constructor(
    readonly x: number,
    readonly y: number,
    readonly z: number,
    /** Away from the road */
    readonly ox: number,
    readonly oz: number,
    /** The way the cars that read it drive */
    readonly fx: number,
    readonly fz: number,
  ) {}

  at(out: number, up: number, on: number): Vec {
    return [this.x + this.ox * out + this.fx * on, this.y + up, this.z + this.oz * out + this.fz * on];
  }

  dir(out: number, up: number, on: number): Vec {
    const l = Math.hypot(out, up, on) || 1;
    return [(this.ox * out + this.fx * on) / l, up / l, (this.oz * out + this.fz * on) / l];
  }
}

const cellUv = (cell: readonly number[], u: number, v: number): [number, number] => [cell[0] + u * cell[2], cell[1] + v * cell[3]];
const WHITE_UV = [0, 1, 2, 3].map(() => cellUv(CELL.white, 0.5, 0.5));

function box(shape: Shape, post: Post, mid: Vec, size: Vec, rgb: Vec): void {
  const [o, u, n] = mid;
  const [w, h, d] = [size[0] / 2, size[1] / 2, size[2] / 2];
  const face = (axis: 0 | 1 | 2, sign: 1 | -1) => {
    const half = [w, h, d];
    const [i, j] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1];
    const corner = (a: number, b: number): Vec => {
      const p = [0, 0, 0];
      p[axis] = half[axis] * sign;
      p[i] = half[i] * a;
      p[j] = half[j] * b;
      return post.at(o + p[0], u + p[1], n + p[2]);
    };
    const dir = [0, 0, 0];
    dir[axis] = sign;
    shape.quad([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], post.dir(dir[0], dir[1], dir[2]), WHITE_UV, rgb);
  };
  for (const axis of [0, 1, 2] as const) for (const sign of [1, -1] as const) face(axis, sign);
}

/** A round bar through some points (out, up), thinner towards its end */
function bar(shape: Shape, post: Post, points: readonly (readonly [number, number])[], from: number, to: number, rgb: Vec, uvAt = (_up: number): [number, number] => WHITE_UV[0]): void {
  const SIDES = 6;
  for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    // Across the bar, in the plane of its bend
    const [ax, ay] = [(q[1] - p[1]) / l, -(q[0] - p[0]) / l];
    const r = (k: number) => from + ((to - from) * k) / (points.length - 1);
    for (let s = 0; s < SIDES; s++) {
      const ring = (point: readonly [number, number], radius: number, side: number): Vec => {
        const a = (side / SIDES) * Math.PI * 2;
        return post.at(point[0] + ax * Math.cos(a) * radius, point[1] + ay * Math.cos(a) * radius, Math.sin(a) * radius);
      };
      const mid = ((s + 0.5) / SIDES) * Math.PI * 2;
      shape.quad([ring(p, r(i - 1), s), ring(p, r(i - 1), s + 1), ring(q, r(i), s + 1), ring(q, r(i), s)], post.dir(ax * Math.cos(mid), ay * Math.cos(mid), Math.sin(mid)), [uvAt(p[1]), uvAt(p[1]), uvAt(q[1]), uvAt(q[1])], rgb);
    }
  }
}

/** Where a flag's pole is at a height: straight up, then over to the sail's far edge */
function poleOut(y: number): number {
  const k = Math.max(0, (y - SAIL_BENDS_M) / (SAIL_TO_M - SAIL_BENDS_M));
  return SAIL_W_M * (1 - Math.sqrt(Math.max(0, 1 - k * k)));
}

/** A feather flag on a weighted foot, printed on both sides, standing away from the road */
function flag(shape: Shape, post: Post, cell: readonly number[], phase: number): void {
  box(shape, post, [0.12, 0.03, 0], [0.62, 0.06, 0.62], GREY);
  // The lamp that lights it at night, on the foot towards the cars
  box(shape, post, [SAIL_W_M / 2, 0.09, -0.42], [0.2, 0.12, 0.1], GREY);
  const rows: number[] = [];
  for (let y = SAIL_FROM_M; y < SAIL_TO_M - 1e-6; y += y < SAIL_BENDS_M ? 0.42 : 0.13) rows.push(Math.min(y, SAIL_TO_M));
  rows.push(SAIL_TO_M);
  bar(shape, post, [[0, 0.05], ...rows.map((y): [number, number] => [poleOut(y), y])], 0.024, 0.01, GREY, (up) => cellUv(CELL.pole, 0.5, Math.min(1, up / SAIL_TO_M)));
  // The cloth hangs in a slack wave, more of it the further from the pole
  const wave = (out: number, y: number) => 0.07 * (out / SAIL_W_M) * Math.sin(y * 2.3 + phase + out * 2.2);
  const COLS = 3;
  const point = (row: number, col: number) => {
    const y = rows[row];
    const inner = poleOut(y);
    const out = inner + ((SAIL_W_M - inner) * col) / COLS;
    return { out, y, on: wave(out, y) };
  };
  for (let row = 1; row < rows.length; row++) {
    for (let col = 1; col <= COLS; col++) {
      const corners = [point(row - 1, col - 1), point(row - 1, col), point(row, col), point(row, col - 1)];
      const mid = { out: (corners[0].out + corners[1].out) / 2, y: (corners[0].y + corners[2].y) / 2 };
      const slopeOut = (wave(mid.out + 0.05, mid.y) - wave(mid.out - 0.05, mid.y)) / 0.1;
      const slopeUp = (wave(mid.out, mid.y + 0.05) - wave(mid.out, mid.y - 0.05)) / 0.1;
      for (const side of [-1, 1] as const) {
        // Each side reads the right way round: from the road's side outward on one, back again on the other. Which is
        // which depends on the side of the road the flag stands on
        const right = post.ox * -post.fz + post.oz * post.fx > 0;
        const mirrored = right === (side === 1);
        const uv = corners.map((c) => cellUv(cell, mirrored ? 1 - c.out / SAIL_W_M : c.out / SAIL_W_M, (c.y - SAIL_FROM_M) / (SAIL_TO_M - SAIL_FROM_M)));
        const at = corners.map((c) => post.at(c.out, c.y, c.on + side * 0.004)) as [Vec, Vec, Vec, Vec];
        shape.quad(at, post.dir(-slopeOut * side, -slopeUp * side, side), uv, PLAIN);
      }
    }
  }
}

/** A radar speed sign on its post: the board, the box with its works, and the solar panel that feeds it */
function speedSign(shape: Shape, post: Post): void {
  box(shape, post, [0, 0.02, 0], [0.26, 0.04, 0.26], STEEL);
  bar(shape, post, [[0, 0], [0, 3.32]], 0.038, 0.038, STEEL);
  box(shape, post, [0, BOARD_Y_M, -0.075], [BOARD_W_M, BOARD_H_M, 0.05], STEEL);
  const face = (o: number, u: number): Vec => post.at(o * (BOARD_W_M / 2 - 0.012), BOARD_Y_M + u * (BOARD_H_M / 2 - 0.012), -0.102);
  // As the driver reads it: left to right is out from the road where the sign stands on the right of it, as they all do
  shape.quad([face(-1, -1), face(1, -1), face(1, 1), face(-1, 1)], post.dir(0, 0, -1), [cellUv(CELL.sign, 0, 0), cellUv(CELL.sign, 1, 0), cellUv(CELL.sign, 1, 1), cellUv(CELL.sign, 0, 1)], PLAIN);
  box(shape, post, [0, 1.45, 0.11], [0.24, 0.34, 0.16], STEEL);
  // The panel leans back towards the sky
  const p = (o: number, u: number): Vec => post.at(o * 0.3, 3.35 + u * 0.1, u * 0.2);
  const top: [Vec, Vec, Vec, Vec] = [p(-1, -1), p(1, -1), p(1, 1), p(-1, 1)];
  shape.quad(top, post.dir(0, 0.2, -0.1), WHITE_UV, SOLAR);
  shape.quad(top.map((v): Vec => [v[0], v[1] - 0.02, v[2]]) as [Vec, Vec, Vec, Vec], post.dir(0, -0.2, 0.1), WHITE_UV, STEEL);
}

/** 5 × 7 dots of each digit, a row a number */
const DOTS: readonly (readonly number[])[] = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [31, 2, 4, 2, 1, 17, 14],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 30, 1, 1, 17, 14],
  [6, 8, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 2, 12],
];
/** Cells across the digits' texture: 0 to 9, and a dark one */
const DIGIT_CELLS = 11;
const DARK = 10;

function canvasTexture(width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext("2d");
  if (g) draw(g);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** The same scatter on every visit */
function scatter(seed: number): () => number {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function standingTexture(): THREE.CanvasTexture {
  return canvasTexture(ATLAS_PX, ATLAS_PX, (g) => {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, ATLAS_PX, ATLAS_PX);
    const w = ATLAS_PX / 4;
    const h = ATLAS_PX;
    const word = (text: string, x: number, colour: string, px: number, from: number) => {
      g.save();
      // Up the flag, letters turned a quarter to the left, from just over its foot
      g.translate(x + w * 0.53, h * from);
      g.rotate(-Math.PI / 2);
      g.fillStyle = colour;
      g.textAlign = "left";
      g.textBaseline = "middle";
      g.font = `900 ${px}px "Arial Black", Arial, Helvetica, sans-serif`;
      g.fillText(text, 0, 0);
      g.restore();
    };
    // The start: its colour all over, a black foot
    g.fillStyle = VOLT;
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#101214";
    g.fillRect(0, h * 0.93, w, h * 0.07);
    word("START", 0, "#101214", 168, 0.885);
    // The finish: squares above and below its name
    const side = w / 4;
    g.fillStyle = "#101214";
    g.fillRect(w, 0, w, h);
    g.fillStyle = "#f4f4f2";
    for (let row = 0; row * side < h; row++) {
      const y = row * side;
      if (y >= side * 5 && y < side * 14) continue;
      for (let col = row % 2; col < 4; col += 2) g.fillRect(w + col * side, y, side, side);
    }
    word("FINISH", w, "#f4f4f2", 128, 0.86);
    // The speed sign's face: a thin black rule, two words, the window for the digits
    const [sx, , sw, sh] = CELL.sign.map((v) => v * ATLAS_PX);
    g.fillStyle = "#f2f3f1";
    g.fillRect(sx, 0, sw, sh);
    g.strokeStyle = "#101214";
    g.lineWidth = 9;
    g.beginPath();
    g.roundRect(sx + 15, 15, sw - 30, sh - 30, 26);
    g.stroke();
    g.fillStyle = "#101214";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.font = `900 ${sw * 0.165}px "Arial Black", Arial, Helvetica, sans-serif`;
    g.fillText("YOUR", sx + sw / 2, sh * 0.15);
    g.fillText("SPEED", sx + sw / 2, sh * 0.31);
    const px = sw / (BOARD_W_M - 0.024);
    const [ww, wh] = [(DIGIT_W_M * DIGITS + 0.06) * px, (DIGIT_H_M + 0.07) * px];
    g.fillStyle = "#060708";
    g.beginPath();
    g.roundRect(sx + (sw - ww) / 2, sh / 2 - WINDOW_Y_M * px - wh / 2 + sh * 0.055, ww, wh, 10);
    g.fill();
  });
}

/** What of the standing things glows after dark: the flags, brightest at the foot, and the signs' faces a little */
function glowTexture(standing: THREE.CanvasTexture): THREE.CanvasTexture {
  const PX = ATLAS_PX / 2;
  return canvasTexture(PX, PX, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, PX, PX);
    const source = standing.image as HTMLCanvasElement;
    const flags = PX * (CELL.start[2] + CELL.finish[2]);
    g.drawImage(source, 0, 0, source.width * (CELL.start[2] + CELL.finish[2]), source.height, 0, 0, flags, PX);
    const [sx, sw, sh] = [CELL.sign[0], CELL.sign[2], CELL.sign[3]];
    g.drawImage(source, sx * source.width, 0, sw * source.width, sh * source.height, sx * PX, 0, sw * PX, sh * PX);
    g.globalCompositeOperation = "multiply";
    for (const [x, , w] of [CELL.start, CELL.finish]) {
      const lamp = g.createRadialGradient((x + w / 2) * PX, PX, 0, (x + w / 2) * PX, PX, PX);
      lamp.addColorStop(0, "#fff1d8");
      lamp.addColorStop(0.18, "#f2e2c6");
      lamp.addColorStop(0.45, "#a89a83");
      lamp.addColorStop(1, "#544b3e");
      g.fillStyle = lamp;
      g.fillRect(x * PX, 0, w * PX, PX);
    }
    g.fillStyle = "#6a6a6a";
    g.fillRect(flags, 0, PX - flags, PX);
    g.globalCompositeOperation = "source-over";
    const pole = g.createLinearGradient(0, PX, 0, PX * 0.55);
    pole.addColorStop(0, "#6b6253");
    pole.addColorStop(1, "#0c0b09");
    g.fillStyle = pole;
    g.fillRect((CELL.pole[0] - 0.01) * PX, 0, (CELL.pole[2] + 0.02) * PX, PX);
  });
}

/** The lamp's light on the ground: brightest in the middle, gone at the edge */
function poolTexture(): THREE.CanvasTexture {
  const PX = 64;
  return canvasTexture(PX, PX, (g) => {
    const light = g.createRadialGradient(PX / 2, PX / 2, 0, PX / 2, PX / 2, PX / 2);
    light.addColorStop(0, "#fff");
    light.addColorStop(0.35, "#a8a8a8");
    light.addColorStop(0.7, "#444");
    light.addColorStop(1, "#000");
    g.fillStyle = light;
    g.fillRect(0, 0, PX, PX);
  });
}

function paintTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const texture = canvasTexture(W, H, (g) => {
    const rnd = scatter(4177);
    const row = ([from, to]: readonly [number, number]) => [H * (1 - to), H * (to - from)] as const;
    const [ly, lh] = row(PAINT.line);
    g.fillStyle = "#e9e9e4";
    g.fillRect(0, ly, W, lh);
    const [sy, sh] = row(PAINT.squares);
    const side = W / 8;
    for (let c = 0; c < 8; c++) {
      for (let r = 0; r < 2; r++) {
        g.fillStyle = (c + r) % 2 ? "#17181a" : "#e9e9e4";
        g.fillRect(c * side, sy + (r * sh) / 2, side, sh / 2);
      }
    }
    // Driven over: the road shows through in fine specks, and thinner where the wheels go
    g.globalCompositeOperation = "destination-out";
    for (let i = 0; i < 60; i++) {
      const [x, y, size] = [rnd() * W, rnd() * H, 12 + rnd() * 40];
      const worn = g.createRadialGradient(x, y, 0, x, y, size);
      worn.addColorStop(0, "rgba(0,0,0,0.2)");
      worn.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = worn;
      g.fillRect(x - size, y - size, size * 2, size * 2);
    }
    for (let i = 0; i < 9000; i++) {
      const size = 0.5 + rnd() * rnd() * 1.6;
      g.fillStyle = `rgba(0,0,0,${0.15 + rnd() * 0.5})`;
      g.fillRect(rnd() * W, rnd() * H, size, size * (1 + rnd()));
    }
  });
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

function digitTexture(): THREE.CanvasTexture {
  const CW = 48;
  const CH = 84;
  return canvasTexture(CW * DIGIT_CELLS, CH, (g) => {
    g.fillStyle = "#000";
    g.fillRect(0, 0, CW * DIGIT_CELLS, CH);
    for (let digit = 0; digit <= DARK; digit++) {
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          const on = digit < DARK && (DOTS[digit][row] >> (4 - col)) & 1;
          // A lamp that is off still shows
          g.fillStyle = on ? "#fff" : "#0c0b0a";
          g.beginPath();
          g.arc(digit * CW + 8 + col * 8, 10 + row * 10.7, on ? 4.3 : 3.2, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
  });
}

/** One of the speed signs, for the direction (dirX, dirZ) */
interface Sign {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  halfWidthM: number;
}

export function createStreetEventProps(events: StreetEvents, ground: GroundQuery | null): StreetEventProps {
  const standing = new Shape();
  const paint = new Shape();
  const digits = new Shape();
  const pools = new Shape();
  const signs: Sign[] = [];
  const hit = createGroundHit();
  /** The road there, or the street's own height `y` where the map has no ground yet */
  const groundY = (x: number, z: number, y: number) => (ground && ground.query(x, z, y + 1.5, hit) && hit.source !== "flat" && Math.abs(hit.height - y) < 1.5 ? hit.height : y);

  /** A post by the road, right (1) or left (-1) of the direction it is read in (`ahead` 1: the gate's own) */
  const postAt = (gate: StreetGate, side: 1 | -1, ahead: 1 | -1): Post => {
    const fx = gate.dirX * ahead;
    const fz = gate.dirZ * ahead;
    // Right of (fx, fz) is (-fz, fx)
    const ox = -fz * side;
    const oz = fx * side;
    const d = gate.widthM / 2 + POST_OUT_M;
    const x = gate.x + ox * d;
    const z = gate.z + oz * d;
    const gutter = gate.widthM / 2 - GUTTER_M;
    return new Post(x, groundY(gate.x + ox * gutter, gate.z + oz * gutter, gate.y) + KERB_M, z, ox, oz, fx, fz);
  };

  /** Paint from kerb to kerb, from `a` to `b` metres past the gate, seated on the road every metre */
  const band = (gate: StreetGate, a: number, b: number, rows: readonly [number, number]) => {
    const half = gate.widthM / 2 - PAINT_SHORT_M;
    const n = Math.ceil(half * 2);
    const at = (across: number, on: number): Vec => {
      const x = gate.x - gate.dirZ * across + gate.dirX * on;
      const z = gate.z + gate.dirX * across + gate.dirZ * on;
      return [x, groundY(x, z, gate.y) + PAINT_LIFT_M, z];
    };
    for (let i = 0; i < n; i++) {
      const [l, r] = [-half + (2 * half * i) / n, -half + (2 * half * (i + 1)) / n];
      const [ul, ur] = [l / PAINT_TILE_M, r / PAINT_TILE_M];
      paint.quad([at(l, a), at(r, a), at(r, b), at(l, b)], [0, 1, 0], [[ul, rows[0]], [ur, rows[0]], [ur, rows[1]], [ul, rows[1]]], PLAIN);
    }
  };

  let n = 0;
  for (const { start, finish } of events.sprints) {
    for (const side of [1, -1] as const) {
      for (const [gate, cell] of [[start, CELL.start], [finish, CELL.finish]] as const) {
        const post = postAt(gate, side, 1);
        flag(standing, post, cell, n++ * 1.7);
        // On the pavement only (not over the kerb's edge): the half towards the road is cut short
        const corner = (o: number, f: number): Vec => post.at(o, PAINT_LIFT_M, f * POOL_M - 0.1);
        const [l, r] = [-POST_OUT_M, SAIL_W_M / 2 + POOL_M];
        const u = (o: number) => 0.5 + (o - SAIL_W_M / 2) / (2 * POOL_M);
        pools.quad([corner(l, -1), corner(r, -1), corner(r, 1), corner(l, 1)], [0, 1, 0], [[u(l), 0], [u(r), 0], [u(r), 1], [u(l), 1]], PLAIN);
      }
    }
    band(start, -0.3, 0.3, PAINT.line);
    band(finish, -0.6, 0.6, PAINT.squares);
  }
  for (const trap of events.traps) {
    for (const ahead of [1, -1] as const) {
      const post = postAt(trap, 1, ahead);
      speedSign(standing, post);
      signs.push({ x: trap.x, z: trap.z, dirX: post.fx, dirZ: post.fz, halfWidthM: trap.widthM / 2 + 3 });
      const y = BOARD_Y_M + WINDOW_Y_M - BOARD_H_M * 0.055;
      for (let d = 0; d < DIGITS; d++) {
        const o = (d - (DIGITS - 1) / 2) * DIGIT_W_M;
        const corner = (a: number, b: number): Vec => post.at(o + (a * DIGIT_W_M) / 2, y + (b * DIGIT_H_M) / 2, -0.106);
        digits.quad([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)], post.dir(0, 0, -1), [[0, 0], [1, 0], [1, 1], [0, 1]], PLAIN);
      }
    }
    band(trap, -0.82, -0.68, PAINT.line);
    band(trap, 0.68, 0.82, PAINT.line);
  }

  const group = new THREE.Group();
  group.name = "street-events";
  const textures = [standingTexture(), paintTexture(), digitTexture()];
  textures.push(glowTexture(textures[0]), poolTexture());
  const standingMat = new THREE.MeshStandardMaterial({ map: textures[0], vertexColors: true, roughness: 0.72, metalness: 0, emissive: 0xffffff, emissiveMap: textures[3], emissiveIntensity: 0 });
  standingMat.name = "lc-street-events";
  const paintMat = new THREE.MeshStandardMaterial({
    map: textures[1],
    roughness: 0.78,
    metalness: 0,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  paintMat.name = "lc-street-event-paint";
  applyTracksideWetness(paintMat, false, "paint");
  // Lit amber lamps, unlit by the scene
  const digitMat = new THREE.MeshBasicMaterial({ map: textures[2], color: new THREE.Color(2.6, 1.35, 0.08) });
  digitMat.name = "lc-street-event-digits";

  const poolMat = new THREE.MeshBasicMaterial({
    map: textures[4],
    color: 0x000000,
    transparent: true,
    blending: THREE.AdditiveBlending,
    // (it adds light: the fog's colour added with it would show its square)
    fog: false,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  poolMat.name = "lc-street-event-lamp";

  const standingMesh = new THREE.Mesh(standing.geometry(), standingMat);
  standingMesh.name = "StreetEventSigns";
  standingMesh.castShadow = true;
  standingMesh.receiveShadow = true;
  const paintMesh = new THREE.Mesh(paint.geometry(), paintMat);
  paintMesh.name = "StreetEventPaint";
  paintMesh.receiveShadow = true;
  const digitGeo = digits.geometry();
  digitGeo.deleteAttribute("color");
  const digitMesh = new THREE.Mesh(digitGeo, digitMat);
  digitMesh.name = "StreetEventDigits";
  const poolGeo = pools.geometry();
  poolGeo.deleteAttribute("color");
  const poolMesh = new THREE.Mesh(poolGeo, poolMat);
  poolMesh.name = "StreetEventLamps";
  poolMesh.visible = false;
  const meshes = [standingMesh, paintMesh, digitMesh, poolMesh];
  group.add(...meshes);
  for (const mesh of meshes) {
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
  }

  const uv = digitGeo.getAttribute("uv") as THREE.BufferAttribute;
  uv.setUsage(THREE.DynamicDrawUsage);
  // Each corner's place in its own cell (0 or 1 across), to move to the digit shown
  const within = Float32Array.from({ length: uv.count }, (_, i) => uv.getX(i));
  const PER_DIGIT = 6;
  const write = (sign: number, value: number | null) => {
    const text = value === null ? "" : String(Math.min(999, Math.max(0, Math.round(value))));
    for (let d = 0; d < DIGITS; d++) {
      const digit = text.charCodeAt(d - (DIGITS - text.length)) - 48;
      const cell = digit >= 0 && digit <= 9 ? digit : DARK;
      const first = (sign * DIGITS + d) * PER_DIGIT;
      for (let v = first; v < first + PER_DIGIT; v++) uv.setX(v, (cell + within[v]) / DIGIT_CELLS);
    }
    uv.needsUpdate = true;
  };
  for (let i = 0; i < signs.length; i++) write(i, null);

  let lit = -1;
  let writtenMs = -Infinity;
  return {
    group,
    update(x, z, vx, vz, shownSpeed, nowMs) {
      let next = -1;
      for (let i = 0; i < signs.length; i++) {
        const s = signs[i];
        const dx = s.x - x;
        const dz = s.z - z;
        const ahead = dx * s.dirX + dz * s.dirZ;
        if (ahead <= 0 || ahead > SIGN_LIT_M || Math.abs(dz * s.dirX - dx * s.dirZ) > s.halfWidthM || vx * s.dirX + vz * s.dirZ < 1) continue;
        next = i;
        break;
      }
      if (next === lit && (next < 0 || nowMs - writtenMs < SIGN_EVERY_MS)) return;
      if (lit >= 0 && lit !== next) write(lit, null);
      if (next >= 0) write(next, shownSpeed);
      lit = next;
      writtenMs = nowMs;
    },
    setSun(elevationDeg) {
      const dark = Math.min(1, Math.max(0, (LAMP_FROM_DEG - elevationDeg) / (LAMP_FROM_DEG - LAMP_FULL_DEG)));
      standingMat.emissiveIntensity = LAMP_GLOW * dark;
      poolMat.color.setRGB(1, 0.86, 0.64).multiplyScalar(POOL_GLOW * dark);
      poolMesh.visible = dark > 0;
    },
    dispose() {
      group.removeFromParent();
      for (const mesh of meshes) mesh.geometry.dispose();
      for (const mat of [standingMat, paintMat, digitMat, poolMat]) mat.dispose();
      for (const texture of textures) texture.dispose();
    },
  };
}
