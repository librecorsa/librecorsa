/**
 * Draws the street map of a free-roam map (street-map.ts) on one canvas, for every HUD layout that has a map: the
 * streets round the car, the car itself always at the same place and pointing up, the other cars, the marks the game
 * sets (street-markers.ts) and north. A layout gives its size, its frame and its colours (`StreetMapLook`).
 *
 * A frame is some twenty canvas calls: the streets near the car are one path, kept for as long as the car is in the same
 * square of the map, and the view is one transform on it. Nothing is laid out and nothing is made anew in a frame.
 */
import type { StreetNetwork } from "@/lib/streets";
import type { StreetMarker } from "@/lib/street-markers";
import { STREET_CELL_M, STREET_MAP_ZOOM, StreetHere, StreetMapView, StreetShapes, type StreetMapFrame, type StreetShape } from "@/lib/street-map";

/** How a layout draws the map. Colours are CSS colours, the page's variables among them; sizes are px at 100 % */
export interface StreetMapLook {
  w: number;
  h: number;
  /** A circle that fades out at its rim, for a layout without a plate under its map; else the box it stands in */
  round?: boolean;
  /** The box's corners are cut or rounded by this much: no mark goes under them */
  corner?: number;
  /** How much of the city the width shows at town speed (m) */
  acrossM: number;
  /** Where the car stands, from the top (0..1): below the middle, so more is seen ahead of it */
  carAt: number;
  /** Behind the streets; none on a plate */
  ground?: string;
  /** The streets, the one the car is on, and the dark edge round them */
  street: string;
  here: string;
  edge: string;
  edgePx: number;
  /** The car on screen and its outline */
  car: string;
  carEdge: string;
  /** Dark behind north, the marks and the other cars, and the light of north's letter and the finish */
  ink: string;
  light: string;
  trap: string;
  sprint: string;
  /** A thin line round a circle */
  ring?: string;
}

/** The game's own colours for it: the circuit maps' chalk line, dimmed but for the street the car is on, and the volt car */
export const STREET_COLOURS = {
  street: "color-mix(in srgb, var(--color-lc-chalk) 52%, var(--color-lc-void))",
  here: "var(--color-lc-chalk)",
  edge: "var(--color-lc-void)",
  edgePx: 1.5,
  car: "var(--color-lc-volt)",
  carEdge: "var(--color-lc-void)",
  ink: "var(--color-lc-void)",
  light: "var(--color-lc-chalk)",
  trap: "var(--color-lc-caution)",
  sprint: "var(--color-lc-info)",
} as const satisfies Partial<StreetMapLook>;

/**
 * ... and for a layout with no plate under its map: a dark circle that fades out into the scene, and lighter streets for a
 * bright one. The circle is as dark as the plates: at 74 % the sky, or a blue van beside the car after a respawn, turned
 * the whole map blue
 */
export const STREET_CIRCLE = {
  ...STREET_COLOURS,
  round: true,
  ground: "color-mix(in srgb, var(--color-lc-void) 92%, transparent)",
  street: "color-mix(in srgb, var(--color-lc-chalk) 60%, var(--color-lc-void))",
} as const satisfies Partial<StreetMapLook>;

type Colour = "ground" | "street" | "here" | "edge" | "car" | "carEdge" | "ink" | "light" | "trap" | "sprint" | "ring";
const COLOURS: readonly Colour[] = ["ground", "street", "here", "edge", "car", "carEdge", "ink", "light", "trap", "sprint", "ring"];

/** How far from the frame the marks at its edge stand: a car or the finish out of range, and north (px) */
const EDGE_IN = 9;
const NORTH_IN = 13;
/** One of them nearer than this to north moves in by what is missing, so both can be read (px) */
const NORTH_CLEAR = 26;
/** A car of the traffic (px) */
const SPECK_PX = 2.2;
/** A circle's fade, from this share of its radius to the rim */
const FADE_FROM = 0.86;

