/**
 * The other cars' headlights on Ultra (src/lib/render/webgpu/night-lights.ts) have the low beam's shape and the limit
 * High's have (opponent-beams.ts).
 *
 * They are real lights there, in three's clustered loop, and were a bare cone with no limit: a surface facing one took
 * up to a hundred times the light the beams are held to. In a night race a car close behind turned the player's
 * cockpit and tail white, and the cars ahead burnt out the boards and barriers beside the road. Behind the player, in
 * the mirrors and on the TV cameras, a field's lamps turned the whole road white: by the material's own mirror image of
 * each lamp, which at a grazing angle has no limit, and by day as by night. And the player's own white car, seen from
 * behind with three cars after it, was one flat glare: each beam kept to the limit of a board beside the road, all of
 * them added.
 *
 * The shader's own nodes are worked out here with numbers: a light through the lights node the renderer gets, on
 * surfaces round a beam, against the profile in plain numbers (headlight-profile.ts) and High's formula.
 *
 *   node scripts/verify/run-verify.mjs ultra-other-beams
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { BEAM_IRRADIANCE_MAX, beamDaylightShare, HEADLIGHT_BEAM_DECAY, LOW_BEAM_GAIN, type HeadlightBeam } from "../../src/lib/render/car-headlights";
import { lowBeamLite } from "../../src/lib/render/headlight-profile";
import { CONE_OUTER_RAD } from "../../src/lib/render/opponent-beams";
import { prepareCarSurfaceMaterial } from "../../src/lib/render/car-surface";
import { CAR_BEAMS_MAX, createNightLights, installClusteredLighting } from "../../src/lib/render/webgpu/night-lights";
import "../../src/lib/render/webgpu/car-surface";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

// --- the shader's nodes in numbers ---------------------------------------------------------------------------------

type AnyNode = Record<string, unknown> & { type: string };
const tsl = TSL as unknown as {
  vec3(...v: number[]): AnyNode;
  float(v: number): AnyNode & { toVar(): AnyNode & { addAssign(v: number): void } };
  stack(): AnyNode & { nodes: AnyNode[] };
  setCurrentStack(s: unknown): void;
  getCurrentStack(): unknown;
  normalView: AnyNode;
  positionView: AnyNode;
  cameraViewMatrix: AnyNode;
};

type Num = number | boolean | number[] | number[][];
const isVec = (v: Num): v is number[] => Array.isArray(v) && !Array.isArray(v[0]);
const each = (a: Num, b: Num, f: (x: number, y: number) => number): Num =>
  isVec(a) ? a.map((x, i) => f(x, isVec(b) ? b[i] : (b as number))) : isVec(b) ? b.map((y) => f(a as number, y)) : f(a as number, b as number);
const dotOf = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/** The camera the surface is seen with, for what the renderer works out per render */
const camera = new THREE.PerspectiveCamera();

