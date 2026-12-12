/**
 * The headset (src/lib/vr): in an emulated Quest 3 the view was black, as a Quest player reported (Reddit, 25 Nov 2026),
 * partly because three's headset views kept the standard depth range under the game's reversed depth buffer. This
 * checks the conversion against three's
 * own reversed projection (finite and infinite far planes, off-centre eyes) and that culling still keeps what is in
 * front; the hand controllers laid out as a standard pad; the headset's own pause / resume / recentre / leave buttons;
 * the headset detection that gives a Quest the phone graphics; and the HUD's start lights and lap text.
 *
 * A PC headset showed Chrome's "This page isn't responding" (1 Dec 2026): the scene's programs for the eye buffers
 * compiled in the first headset frame. Also checked: the wait on programs compiling in the background, the panel shown
 * meanwhile, and three kept off the projection-layer path on a PC.
 *
 *   npx tsx scripts/verify/verify-vr.ts
 */
import * as THREE from "three";
import { toReversedDepth } from "../../src/lib/vr/reversed-depth";
import { HeadsetButtons, PAUSE_HOLD_MS, XR_PAD_ID, XrPadMapper, headsetTookPress, type XrHandSource } from "../../src/lib/vr/xr-pad";
import { compileOrder, HEADSET_SHADERS_MAX_WAIT_MS, HeadsetShaderPrep, IN_FLIGHT, type PendingProgram } from "../../src/lib/vr/headset-shaders";
import { isStandaloneHeadset, mobileClassGpu } from "../../src/lib/vr/headset";
import { VrPresenter, withoutProjectionLayers } from "../../src/lib/vr/vr-presenter";
import { createCompileWatchdog, scheduleIdle } from "../../src/lib/drive-session";
import { prepareWebGPURenderer, rendererFor } from "../../src/lib/render/webgpu-renderer";