/** The marks' outlines about 0, 0 (px), as SVG paths: each kind has its own, so none is told by its colour alone */
export const STREET_MARK_PATHS = {
  car: "M0-9.5L7 6.5L0 3L-7 6.5Z",
  trap: "M0 6L6.2-4.6L-6.2-4.6Z",
  sprint: "M0-6.4L6.4 0L0 6.4L-6.4 0Z",
  /** The finish: a board, and the light squares on it */
  board: "M-5.25-5.25H5.25V5.25H-5.25Z",
  chequers: [0, 2, 4, 6, 8].map((i) => `M${-5.25 + 3.5 * (i % 3)} ${-5.25 + 3.5 * Math.floor(i / 3)}h3.5v3.5h-3.5Z`).join(""),
} as const;

/* ... and as the canvas draws them */
let marks: { car: Path2D; dot: Path2D; tip: Path2D; trap: Path2D; sprint: Path2D; board: Path2D; chequers: Path2D; north: Path2D; letter: Path2D } | null = null;

function markPaths(): NonNullable<typeof marks> {
  if (marks) return marks;
  const dot = new Path2D();
  dot.arc(0, 0, 4, 0, 2 * Math.PI);
  // A disc drawn out to a point: the point turns to north, the letter on it stays upright
  const north = new Path2D();
  north.arc(0, 0, 7, -0.27 * Math.PI, 1.27 * Math.PI);
  north.lineTo(0, -11);
  north.closePath();
  marks = {
    car: new Path2D(STREET_MARK_PATHS.car),
    dot,
    // At the frame, pointing out: up here, turned to where the thing is
    tip: new Path2D("M0-6L5 3L-5 3Z"),
    trap: new Path2D(STREET_MARK_PATHS.trap),
    sprint: new Path2D(STREET_MARK_PATHS.sprint),
    board: new Path2D(STREET_MARK_PATHS.board),
    chequers: new Path2D(STREET_MARK_PATHS.chequers),
    north,
    letter: new Path2D("M-2.4 3.5L-2.4-3.5L2.4 3.5L2.4-3.5"),
  };
  return marks;
}

export class StreetMapPainter {
  private readonly view = new StreetMapView();
  private readonly here = new StreetHere();
  private readonly shapes: StreetShapes;
  private readonly cells = new Map<number, Path2D>();
  private readonly streetPaths = new Map<number, Path2D>();
  private readonly colours: Record<Colour, string>;
  private readonly reachM: number;
  private readonly carX: number;
  private readonly carY: number;
  private fade: CanvasGradient | null = null;
  private ratio = 1;
  private lastMs = 0;
  private northX = 0;
  private northY = 0;

  constructor(
    private readonly ctx: CanvasRenderingContext2D,
    private readonly net: StreetNetwork,
    private readonly look: StreetMapLook,
    colour: (css: string) => string
  ) {
    this.shapes = new StreetShapes(net);
    this.colours = Object.fromEntries(COLOURS.map((c) => [c, look[c] ? colour(look[c]) : ""])) as Record<Colour, string>;
    this.carX = look.w / 2;
    this.carY = look.h * look.carAt;
    this.reachM = (Math.hypot(look.w / 2, Math.max(this.carY, look.h - this.carY)) * look.acrossM * STREET_MAP_ZOOM) / look.w;
  }

  /** The canvas has this many pixels for a px of the look (after it was given its size) */
  resized(ratio: number): void {
    this.ratio = ratio;
    if (!this.look.round) return;
    const r = Math.min(this.look.w, this.look.h) / 2;
    this.fade = this.ctx.createRadialGradient(this.look.w / 2, this.look.h / 2, r * FADE_FROM, this.look.w / 2, this.look.h / 2, r - 1);
    this.fade.addColorStop(0, "#000");
    this.fade.addColorStop(1, "transparent");
  }

  paint(f: StreetMapFrame, marked: readonly StreetMarker[], nowMs: number): void {
    const { ctx, look, view, here, colours, ratio } = this;
    const dtS = Math.min(Math.max(nowMs - this.lastMs, 0) / 1000, 0.25);
    this.lastMs = nowMs;
    view.follow(f, dtS);
    here.update(this.net, f.x, f.z, dtS);
    const pxPerM = look.w / (look.acrossM * view.zoom);

    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, look.w, look.h);
    if (colours.ground) {
      ctx.fillStyle = colours.ground;
      ctx.fillRect(0, 0, look.w, look.h);
    }

