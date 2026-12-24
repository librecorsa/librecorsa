/**
 * What stands on a free-roam map's pavements, as a grid seen from above: the city model's furniture, trees and walls,
 * the traffic lights' posts, the street events' flags and the parked cars. For walks-ground.ts, which keeps the
 * walkways clear of it.
 */
import { existsSync, readFileSync } from "node:fs";
import { NodeIO, type Node } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";
import { MeshoptDecoder } from "meshoptimizer";

/** One square of the grid (m) */
export const CELL_M = 0.15;
/** What a walker's body would meet: between these heights over the ground (m) */
const LOW_M = 0.12;
const HIGH_M = 2.05;
/** Built as walls in the physics already, and what lies flat on the ground */
const NOT_SOLID = /^City_(Shadow|SM_(Apt|Skysc|House))/;

export class Obstacles {
  private readonly cells: Uint8Array;
  readonly nx: number;
  readonly nz: number;

  constructor(
    readonly minX: number,
    readonly minZ: number,
    maxX: number,
    maxZ: number,
  ) {
    this.nx = Math.ceil((maxX - minX) / CELL_M);
    this.nz = Math.ceil((maxZ - minZ) / CELL_M);
    this.cells = new Uint8Array(this.nx * this.nz);
  }

  mark(x: number, z: number): void {
    const i = Math.floor((x - this.minX) / CELL_M);
    const k = Math.floor((z - this.minZ) / CELL_M);
    if (i >= 0 && k >= 0 && i < this.nx && k < this.nz) this.cells[k * this.nx + i] = 1;
  }

  at(x: number, z: number): boolean {
    const i = Math.floor((x - this.minX) / CELL_M);
    const k = Math.floor((z - this.minZ) / CELL_M);
    return i >= 0 && k >= 0 && i < this.nx && k < this.nz && this.cells[k * this.nx + i] === 1;
  }

  disc(x: number, z: number, r: number): void {
    for (let dx = -r; dx <= r; dx += CELL_M * 0.8) for (let dz = -r; dz <= r; dz += CELL_M * 0.8) if (dx * dx + dz * dz <= r * r) this.mark(x + dx, z + dz);
  }

  line(ax: number, az: number, bx: number, bz: number): void {
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (CELL_M * 0.5)));
    for (let i = 0; i <= n; i++) this.mark(ax + ((bx - ax) * i) / n, az + ((bz - az) * i) / n);
  }

  /** Whether anything is within `r` of a place */
  near(x: number, z: number, r: number): boolean {
    for (let dx = -r; dx <= r + 1e-6; dx += CELL_M) for (let dz = -r; dz <= r + 1e-6; dz += CELL_M) if (dx * dx + dz * dz <= r * r && this.at(x + dx, z + dz)) return true;
    return false;
  }
}

/** Points all over a mesh's triangles, at most CELL_M apart, in its own space times `scale` */
function surfacePoints(node: Node, scale: number): number[][] {
  const out: number[][] = [];
  const seen = new Set<string>();
  const a = [0, 0, 0];
  const b = [0, 0, 0];
  const c = [0, 0, 0];
  const step = CELL_M / Math.max(scale, 1e-6);
  for (const prim of node.getMesh()!.listPrimitives()) {
    if (prim.getMode() !== 4) continue;
    const pos = prim.getAttribute("POSITION")!;
    const idx = prim.getIndices();
    const count = idx ? idx.getCount() : pos.getCount();
    for (let t = 0; t + 2 < count; t += 3) {
      pos.getElement(idx ? idx.getScalar(t) : t, a);
      pos.getElement(idx ? idx.getScalar(t + 1) : t + 1, b);
      pos.getElement(idx ? idx.getScalar(t + 2) : t + 2, c);
      const longest = Math.max(Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]));
      const n = Math.min(400, Math.max(1, Math.ceil(longest / step)));
      for (let i = 0; i <= n; i++) {
        for (let j = 0; i + j <= n; j++) {
          const p = [0, 1, 2].map((k) => a[k] + ((b[k] - a[k]) * i) / n + ((c[k] - a[k]) * j) / n);
          const key = `${Math.round(p[0] / step)},${Math.round(p[1] / step)},${Math.round(p[2] / step)}`;
          if (seen.has(key)) continue;
          seen.add(key);
          out.push(p);
        }
      }
    }
  }
  return out;
}