let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(86)} ${detail}`);
  if (!ok) failed++;
}

const maxDiff = (a: THREE.Matrix4, b: THREE.Matrix4) => Math.max(...a.elements.map((x, i) => Math.abs(x - b.elements[i])));

// --- Reversed depth -----------------------------------------------------------------------------------------------
{
  // An off-centre eye (Quest-like: wider outward), near 0.05 m, far 5500 m
  const [l, r, t, b, n, f] = [-0.06, 0.045, 0.05, -0.055, 0.05, 5500];
  const standard = new THREE.Matrix4().makePerspective(l, r, t, b, n, f, THREE.WebGLCoordinateSystem, false);
  const reversed = new THREE.Matrix4().makePerspective(l, r, t, b, n, f, THREE.WebGLCoordinateSystem, true);
  const converted = toReversedDepth(standard.clone());
  const d = maxDiff(converted, reversed);
  check("finite off-centre eye: converted = three's own reversed projection", d < 1e-9, `max diff ${d.toExponential(2)}`);

  // The same eye with an infinite far plane (C = -1, D = -2n), kept at the scene's 5500 m
  const infinite = standard.clone();
  infinite.elements[10] = -1;
  infinite.elements[14] = -2 * n;
  const capped = toReversedDepth(infinite, f);
  const d2 = maxDiff(capped, reversed);
  check("infinite far plane: capped at the scene's far plane", d2 < 1e-9, `max diff ${d2.toExponential(2)}`);

  // Depth 1 at the near plane, 0 at the far plane, falling in between
  const depthAt = (m: THREE.Matrix4, dist: number) => new THREE.Vector3(0, 0, -dist).applyMatrix4(m).z;
  const dn = depthAt(converted, n);
  const df = depthAt(converted, f);
  const dm = [1, 10, 100, 1000].map((x) => depthAt(converted, x));
  check("depth 1 at near, 0 at far", Math.abs(dn - 1) < 1e-9 && Math.abs(df) < 1e-9, `near ${dn.toFixed(6)} far ${df.toExponential(2)}`);
  check("depth falls with distance", dm.every((v, i) => i === 0 || v < dm[i - 1]) && dm.every((v) => v > 0 && v < 1), dm.map((v) => v.toExponential(2)).join(" "));

  // Culling with the converted eye keeps what is ahead and drops what is behind
  const frustum = new THREE.Frustum().setFromProjectionMatrix(capped, THREE.WebGLCoordinateSystem, true);
  const ahead = [1, 50, 2000].every((z) => frustum.containsPoint(new THREE.Vector3(0, 0, -z)));
  const behind = frustum.containsPoint(new THREE.Vector3(0, 0, 3));
  const tooFar = frustum.containsPoint(new THREE.Vector3(0, 0, -6000));
  check("culling keeps 1 m, 50 m and 2 km ahead", ahead);
  check("culling drops behind the eye and past the far plane", !behind && !tooFar);
  const planesOk = frustum.planes.every((p) => Number.isFinite(p.constant) && p.normal.lengthSq() > 0.5);
  check("every frustum plane is a real plane (the infinite far plane culled everything)", planesOk);
}

// --- Hand controllers as a standard pad ---------------------------------------------------------------------------
{
  const btn = (value = 0) => ({ value, pressed: value > 0.5, touched: value > 0 });
  const hand = (handedness: string, trigger: number, lower: number, upper: number, stickPress: number, sx: number, sy: number): XrHandSource => ({
    handedness,
    gamepad: { buttons: [btn(trigger), btn(0), btn(0), btn(stickPress), btn(lower), btn(upper)], axes: [0, 0, sx, sy] },
  });
  const mapper = new XrPadMapper();
  check("no controllers: no pad", mapper.read([]) === null && mapper.read([{ handedness: "left", gamepad: null }]) === null);
  const pad = mapper.read([hand("left", 0.4, 1, 0, 1, -0.6, 0.1), hand("right", 0.9, 0, 1, 0, 0, 0)])!;
  check("standard mapping, its own id", pad.mapping === "standard" && pad.id === XR_PAD_ID);
  check("right trigger = RT (throttle), left trigger = LT (brake)", pad.buttons[7].value === 0.9 && pad.buttons[6].value === 0.4);
  check("left stick steers (axes 0/1)", pad.axes[0] === -0.6 && pad.axes[1] === 0.1);
  check("X (left lower) = X, B (right upper) = B, A and Y released", pad.buttons[2].pressed && pad.buttons[1].pressed && !pad.buttons[0].pressed && !pad.buttons[3].pressed);
  check("left stick press = L3, grips and Menu unmapped", pad.buttons[10].pressed && !pad.buttons[4].pressed && !pad.buttons[5].pressed && !pad.buttons[9].pressed);
  const dpad = (x: number, y: number) => mapper.read([hand("right", 0, 0, 0, 0, x, y)])!.buttons.slice(12, 16).map((b) => b.pressed);
  check("right stick flick up = D-pad up", dpad(0, -0.8)[0]);
  check("D-pad holds above the release threshold", dpad(0, -0.5)[0]);
  check("D-pad lets go below it", !dpad(0, -0.3)[0]);
  check("a small push is no press", !dpad(0.6, 0)[3]);
}

// --- Headset buttons: pause, resume, recentre, leave --------------------------------------------------------------
{
  const pad = (pressed: number[]) => ({ id: "x", index: 0, mapping: "standard", axes: [], buttons: Array.from({ length: 17 }, (_, i) => ({ value: pressed.includes(i) ? 1 : 0, pressed: pressed.includes(i) })) });
  const b = new HeadsetButtons();
  let t = 0;
  let paused = false;
  let paused1 = false;
  for (; t < PAUSE_HOLD_MS - 50; t += 16) if (b.read(pad([1]), t, paused).pause) paused1 = true;
  check("B held under the hold time does not pause", !paused1);
  let fired = 0;
  for (; t < PAUSE_HOLD_MS + 400; t += 16) if (b.read(pad([1]), t, paused).pause) fired++;
  check("B held past the hold time pauses once", fired === 1, `fired ${fired}`);
  paused = true;
  const stillHeld = b.read(pad([1]), t, paused);
  check("the B that paused, still held, does not leave", !stillHeld.leave);
  b.read(pad([]), (t += 16), paused);
  check("a new B press while paused leaves VR", b.read(pad([1]), (t += 16), paused).leave);
  b.read(pad([]), (t += 16), paused);
  check("Y while paused recentres", b.read(pad([3]), (t += 16), paused).recenter);
  b.read(pad([]), (t += 16), paused);
  const resumed = b.read(pad([0]), (t += 16), paused);
  check("A while paused resumes", resumed.resume);
  // The drive is handed back in the same frame: that A (Gear up on the default layout) is the headset's, not a shift
  check("the press that resumes is the headset's, not the drive's", headsetTookPress(resumed));
  b.read(pad([7]), (t += 16), paused);
  check("a trigger held over does not resume again", !b.read(pad([7]), (t += 16), paused).resume);
  check("no pad: nothing", Object.values(b.read(null, (t += 16), false)).every((v) => v === false));
  check("a frame the headset did nothing in leaves the drive its presses", !headsetTookPress(b.read(pad([0]), (t += 16), false)));

  // The first frame in the headset only notes what is held: the A that clicked Enter VR does not drive on
  const fresh = new HeadsetButtons();
  check("A still held from Enter VR does not drive on", !fresh.read(pad([0]), 0, true).resume && !fresh.read(pad([0]), 16, true).resume);
  fresh.read(pad([]), 32, true);
  check("a new A after it does", fresh.read(pad([0]), 48, true).resume);

  // An Xbox pad on PC VR, no hand controllers: the paused panel's A / RT / Y / B work from it too
  const xbox = (pressed: number[]) => ({ ...pad(pressed), id: "Xbox Wireless Controller" });
  const pc = new HeadsetButtons();
  let u = 0;
  pc.read(null, (u += 16), false, [xbox([])]);
  let padPaused = false;
  for (let i = 0; i < 80; i++) if (pc.read(null, (u += 16), false, [xbox([1])]).pause) padPaused = true;
  check("a pad's B held while driving does not pause (Boost on some layouts)", !padPaused);
  pc.read(null, (u += 16), false, [xbox([7])]);
  check("a pad's throttle held as the pause comes does not drive on", !pc.read(null, (u += 16), true, [xbox([7])]).resume);
  pc.read(null, (u += 16), true, [xbox([])]);
  check("a pad's A on the paused panel drives on", pc.read(null, (u += 16), true, [xbox([0])]).resume);
  pc.read(null, (u += 16), true, [xbox([])]);
  check("a pad's Y recentres", pc.read(null, (u += 16), true, [xbox([3])]).recenter);
  pc.read(null, (u += 16), true, [xbox([])]);
  check("a pad's B leaves VR", pc.read(null, (u += 16), true, [xbox([1])]).leave);
  pc.read(null, (u += 16), true, [xbox([])]);
  // A finger resting on the trigger: the browser calls it pressed at a light touch, the press point is further
  const resting = xbox([]);
  resting.buttons[7] = { value: 0.08, pressed: true };
  check("a pad's trigger under a resting finger does not drive on", !pc.read(null, (u += 16), true, [resting]).resume);
  pc.read(null, (u += 16), true, [xbox([])]);
  const wheel = { ...xbox([0]), mapping: "" };
  check("a pad without the standard mapping (a wheel) is not read", !pc.read(null, (u += 16), true, [wheel]).resume);
}

// --- The headset's programs, compiled before the scene shows -------------------------------------------------------
{
  /** A program the GPU process finishes at `readyAtMs`; counts how often it is asked, and its first use */
  class FakeProgram implements PendingProgram {
    asked = 0;
    used = 0;
    constructor(public readyAtMs: number) {}
    isReady(): boolean {
      this.asked++;
      return clock >= this.readyAtMs;
    }
    getUniforms(): unknown {
      this.used++;
      return null;
    }
  }
  let clock = 0;

  // The compile order: the first object of each material, in the scene's order; one with a light under it left to the
  // whole scene's compile (compiled alone, its lights would count twice)
  const scene = new THREE.Scene();
  const matA = new THREE.MeshBasicMaterial();
  const matB = new THREE.MeshStandardMaterial();
  const matC = new THREE.MeshStandardMaterial();
  const a1 = new THREE.Mesh(new THREE.BoxGeometry(), matA);
  const a2 = new THREE.Mesh(new THREE.BoxGeometry(), matA);
  const b1 = new THREE.Mesh(new THREE.BoxGeometry(), [matB, matA]);
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(), matC);
  lamp.add(new THREE.PointLight());
  const group = new THREE.Group();
  group.add(a2, b1);
  scene.add(a1, group, lamp);
  const order = compileOrder(scene);
  check("compile order: one object per material, in scene order", order.objects.length === 2 && order.objects[0] === a1 && order.objects[1] === b1);
  check("an object with a light under it is left to the whole scene", order.lit && !order.objects.includes(lamp));

  // A renderer that "compiles" the materials under the object it is given, one program per material, each finishing
  // 100 ms after it was handed over
  const programOf = new Map<THREE.Material, FakeProgram>();
  const compiled: THREE.Object3D[] = [];
  const fakeRenderer = {
    compile: (root: THREE.Object3D) => {
      compiled.push(root);
      const set = new Set<THREE.Material>();
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        for (const x of Array.isArray(m) ? m : m ? [m] : []) {
          if (!programOf.has(x)) programOf.set(x, new FakeProgram(clock + 100));
          set.add(x);
        }
      });
      return set;
    },
    properties: { get: (m: THREE.Material) => ({ currentProgram: programOf.get(m) }) },
  } as unknown as THREE.WebGLRenderer;
  const cam = new THREE.PerspectiveCamera();

  // Ten materials and a lamp: at most IN_FLIGHT handed over and unfinished at a time
  const big = new THREE.Scene();
  const mats = Array.from({ length: 10 }, () => new THREE.MeshStandardMaterial());
  for (const m of mats) big.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
  const bigLamp = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  bigLamp.add(new THREE.SpotLight());
  big.add(bigLamp);
  const prep = new HeadsetShaderPrep(fakeRenderer, big);
  clock = 0;
  check("frame 1: the in-flight window filled, no more", !prep.step(cam, clock, 1000) && compiled.length === IN_FLIGHT, `${compiled.length} handed over`);
  clock = 50;
  check("nothing finished: nothing more handed over", !prep.step(cam, clock, 1000) && compiled.length === IN_FLIGHT);
  const first = programOf.get(mats[0])!;
  clock = 100;
  check("the window finished: put to first use, the next ones handed over", !prep.step(cam, clock, 1000) && first.used === 1 && compiled.length === 2 * IN_FLIGHT && prep.programs.ready === IN_FLIGHT);
  const asked = first.asked;
  clock = 200;
  prep.step(cam, clock, 1000);
  check("a finished program is not asked again", first.asked === asked && first.used === 1);
  check("the objects handed over, then the whole scene for the lamp's", compiled.length === 10 + 1 && compiled[10] === big);
  let frames = 0;
  while (!prep.step(cam, (clock += 100), 1000) && frames < 20) frames++;
  check("all ready: the scene shows, each program used once", [...programOf.values()].every((p) => p.used === 1) && prep.programs.ready === 11, JSON.stringify(prep.programs));
  check("progress: every object handed over (the lamp's with the whole scene)", prep.progress.done === 11 && prep.progress.total === 11, JSON.stringify(prep.progress));

  // A budget of no time still hands one object over a frame
  compiled.length = 0;
  const tight = new HeadsetShaderPrep(fakeRenderer, big);
  clock = 10_000;
  tight.step(cam, clock, 0);
  check("no time to spare: one object a frame", compiled.length === 1);

  // A program that never finishes: drawn anyway after the longest wait
  const stuckScene = new THREE.Scene();
  stuckScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()));
  const stuck = new HeadsetShaderPrep(fakeRenderer, stuckScene);
  clock = 20_000;
  stuck.step(cam, clock, 0);
  for (const p of programOf.values()) if (p.readyAtMs === clock + 100) p.readyAtMs = Infinity;
  check("a program that never finishes: still waited for under the longest wait", !stuck.step(cam, clock + HEADSET_SHADERS_MAX_WAIT_MS - 1, 0));
  check("and drawn anyway after it", stuck.step(cam, clock + HEADSET_SHADERS_MAX_WAIT_MS, 0));
  check("nothing to compile: ready at once", new HeadsetShaderPrep(fakeRenderer, new THREE.Scene()).step(cam, 0, 0));

  // Renderer without `.properties` (e.g. a non-WebGL renderer): safely no-ops without throwing
  const noPropsScene = new THREE.Scene();
  noPropsScene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
  const noPropsRenderer = {
    compile: (root: THREE.Object3D) => {
      const set = new Set<THREE.Material>();
      root.traverse((o) => {
        const m = (o as THREE.Mesh).material;
        for (const x of Array.isArray(m) ? m : m ? [m] : []) set.add(x);
      });
      return set;
    },
  } as unknown as THREE.WebGLRenderer;
  let noPropsThrew = false;
  let noPropsDone = false;
  try {
    noPropsDone = new HeadsetShaderPrep(noPropsRenderer, noPropsScene).step(cam, 0, 1000);
  } catch {
    noPropsThrew = true;
  }
  check("HeadsetShaderPrep safely no-ops when renderer.properties is absent", !noPropsThrew && noPropsDone);
}

// --- Standalone headset detection, phone-class GPU, and WebGL renderer guard --------------------------------------
{
  const UA = {
    quest3:
      "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/34.0.0.0.123 SamsungBrowser/4.0 Chrome/126.0.6478.188 VR Safari/537.36",
    pico: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) PicoBrowser/2.0 Chrome/120.0.0.0 VR Safari/537.36",
    wolvic: "Mozilla/5.0 (Android 12; Mobile VR; rv:128.0) Gecko/128.0 Firefox/128.0 Wolvic/1.7",
    chrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    safari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  };
  check("isStandaloneHeadset detects Quest 3 / OculusBrowser", isStandaloneHeadset(UA.quest3));
  check("isStandaloneHeadset detects PicoBrowser", isStandaloneHeadset(UA.pico));
  check("isStandaloneHeadset detects Wolvic", isStandaloneHeadset(UA.wolvic));
  check("isStandaloneHeadset excludes desktop Chrome and Safari", !isStandaloneHeadset(UA.chrome) && !isStandaloneHeadset(UA.safari));
  check("isStandaloneHeadset handles empty/undefined UA", !isStandaloneHeadset("") && !isStandaloneHeadset(undefined));

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const withUserAgent = (ua: string, fn: () => void) => {
    Object.defineProperty(globalThis, "navigator", { value: { userAgent: ua }, configurable: true });
    try {
      fn();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  };
  withUserAgent(UA.quest3, () => {
    check("mobileClassGpu is true on Quest 3 standalone headset", mobileClassGpu() === true);
  });
  withUserAgent(UA.chrome, () => {
    check("mobileClassGpu is false on desktop Chrome (non-touch)", mobileClassGpu() === false);
  });

  check(
    "rendererFor keeps Ultra on WebGL for standalone headsets / touch devices",
    rendererFor("ultra", { override: null, touch: true, webgpuFailedRecently: false }) === "webgl"
  );
  check(
    "rendererFor picks WebGPU for desktop Ultra when healthy",
    rendererFor("ultra", { override: null, touch: false, webgpuFailedRecently: false }) === "webgpu"
  );
  check(
    "rendererFor honours explicit ?renderer=webgpu developer override",
    rendererFor("ultra", { override: "webgpu", touch: true, webgpuFailedRecently: false }) === "webgpu"
  );
}

// --- Eye buffers on a PC: three kept off the projection layer (async: the last section, which ends the run) ----------
void (async () => {
  // prepareWebGPURenderer refuses WebGPU on a standalone headset even when navigator.gpu exists (unless forced)
  {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: {
        userAgent:
          "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/34.0.0.0.123 Chrome/126.0.0.0 VR Safari/537.36",
        gpu: {},
      },
      configurable: true,
    });
    try {
      const prepared = await prepareWebGPURenderer("webgpu", { reversedDepthBuffer: true });
      check("prepareWebGPURenderer returns null on Quest 3 headset without explicit override", prepared === null);
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  }
  const g = globalThis as { XRWebGLBinding?: unknown };
  const had = g.XRWebGLBinding;
  class FakeBinding {
    createProjectionLayer() {
      return "layer";
    }
  }
  g.XRWebGLBinding = FakeBinding;
  const method = FakeBinding.prototype.createProjectionLayer;
  // three's own test (WebXRManager.setSession)
  const threeWouldUseLayers = () => "createProjectionLayer" in (g.XRWebGLBinding as typeof FakeBinding).prototype;
  let seen: boolean | null = null;
  await withoutProjectionLayers(async () => {
    await Promise.resolve();
    seen = threeWouldUseLayers();
  });
  check("while three sets the session up it sees no projection layers", seen === false);
  check("the method is back after", threeWouldUseLayers() && FakeBinding.prototype.createProjectionLayer === method);
  let threw = false;
  try {
    await withoutProjectionLayers(async () => {
      throw new Error("refused");
    });
  } catch {
    threw = true;
  }
  check("put back when the set-up throws, and the error passed on", threw && threeWouldUseLayers());
  g.XRWebGLBinding = undefined;
  check("a browser without XRWebGLBinding: set up as is", (await withoutProjectionLayers(async () => 7)) === 7);
  g.XRWebGLBinding = had;

  // --- VrPresenter teardown guards, lazy HUD allocation, and canvas zeroing ----------------------------------------
  {
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const canvases: { width: number; height: number; getContext(): unknown }[] = [];
    const fakeDoc = {
      body: {},
      documentElement: { dir: "ltr" },
      createElement: (tag: string) => {
        if (tag !== "canvas") throw new Error(`unexpected tag ${tag}`);
        const c = { width: 0, height: 0, getContext: () => ({}) };
        canvases.push(c);
        return c;
      },
    };
    Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
    const makeFakeSession = () => {
      const listeners = new Map<string, Set<() => void>>();
      let ended = 0;
      return {
        get ended() {
          return ended;
        },
        get listenerCount() {
          let n = 0;
          for (const set of listeners.values()) n += set.size;
          return n;
        },
        addEventListener(type: string, fn: () => void) {
          let set = listeners.get(type);
          if (!set) listeners.set(type, (set = new Set()));
          set.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn);
        },
        dispatch(type: string) {
          for (const fn of [...(listeners.get(type) ?? [])]) fn();
        },
        end: async () => {
          ended++;
        },
      };
    };
    const makeFakeRenderer = (onSetSession: (s: unknown) => Promise<void>) => {
      let current: unknown = null;
      let presenting = false;
      return {
        xr: {
          cameraAutoUpdate: true,
          get isPresenting() {
            return presenting;
          },
          setReferenceSpaceType() {},
          setFramebufferScaleFactor() {},
          setFoveation() {},
          getSession: () => current,
          getReferenceSpace: () => ({ addEventListener() {}, removeEventListener() {} }),
          setSession: async (s: unknown) => {
            current = s;
            await onSetSession(s);
            presenting = true;
          },
        },
      } as unknown as THREE.WebGLRenderer;
    };

    try {
      // 1. Lazy HUD: constructing VrPresenter allocates no canvases
      canvases.length = 0;
      const idlePresenter = new VrPresenter(makeFakeRenderer(async () => {}), {
        standalone: false,
        viewLayers: [1],
        hudLayer: 2,
        onPresenting() {},
        onInterrupted() {},
      });
      check("VrPresenter constructor does not eagerly allocate VrHud canvases", canvases.length === 0 && idlePresenter.rig.children.length === 1);
      idlePresenter.dispose();
      check("VrPresenter.enter() after dispose() refuses immediately", (await idlePresenter.enter(1)) === "refused");

      // 2. Dispose while requestSession() is pending
      canvases.length = 0;
      let resolveReq!: (s: ReturnType<typeof makeFakeSession>) => void;
      const reqSession = makeFakeSession();
      Object.defineProperty(globalThis, "navigator", {
        value: { xr: { requestSession: () => new Promise<ReturnType<typeof makeFakeSession>>((r) => (resolveReq = r)) } },
        configurable: true,
      });
      let presentedDuringReq = 0;
      const p1 = new VrPresenter(makeFakeRenderer(async () => {}), {
        standalone: false,
        viewLayers: [1],
        hudLayer: 2,
        onPresenting: () => presentedDuringReq++,
        onInterrupted() {},
      });
      const enter1 = p1.enter(1);
      p1.dispose();
      resolveReq(reqSession);
      const res1 = await enter1;
      check(
        "dispose() during requestSession() ends session, skips HUD and onPresenting",
        res1 === "refused" && reqSession.ended === 1 && presentedDuringReq === 0 && canvases.length === 0
      );

      // 3. Dispose while setSession() is pending
      canvases.length = 0;
      let resolveSet!: () => void;
      const setSessionObj = makeFakeSession();
      Object.defineProperty(globalThis, "navigator", {
        value: { xr: { requestSession: async () => setSessionObj } },
        configurable: true,
      });
      let presentedDuringSet = 0;
      const p2 = new VrPresenter(
        makeFakeRenderer(() => new Promise<void>((r) => (resolveSet = r))),
        {
          standalone: false,
          viewLayers: [1],
          hudLayer: 2,
          onPresenting: () => presentedDuringSet++,
          onInterrupted() {},
        }
      );
      const enter2 = p2.enter(1);
      await Promise.resolve();
      p2.dispose();
      resolveSet();
      const res2 = await enter2;
      check(
        "dispose() during setSession() ends session, detaches end listener, skips HUD",
        res2 === "refused" && setSessionObj.ended === 1 && setSessionObj.listenerCount === 0 && presentedDuringSet === 0 && canvases.length === 0
      );

      // 4. Successful entry allocates HUD lazily, dispose() zeros canvases and cancels pending onEnd timer
      canvases.length = 0;
      const okSession = makeFakeSession();
      Object.defineProperty(globalThis, "navigator", {
        value: { xr: { requestSession: async () => okSession } },
        configurable: true,
      });
      const presentingEvents: boolean[] = [];
      let interrupted = 0;
      const p3 = new VrPresenter(makeFakeRenderer(async () => {}), {
        standalone: false,
        viewLayers: [1],
        hudLayer: 2,
        onPresenting: (on) => presentingEvents.push(on),
        onInterrupted: () => interrupted++,
      });
      const res3 = await p3.enter(1);
      check("first VR entry lazily allocates 4 HUD canvases", res3 === null && canvases.length === 4 && canvases.every((c) => c.width > 0 && c.height > 0));
      okSession.dispatch("end");
      p3.dispose();
      await new Promise((r) => setTimeout(r, 20));
      check(
        "dispose() cancels pending onEnd timer and zeros every HUD canvas",
        presentingEvents.length === 1 && presentingEvents[0] === true && interrupted === 0 && canvases.every((c) => c.width === 0 && c.height === 0)
      );
    } finally {
      if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
      else delete (globalThis as { navigator?: unknown }).navigator;
      if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc);
      else delete (globalThis as { document?: unknown }).document;
    }
  }

  // --- DriveSession scheduleIdle cancellation and compile watchdog teardown ----------------------------------------
  {
    const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window");
    try {
      // 1. scheduleIdle with requestIdleCallback / cancelIdleCallback
      let nextIdleId = 1;
      const idleMap = new Map<number, () => void>();
      let cancelledIdleId = 0;
      Object.defineProperty(globalThis, "window", {
        value: {
          requestIdleCallback: (fn: () => void) => {
            const id = nextIdleId++;
            idleMap.set(id, fn);
            return id;
          },
          cancelIdleCallback: (id: number) => {
            cancelledIdleId = id;
            idleMap.delete(id);
          },
          setTimeout,
          clearTimeout,
        },
        configurable: true,
      });
      let idleRan = false;
      const cancelRic = scheduleIdle(() => {
        idleRan = true;
      });
      cancelRic();
      check("scheduleIdle cancels queued requestIdleCallback via cancelIdleCallback", cancelledIdleId === 1 && idleMap.size === 0 && !idleRan);

      // 2. scheduleIdle fallback with setTimeout / clearTimeout
      Object.defineProperty(globalThis, "window", {
        value: { setTimeout, clearTimeout },
        configurable: true,
      });
      let timerRan = false;
      const cancelTimer = scheduleIdle(() => {
        timerRan = true;
      }, 15);
      cancelTimer();
      await new Promise((r) => setTimeout(r, 35));
      check("scheduleIdle fallback cancels queued setTimeout via clearTimeout", !timerRan);

      // 3. createCompileWatchdog rejects and clears interval when disposed
      let isDisposed = false;
      const wd1 = createCompileWatchdog(() => isDisposed, () => performance.now(), 45_000, 10);
      isDisposed = true;
      let wdErr = "";
      try {
        await wd1.promise;
      } catch (e) {
        wdErr = (e as Error).message;
      }
      check("createCompileWatchdog rejects immediately on next tick when disposed", wdErr === "session disposed");

      // 4. createCompileWatchdog.stop() clears interval synchronously so it never fires
      let pollCount = 0;
      const wd2 = createCompileWatchdog(
        () => {
          pollCount++;
          return false;
        },
        () => performance.now(),
        45_000,
        10
      );
      wd2.stop();
      await new Promise((r) => setTimeout(r, 35));
      check("createCompileWatchdog.stop() clears interval synchronously on teardown", pollCount === 0);
    } finally {
      if (prevWin) Object.defineProperty(globalThis, "window", prevWin);
      else delete (globalThis as { window?: unknown }).window;
    }
  }

  console.log(failed === 0 ? "\nAll VR checks pass" : `\n${failed} VR check(s) FAILED`);
  process.exit(failed === 0 ? 0 : 1);
})();