    // The city, turned and slid under the car
    const c = view.cos * pxPerM * ratio;
    const s = view.sin * pxPerM * ratio;
    ctx.setTransform(c, -s, s, c, this.carX * ratio - c * f.x - s * f.z, this.carY * ratio + s * f.x - c * f.z);
    const near = this.nearPath(f.x, f.z);
    ctx.lineJoin = "round";
    ctx.lineWidth = (2 * look.edgePx) / pxPerM;
    ctx.strokeStyle = colours.edge;
    ctx.stroke(near);
    ctx.fillStyle = colours.street;
    ctx.fill(near);
    ctx.fillStyle = colours.here;
    if (here.fade < 1 && here.before >= 0) {
      ctx.globalAlpha = 1 - here.fade;
      ctx.fill(this.streetPath(here.before));
    }
    if (here.id >= 0) {
      ctx.globalAlpha = here.fade;
      ctx.fill(this.streetPath(here.id));
    }
    ctx.globalAlpha = 1;
    if (this.fade) {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.globalCompositeOperation = "destination-in";
      ctx.fillStyle = this.fade;
      ctx.fillRect(0, 0, look.w, look.h);
      ctx.globalCompositeOperation = "source-over";
      if (colours.ring) {
        ctx.beginPath();
        ctx.arc(look.w / 2, look.h / 2, Math.min(look.w, look.h) / 2 - 1, 0, 2 * Math.PI);
        ctx.lineWidth = 1;
        ctx.strokeStyle = colours.ring;
        ctx.stroke();
      }
    }

    const m = markPaths();
    // North at the frame, its letter upright however the map is turned
    const nx = -view.sin * 1e4;
    const ny = -view.cos * 1e4;
    const north = this.room(nx, ny, NORTH_IN);
    this.northX = nx * north;
    this.northY = ny * north;
    this.at(this.northX, this.northY, -view.bearing);
    this.solid(m.north, colours.light, 3);
    this.at(this.northX, this.northY);
    ctx.lineJoin = "miter";
    ctx.lineWidth = 1.7;
    ctx.strokeStyle = colours.ink;
    ctx.stroke(m.letter);

    let finish: StreetMarker | null = null;
    for (let i = 0; i < marked.length; i++) {
      const mark = marked[i];
      if (mark.kind === "finish") {
        finish = mark;
        continue;
      }
      const dx = view.right(mark.x, mark.z) * pxPerM;
      const dy = view.down(mark.x, mark.z) * pxPerM;
      if (this.room(dx, dy, EDGE_IN) < 1) continue;
      this.at(dx, dy);
      this.solid(mark.kind === "trap" ? m.trap : m.sprint, mark.kind === "trap" ? colours.trap : colours.sprint, 3);
    }
    // The traffic: specks, all in one go
    if (f.traffic && f.trafficCount) {
      ctx.setTransform(ratio, 0, 0, ratio, this.carX * ratio, this.carY * ratio);
      ctx.beginPath();
      for (let i = 0; i < f.trafficCount; i++) {
        const dx = view.right(f.traffic[i].x, f.traffic[i].z) * pxPerM;
        const dy = view.down(f.traffic[i].x, f.traffic[i].z) * pxPerM;
        if (this.room(dx, dy, SPECK_PX + 1) < 1) continue;
        ctx.moveTo(dx + SPECK_PX, dy);
        ctx.arc(dx, dy, SPECK_PX, 0, 2 * Math.PI);
      }
      ctx.fillStyle = colours.ink;
      ctx.fill();
    }
    for (let i = 0; i < f.count; i++) {
      const car = f.cars[i];
      const dx = view.right(car.x, car.z) * pxPerM;
      const dy = view.down(car.x, car.z) * pxPerM;
      const room = this.edge(dx, dy, EDGE_IN);
      if (room >= 1) this.at(dx, dy);
      else this.at(dx * room, dy * room, Math.atan2(dx, -dy));
      this.solid(room >= 1 ? m.dot : m.tip, car.color, 3);
    }