/** What a node comes to; `known`: the values of the nodes the renderer fills in (the surface's normal, the camera) */
function work(node: AnyNode, known: Map<unknown, Num>): Num {
  const set = known.get(node);
  if (set !== undefined) return set;
  const at = (k: string) => work(node[k] as AnyNode, known);
  switch (node.type) {
    case "ConstNode": {
      const v = node.value as number | { toArray(): number[] };
      return typeof v === "object" ? v.toArray() : v;
    }
    case "UniformNode": {
      (node.update as (frame: { camera: THREE.Camera }) => void)({ camera });
      const m = (node.value as THREE.Matrix4).elements;
      return [0, 1, 2, 3].map((row) => [0, 4, 8, 12].map((col) => m[row + col]));
    }
    case "VarNode":
    case "ConvertNode":
      return at("node");
    case "SplitNode": {
      const v = at("node") as number[];
      const c = [...(node.components as string)].map((k) => v["xyzw".indexOf(k)]);
      return c.length === 1 ? c[0] : c;
    }
    case "JoinNode":
      return (node.nodes as AnyNode[]).flatMap((n) => work(n, known) as number | number[]);
    case "OperatorNode": {
      const [a, b] = [at("aNode"), at("bNode")];
      switch (node.op) {
        case "+": return each(a, b, (x, y) => x + y);
        case "-": return each(a, b, (x, y) => x - y);
        case "/": return each(a, b, (x, y) => x / y);
        case "<": return (a as number) < (b as number);
        case "*": return Array.isArray((a as number[][])[0]) ? (a as number[][]).map((row) => dotOf(row, b as number[])) : each(a, b, (x, y) => x * y);
      }
      break;
    }
    case "MathNode": {
      const a = at("aNode");
      switch (node.method) {
        case "negate": return each(a, 0, (x) => -x);
        case "oneMinus": return each(a, 0, (x) => 1 - x);
        case "abs": return each(a, 0, Math.abs);
        case "normalize": return each(a, Math.sqrt(dotOf(a as number[], a as number[])), (x, y) => x / y);
        case "length": return Math.sqrt(dotOf(a as number[], a as number[]));
        case "dot": return dotOf(a as number[], at("bNode") as number[]);
        case "max": return each(a, at("bNode"), Math.max);
        case "cross": {
          const [p, q] = [a as number[], at("bNode") as number[]];
          return [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]];
        }
        case "clamp": return each(each(a, at("bNode"), Math.max), at("cNode"), Math.min);
        case "smoothstep": {
          const [e0, e1, x] = [a as number, at("bNode") as number, at("cNode") as number];
          const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
          return t * t * (3 - 2 * t);
        }
      }
    }
  }
  throw new Error(`no numbers for ${node.type} ${String(node.op ?? node.method ?? "")}`);
}

/** The nodes a piece of shader code puts in its block */
function built(code: () => void): AnyNode[] {
  const block = tsl.stack();
  const before = tsl.getCurrentStack();
  tsl.setCurrentStack(block);
  try {
    code();
  } finally {
    tsl.setCurrentStack(before);
  }
  return block.nodes;
}

/** Runs what a shader's block does (its variables, assignments and ifs), into `known` */
function run(nodes: AnyNode[], known: Map<unknown, Num>): void {
  for (const n of nodes) {
    if (n.type === "AssignNode") known.set(n.targetNode, work(n.sourceNode as AnyNode, known));
    else if (n.type === "ConditionalNode") {
      const branch = (work(n.condNode as AnyNode, known) ? n.ifNode : n.elseNode) as AnyNode | null;
      const body = (branch?.jsFunc ?? (branch?.shaderNode as AnyNode | undefined)?.jsFunc) as (() => void) | undefined;
      if (branch && !body) throw new Error("an if without its body");
      if (body) run(built(body), known);
    } else if (n.type === "VarNode") known.set(n, work(n.node as AnyNode, known));
    // (any other is a value worked out where it is used)
  }
}

// --- one light through the renderer's lights node --------------------------------------------------------------------

(globalThis as unknown as { window: unknown }).window = { location: { search: "" } };
const renderer = {} as { lighting: { createNode(lights: THREE.Light[]): THREE.LightsNode } };
installClusteredLighting(renderer);

/** Lights nodes whose cache key was another once a material's light had been built with them */
let keyMoved = 0;
const add = (a: THREE.Vector3, b: THREE.Vector3, k: number) => a.clone().addScaledVector(b, k);

interface Shot {
  /** The light the surface's shading gets (its largest channel), and what of it meets the surface */
  light: number;
  onSurface: number;
  /** What the material's own mirror image of the lamp and its clear coat's come to, of 1 the material adds to each */
  mirrored: number[];
}
/**
 * The light of `intensity` at `lamp` shining along `dir`, on a surface at `at` facing `normal`, as the clustered loop
 * hands it to the material (`own`: through a lights node of the material's, as one with an environment map has), seen
 * from `eye`, looking along -z
 */
