/**
 * Ultra draws the AI cars' parts where the cars are (src/lib/render/webgpu/static-draws.ts).
 *
 * The opponents' pool (opponent-instanced-pool.ts) writes its parts' instance matrices for every render. three keeps an
 * instanced mesh's matrices in a vertex buffer, or, when the geometry's own attributes and the instances' leave no room
 * for them among WebGPU's eight, in a uniform buffer of the draw (Instance.js `canReferenceInstanceData`). The gate that
 * skips needless refreshes uploaded the vertex buffers alone, so the parts of the second kind (paint, wheels, the far
 * level) stayed where their last full refresh had drawn them while the drivers, the lamps and the shadows drove on.
 *
 * What is checked, with three's own WebGPU renderer and the real pool on a device that only records what it is given:
 * each part's matrices, this frame's and (with velocity) the last one's, are on the GPU when it is drawn, whichever kind
 * of buffer holds them, on every frame of a car that drives; a frame that changes nothing writes no matrices again; and
 * the gate still spares those draws the full refresh.
 *
 * And for a fixed object (the circuit's scenery): one that moved, or whose batch was repacked, and then left the view
 * for a while has its last frame's matrices caught up when it is drawn again, once. It did only when drawn in the very
 * next frame, and a tile of trees drawn again later kept the old ones for good (the resolve dragged sky into them).
 *
 *   node scripts/verify/run-verify.mjs ultra-pool-matrices
 */
