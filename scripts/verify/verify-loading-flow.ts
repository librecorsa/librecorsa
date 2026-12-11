/**
 * The loading's end without a key to press, and its draws ahead of the links:
 *  - first-input-unlock.ts: the sound starts at once where the page has had a user gesture (canUnlockNow), else with
 *    the first key, click, tap or controller button anywhere (armFirstInputUnlock): modifiers, key repeats, a mouse's
 *    release and a finger's press left alone (the browser's gesture comes with a mouse's press and a finger's release);
 *    listening ends once an input carried the gesture (a pad press that did not keeps it listening); a tap also goes
 *    full screen, after the unlock; nothing while a GPU notice is up; the disarm removes every listener and the poll;
 *  - asset-progress.ts: the shaders step's count of work (shaderWork) shown while set, cleared by done() and reset();
 *  - compile-slices.ts pipelinesBesideLinks: a material is drawn ahead only once all its programs report linked and it
 *    has not changed since its compile, each once, its programs' first uses done before any draw of the round, every
 *    other draw skipped, the materials' visibility, the renderer's draw call and the shadow maps' update put back; it
 *    returns once every program is linked (nothing drawn if they all are at the start), or when stopped; after slow
 *    rounds (a first visit's pipelines being built) it goes on past the links until every material is drawn.
 *
 *   node scripts/verify/run-verify.mjs loading-flow
 */
