import * as THREE from "three";
import type { TrafficKind, TrafficModel } from "@/lib/traffic/car";

/**
 * Reads the traffic's car models from a scene of them: a map's own GLB, or the plain ones made in code
 * (traffic-bodies.ts, which describes the layout). Every level of a model becomes one geometry, whatever number of
 * meshes and materials it came in, so that a model's level is one instanced draw with one material for all
 * (traffic-material.ts): what the materials said goes into the vertices.
 */

/** What a surface is, by its material's name; anything else is plain bodywork */
export const PART = { Body: 0, Paint: 1, Glass: 2, Head: 3, Tail: 4, Brake: 5, Indicator_L: 6, Indicator_R: 7 } as const;
/** Added to it where the surface reads the shared picture */
export const PART_MAPPED = 16;

export interface TrafficLevel {
  /** It is drawn from this far away on (m) */
  from: number;
  geometry: THREE.BufferGeometry;
}

export interface DrawnModel extends TrafficModel {
  /** Nearest first */
  levels: TrafficLevel[];
  /** One wheel round the origin with its outer face to the left (+X), and where the four stand: left before right, front before rear (m) */
  wheel: THREE.BufferGeometry | null;
  wheelsAt: THREE.Vector3[];
  /** The middle of the left headlamp and of the left tail lamp (m) */
  headAt: THREE.Vector3;
  tailAt: THREE.Vector3;
}

interface LevelExtras {
  trafficCar?: string;
  level?: number;
  from?: number;
  kind?: TrafficKind;
  length?: number;
  width?: number;
  height?: number;
  wheelbase?: number;
  wheelRadius?: number;
}

/** The vertices of one level, as they are gathered */
class Gatherer {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  /** u, v, roughness, metalness */
  private readonly surface: number[] = [];
  /** r, g, b, what it is (PART) */
  private readonly tint: number[] = [];
  private readonly index: number[] = [];

  add(mesh: THREE.Mesh, toModel: THREE.Matrix4): void {
    const { geometry } = mesh;
    const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
    const position = geometry.getAttribute("position");
    const normal = geometry.getAttribute("normal");
    const uv = geometry.getAttribute("uv");
    const color = material.vertexColors ? geometry.getAttribute("color") : undefined;
    const map = uv ? material.map : null;
    // (a packed file keeps its texture coordinates small and says how to scale them on the texture)
    if (map?.matrixAutoUpdate) map.updateMatrix();
    const part = (PART[material.name as keyof typeof PART] ?? PART.Body) + (map ? PART_MAPPED : 0);
    const turns = new THREE.Matrix3().getNormalMatrix(toModel);
    const v = new THREE.Vector3();
    const t = new THREE.Vector2();
    const first = this.positions.length / 3;
    for (let i = 0; i < position.count; i++) {
      v.fromBufferAttribute(position, i).applyMatrix4(toModel);
      this.positions.push(v.x, v.y, v.z);
      v.fromBufferAttribute(normal, i).applyMatrix3(turns).normalize();
      this.normals.push(v.x, v.y, v.z);
      if (map) t.fromBufferAttribute(uv as THREE.BufferAttribute, i).applyMatrix3(map.matrix);
      else t.set(0, 0);
      this.surface.push(t.x, t.y, material.roughness, material.metalness);
      const { r, g, b } = material.color;
      if (color) this.tint.push(r * color.getX(i), g * color.getY(i), b * color.getZ(i), part);
      else this.tint.push(r, g, b, part);
    }
    // A mirrored node turns its triangles inside out
    const flipped = toModel.determinant() < 0;
    const n = geometry.index ? geometry.index.count : position.count;
    for (let i = 0; i < n; i++) {
      const k = flipped ? i - (i % 3) + [0, 2, 1][i % 3] : i;
      this.index.push(first + (geometry.index ? geometry.index.getX(k) : k));
    }
  }

  get empty(): boolean {
    return this.index.length === 0;
  }