function shade(lamp: THREE.Vector3, dir: THREE.Vector3, intensity: number, decay: number, at: THREE.Vector3, normal: THREE.Vector3, own = false, eye = new THREE.Vector3(0, 3, -60)): Shot {
  const to = lamp.clone().sub(at);
  const dist = to.length();
  const direction = to.clone().normalize();
  // three's own terms before it hands the light over: the cone, the fall-off with distance
  const cone = THREE.MathUtils.smoothstep(-direction.dot(dir), Math.cos(CONE_OUTER_RAD), Math.cos(CONE_OUTER_RAD * (1 - 0.72)));
  const attenuation = Math.max(0, 1 - (dist / 280) ** 4) ** 2 / Math.max(Math.pow(dist, decay), 0.01);
  const raw = intensity * cone * attenuation;
  camera.position.copy(eye);
  camera.updateMatrixWorld(true);
  const lampSeen = lamp.clone().sub(eye);
  const light = { viewPosition: tsl.vec3(lampSeen.x, lampSeen.y, lampSeen.z), color: tsl.vec3(intensity, intensity, intensity), decay: tsl.float(decay), spotDirection: tsl.vec3(-dir.x * 6, -dir.y * 6, -dir.z * 6) };
  let given: AnyNode | null = null;
  // (a sum of 0.5 so far, to which the material adds 1 for this light)
  const sums = [tsl.float(0.5).toVar(), tsl.float(0.5).toVar()];
  const lightingModel = {
    clearcoatSpecularDirect: sums[1],
    direct: (d: { lightColor: AnyNode }) => {
      given = d.lightColor;
      for (const sum of sums) sum.addAssign(1);
    },
  };
  const builder = { context: { reflectedLight: { directSpecular: sums[0] }, lightingModel } };
  // As setupLights does: the light read on the clustered node, then handed to the material's lights node
  const proto = Object.getPrototypeOf(renderer.lighting.createNode([])) as Record<string, unknown>;
  const three = proto._getLightData;
  proto._getLightData = () => light;
  let block: AnyNode[];
  try {
    const clustered = renderer.lighting.createNode([]) as unknown as Record<string, (...a: unknown[]) => void>;
    const material = own ? (renderer.lighting.createNode([]) as unknown as typeof clustered) : clustered;
    const keys = [clustered, material].map((n) => (n.getCacheKey as unknown as (force: boolean) => number)(true));
    block = built(() => {
      clustered._getLightData(0);
      material.setupDirectLight(builder, clustered, { lightDirection: tsl.vec3(direction.x, direction.y, direction.z), lightColor: tsl.vec3(raw, raw, raw) });
    });
    if ([clustered, material].some((n, i) => (n.getCacheKey as unknown as (force: boolean) => number)(true) !== keys[i])) keyMoved++;
  } finally {
    proto._getLightData = three;
  }
  const known = new Map<unknown, Num>([
    [tsl.normalView, normal.toArray()],
    [tsl.positionView, at.clone().sub(eye).toArray()],
    [tsl.cameraViewMatrix, [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]],
  ]);
  run(block, known);
  const lit = Math.max(...(work(given!, known) as number[]));
  return { light: lit, onSurface: lit * Math.max(normal.dot(direction), 0), mirrored: sums.map((sum) => (work(sum, known) as number) - 0.5) };
}

/**
 * What the headlights at `lamps`, along `dir` (one for all, or each its own), put together on a surface of `material` at the origin facing `normal`:
 * the lights node set up for the material's build, then its loop over the lights
 */