import * as THREE from "three";
import { armFirstInputUnlock, type ActivationState } from "../../src/lib/audio/first-input-unlock";
import { pipelinesBesideLinks } from "../../src/lib/render/compile-slices";

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(84)} ${detail}`);
  if (!ok) failures.push(name);
};

// Node has no frames: a timer stands in. The fake links' clock is counted in frames and fences, not milliseconds, so a
// busy machine's timers change nothing
let clock = 0;
const g = globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number };
g.requestAnimationFrame = (cb: () => void) =>
  setTimeout(() => {
    clock++;
    cb();
  }, 0) as unknown as number;

// ---- first-input-unlock ------------------------------------------------------------------------------------------

const key = (k: string, repeat = false) => Object.assign(new Event("keydown"), { key: k, repeat });
const pointer = (type: "pointerdown" | "pointerup", pointerType: string) => Object.assign(new Event(type), { pointerType });

function harness(activationNow: () => ActivationState | null, extra: { ignore?: () => boolean } = {}) {
  const target = new EventTarget();
  const log: string[] = [];
  let frameCb: (() => void) | null = null;
  let cancelled = 0;
  let pads: { buttons: { pressed: boolean }[] }[] = [];
  let prev = false;
  const disarm = armFirstInputUnlock({
    target,
    unlock: () => log.push("unlock"),
    onTap: () => log.push("tap"),
    onUnlocked: () => log.push("unlocked"),
    activation: activationNow,
    ignore: extra.ignore,
    pads: () => pads,
    padPressed: (list) => {
      const now = list.some((p) => p.buttons.some((b) => b.pressed));
      const fresh = now && !prev;
      prev = now;
      return fresh;
    },
    requestFrame: (cb) => {
      frameCb = cb;
      return 7;
    },
    cancelFrame: () => {
      cancelled++;
      frameCb = null;
    },
  });
  return {
    target,
    log,
    disarm,
    frame: () => frameCb?.(),
    setPads: (p: typeof pads) => (pads = p),
    cancelled: () => cancelled,
  };
}

{
  let active = false;
  const h = harness(() => ({ hasBeenActive: active, isActive: active }));
  h.target.dispatchEvent(key("Shift"));
  h.target.dispatchEvent(key("a", true));
  check("a modifier key or a key repeat is not the press", h.log.length === 0, h.log.join(","));
  h.target.dispatchEvent(pointer("pointerup", "mouse"));
  h.target.dispatchEvent(pointer("pointerdown", "touch"));
  check("a mouse's release and a finger's press are not the gesture", h.log.length === 0, h.log.join(","));
  // A pad press the browser did not count as a gesture: tried, still listening
  h.setPads([{ buttons: [{ pressed: true }] }]);
  h.frame();
  check("a controller button tries the unlock", h.log.join(",") === "unlock", h.log.join(","));
  check("...and listening goes on when it carried no gesture", !h.log.includes("unlocked"));
  active = true;
  h.target.dispatchEvent(key("Enter"));
  check("the next key with a gesture unlocks and stops listening", h.log.join(",") === "unlock,unlock,unlocked", h.log.join(","));
  check("...its pad poll cancelled", h.cancelled() === 1);
  h.target.dispatchEvent(key("b"));
  h.target.dispatchEvent(pointer("pointerdown", "mouse"));
  check("nothing more after that", h.log.length === 3, h.log.join(","));
}
{
  const h = harness(() => ({ hasBeenActive: true, isActive: true }));
  h.target.dispatchEvent(pointer("pointerup", "touch"));
  check("a tap unlocks, then goes full screen (in that order), once", h.log.join(",") === "unlock,tap,unlocked", h.log.join(","));
}
{
  const h = harness(() => ({ hasBeenActive: true, isActive: true }));
  h.target.dispatchEvent(pointer("pointerdown", "mouse"));
  check("a mouse press unlocks (no full screen)", h.log.join(",") === "unlock,unlocked", h.log.join(","));
}
{
  const h = harness(() => null);
  h.target.dispatchEvent(key("x"));
  check("a browser that cannot tell: the first input counts as the gesture", h.log.join(",") === "unlock,unlocked", h.log.join(","));
}
{
  const h = harness(() => null);
  h.setPads([{ buttons: [{ pressed: true }] }]);
  h.frame();
  check("...but a controller button there tries the unlock and listening goes on", h.log.join(",") === "unlock" && h.cancelled() === 0, h.log.join(","));
  h.target.dispatchEvent(key("x"));
  check("...until the next key", h.log.join(",") === "unlock,unlock,unlocked" && h.cancelled() === 1, h.log.join(","));
}
{
  let notice = true;
  const h = harness(() => ({ hasBeenActive: true, isActive: true }), { ignore: () => notice });
  h.target.dispatchEvent(key("x"));
  check("nothing while a GPU notice is up", h.log.length === 0, h.log.join(","));
  notice = false;
  h.target.dispatchEvent(key("x"));
  check("...and the first input after it unlocks", h.log.join(",") === "unlock,unlocked", h.log.join(","));
}
{
  const h = harness(() => ({ hasBeenActive: false, isActive: false }));
  h.disarm();
  h.target.dispatchEvent(key("x"));
  h.frame();
  check("the disarm removes the listeners and the poll", h.log.length === 0 && h.cancelled() === 1, h.log.join(","));
}

// ---- pipelinesBesideLinks ----------------------------------------------------------------------------------------

interface FakeProgram {
  id: string;
  /** Linked this many frames and fences after the world was made */
  linkedAfter: number;
  firstUsed: boolean;
  isReady(): boolean;
  getUniforms(): unknown;
}

function fakeWorld(linkPolls: Record<string, number>, opts: { changed?: string[]; drawMakesProgram?: boolean } = {}) {
  const events: string[] = [];
  const t0 = clock;
  const programs = new Map<string, FakeProgram>();
  for (const [id, at] of Object.entries(linkPolls)) {
    programs.set(id, {
      id,
      linkedAfter: at,
      firstUsed: false,
      isReady() {
        return clock - t0 >= this.linkedAfter;
      },
      getUniforms() {
        if (!this.firstUsed) events.push(`use:${this.id}`);
        this.firstUsed = true;
        return {};
      },
    });
  }
  const scene = new THREE.Scene();
  const materials: Record<string, THREE.MeshBasicMaterial> = {};
  const props = new Map<object, Record<string, unknown>>();
  const info = { programs: [...programs.values()] as unknown[] };
  for (const id of Object.keys(linkPolls)) {
    const m = new THREE.MeshBasicMaterial();
    m.name = id;
    materials[id] = m;
    const p = programs.get(id)!;
    props.set(m, { currentProgram: p, programs: new Map([[id, p]]) });
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
  }
  // One material sharing two programs (two objects' variants): drawn once both are linked
  if (linkPolls.a !== undefined && linkPolls.b !== undefined) {
    const m = new THREE.MeshBasicMaterial();
    m.name = "ab";
    materials.ab = m;
    props.set(m, { currentProgram: programs.get("a"), programs: new Map([["a", programs.get("a")!], ["b", programs.get("b")!]]) });
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
  }
  const hidden = new THREE.MeshBasicMaterial({ visible: false });
  hidden.name = "hidden";
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(), hidden));
  const renderer = {
    properties: { get: (o: object) => (props.get(o) ?? (props.set(o, {}), props.get(o)!)) },
    info,
    shadowMap: { autoUpdate: true, needsUpdate: false, enabled: true },
    initTexture: () => {},
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    renderBufferDirect(_c: unknown, _s: unknown, _g: unknown, m: THREE.Material) {
      events.push(`draw:${m.name}`);
      if (opts.drawMakesProgram) info.programs.push({});
    },
  };
  // A view draws every shown object's material through the renderer's call (as three's render does), with a
  // background's own material on the way (never compiled: always skipped)
  const background = new THREE.MeshBasicMaterial();
  background.name = "background";
  const view = () => {
    if (renderer.shadowMap.autoUpdate) events.push("shadow-maps-drawn");
    renderer.renderBufferDirect(null, null, null, background);
    scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m && m.visible) renderer.renderBufferDirect(null, null, null, m);
    });
  };
  // A material changed after its compile (needsUpdate, from the first round on): its draw could make a program, so it
  // is never drawn ahead
  const gpuDone = () => {
    for (const id of opts.changed ?? []) materials[id].needsUpdate = true;
    events.push("fence");
    clock++;
    return new Promise<void>((resolve) => setTimeout(resolve, 5));
  };
  return { renderer, scene, programs: [...programs.values()], materials, events, view, gpuDone, hidden };
}

async function run() {
  {
    const w = fakeWorld({ a: 0, b: 0, c: 0 });
    const res = await pipelinesBesideLinks(w.renderer as unknown as THREE.WebGLRenderer, {
      programs: w.programs,
      root: w.scene,
      views: [w.view],
      gpuDone: w.gpuDone,
      stop: () => false,
    });
    check("every program linked at the start (a warm load): nothing drawn ahead", res.rounds === 0 && !w.events.some((e) => e.startsWith("draw")), w.events.join(" "));
  }
  {
    // a links at once, b and d a little later, c last
    const w = fakeWorld({ a: 0, b: 1, c: 4, d: 2 }, { changed: ["d"] });
    const orig = w.renderer.renderBufferDirect;
    const progress: string[] = [];
    const res = await pipelinesBesideLinks(w.renderer as unknown as THREE.WebGLRenderer, {
      programs: w.programs,
      root: w.scene,
      views: [w.view, w.view],
      gpuDone: w.gpuDone,
      stop: () => false,
      progress: (linked, total, drawn) => progress.push(`${linked}/${total}:${drawn}`),
    });
    const draws = w.events.filter((e) => e.startsWith("draw:"));
    check("a material is drawn ahead once its programs are linked, in each view", draws.filter((e) => e === "draw:a").length === 2, draws.join(" "));
    check("a material with an unlinked program is not drawn while it links", w.events.indexOf("draw:b") > w.events.indexOf("fence"), w.events.join(" "));
    check("a material sharing programs waits for all of them", draws.includes("draw:ab") && w.events.indexOf("draw:ab") > w.events.indexOf("fence"), draws.join(" "));
    check("a material changed since its compile is never drawn ahead", !draws.includes("draw:d"), draws.join(" "));
    check("other draws on the way (a background, hidden materials) are skipped", !draws.includes("draw:background") && !draws.includes("draw:hidden"), draws.join(" "));
    check("the shadow maps are not drawn by the draws ahead", !w.events.includes("shadow-maps-drawn"));
    // Each round's first uses come before its draws
    const firstDraw = (id: string) => w.events.indexOf(`draw:${id}`);
    check("each program's first use comes before its material's draw", ["a", "b"].every((id) => w.events.indexOf(`use:${id}`) >= 0 && w.events.indexOf(`use:${id}`) < firstDraw(id)), w.events.join(" "));
    check("returns once every program is linked", w.programs.every((p) => p.isReady()) && res.drawn >= 3, `drawn ${res.drawn}, rounds ${res.rounds}`);
    check("the materials' visibility is put back", Object.values(w.materials).every((m) => m.visible) && w.hidden.visible === false);
    check("the renderer's draw call and the shadow maps' update are put back", w.renderer.renderBufferDirect === orig && w.renderer.shadowMap.autoUpdate === true);
    check("progress counts the programs linked of the total", progress[0]?.startsWith("1/") && progress.at(-1) === `4/4:${res.drawn}`, progress.join(" "));
    check("no program made by the draws", res.madeByDraws === 0);
  }
  {
    // A first visit: rounds slower than the threshold per material while linking, so it goes on to every material
    const w = fakeWorld({ a: 0, b: 2, c: 0, d: 0, e: 0 });
    let linkedEarly = false;
    const res = await pipelinesBesideLinks(w.renderer as unknown as THREE.WebGLRenderer, {
      programs: w.programs,
      root: w.scene,
      views: [w.view],
      gpuDone: w.gpuDone,
      stop: () => false,
      roundMs: 1,
      drainSlowerThanMs: 0.5,
      progress: (linked, total, drawn, materials) => {
        if (linked === total && drawn < materials) linkedEarly = true;
      },
    });
    const drawnIds = new Set(w.events.filter((e) => e.startsWith("draw:")).map((e) => e.slice(5)));
    check("slow rounds (a first visit): every material drawn ahead, past the links", ["a", "b", "c", "d", "e", "ab"].every((id) => drawnIds.has(id)) && res.drawnAfterLinks > 0, `${[...drawnIds].join(" ")}; after links ${res.drawnAfterLinks}`);
    check("...its progress counts the materials drawn after the links", linkedEarly);
  }
  {
    const w = fakeWorld({ a: 0, b: 2, c: 0, d: 0, e: 0 });
    const res = await pipelinesBesideLinks(w.renderer as unknown as THREE.WebGLRenderer, {
      programs: w.programs,
      root: w.scene,
      views: [w.view],
      gpuDone: w.gpuDone,
      stop: () => false,
      drainSlowerThanMs: 60_000,
    });
    check("fast rounds (pipelines cached): returns once linked, the rest left to the warm-up", res.drawnAfterLinks === 0 && res.linkedMs >= 0, `after links ${res.drawnAfterLinks}`);
  }
  {
    const w = fakeWorld({ a: 0, b: 1e9 }, { drawMakesProgram: true });
    let stopAfter = 3;
    const res = await pipelinesBesideLinks(w.renderer as unknown as THREE.WebGLRenderer, {
      programs: w.programs,
      root: w.scene,
      views: [w.view],
      gpuDone: w.gpuDone,
      stop: () => --stopAfter < 0,
      maxMs: 5000,
    });
    check("stops when told to, links still running", !w.programs[1].isReady() && res.rounds >= 1, `rounds ${res.rounds}`);
    check("a program a draw made is counted", res.madeByDraws >= 1, String(res.madeByDraws));
  }
  if (failures.length) {
    console.log(`\n${failures.length} check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll loading-flow checks passed.");
}

void run();