/** The city model's solid things (everything but what the physics has as walls) */
async function markScenery(grid: Obstacles, file: string, move: readonly number[]): Promise<number> {
  await MeshoptDecoder.ready;
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.decoder": MeshoptDecoder });
  const doc = await io.read(file);
  let placed = 0;
  for (const node of doc.getRoot().listNodes()) {
    const instancing = node.getExtension("EXT_mesh_gpu_instancing") as unknown as { getAttribute(n: string): { getCount(): number; getElement(i: number, o: number[]): number[] } | null } | null;
    const extras = node.getExtras() as { level?: number; citySet?: string };
    if (!node.getMesh() || (extras.level ?? 0) !== 0 || /far$/.test(String(extras.citySet)) || NOT_SOLID.test(node.getName())) continue;
    const m = node.getWorldMatrix();
    const translation = instancing?.getAttribute("TRANSLATION");
    const rotation = instancing?.getAttribute("ROTATION");
    const scaling = instancing?.getAttribute("SCALE");
    const n = translation?.getCount() ?? 1;
    // (the model's scale times its placements', for how fine its surface is walked)
    const own = Math.hypot(m[0], m[1], m[2]);
    const first = scaling ? Math.max(...scaling.getElement(0, [])) : 1;
    const points = surfacePoints(node, own * first);
    for (let i = 0; i < n; i++) {
      const t = translation ? translation.getElement(i, []) : [0, 0, 0];
      const [qx, qy, qz, qw] = rotation ? rotation.getElement(i, []) : [0, 0, 0, 1];
      const s = scaling ? scaling.getElement(i, []) : [1, 1, 1];
      // The ground under it: where its placement stands
      const base = m[1] * t[0] + m[5] * t[1] + m[9] * t[2] + m[13] + move[1];
      for (const p of points) {
        const [x, y, z] = [p[0] * s[0], p[1] * s[1], p[2] * s[2]];
        const ix = 2 * (qy * z - qz * y);
        const iy = 2 * (qz * x - qx * z);
        const iz = 2 * (qx * y - qy * x);
        const rx = x + qw * ix + qy * iz - qz * iy + t[0];
        const ry = y + qw * iy + qz * ix - qx * iz + t[1];
        const rz = z + qw * iz + qx * iy - qy * ix + t[2];
        const height = m[1] * rx + m[5] * ry + m[9] * rz + m[13] + move[1] - base;
        if (height < LOW_M || height > HIGH_M) continue;
        grid.mark(m[0] * rx + m[4] * ry + m[8] * rz + m[12] + move[0], m[2] * rx + m[6] * ry + m[10] * rz + m[14] + move[2]);
      }
      placed++;
    }
  }
  return placed;
}

interface Gate {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
  widthM: number;
}

/** Every gate of the street events, however they are nested */
function gates(o: unknown, out: Gate[] = []): Gate[] {
  if (!o || typeof o !== "object") return out;
  const g = o as Partial<Gate>;
  if (typeof g.x === "number" && typeof g.dirX === "number" && typeof g.widthM === "number") out.push(g as Gate);
  else for (const v of Object.values(o)) gates(v, out);
  return out;
}

export async function cityObstacles(dir: string, track: { metadata: { modelOffset: number[] }; streets: { bounds: number[] }; signals?: number[][]; streetEvents?: unknown }): Promise<Obstacles> {
  const [minX, minZ, maxX, maxZ] = track.streets.bounds;
  const grid = new Obstacles(minX, minZ, maxX, maxZ);
  const scenery = `${dir}/scenery/carla.glb`;
  if (!existsSync(scenery)) throw new Error(`${scenery} is missing: without the city's model nothing can be kept clear of`);
  const placed = await markScenery(grid, scenery, track.metadata.modelOffset);
  for (const [x, , z] of track.signals ?? []) grid.disc(x, z, 0.22);
  const events = gates(track.streetEvents);
  for (const g of events) {
    for (const side of [1, -1]) {
      const out = (g.widthM / 2 + 0.45) * side;
      grid.disc(g.x - g.dirZ * out, g.z + g.dirX * out, 0.6);
    }
  }
  let cars = 0;
  const traffic = `${dir}/traffic.json`;
  if (existsSync(traffic)) {
    const { rows } = JSON.parse(readFileSync(traffic, "utf8")) as { rows?: number[][] };
    for (const [x, z, dx, dz, n, look] of rows ?? []) {
      const a = (look * Math.PI) / 180;
      const [ux, uz] = [Math.cos(a), Math.sin(a)];
      for (let i = 0; i < n; i++, cars++) {
        for (let f = -2.4; f <= 2.4; f += 0.09) for (let s = -1; s <= 1; s += 0.09) grid.mark(x + dx * i + ux * f - uz * s, z + dz * i + uz * f + ux * s);
      }
    }
  }
  console.log(`obstacles: ${placed} placed models, ${(track.signals ?? []).length} light posts, ${events.length} event gates, ${cars} parking spaces`);
  return grid;
}
