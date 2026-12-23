/**
 * Ultra's compute passes go out batched: one command encoder, one compute pass and one submit a frame each for the
 * rain on the glass (webgpu/rain-glass.ts) and the particles (webgpu/gpu-particles.ts), instead of one per pass.
 *
 * three's `renderer.compute(array)` records every node of the array into a single command encoder and a single
 * compute pass and submits once (Renderer.js compute(), WebGPUBackend.js beginCompute/finishCompute), running each
 * node's updateBefore / update / bindings / updateAfter hooks as a single-node call does. A compute pass runs its
 * dispatches one after the other and what one writes the next reads, so the chains keep their meaning.
 *
 * Checked here against the real modules, with a renderer that only records what it was asked to compute:
 *  - the glass's five passes (clear, insert, merge, move, film) are one call a step, the same held array each time
 *  - the particles' inject and update are one call a frame, inject first, and a frame that needs neither dispatches
 *    nothing at all (no spawns, nothing alive), as the separate calls did
 *  - the particles' warm-up builds both pipelines in one call
 *  - three still has the array path, and its backend still opens one encoder and submits once per call
 *
 *   node scripts/verify/run-verify.mjs webgpu-compute-batch
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as THREE from "three";
import { createRainGlass } from "../../src/lib/render/webgpu/rain-glass";
import { createGpuParticles } from "../../src/lib/render/webgpu/gpu-particles";
import { streakLampUniforms } from "../../src/lib/render/rain-fx";
import type { FxUniforms } from "../../src/lib/render/effects-gpu";
import type { GpuParticleSpawn } from "../../src/lib/render/gpu-particles-gpu";

const repo = join(dirname(fileURLToPath(import.meta.url)), "../..");

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

/** A compute node as the recorder sees it: what three would dispatch it with */
interface Pass {
  readonly isComputeNode?: boolean;
  readonly id: number;
  readonly count: number | null;
  readonly dispatchSize: unknown;
}

/** One `compute()` call: the nodes it was handed, and whether they came as an array */
interface Call {
  batched: boolean;
  /** The array three was handed (the same one each time when the module holds it) */
  held: readonly Pass[] | null;
  passes: Pass[];
}

/** Stands in for the WebGPU renderer: records each compute call instead of submitting it */
function recorder() {
  const calls: Call[] = [];
  const take = (nodes: Pass | readonly Pass[]) => {
    const batched = Array.isArray(nodes);
    // Copied: a held array is refilled in place, so what it holds now is not what this call was given
    const passes = (batched ? [...(nodes as readonly Pass[])] : [nodes as Pass]) as Pass[];
    calls.push({ batched, held: batched ? (nodes as readonly Pass[]) : null, passes });
  };
  return {
    /** The calls since the last `since()`, and the slate wiped */
    since: (): Call[] => calls.splice(0),
    renderer: {
      backend: { isWebGPUBackend: true },
      compute: (nodes: Pass | readonly Pass[]) => take(nodes),
      computeAsync: async (nodes: Pass | readonly Pass[]) => take(nodes),
    },
  };
}

const allComputeNodes = (passes: readonly Pass[]) => passes.length > 0 && passes.every((p) => p.isComputeNode === true);
const allDistinct = (passes: readonly Pass[]) => new Set(passes).size === passes.length;
/** three gives a node its id as it is built, so rising ids mean the batch is in the order the file declares them */
const inDeclarationOrder = (passes: readonly Pass[]) => passes.every((p, i) => i === 0 || p.id > passes[i - 1].id);

function theRainOnTheGlass(): void {
  console.log("\n== The rain on the glass: five passes, one dispatch");
  const CAP = 512;
  const rec = recorder();
  const glass = createRainGlass(rec.renderer as never, { capacity: CAP, reversed: { value: 0 }, slopeRange: 1, rMax: 0.0068 });
  check("createRainGlass builds on a WebGPU backend", glass !== null);
  if (!glass) return;
  glass.resize(1.4, 0.7);
  const step = { dt: 1 / 60, rate: 900, sizeScale: 1, ax: 0.4, ay: -7, airMs: 28, wetGain: 0.6, airLoss: 0.4, sweep: null, wear: 0.3 };

  glass.step(rec.renderer as never, step);
  const once = rec.since();
  check("a step is one compute call", once.length === 1, `${once.length} call(s)`);
  const first = once[0];
  check("it is batched (an array, not a single node)", first?.batched === true);
  check("it holds all five passes", first?.passes.length === 5, `${first?.passes.length ?? 0} pass(es)`);
  if (!first || first.passes.length !== 5) return;
  check("every one is a compute node, and all five are different", allComputeNodes(first.passes) && allDistinct(first.passes));
  check(
    "they are in the order the step declares them (clear, insert, merge, move, film)",
    inDeclarationOrder(first.passes),
    first.passes.map((p) => p.id).join(" < ")
  );
  // clear covers the merge grid's cells, insert / merge / move a drop each, film a texel of the film over the glass
  const counts = first.passes.map((p) => p.count);
  check(
    "their counts read clear(grid cells), three over the drops, film(texels)",
    counts[0] !== CAP && counts[1] === CAP && counts[2] === CAP && counts[3] === CAP && counts[4] !== CAP && counts[0] !== counts[4],
    counts.join(", ")
  );
  check(
    "no pass carries a dispatch size of its own (three refuses a size passed with a counted node)",
    first.passes.every((p) => p.dispatchSize === null || p.dispatchSize === undefined)
  );

  glass.step(rec.renderer as never, step);
  glass.step(rec.renderer as never, step);
  const more = rec.since();
  check("every later step is one call too", more.length === 2 && more.every((c) => c.batched && c.passes.length === 5), `${more.length} call(s), ${more.map((c) => c.passes.length).join(" + ")} passes`);
  const heldThroughout = more.every((c) => c.held === first.held);
  check("the array is held, not built each step (three keys the pass's encoder off it)", heldThroughout, heldThroughout ? "the same array" : "a new array each step");
  check("the same five passes, in the same order, every step", more.every((c) => c.passes.every((p, i) => p === first.passes[i])));
  check("three steps: 15 dispatches in 3 submits, where they were 15 submits", more.length + 1 === 3 && first.passes.length === 5);
  glass.dispose();
}

