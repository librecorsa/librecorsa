import * as THREE from "three";
import type { Pass } from "postprocessing";
import { createBarePostFx } from "./bare-post";
import { edgeGlowLevel, type PostFx } from "./golden-hour-environment";

/** A scene pass that can draw over the finished frame on the canvas (windscreen-water.ts) */
type ScreenPass = Pass & { renderOnScreen(renderer: THREE.WebGLRenderer): void };

/**
 * Very Low's stand-in for the post-processing chain (graphics-preset.ts straightToScreen): the scene drawn straight to
 * the canvas, tone mapped and converted to sRGB by the materials (GT7, installed by configureRenderer) and anti-aliased
 * by the canvas itself. The rain on the glass is drawn over the finished frame; the off-track edge glow and the speed
 * vignette are page layers over the canvas. No bloom, clouds, sharpening, colour grade or radial blur, and one view.
 */
export function createStraightPostFx(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): PostFx {
  const bare = createBarePostFx(renderer, scene, camera);
  const passes: ScreenPass[] = [];
  const size = new THREE.Vector2();
  let view = camera;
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
      if ("renderOnScreen" in pass) passes.push(pass as ScreenPass);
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
      glow.remove();
      vignette.remove();
    },
  };
}