import * as THREE from "three/webgpu";
import { mrt, output, velocity } from "three/tsl";
import { OpponentCarPool, type PoolCarValues } from "../../src/lib/render/opponent-instanced-pool";
import { installStaticDraws } from "../../src/lib/render/webgpu/static-draws";
import { dedupeDynamicUploads, mergeUniformUploads } from "../../src/lib/render/webgpu/upload-merge";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(92)} ${detail}`);
  if (!ok) failures.push(name);
};

// --- A device that records -------------------------------------------------------------------------------------------

interface FakeBuffer {
  label: string;
  size: number;
  bytes: Uint8Array;
  getMappedRange(): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}
const flags = () => new Proxy({}, { get: (_t, k) => (typeof k === "string" ? 1 : undefined) });
Object.assign(globalThis, { GPUBufferUsage: flags(), GPUShaderStage: { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 }, GPUTextureUsage: flags(), GPUMapMode: flags(), GPUColorWrite: flags(), GPURenderBundleEncoder: class {} });
(globalThis as { self?: unknown }).self ??= globalThis;
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;
(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame ??= () => {};

/** Anything the device makes that nothing here reads: every call on it returns another */
function blank(label = ""): unknown {
  const target = () => {};
  return new Proxy(target, {
    get: (_t, k) => (k === "then" || typeof k === "symbol" ? undefined : k === "label" ? label : k === "width" || k === "height" ? 64 : blank(label)),
    set: () => true,
    apply: () => blank(label),
  });
}
/** The pool's first room for a part (opponent-instanced-pool.ts): a uniform buffer of matrices has as many */
const CAPACITY = 16;
/** Uniform buffers of matrices written since the last reset */
let matricesWritten = 0;
const queue = {
  writeBuffer(buffer: FakeBuffer, offset: number, data: ArrayBuffer | ArrayBufferView, start = 0, size?: number) {
    const view = ArrayBuffer.isView(data) ? data : new Uint8Array(data);
    const unit = (view as { BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1;
    const from = view.byteOffset + start * unit;
    const length = size !== undefined ? size * unit : view.byteLength - start * unit;
    buffer.bytes.set(new Uint8Array(view.buffer, from, length), offset);
    if (buffer.label.startsWith("bindingBuffer") && length === CAPACITY * 64) matricesWritten++;
  },
  submit() {},
  writeTexture() {},
  copyExternalImageToTexture() {},
  onSubmittedWorkDone: async () => {},
};
const device = new Proxy(
  {
    features: new Set(["core-features-and-limits"]),
    limits: new Proxy({ maxUniformBufferBindingSize: 65536 } as Record<string, number>, { get: (t, k) => t[k as string] ?? 65536 }),
    lost: new Promise(() => {}),
    queue,
    pushErrorScope() {},
    popErrorScope: async () => null,
    createBuffer({ label, size }: { label: string; size: number }): FakeBuffer {
      const bytes = new Uint8Array(size);
      return { label: label ?? "", size, bytes, getMappedRange: () => bytes.buffer as ArrayBuffer, unmap() {}, destroy() {} };
    },
  } as Record<string, unknown>,
  { get: (t, k) => (k in t ? t[k as string] : k === "then" || typeof k === "symbol" ? undefined : blank(String(k))), set: (t, k, v) => ((t[k as string] = v), true) }
);
const canvas = { width: 64, height: 64, style: {}, addEventListener() {}, removeEventListener() {}, getContext: () => blank("context") };

// --- A field of cars over it ----------------------------------------------------------------------------------------

/** A part's geometry, `more` attributes above position, normal and uv (a car's paint has a colour, a second uv...) */
function part(more: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 1, 1);
  const n = g.attributes.position.count;
  if (more > 0) g.setAttribute("uv1", new THREE.BufferAttribute(new Float32Array(n * 2), 2));
  if (more > 1) g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  return g;
}
const PARTS = [
  { name: "few attributes: a vertex buffer", geometry: part(0) },
  { name: "more attributes: a uniform buffer", geometry: part(2) },
];
const VALUES: PoolCarValues = { grime: new THREE.Vector4(0.3, 0, 0.1, 0.4) as never, plane: new THREE.Vector4(0, 1, 0, 0.02) as never, lamp: null };

interface RenderObjectLike {
  object: THREE.InstancedMesh;
  getBindings(): { bindings: { isNodeUniformBuffer?: boolean; groupNode?: { shared?: boolean }; buffer: Float32Array }[] }[];
  getAttributes(): object[];
}
interface Drawn {
  part: string;
  kind: "vertex" | "uniform" | "none";
  /** The matrices the GPU held at the draw were the pool's */
  current: boolean;
  /** (velocity, in a uniform buffer) the last frame's matrices it held were the last frame's */
  previous: boolean | null;
}

async function run(withVelocity: boolean): Promise<void> {
  console.log(`\n== ${withVelocity ? "The view on Ultra (it writes velocity)" : "A mirror's view (no velocity)"}`);
  const renderer = new THREE.WebGPURenderer({ canvas: canvas as never, device: device as never, context: blank("context") as never } as never);
  await renderer.init();
  mergeUniformUploads(renderer);
  dedupeDynamicUploads(renderer);
  const gate = installStaticDraws(renderer);
  check("the gate installs on three's renderer", gate !== null);
  if (!gate) return;

  const scene = new THREE.Scene();
  const cars = [-20, -30, -40].map((z) => {
    const root = new THREE.Group();
    for (const p of PARTS) {
      const mesh = new THREE.Mesh(p.geometry, new THREE.MeshBasicMaterial());
      mesh.material.name = p.name;
      root.add(mesh);
    }
    root.position.z = z;
    scene.add(root);
    return root;
  });
  // (one material a part, shared by the cars, as a car's template gives them)
  for (const car of cars) car.children.forEach((m, i) => ((m as THREE.Mesh).material = (cars[0].children[i] as THREE.Mesh).material));
  const pool = new OpponentCarPool();
  pool.setFarPixels(0, 0);
  scene.add(pool.group as never);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  camera.position.set(0, 1, 0);
  camera.updateMatrixWorld(true);
  scene.onBeforeRender = () => pool.draw(camera as never);

  const backend = (renderer as unknown as { backend: { draw(ro: RenderObjectLike, info: unknown): void; get(o: object): { buffer?: FakeBuffer } } }).backend;
  let drawn: Drawn[] = [];
  /** Each part's matrices at its last draw */
  const last = new Map<string, Float32Array>();
  const draw = backend.draw.bind(backend);
  backend.draw = (ro, info) => {
    const mesh = ro.object;
    if (mesh.name === "OpponentPoolPart") {
      const want = (mesh.instanceMatrix.array as Float32Array).subarray(0, mesh.count * 16);
      const buffers = ro.getBindings().flatMap((g) => g.bindings).filter((b) => b.isNodeUniformBuffer && b.groupNode?.shared !== true);
      const own = buffers.filter((b) => b.buffer === mesh.instanceMatrix.array);
      const gpu = own.length > 0 ? backend.get(own[0]).buffer : ro.getAttributes().some((a) => a === mesh.instanceMatrix || (a as { data?: object }).data === mesh.instanceMatrix) ? backend.get(mesh.instanceMatrix).buffer : undefined;
      const held = gpu ? new Float32Array(gpu.bytes.buffer, 0, want.length) : null;
      const name = (mesh.material as THREE.Material).name;
      const before = last.get(name);
      const prior = buffers.find((b) => b.buffer !== mesh.instanceMatrix.array && b.buffer.length === mesh.instanceMatrix.array.length);
      const priorHeld = prior ? new Float32Array(backend.get(prior).buffer!.bytes.buffer, 0, want.length) : null;
      last.set(name, want.slice());
      drawn.push({ part: name, previous: priorHeld && before ? before.every((v, i) => v === priorHeld[i]) : null, kind: own.length > 0 ? "uniform" : gpu ? "vertex" : "none", current: held !== null && want.every((v, i) => v === held[i]) });
    }
    draw(ro, info);
  };

  const target = new THREE.RenderTarget(64, 64, { count: withVelocity ? 2 : 1 });
  if (withVelocity) {
    target.textures[0].name = "output";
    target.textures[1].name = "velocity";
    renderer.setMRT(mrt({ output, velocity }));
  }
  const frame = (step: number): Drawn[] => {
    for (const car of cars) car.position.z -= step;
    scene.updateMatrixWorld(true);
    pool.begin();
    for (const car of cars) pool.add(car as never, VALUES, 0);
    drawn = [];
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
    return drawn;
  };

  // (the first frames build the draws and refresh them in full: velocity's matrices catch up)
  const settled = [frame(0), frame(0), frame(0), frame(0)][3];
  const kindOf = (name: string) => settled.find((d) => d.part === name)?.kind ?? "none";
  check("both parts are drawn from the pool", settled.length === PARTS.length, settled.map((d) => d.kind).join(", "));
  check("three has the matrices of the part with few attributes in a vertex buffer", kindOf(PARTS[0].name) === "vertex", kindOf(PARTS[0].name));
  check("three has the matrices of the part with more attributes in a uniform buffer", kindOf(PARTS[1].name) === "uniform", kindOf(PARTS[1].name));

  gate.reset();
  const driving = Array.from({ length: 12 }, () => frame(1.5));
  for (const p of PARTS) {
    const of = driving.flat().filter((d) => d.part === p.name);
    const late = of.filter((d) => !d.current).length;
    check(`a car that drives has its parts with it (${p.name})`, of.length === 12 && late === 0, `${late} of ${of.length} draws with old matrices`);
  }
  if (withVelocity) {
    const of = driving.flat().filter((d) => d.part === PARTS[1].name);
    const late = of.filter((d) => d.previous !== true).length;
    check("and velocity has where they were a frame ago (more attributes: a uniform buffer)", late === 0, `${late} of ${of.length} draws`);
  }
  check("the gate spares those draws the full refresh", gate.full + gate.passed === 0 && gate.shared + gate.lights > 0, `${gate.full} full, ${gate.passed} left to three, ${gate.shared} shared, ${gate.lights} light`);

  frame(0);
  frame(0);
  matricesWritten = 0;
  const still = frame(0);
  check("cars that stand upload no uniform buffer of matrices again", still.every((d) => d.current) && matricesWritten === 0, `${matricesWritten} uploads`);
  matricesWritten = 0;
  frame(1.5);
  check("cars that drive upload one for each part's matrices, and one for the last frame's with velocity", matricesWritten >= 1 && matricesWritten <= (withVelocity ? 2 : 1), `${matricesWritten} uploads`);
  renderer.setMRT(null);
}

/** A fixed object that changes, is out of view for 30 frames and comes back, with velocity */
async function outOfView(kind: "moved" | "repacked"): Promise<void> {
  console.log(`\n== A fixed ${kind === "moved" ? "object that moved" : "batch that was repacked"}, then out of view`);
  const renderer = new THREE.WebGPURenderer({ canvas: canvas as never, device: device as never, context: blank("context") as never } as never);
  await renderer.init();
  mergeUniformUploads(renderer);
  dedupeDynamicUploads(renderer);
  const gate = installStaticDraws(renderer)!;
  const scene = new THREE.Scene();
  const material = new THREE.MeshBasicMaterial();
  const batch = kind === "repacked" ? new THREE.InstancedMesh(part(0), material, CAPACITY) : null;
  const mesh: THREE.Mesh = batch ?? new THREE.Mesh(part(0), material);
  const at = new THREE.Matrix4().makeTranslation(0, 0, -20);
  if (batch) for (let i = 0; i < CAPACITY; i++) batch.setMatrixAt(i, at);
  else mesh.position.z = -20;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  scene.add(mesh);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 500);
  camera.updateMatrixWorld(true);

  type Binding = { isNodeUniformBuffer?: boolean; groupNode?: { shared?: boolean }; buffer: Float32Array; uniforms?: { offset: number; nodeUniform?: { node?: unknown } }[] };
  const backend = (renderer as unknown as { backend: { draw(ro: { object: unknown; getBindings(): { bindings: Binding[] }[]; getAttributes(): { data?: object }[] }, info: unknown): void; get(o: object): { buffer: FakeBuffer } } }).backend;
  /** The last frame's matrix as the GPU held it at the draw (the object's, or its batch's first instance) */
  let previousZ = NaN;
  const draw = backend.draw.bind(backend);
  backend.draw = (ro, info) => {
    if (ro.object === mesh) {
      const bindings = ro.getBindings().flatMap((g) => g.bindings).filter((b) => b.groupNode?.shared !== true);
      let held: number | undefined;
      if (batch) {
        // (three keeps them in a vertex buffer, or in a uniform buffer of the draw when the attributes leave no room)
        const own = batch.instanceMatrix;
        const prior = bindings.find((b) => b.isNodeUniformBuffer && b.buffer !== own.array && b.buffer.length === own.array.length);
        const attribute = ro
          .getAttributes()
          .map((a) => (a.data ?? a) as { array: ArrayLike<number> })
          .find((a) => a !== (own as unknown) && a.array.length === own.array.length);
        const buffer = prior ? backend.get(prior).buffer : attribute ? backend.get(attribute).buffer : undefined;
        if (buffer) held = new Float32Array(buffer.bytes.buffer)[14];
      } else {
        const last = (velocity as unknown as { previousModelWorldMatrix: unknown }).previousModelWorldMatrix;
        for (const b of bindings) for (const u of b.uniforms ?? []) if (u.nodeUniform?.node === last) held = new Float32Array(backend.get(b).buffer.bytes.buffer)[u.offset + 14];
      }
      previousZ = held ?? NaN;
    }
    draw(ro, info);
  };

  const target = new THREE.RenderTarget(64, 64, { count: 2 });
  target.textures[0].name = "output";
  target.textures[1].name = "velocity";
  renderer.setMRT(mrt({ output, velocity }));
  const frame = (seen = true): void => {
    mesh.visible = seen;
    scene.updateMatrixWorld(true);
    previousZ = NaN;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
  };
  for (let i = 0; i < 4; i++) frame();
  check("the GPU holds where it was a frame ago", previousZ === -20, `${previousZ}`);
  at.makeTranslation(0, 0, -30);
  if (batch) {
    for (let i = 0; i < CAPACITY; i++) batch.setMatrixAt(i, at);
    batch.instanceMatrix.needsUpdate = true;
  } else {
    mesh.position.z = -30;
    mesh.updateMatrix();
  }
  frame();
  for (let i = 0; i < 30; i++) frame(false);
  frame();
  check("drawn again 30 frames later, its last frame's place is where it stands", previousZ === -30, `${previousZ}`);
  gate.reset();
  for (let i = 0; i < 5; i++) frame();
  check("and it takes no further full refresh for that", gate.full === 0 && previousZ === -30, `${gate.full} full`);
  renderer.setMRT(null);
}

async function main() {
  await run(false);
  await run(true);
  await outOfView("moved");
  await outOfView("repacked");
  if (failures.length > 0) {
    console.error(`\n${failures.length} check(s) failed:\n  ${failures.join("\n  ")}`);
    process.exit(1);
  }
  console.log("\nAll checks passed");
}
void main();