  /** The middle of what is `part` on the car's left (m) */
  middle(part: number, out: THREE.Vector3): THREE.Vector3 | null {
    const box = new THREE.Box3();
    const v = new THREE.Vector3();
    for (let i = 0; i < this.positions.length; i += 3) {
      if (this.tint[(i / 3) * 4 + 3] % PART_MAPPED === part && this.positions[i] > 0) box.expandByPoint(v.fromArray(this.positions, i));
    }
    return box.isEmpty() ? null : box.getCenter(out);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.positions, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.normals, 3));
    g.setAttribute("aSurface", new THREE.Float32BufferAttribute(this.surface, 4));
    g.setAttribute("aTint", new THREE.Float32BufferAttribute(this.tint, 4));
    g.setIndex(this.index);
    return g;
  }
}

const isWheel = (o: THREE.Object3D) => o.name.startsWith("Wheel_");

/** The models under `root`, and the picture they share (null: none has one). Its own geometries are not needed after it */
export function readTrafficModels(root: THREE.Object3D): { models: DrawnModel[]; map: THREE.Texture | null } {
  root.updateMatrixWorld(true);
  let map: THREE.Texture | null = null;
  const found = new Map<string, { extras: LevelExtras; node: THREE.Object3D }[]>();
  root.traverse((o) => {
    const extras = o.userData as LevelExtras;
    if (typeof extras.trafficCar !== "string") return;
    const list = found.get(extras.trafficCar);
    if (list) list.push({ extras, node: o });
    else found.set(extras.trafficCar, [{ extras, node: o }]);
  });
  const models: DrawnModel[] = [];
  for (const [id, nodes] of found) {
    nodes.sort((a, b) => (a.extras.level ?? 0) - (b.extras.level ?? 0));
    const { kind = "car", length = 4.5, width = 1.8, height = 1.5, wheelbase = 2.7, wheelRadius = 0.32 } = nodes[0].extras;
    const half = width / 2;
    const model: DrawnModel = {
      id, kind, length, width, height, wheelbase, wheelRadius,
      levels: [],
      wheel: null,
      wheelsAt: [],
      headAt: new THREE.Vector3(half * 0.7, height * 0.45, length / 2),
      tailAt: new THREE.Vector3(half * 0.75, height * 0.55, -length / 2),
    };
    for (const { extras, node } of nodes) {
      const toModel = node.matrixWorld.clone().invert();
      const at = new THREE.Matrix4();
      const body = new Gatherer();
      const wheel = new Gatherer();
      const near = extras.level === 0;
      const visit = (o: THREE.Object3D, inWheel: THREE.Object3D | null) => {
        const own = near && isWheel(o) ? o : inWheel;
        if (own === o && own) model.wheelsAt.push(new THREE.Vector3().setFromMatrixPosition(at.multiplyMatrices(toModel, o.matrixWorld)));
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          at.multiplyMatrices(toModel, mesh.matrixWorld);
          if (!own) body.add(mesh, at);
          // (one wheel is drawn four times: the front left one, moved to the origin)
          // (the loader numbers a name the file has once a model; the file's own is in userData)
          else if ((own.userData.name ?? own.name) === "Wheel_FL") {
            const hub = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().multiplyMatrices(toModel, own.matrixWorld));
            wheel.add(mesh, at.premultiply(new THREE.Matrix4().makeTranslation(-hub.x, -hub.y, -hub.z)));
          }
          const m = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial;
          map ??= m.map;
        }
        for (const c of o.children) visit(c, own);
      };
      visit(node, null);
      if (body.empty) continue;
      if (near) {
        body.middle(PART.Head, model.headAt);
        body.middle(PART.Tail, model.tailAt);
        if (!wheel.empty) model.wheel = wheel.build();
      }
      model.levels.push({ from: extras.from ?? 0, geometry: body.build() });
    }
    // Left before right, front before rear: how they are turned and steered (traffic-cars.ts)
    model.wheelsAt.sort((a, b) => Math.sign(b.x) - Math.sign(a.x) || b.z - a.z);
    if (model.levels.length) models.push(model);
  }
  return { models, map };
}