function together(lamps: THREE.Vector3[], dir: THREE.Vector3 | THREE.Vector3[], intensity: number, decay: number, normal: THREE.Vector3, material: THREE.Material): number {
  const proto = Object.getPrototypeOf(renderer.lighting.createNode([])) as Record<string, unknown>;
  const three = { _getLightData: proto._getLightData, setupLights: proto.setupLights };
  const given: { light: AnyNode; facing: number }[] = [];
  camera.position.set(0, 3, -60);
  camera.updateMatrixWorld(true);
  const seen = (v: THREE.Vector3) => v.clone().sub(camera.position);
  let block: AnyNode[];
  try {
    proto._getLightData = (i: number) => {
      const p = seen(lamps[i]);
      const along = Array.isArray(dir) ? dir[i] : dir;
      return { viewPosition: tsl.vec3(p.x, p.y, p.z), color: tsl.vec3(intensity, intensity, intensity), decay: tsl.float(decay), spotDirection: tsl.vec3(-along.x * 6, -along.y * 6, -along.z * 6) };
    };
    proto.setupLights = () => {};
    const node = renderer.lighting.createNode([]) as unknown as Record<string, (...a: unknown[]) => void>;
    const builder = { material, context: { reflectedLight: {}, lightingModel: { direct: (d: { lightColor: AnyNode; facing: number }) => given.push({ light: d.lightColor, facing: d.facing }) } } };
    block = built(() => {
      node.setupLights(builder, []);
      lamps.forEach((lamp, i) => {
        const to = lamp.clone().normalize();
        const raw = (intensity * Math.max(0, 1 - (lamp.length() / 280) ** 4) ** 2) / Math.pow(lamp.length(), decay);
        node._getLightData(i);
        node.setupDirectLight(builder, node, { lightDirection: tsl.vec3(to.x, to.y, to.z), lightColor: tsl.vec3(raw, raw, raw), facing: Math.max(normal.dot(to), 0) });
      });
    });
  } finally {
    Object.assign(proto, three);
  }
  const at = seen(new THREE.Vector3());
  const known = new Map<unknown, Num>([
    [tsl.normalView, normal.toArray()],
    [tsl.positionView, at.toArray()],
    [tsl.cameraViewMatrix, [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]],
  ]);
  run(block, known);
  return given.reduce((sum, g) => sum + Math.max(...(work(g.light, known) as number[])) * g.facing, 0);
}

// A GT3's merged lamp (car-headlights.ts beam): 1.0 m up, aimed at 0.35 m 48 m on
const LAMP = new THREE.Vector3(0, 1.0, 0);
const DIR = new THREE.Vector3(0, 0.35 - 1.0, 48).normalize();
const INTENSITY = 629;
const RIGHT = new THREE.Vector3(-1, 0, 0);
const UP = new THREE.Vector3(0, 1, 0);
const FACING = new THREE.Vector3(0, 0, -1);

