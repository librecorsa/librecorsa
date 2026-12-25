import type * as THREE from "three";
import { afterPaint, firstUsesAhead, type LinkingProgram, type ShownPrograms } from "./compile-slices";
import { textureBytes, texturesOf } from "./gpu-pace";

/**
 * WebGL, the showroom's picture (the title screen, the first-run setup): no frame draws a program that isn't linked.
 *
 * three makes a material's program in the draw that first needs it and reads its link status there and then, so the
 * page stands still until the browser has compiled it: up to a second a program on Windows (each an HLSL compile), one
 * after the other, and what is new in the showroom is new for many materials at once (a car, the physical sky's
 * passes). A frame of 10 s on an RTX 4080, 24 Dec 2026.
 *
 * Here a frame about to be drawn is looked at first, cheaply (`key`: the materials it shows, their versions, what else
 * picks programs). When that has changed, `compile` makes the programs the frame will use, all at once, off the main
 * thread; the picture on screen stays until they are linked (the page and its menus go on), and their first use, which
 * asks the GPU process for each program's uniforms, goes a few at a time. Firefox, which has no parallel compile, waits
 * the same way through fences (link-fences.ts). Without either (a CPU renderer) that first use is the link itself: a
 * program a piece, with the page alive in between, where they all stood in one frame.
 * Textures the frame would have put on the GPU all at once (a car's are 100 MB and more) go up a few MB a frame.
 *
 * The wait ends: a link that never reports itself done (a lost context, a driver's failure) is drawn anyway after
 * `maxMs`, as it was before this, and is waited for never again (`givenUp`); whatever `key` misses links in its draw
 * as before.
 */
export interface LinkGateOptions {
  /** three's list of programs (renderer.info.programs) */
  programs(): readonly LinkingProgram[];
  /** The context was lost or the session ended */
  stop(): boolean;
  /** The textures of these materials that are not on the GPU yet (texturesNotUp) */
  textures?(materials: ReadonlySet<THREE.Material>): THREE.Texture[];
  /** Puts them there, a few at a time (uploadAhead) */
  upload?(textures: readonly THREE.Texture[], over: () => boolean): Promise<void>;
  /** How long the picture is held at most (ms) */
  maxMs?: number;
  /** Told how it went, once per wait */
  done?(what: LinkGateReport): void;
  now?(): number;
}

/** One wait of the gate's */
export interface LinkGateReport {
  /** Programs the frame had made */
  made: number;
  /** Programs waited for, those made elsewhere and still linking too */
  waitedFor: number;
  textures: number;
  ms: number;
  gaveUp: boolean;
}

/** What a gate's `compile` found, and what of it goes on by itself (Firefox's shadow casters, a piece at a time) */
export type GateCompile = ShownPrograms & { also?: Promise<unknown> };

/** How long a frame waits for its programs at most (ms) */
export const LINK_GATE_MAX_MS = 20_000;

/** Programs a wait has given up on: one stuck link costs one wait, not one at every frame's change after it */
const givenUp = new WeakSet<LinkingProgram>();

/** Those of `programs` worth waiting for: still linking, and not given up on before */
export function stillLinking(programs: Iterable<LinkingProgram>): LinkingProgram[] {
  return [...programs].filter((p) => p.isReady && !givenUp.has(p) && !p.isReady());
}

export class LinkGate {
  private key = Number.NaN;
  private waiting: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: LinkGateOptions) {
    this.now = opts.now ?? (() => performance.now());
  }

  /** The picture is being held right now */
  get holding(): boolean {
    return this.waiting !== null;
  }

  /** Resolves once the wait under way is over (at once without one) */
  settled(): Promise<void> {
    return this.waiting ?? Promise.resolve();
  }

  /** The next frame is looked at afresh (the scene changed in a way `key` can't tell) */
  forget(): void {
    this.key = Number.NaN;
  }

  /**
   * Whether the frame about to be drawn must wait. `key` changes whenever the programs it uses may have; `compile`
   * makes them without drawing (compileShown) and says which they are
   */
  holds(key: number, compile: () => GateCompile): boolean {
    if (this.waiting) return true;
    if (key === this.key) return false;
    this.key = key;
    const before = new Set(this.opts.programs());
    const shown = compile();
    const made = this.opts.programs().filter((p) => !before.has(p));
    const wanted = new Set<LinkingProgram>(made);
    for (const p of stillLinking(shown.programs)) wanted.add(p);
    const textures = this.opts.textures?.(shown.materials) ?? [];
    if (wanted.size === 0 && textures.length === 0) return false;
    this.waiting = this.wait([...wanted], made.length, textures, shown.also).finally(() => {
      this.waiting = null;
    });
    return true;
  }

  private async wait(wanted: readonly LinkingProgram[], made: number, textures: readonly THREE.Texture[], also?: Promise<unknown>): Promise<void> {
    const { stop, maxMs = LINK_GATE_MAX_MS } = this.opts;
    const t0 = this.now();
    const late = () => this.now() - t0 > maxMs;
    const over = () => stop() || late();
    try {
      await linkedAndUsed(wanted, this.opts.programs, over, late);
      if (also) await untilOver(also, over);
      if (textures.length > 0 && !over()) await this.opts.upload?.(textures, over);
    } catch (err) {
      // (the frame does it, as it did before the gate)
      console.warn("[gpu] a frame's programs could not be made ahead", err);
    }
    this.opts.done?.({ made, waitedFor: wanted.length, textures: textures.length, ms: this.now() - t0, gaveUp: !stop() && late() });
  }
}

