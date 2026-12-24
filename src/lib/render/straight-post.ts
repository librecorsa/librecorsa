import * as THREE from "three";
import type { Pass } from "postprocessing";
import { createBarePostFx } from "./bare-post";
import { isTintedGlass } from "./car-surface";
import { edgeGlowLevel, type PostFx } from "./golden-hour-environment";

/**
 * The canvas blends in its encoded values, the post chain in linear light: a tinted glass then darkens what is behind it
 * by its whole opacity (the road through the windscreen came out a fifth darker than on Low). This alpha looks the same
 * through a dark tint. Only marked glass, and only where the material tone maps, so never into the chain's buffers
 */
const GLASS_ALPHA = `
#if defined( TONE_MAPPING ) && defined( LC_STRAIGHT_GLASS )
gl_FragColor.a = 1.0 - pow( 1.0 - gl_FragColor.a, 0.4545 );
#endif
`;

/**
 * The chain mixes the fog into linear light and tone maps the mix. Three's materials tone map and encode first and fog
 * after, so the far end of a circuit showed through a thinner fog than on Low (rain most of all). On the canvas the fog
 * goes in ahead of the tone mapping and three's own step stands aside. A shader that fades by the fog itself defines
 * LC_OWN_FOG (headlight-cones.ts)
 */
const TONE_MAP = "gl_FragColor.rgb = toneMapping( gl_FragColor.rgb );";
const FOG_THEN_TONE_MAP = `
#if defined( USE_FOG ) && ! defined( LC_OWN_FOG )
  #define LC_FOGGED
  #ifdef FOG_EXP2
    float lcFog = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
  #else
    float lcFog = smoothstep( fogNear, fogFar, vFogDepth );
  #endif
  gl_FragColor.rgb = mix( gl_FragColor.rgb, sRGBTransferEOTF( vec4( fogColor, 1.0 ) ).rgb, lcFog );
#endif
${TONE_MAP}`;

/** Very Low views alive: the chunks are patched while there is one, and three's own again with the last */
let patchedViews = 0;
let plainChunks: Partial<typeof THREE.ShaderChunk> = {};

/**
 * Patches three's shader chunks for one view (only materials that tone map, those drawn to the canvas, take the
 * change) and returns its way out, so nothing of Very Low outlives it: a headset after a switch drew with the patch
 */
function patchChunks(): () => void {
  const chunk = THREE.ShaderChunk;
  if (patchedViews++ === 0) {
    const { opaque_fragment, tonemapping_fragment, fog_fragment } = chunk;
    plainChunks = { opaque_fragment, tonemapping_fragment, fog_fragment };
    chunk.opaque_fragment = opaque_fragment + GLASS_ALPHA;
    chunk.tonemapping_fragment = tonemapping_fragment.replace(TONE_MAP, FOG_THEN_TONE_MAP);
    chunk.fog_fragment = `\n#ifndef LC_FOGGED\n${fog_fragment}\n#endif\n`;
  }
  let gone = false;
  return () => {
    if (gone) return;
    gone = true;
    if (--patchedViews === 0) Object.assign(chunk, plainChunks);
  };
}

/** Marks the car's tinted glass; its textures and models come in after the car does, so it is looked at again */
function markGlass(root: THREE.Object3D, marked: Set<THREE.Material>): void {
  root.traverse((o) => {
    const material = (o as THREE.Mesh).material;
    if (!material) return;
    for (const m of Array.isArray(material) ? material : [material]) {
      if (m.defines?.LC_STRAIGHT_GLASS !== undefined || !isTintedGlass(m)) continue;
      m.defines = { ...m.defines, LC_STRAIGHT_GLASS: "" };
      m.needsUpdate = true;
      marked.add(m);
    }
  });
}

/** The car models stay loaded across sessions: their glass goes back to plain */
function unmarkGlass(marked: Set<THREE.Material>): void {
  for (const m of marked) {
    delete m.defines?.LC_STRAIGHT_GLASS;
    m.needsUpdate = true;
  }
  marked.clear();
}

/** A scene pass that can draw over the finished frame on the canvas (windscreen-water.ts) */
type ScreenPass = Pass & { renderOnScreen(renderer: THREE.WebGLRenderer): void };