{
  let worst = 0;
  let where = "";
  for (const own of [false, true]) {
    for (const d of [2, 3, 5, 8, 12, 20, 40, 80, 150]) {
      for (const h of [-8, -3, 0, 3, 8]) {
        for (const y of [0.2, 0.5, 0.8, 1.0, 1.3, 2, 4]) {
          const at = new THREE.Vector3(0, y, d).addScaledVector(RIGHT, Math.tan((h * Math.PI) / 180) * d);
          const s = shade(LAMP, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, at, FACING, own).onSurface;
          if (s > worst) [worst, where] = [s, `${d} m on, ${y} m up, ${h} deg`];
        }
      }
    }
  }
  check("a surface facing another car's beam takes no more than the beams' limit", worst > 1 && worst < BEAM_IRRADIANCE_MAX, `most ${worst.toFixed(2)} of ${BEAM_IRRADIANCE_MAX} (${where})`);
}
{
  const above = shade(LAMP, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, new THREE.Vector3(0, 1.6, 8), FACING).onSurface;
  const below = shade(LAMP, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, new THREE.Vector3(0, 0.6, 8), FACING).onSurface;
  check("above the low beam's cut-off a car ahead is dark, its tail below it is lit", above < 0.01 && below > 1, `at 8 m: ${above.toFixed(3)} at 1.6 m up, ${below.toFixed(2)} at 0.6 m`);
}
{
  // High's formula (opponent-beams.ts) on the road, but for the cone's soft edge, which only narrows the sides
  let off = 0;
  let least = Infinity;
  for (const d of [10, 20, 40, 60]) {
    const at = new THREE.Vector3(0, 0, d);
    const s = shade(LAMP, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, at, UP);
    const ray = at.clone().sub(LAMP).normalize();
    const right = new THREE.Vector3(-DIR.z, 0, DIR.x).normalize();
    const up = right.clone().cross(DIR);
    const z = ray.dot(DIR);
    const deg = (n: THREE.Vector3) => (ray.dot(n) / z) * (180 / Math.PI);
    const dist = at.distanceTo(LAMP);
    const e = ((LOW_BEAM_GAIN * lowBeamLite(deg(right), deg(up)) * INTENSITY * Math.max(0, 1 - (dist / 280) ** 4) ** 2) / Math.pow(dist, HEADLIGHT_BEAM_DECAY)) * -ray.y;
    const high = e / (1 + e / BEAM_IRRADIANCE_MAX);
    off = Math.max(off, Math.abs(s.onSurface / high - 1));
    least = Math.min(least, s.onSurface);
  }
  check("the road ahead of another car is lit as on High", off < 0.02 && least > 0.1, `within ${(off * 100).toFixed(1)} %, at least ${least.toFixed(2)} from 10 to 60 m`);
}
{
  const at = new THREE.Vector3(0, 0, 15);
  const down = new THREE.Vector3(0, -1, 0);
  const s = shade(new THREE.Vector3(0, 15, 15), down, 3000, 2, at, UP);
  check("a circuit's lamp keeps its own light", Math.abs(s.light - (3000 / 225) * (1 - (15 / 280) ** 4) ** 2) < 1e-6, s.light.toFixed(3));
  check("...and its mirror image in the paint and the road", s.mirrored.every((m) => m === 1), s.mirrored.join(", "));
}
{
  // Looking back at a field: the camera ahead of the car, the road between them seen at a grazing angle
  const seen = [8, 20, 40].flatMap((d) => [false, true].map((own) => shade(LAMP, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, new THREE.Vector3(0, 0, d), UP, own, new THREE.Vector3(0, 1.4, 60)).mirrored));
  check("another car's beam has no mirror image of its own in the road or the paint, as on High", seen.flat().every((m) => m === 0), [...new Set(seen.flat())].join(", "));
}
{
  // The player's white tail, 0.6 m up, the camera behind it: cars 9, 16 and 24 m back, all with their beams on it
  const paint = new THREE.MeshPhysicalMaterial({ color: 0xffffff });
  prepareCarSurfaceMaterial(paint);
  const board = new THREE.MeshStandardMaterial({ color: 0xffffff });
  const behind = [[-0.8, 9], [1.2, 16], [-0.4, 24]].map(([x, d]) => new THREE.Vector3(x, LAMP.y - 0.6, -d));
  const field = [...behind, ...Array.from({ length: 16 }, (_, i) => new THREE.Vector3(i % 2 ? 1.5 : -1.5, LAMP.y - 0.6, -32 - 8 * i))];
  const beams = (lamps: THREE.Vector3[], normal: THREE.Vector3, m: THREE.Material = paint) => together(lamps, DIR, INTENSITY, HEADLIGHT_BEAM_DECAY, normal, m);
  const three = beams(behind, FACING);
  const all = beams(field, FACING);
  check("all the cars behind together put no more on a car's body than its limit", all <= CAR_BEAMS_MAX && three > 0.5 * CAR_BEAMS_MAX, `three cars ${three.toFixed(2)}, nineteen ${all.toFixed(2)} of ${CAR_BEAMS_MAX}`);
  // Seen at Lusail at night, a GT3's white bumper with a car 9 m behind and more after it: 251 of 255 with a board's limit
  // for each, 158 with 2.4 for all together, about 130 with 1.4, 39 to 47 with none of their light
  check("...which is well under what turns white paint to a flat glare", CAR_BEAMS_MAX < 2 && beams(behind, FACING, board) > 3, `a board there takes ${beams(behind, FACING, board).toFixed(2)}`);
  const order = beams([...behind].reverse(), FACING);
  check("...whichever of them is worked out first", Math.abs(order / three - 1) < 0.02, `${order.toFixed(3)}, ${three.toFixed(3)}`);
  // On the nose, an oncoming car's beam with a car behind worked out before it, and after
  const oncoming = new THREE.Vector3(0.5, LAMP.y - 0.6, 12);
  const its = new THREE.Vector3(DIR.x, DIR.y, -DIR.z);
  const nose = [[behind[0], oncoming], [oncoming, behind[0]]].map((lamps, k) => together(lamps, k ? [its, DIR] : [DIR, its], INTENSITY, HEADLIGHT_BEAM_DECAY, new THREE.Vector3(0, 0, 1), paint));
  check("...and a car behind takes none of an oncoming one's light off the nose", Math.min(...nose) > 0.9 * CAR_BEAMS_MAX && Math.abs(nose[0] - nose[1]) < 1e-6, nose.map((x) => x.toFixed(2)).join(", "));
  // A deck that leans away: as much less as its angle, so the body keeps its shape (a limit on the surface lit both alike)
  const deck = new THREE.Vector3(0, Math.sin(1.37), -Math.cos(1.37));
  const lean = beams(behind.slice(0, 1), deck) / beams(behind.slice(0, 1), FACING);
  check("...and a panel that leans away takes less, by its angle", lean > 0.15 && lean < 0.3, `${(lean * 100).toFixed(0)} % at 78 deg`);
  const lamp = (m: THREE.Material) => together([new THREE.Vector3(0, 15, 0)], new THREE.Vector3(0, -1, 0), 3000, 2, UP, m);
  check("a circuit's lamps light a car as they do the road", Math.abs(lamp(paint) - lamp(board)) < 1e-9 && lamp(paint) > 10, lamp(paint).toFixed(2));
}
{
  // The lights as the session has them: told apart by their fall-off alone
  const scene = new THREE.Scene();
  const lights = createNightLights(scene);
  lights.setLamps([{ x: 0, y: 20, z: 0, targetX: 0, targetY: 0, targetZ: 0, color: new THREE.Color(1, 1, 1), distance: 60, angle: 0.8, penumbra: 0.5, intensity: 1000 }] as unknown as Parameters<typeof lights.setLamps>[0]);
  const beam: HeadlightBeam = { pos: LAMP.clone(), dir: DIR.clone(), intensity: INTENSITY, range: 280 };
  lights.update(1, [beam, beam], 2, add(LAMP, DIR, -10), true);
  const spots: THREE.SpotLight[] = [];
  scene.traverse((o) => void ((o as THREE.SpotLight).isSpotLight && o.visible && spots.push(o as THREE.SpotLight)));
  const beams = spots.filter((l) => l.decay < 1);
  check("the session's beams are told from its lamps", spots.length === 3 && beams.length === 2 && beams.every((l) => l.intensity === INTENSITY) && spots.some((l) => l.decay === 2), `${beams.length} beams, ${spots.length - beams.length} lamp`);
  // Daylight drowns a dipped beam: with the sun up the lights take the share High's beams take
  const day = beamDaylightShare(40);
  lights.update(0, [beam, beam], 2, add(LAMP, DIR, -10), true, day);
  check("...and by day they keep the share of their strength High's beams keep", day < 0.5 && beams.every((l) => Math.abs(l.intensity - INTENSITY * day) < 1e-6), `${beams.map((l) => (l.intensity / INTENSITY).toFixed(2)).join(", ")} of ${day}`);
  lights.dispose();
}
{
  // The player's car drives along -z, its driver's eye 1.1 m over the road (the chassis' origin 0.3 m ahead of it), the
  // driver on the left: the car's middle at x 0.37. A car 6 m behind the eye shines the same way
  const eye = new THREE.Vector3(0, 1.1, 0);
  const chassis = new THREE.Object3D();
  chassis.position.set(0.37, 0, -0.3);
  chassis.rotation.y = Math.PI;
  chassis.updateMatrixWorld(true);
  const inCar = chassis.worldToLocal(eye.clone());
  const lights = createNightLights(new THREE.Scene());
  const along = new THREE.Vector3(0, DIR.y, -DIR.z);
  const back = new THREE.Vector3(0, 0, 1);
  const lit = (at: [number, number, number], from = eye, lampAt = new THREE.Vector3(0, 1.0, 6), dir = along, normal = back) =>
    shade(lampAt, dir, INTENSITY, HEADLIGHT_BEAM_DECAY, new THREE.Vector3(...at), normal, false, from).onSurface;
  const bare = { dash: lit([0, 0.75, -0.9]), door: lit([0.8, 0.7, -0.5]) };
  lights.setCabin(chassis, inCar);
  const dark = Math.max(lit([0, 0.75, -0.9]), lit([1.3, 0.7, -0.5]), lit([-0.55, 0.6, -1.3]), lit([0.3, 0.8, -2.6]));
  check("a car close behind does not light the cockpit and the bonnet through the tail", dark < 0.01 && bare.dash > 1 && bare.door > 1, `${dark.toFixed(3)}, was ${bare.dash.toFixed(2)}`);
  const beside = [lit([0, 0.7, -9]), lit([1.9, 0.7, -1]), lit([-0.75, 0.9, -0.6]), lit([0, 0.7, -4])];
  check("...but the car ahead, one alongside and the outside mirrors take it", Math.min(...beside) > 1, beside.map((x) => x.toFixed(2)).join(", "));
  const oncoming = lit([0, 0.8, -0.9], eye, new THREE.Vector3(0, 1.0, -12), new THREE.Vector3(0, DIR.y, DIR.z), new THREE.Vector3(0, 0, -1));
  check("...and a car that faces the player's still shines in", oncoming > 1, oncoming.toFixed(2));
  // From a mirror's own camera, looking back from the side of the car: the same places in the same light
  const mirror = new THREE.Vector3(1.4, 1.0, -0.6);
  check("...the same in a mirror's own view", lit([0, 0.75, -0.9], mirror) < 0.01 && lit([1.9, 0.7, -1], mirror) > 1, "");
  // From outside (setCabin(null): the chase views, the TV cameras, a replay's), nothing is kept off, however near the eye
  lights.setCabin(null);
  const chase = new THREE.Vector3(0, 1.4, 3.2);
  const same = ([[0, 0.7, 2.1], [0.5, 0.9, 1.2], [0, 0.75, -0.9], [0.8, 0.7, -0.5]] as [number, number, number][]).map((at) => lit(at, chase) - lit(at, new THREE.Vector3(0, 40, 90)));
  check("...and from outside the car nothing is darker for being near the camera", same.every((d) => Math.abs(d) < 1e-6) && Math.abs(lit([0, 0.75, -0.9], chase) - bare.dash) < 1e-6, `own tail ${lit([0, 0.7, 2.1], chase).toFixed(2)}`);
  lights.dispose();
}
{
  // The lights node's cache key is in every lit material's: one that moves as a material is built has them all built
  // again, each build moving it once more (the first version of this did: a frame a second)
  check("building a material's light leaves the lights node's cache key alone", keyMoved === 0, keyMoved ? `moved ${keyMoved} times` : "");
}
{
  // With the real lights off (the automatic quality's step), the merged beams of Ultra's own shader: the same limit
  const merged = readFileSync(join(repo, "src/lib/render/webgpu/car-light.ts"), "utf8");
  check("the merged beams that stand in for them have the limit too", merged.includes("lit.addAssign(color.mul(e.div(e.div(BEAM_IRRADIANCE_MAX).add(1.0))));"));
  // What the session hands them: the day's share on every quality, to the real lights as to the merged ones
  const session = readFileSync(join(repo, "src/lib/drive-session.ts"), "utf8");
  check("the session's day share goes to every quality's beams", session.includes("const beamShare = beamDaylightShare(skyConditions.elevationDeg);") && /nightLights\?\.update\([^;]*, realLamps, beamShare\);/.test(session) && /opponentBeams\.update\([^;]*, beamShare\);/.test(session));
  // The lamps' images in the wet road (asphalt-sheen.ts, webgpu/asphalt.ts): the same limit in both shaders
  const wet = [readFileSync(join(repo, "src/lib/render/asphalt-sheen.ts"), "utf8"), readFileSync(join(repo, "src/lib/render/webgpu/asphalt.ts"), "utf8")];
  check("the beams' sheen on the wet road has High's limit", wet[0].includes("max: BEAM_SHEEN_MAX,") && wet[0].includes("lc26Sheen / ( 1.0 + lc26Sheen * ${(1 / BEAM_SHEEN_MAX)") && wet[1].includes("shine.div(shine.div(sheenK.max).add(1.0))"));
  const three = readFileSync(join(repo, "node_modules/three/examples/jsm/tsl/lighting/ClusteredLightsNode.js"), "utf8").replace(/\s+/g, " ");
  const read = three.indexOf("this._getLightData( lightIndex.sub( 1 ) )");
  const handed = three.indexOf("builder.lightsNode.setupDirectLight( builder, this, directPointLight(");
  check("three's clustered loop still reads a light, then hands it over", read > 0 && handed > read);
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
  process.exit(1);
}
console.log("\nThe other cars' headlights on Ultra keep High's shape and limit.");