/** `job` done (or failed), or `over`, whichever comes first */
export async function untilOver(job: Promise<unknown>, over: () => boolean): Promise<void> {
  let done = false;
  void job.catch(() => {}).then(() => {
    done = true;
  });
  // (a job already done is seen on the next microtask)
  await Promise.resolve().then(() => {});
  while (!done && !over()) await afterPaint();
}

/** The textures of `materials` (their patches' uniforms too) whose picture is not on the GPU yet, or an older one */
export function texturesNotUp(renderer: THREE.WebGLRenderer, materials: Iterable<THREE.Material>): THREE.Texture[] {
  const props = renderer.properties as unknown as { get(o: object): { __version?: number; uniforms?: Parameters<typeof texturesOf>[2] } };
  type Tex = THREE.Texture & { isRenderTargetTexture?: boolean; isVideoTexture?: boolean };
  const isTexture = (v: unknown): v is Tex => (v as THREE.Texture | null)?.isTexture === true;
  const out = new Set<THREE.Texture>();
  for (const m of materials) {
    for (const t of texturesOf(m, isTexture, props.get(m).uniforms)) {
      if (t.isRenderTargetTexture || t.isVideoTexture || t.version === 0 || !t.image) continue;
      if (props.get(t).__version !== t.version) out.add(t);
    }
  }
  return [...out];
}

/** `textures` put on the GPU, at most `budget` bytes a frame (one bigger than that has a frame to itself) */
export async function uploadAhead(
  renderer: THREE.WebGLRenderer,
  textures: readonly THREE.Texture[],
  over: () => boolean,
  budget = 8 * 1024 * 1024,
  afterEach?: () => void
): Promise<void> {
  let bytes = 0;
  for (const tex of textures) {
    if (over()) return;
    const b = textureBytes(tex as Parameters<typeof textureBytes>[0]);
    if (bytes > 0 && bytes + b > budget) {
      await afterPaint();
      if (over()) return;
      bytes = 0;
    }
    renderer.initTexture(tex);
    afterEach?.();
    bytes += b;
  }
}

/**
 * Waits until `wanted` report their links done, then takes each one's first use a frame-sized piece at a time, so the
 * frame that draws them does neither. Ends early once `over`: what is left links in its draw, and is given up on for
 * good when that was for time (`late`)
 */
export async function linkedAndUsed(
  wanted: readonly LinkingProgram[],
  programs: () => readonly LinkingProgram[],
  over: () => boolean,
  late: () => boolean = () => false
): Promise<void> {
  const uses = (p: LinkingProgram): p is LinkingProgram & { getUniforms(): unknown } => typeof p.getUniforms === "function";
  let left = [...wanted];
  // Those linked have their first use while the rest link
  while (left.length > 0 && !over()) {
    const ready = left.filter((p) => !p.isReady || p.isReady());
    left = left.filter((p) => !ready.includes(p));
    if (ready.length > 0) await firstUsesAhead(ready.filter(uses), () => new Set(programs()), over);
    if (left.length > 0) await afterPaint();
  }
  if (late()) for (const p of left) givenUp.add(p);
}

/**
 * What picks the programs of the objects shown under `roots`, as one number: which are shown, their materials, each
 * material's version, environment map and maps. Walked each frame of the showroom (a few hundred objects)
 */
export function shownMaterialsKey(roots: readonly THREE.Object3D[], camera: THREE.Camera): number {
  let h = 17;
  const mix = (n: number) => {
    h = (Math.imul(h, 31) + n) | 0;
  };
  for (const root of roots) {
    root.traverseVisible((o) => {
      const mesh = o as THREE.Mesh;
      if (!(mesh.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite)) return;
      if (!o.layers.test(camera.layers)) return;
      mix(o.id);
      const mat = mesh.material;
      if (Array.isArray(mat)) for (const m of mat) mix(materialKey(m));
      else if (mat) mix(materialKey(mat));
    });
  }
  return h;
}

/** A material's part of the key */
export function materialKey(m: THREE.Material): number {
  const s = m as THREE.MeshPhysicalMaterial;
  let h = Math.imul(m.id, 2654435761 | 0) ^ (m.visible ? 1 : 0) ^ (s.envMap ? Math.imul(s.envMap.id + 1, 40503) : 0);
  // A see-through material drawn from both sides is drawn twice by three, which bumps its version at each draw (a
  // transmissive one the same): its patches tell its programs apart instead
  const twice = m.side === 2 && (m.transparent || (s.transmission ?? 0) > 0) && !m.forceSinglePass;
  h ^= Math.imul((twice ? m.customProgramCacheKey().length : m.version) + 1, 69069);
  // The maps a livery or a tyre swaps: no new program, but pictures to put on the GPU
  for (const t of [s.map, s.normalMap, s.roughnessMap, s.metalnessMap, s.aoMap, s.emissiveMap, s.alphaMap]) h = (Math.imul(h, 31) + (t ? Math.imul(t.id, 7919) + t.version : 0)) | 0;
  return h | 0;
}