/**
 * Very Low's stand-in for the post-processing chain (graphics-preset.ts straightToScreen): the scene drawn straight to
 * the canvas, tone mapped and converted to sRGB by the materials (GT7, installed by configureRenderer). The rain on the
 * glass is drawn over the finished frame; the off-track edge glow and the speed vignette are page layers over the
 * canvas. No anti-aliasing (Low's FXAA goes with the chain), bloom, clouds, sharpening, colour grade or radial blur, and
 * one view.
 */
export function createStraightPostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): PostFx {
  const bare = createBarePostFx(renderer, scene, camera);
  const passes: ScreenPass[] = [];
  const size = new THREE.Vector2();
  let view = camera;
  const unpatch = patchChunks();
  const glass = new Set<THREE.Material>();
  let carRoot: THREE.Object3D | null = null;
  let glassLookIn = 0;
  // As the composer leaves it: the session's other draws (the mirrors, the water map) are written for it, and clear
  // what they mean to
  renderer.autoClear = false;

  /** A layer over the whole canvas, made the first time it shows */
  const layer = (name: string) => {
    let el: HTMLDivElement | null = null;
    let shown = 0;
    let painted = "";
    return {
      set(opacity: number, background?: string) {
        const next = Math.round(opacity * 100) / 100;
        if (!el) {
          if (next <= 0 && !background) return;
          el = document.createElement("div");
          el.setAttribute("aria-hidden", "true");
          el.dataset.lcScreenLayer = name;
          Object.assign(el.style, { position: "fixed", inset: "0", pointerEvents: "none", opacity: "0" });
          renderer.domElement.after(el);
        }
        if (background && background !== painted) el.style.background = painted = background;
        if (next === shown) return;
        shown = next;
        el.style.opacity = String(next);
      },
      remove() {
        el?.remove();
        el = null;
        shown = 0;
        painted = "";
      },
    };
  };
  const glow = layer("edge-glow");
  const vignette = layer("speed-vignette");
  /** When the edge glow came on (null: off), and whether it holds still for reduced motion */
  let glowSinceMs: number | null = null;
  let glowSteady = false;

  return {
    ...bare,
    get multisampled() {
      return renderer.getContextAttributes().antialias === true;
    },
    setCamera(next) {
      view = next;
    },
    render() {
      if (carRoot && glassLookIn-- <= 0) {
        glassLookIn = 30;
        markGlass(carRoot, glass);
      }
      renderer.setRenderTarget(null);
      renderer.clear();
      renderer.render(scene, view);
      for (const pass of passes) pass.renderOnScreen(renderer);
      if (glowSinceMs !== null) glow.set(glowSteady ? 1 : edgeGlowLevel(performance.now() - glowSinceMs));
    },
    setSize(width, height) {
      bare.setSize(width, height);
      renderer.getDrawingBufferSize(size);
      for (const pass of passes) pass.setSize(size.x, size.y);
    },
    addScenePass(pass) {
      if (!("renderOnScreen" in pass)) return;
      // As the composer's addPass does: the water draws its drop map with this renderer
      (pass as unknown as { renderer: THREE.WebGLRenderer }).renderer = renderer;
      passes.push(pass as ScreenPass);
    },
    setCarRoot(root) {
      carRoot = root;
      glassLookIn = 0;
    },
    setEdgeGlow(color) {
      if (color === null) {
        glowSinceMs = null;
        glow.set(0);
        return;
      }
      glowSinceMs = performance.now();
      glowSteady = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      glow.set(glowSteady ? 1 : 0, `radial-gradient(ellipse farthest-corner, transparent 62%, color-mix(in srgb, ${color.trim()} 32%, transparent) 100%)`);
    },
    setSpeedFx(amount) {
      const v = Number.isFinite(amount) ? THREE.MathUtils.clamp(amount, 0, 1) : 0;
      vignette.set(v, v > 0 ? "radial-gradient(ellipse farthest-corner, transparent 35%, rgb(0 0 0 / 0.6) 100%)" : undefined);
    },
    dispose() {
      unpatch();
      unmarkGlass(glass);
      glow.remove();
      vignette.remove();
    },
  };
}