async function theParticles(): Promise<void> {
  console.log("\n== The particles: inject and update, one dispatch");
  const light: FxUniforms = {
    uAmbient: { value: new THREE.Color(0.15, 0.15, 0.15) },
    uLamp: { value: new THREE.Color(0, 0, 0) },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uBeamPos: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
    uBeamDir: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
    uBeamScale: { value: 1 },
    uGlow: { value: new THREE.Color(1, 0.1, 0) },
    uNoise: { value: new THREE.Texture() },
    ...streakLampUniforms(),
  };
  const rec = recorder();
  const fx = createGpuParticles({ light, daylight: { value: 1 }, softEdges: true }, false);
  const spawn: GpuParticleSpawn = {
    x: 0, y: 1, z: 0,
    vx: 0, vy: 2, vz: 0,
    ground: 0, groundSlopeX: 0, groundSlopeZ: 0,
    life: 0.2,
    size0: 0.2, size1: 1,
    alpha: 1,
    spin: 0, spinRate: 0,
    glow: 0, glowFade: 1,
    r: 1, g: 1, b: 1,
    solidLight: 1,
    drag: 2, gravity: 9.81, rise: 0, bounce: 0,
    trail: 0,
    count: 4,
    posJitter: 0.1, velJitter: 0.4, sizeJitter: 0.2,
  };

  // Nothing queued, nothing alive: neither pass has anything to do, and neither did before
  fx.update(rec.renderer, 1 / 60);
  check("nothing queued and nothing alive dispatches nothing at all", rec.since().length === 0);

  // A frame with spawns: both passes, in one call
  fx.spawn("soft", spawn);
  fx.spawn("glow", spawn);
  fx.update(rec.renderer, 1 / 60);
  const spawnFrame = rec.since();
  check("a frame with spawns is one compute call", spawnFrame.length === 1 && spawnFrame[0].batched, `${spawnFrame.length} call(s)`);
  const spawned = spawnFrame[0];
  check("it holds both passes", spawned?.passes.length === 2, `${spawned?.passes.length ?? 0} pass(es)`);
  if (!spawned || spawned.passes.length !== 2) return;
  check("both are compute nodes, and they are two different passes", allComputeNodes(spawned.passes) && allDistinct(spawned.passes));

  // The next frame queues nothing but the particles are still alive, so only the update pass runs: that names it
  fx.update(rec.renderer, 1 / 60);
  const aliveFrame = rec.since();
  check("a frame with no spawns leaves the inject pass out", aliveFrame.length === 1 && aliveFrame[0].passes.length === 1, `${aliveFrame[0]?.passes.length ?? 0} pass(es)`);
  const updatePass = aliveFrame[0]?.passes[0];
  const injectPass = spawned.passes[0];
  check("the pass it keeps is the one the spawn frame ran second", updatePass !== undefined && updatePass === spawned.passes[1]);
  check("so a spawn frame injects first and moves second", injectPass !== updatePass);
  check(
    "inject covers the frame's spawn records and update every slot, so they really are the two passes",
    typeof injectPass.count === "number" && typeof updatePass?.count === "number" && injectPass.count !== updatePass.count,
    `${injectPass.count} vs ${updatePass?.count}`
  );
  const held = aliveFrame[0]?.held !== null && aliveFrame[0]?.held === spawned.held;
  check("the array is held and refilled, not built each frame", held, held ? "the same array" : "a new array each frame");

  // Every particle dies: the frames go quiet again and dispatch nothing
  for (let i = 0; i < 10; i++) fx.update(rec.renderer, 0.1);
  const dying = rec.since();
  check("while they are dying each frame is still one call, the update pass alone", dying.length > 0 && dying.every((c) => c.passes.length === 1 && c.passes[0] === updatePass), `${dying.length} call(s)`);
  fx.update(rec.renderer, 0.1);
  check("once they are all dead a frame dispatches nothing", rec.since().length === 0);

  // A clear runs the update pass alone, to wipe every slot
  fx.clear();
  fx.update(rec.renderer, 1 / 60);
  const cleared = rec.since();
  check("a clear dispatches the update pass alone", cleared.length === 1 && cleared[0].passes.length === 1 && cleared[0].passes[0] === updatePass);

  // The warm-up builds both pipelines in one call
  await fx.warm(rec.renderer);
  const warmed = rec.since();
  check("the warm-up is one computeAsync call, not two", warmed.length === 1, `${warmed.length} call(s)`);
  check(
    "it batches both passes, inject then update",
    warmed[0]?.batched === true && warmed[0].passes.length === 2 && warmed[0].passes[0] === injectPass && warmed[0].passes[1] === updatePass,
    `${warmed[0]?.passes.length ?? 0} pass(es)`
  );
  fx.dispose();
}