    // The car: up, but for the little the turning map is behind it
    this.at(0, 0, f.bearing - view.bearing);
    this.solid(m.car, colours.car, 3.2, colours.carEdge);

    if (finish) {
      const dx = view.right(finish.x, finish.z) * pxPerM;
      const dy = view.down(finish.x, finish.z) * pxPerM;
      const room = Math.min(this.edge(dx, dy, EDGE_IN + 1), 1);
      this.at(dx * room, dy * room);
      this.solid(m.board, colours.ink, 3, colours.light);
      ctx.fillStyle = colours.light;
      ctx.fill(m.chequers);
    }
  }

  /** Draws about a point this far from the car (px), turned clockwise */
  private at(dx: number, dy: number, turn = 0): void {
    const c = Math.cos(turn) * this.ratio;
    const s = Math.sin(turn) * this.ratio;
    this.ctx.setTransform(c, s, -s, c, (this.carX + dx) * this.ratio, (this.carY + dy) * this.ratio);
  }

  /** A shape with a line round it, so it reads on a light street as on a dark block */
  private solid(shape: Path2D, fill: string, line: number, edge = this.colours.ink): void {
    const { ctx } = this;
    ctx.lineJoin = "round";
    ctx.lineWidth = line;
    ctx.strokeStyle = edge;
    ctx.stroke(shape);
    ctx.fillStyle = fill;
    ctx.fill(shape);
  }

  /** How much of the way from the car to a point (px from it) lies inside the frame, `inset` px in from it: 1 or more, all of it */
  private room(dx: number, dy: number, inset: number): number {
    const { look } = this;
    const ox = this.carX - look.w / 2;
    const oy = this.carY - look.h / 2;
    if (look.round) {
      const r = Math.min(look.w, look.h) / 2 - inset;
      const a = dx * dx + dy * dy;
      const b = ox * dx + oy * dy;
      return a < 1e-9 ? Infinity : (Math.sqrt(b * b - a * (ox * ox + oy * oy - r * r)) - b) / a;
    }
    const w = look.w / 2 - inset;
    const h = look.h / 2 - inset;
    // The corners, as a 45° cut: a rounded one lies outside it. Set in, a cut gets shorter
    const cut = w + h - Math.max((look.corner ?? 0) - 0.586 * inset, 0);
    const along = Math.sign(dx) * ox + Math.sign(dy) * oy;
    return Math.min(
      dx === 0 ? Infinity : (w - Math.sign(dx) * ox) / Math.abs(dx),
      dy === 0 ? Infinity : (h - Math.sign(dy) * oy) / Math.abs(dy),
      (cut - along) / (Math.abs(dx) + Math.abs(dy) || 1e-9)
    );
  }

  /** `room`, and for a point outside the frame its mark kept clear of north */
  private edge(dx: number, dy: number, inset: number): number {
    const room = this.room(dx, dy, inset);
    if (room >= 1) return room;
    const gap = Math.hypot(dx * room - this.northX, dy * room - this.northY);
    return gap < NORTH_CLEAR ? room * (1 - (NORTH_CLEAR - gap) / Math.hypot(dx * room, dy * room)) : room;
  }

  private nearPath(x: number, z: number): Path2D {
    const ix = Math.floor(x / STREET_CELL_M);
    const iz = Math.floor(z / STREET_CELL_M);
    const key = ix * 65536 + iz;
    let path = this.cells.get(key);
    if (!path) this.cells.set(key, (path = pathOf(this.shapes.near(ix, iz, this.reachM))));
    return path;
  }

  private streetPath(id: number): Path2D {
    let path = this.streetPaths.get(id);
    if (!path) this.streetPaths.set(id, (path = pathOf([this.shapes.streets[id]])));
    return path;
  }
}

function pathOf(shapes: readonly StreetShape[]): Path2D {
  const path = new Path2D();
  for (const { points } of shapes) {
    path.moveTo(points[0], points[1]);
    for (let i = 2; i < points.length; i += 2) path.lineTo(points[i], points[i + 1]);
    path.closePath();
  }
  return path;
}
