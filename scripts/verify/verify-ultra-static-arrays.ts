/**
 * Ultra draws what a uniform array holds now, not what it held at the first draw (src/lib/render/webgpu/static-draws.ts).
 *
 * three reads a `uniformArray` from its vectors every render and uploads it with a full refresh, with nothing to say it
 * changed. The gate that skips needless refreshes for draws that stand still (the circuit, the post chain's quads) did
 * not know that: an array of the object's own went up once. The wheels' wakes in the road's puddles are such arrays, and
 * so are the lights of the beams in the air.
 *
 * With three's own WebGPU renderer on a device that only records what it is given (scripts/lib/fake-webgpu.ts).
 *
 *   node scripts/verify/run-verify.mjs ultra-static-arrays
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three/webgpu";
import { renderGroup, uniform, uniformArray, vec4 } from "three/tsl";
import { installStaticDraws } from "../../src/lib/render/webgpu/static-draws";
import { dedupeDynamicUploads, mergeUniformUploads } from "../../src/lib/render/webgpu/upload-merge";
import { blank, canvas, device, type FakeBuffer } from "../lib/fake-webgpu";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");
const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failures.push(name);
};

interface RenderObjectLike {
  object: THREE.Object3D;
  getBindings(): { bindings: { isNodeUniformBuffer?: boolean; nodeUniform?: { array?: unknown } }[] }[];
}
type Value = THREE.Vector4[];

async function main() {
  const renderer = new THREE.WebGPURenderer({ canvas: canvas as never, device: device as never, context: blank("context") as never } as never);
  await renderer.init();
  mergeUniformUploads(renderer);
  dedupeDynamicUploads(renderer);
  const gate = installStaticDraws(renderer);
  check("the gate installs on three's renderer", gate !== null);
  if (!gate) return;

  /** What the GPU held of each array when its object was drawn, by the object's name */
  const held = new Map<string, number[]>();
  const backend = (renderer as unknown as { backend: { draw(ro: RenderObjectLike, info: unknown): void; get(o: object): { buffer?: FakeBuffer } } }).backend;
  const draw = backend.draw.bind(backend);
  backend.draw = (ro, info) => {
    for (const b of ro.getBindings().flatMap((g) => g.bindings)) {
      if (b.isNodeUniformBuffer && b.nodeUniform?.array) held.set(ro.object.name, [...new Float32Array(backend.get(b).buffer!.bytes.buffer, 0, 4)]);
    }
    draw(ro, info);
  };

  /** A material lit by the first of `value` and by `level` */
  const material = (value: Value, level: unknown, shared: boolean): THREE.MeshBasicNodeMaterial => {
    const m = new THREE.MeshBasicNodeMaterial();
    const array = uniformArray(value, "vec4");
    if (shared) (array as unknown as { setGroup(g: unknown): void }).setGroup(renderGroup);
    m.colorNode = vec4((array.element(0) as unknown as { mul(x: unknown): THREE.Node }).mul(level) as never);
    return m;
  };
  const level = uniform(1);
  const scene = new THREE.Scene();
  const values: Record<string, Value> = {};
  for (const [name, shared] of [["own", false], ["shared", true]] as const) {
    values[name] = [new THREE.Vector4(), new THREE.Vector4()];
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material(values[name], level, shared));
    mesh.name = name;
    mesh.position.z = -5;
    mesh.updateMatrixWorld(true);
    // (as freezeStaticTransforms leaves the circuit)
    mesh.matrixAutoUpdate = false;
    scene.add(mesh);
  }
  values.quad = [new THREE.Vector4(), new THREE.Vector4()];
  const quad = new THREE.QuadMesh(material(values.quad, level, false));
  quad.name = "quad";
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
  const target = new THREE.RenderTarget(64, 64);
  const frame = (x: number, l: number): Record<string, number> => {
    level.value = l;
    for (const v of Object.values(values)) v[0].set(x, 2 * x, 0, 1);
    held.clear();
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    quad.render(renderer as never);
    (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
    return Object.fromEntries([...held].map(([k, v]) => [k, v[0]]));
  };

  for (let i = 0; i < 4; i++) frame(0, 1);
  gate.reset();
  const late: Record<string, number> = { own: 0, shared: 0, quad: 0 };
  // Alone, and with another uniform of the draw changing beside it (the road's clock does, in the rain)
  for (let i = 1; i <= 12; i++) {
    const seen = frame(i, i % 3 === 0 ? 1 + i : 1);
    for (const name of Object.keys(late)) if (seen[name] !== i) late[name]++;
  }
  check("a part of the circuit draws its own array as it is now", late.own === 0, `${late.own} of 12 draws with an old one`);
  check("a post pass draws its own array as it is now", late.quad === 0, `${late.quad} of 12 draws with an old one`);
  check("a part of the circuit draws an array of the render's as it is now", late.shared === 0, `${late.shared} of 12 draws with an old one`);
  check("...without a full refresh", (gate.reasons["three: ineligible"] ?? 0) === 24 && gate.full === 0, JSON.stringify(gate.reasons));

  // The road's wakes are of that kind: the road is drawn in many parts, each spared its refresh
  const road = readFileSync(join(repo, "src/lib/render/webgpu/asphalt.ts"), "utf8");
  const arrays = [...road.matchAll(/uniformArray\([^)]*\)(\.setGroup\(renderGroup\))?/g)];
  check("the wheels' wakes in the road's puddles are the render's", arrays.length === 2 && arrays.every((a) => a[1]), `${arrays.filter((a) => a[1]).length} of ${arrays.length} arrays`);

  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nAll checks passed");
}
void main();