function threeStillBatches(): void {
  console.log("\n== three still batches the way the modules assume");
  const rendererFile = join(repo, "node_modules/three/src/renderers/common/Renderer.js");
  const backendFile = join(repo, "node_modules/three/src/renderers/webgpu/WebGPUBackend.js");
  if (!existsSync(rendererFile) || !existsSync(backendFile)) {
    console.log("SKIP  three's source is not in this checkout");
    return;
  }
  const src = readFileSync(rendererFile, "utf8");
  const be = readFileSync(backendFile, "utf8");
  const compute = src.slice(src.indexOf("\tcompute( computeNodes"), src.indexOf("\tasync computeAsync("));
  check("Renderer.compute takes an array of nodes", /const computeList = Array\.isArray\( computeNodes \) \? computeNodes : \[ computeNodes \];/.test(compute));
  check(
    "it opens the group once, walks every node, and closes it once",
    /backend\.beginCompute\( computeNodes \);[\s\S]*for \( const computeNode of computeList \)[\s\S]*backend\.finishCompute\( computeNodes \);/.test(compute)
  );
  for (const hook of ["nodes.updateBeforeForCompute( computeNode );", "nodes.updateForCompute( computeNode );", "bindings.updateForCompute( computeNode );", "nodes.updateAfterForCompute( computeNode );"]) {
    check(`every node still gets its own ${hook.slice(0, hook.indexOf("("))} hook`, compute.includes(hook));
  }
  check("a dispatch size passed to compute() would cover every node of the array, so the modules pass none", /dispatchSize !== null && computeList\.some\(/.test(compute));
  const begin = be.slice(be.indexOf("\tbeginCompute( computeGroup )"), be.indexOf("\tcompute( computeGroup, computeNode"));
  const end = be.slice(be.indexOf("\tfinishCompute( computeGroup )"), be.indexOf("\t_draw( renderObject"));
  check(
    "the backend opens one command encoder and one compute pass a call",
    (begin.match(/createCommandEncoder/g) ?? []).length === 1 && (begin.match(/beginComputePass/g) ?? []).length === 1
  );
  check("and submits once a call", (end.match(/submit\( this\.device/g) ?? []).length === 1);
}

function whatAFrameSubmits(): void {
  console.log("\n== What a heavy-rain Ultra frame submits");
  const read = (file: string) => readFileSync(join(repo, "src/lib/render/webgpu", file), "utf8");
  const glass = read("rain-glass.ts");
  const particles = read("gpu-particles.ts");
  const post = read("post.ts");
  check("rain-glass holds its five passes in one array, in the step's order", /const stepPasses = \[clearPass, insertPass, mergePass, movePass, filmPass\];/.test(glass));
  check("and its step issues exactly one compute call", (glass.match(/gpu\.compute\(/g) ?? []).length === 1 && glass.includes("void gpu.compute(stepPasses);"));
  check("gpu-particles issues exactly one compute call a frame", (particles.match(/gpu\.compute\(/g) ?? []).length === 1 && particles.includes("if (framePasses.length > 0) void gpu.compute(framePasses);"));
  check("and warms both pipelines in one call", (particles.match(/gpu\.computeAsync\(/g) ?? []).length === 1 && particles.includes("await gpu.computeAsync(warmPasses);"));
  check("the auto-exposure meter stays a call of its own (a render pass follows it)", (post.match(/renderer\.compute\(/g) ?? []).length === 1);
  console.log("      heavy rain on Ultra: 8 compute submits a frame before (5 glass + 2 particles + 1 meter), 3 now (1 + 1 + 1)");
}

async function main(): Promise<void> {
  theRainOnTheGlass();
  await theParticles();
  threeStillBatches();
  whatAFrameSubmits();
  console.log(failures.length ? `\n${failures.length} check(s) failed: ${failures.join(", ")}` : "\nAll WebGPU compute batching checks passed.");
  if (failures.length) process.exit(1);
}

void main();
