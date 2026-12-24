import * as THREE from "three";
import { SunLightShadow } from "three/examples/jsm/lights/SunLightShadow.js";

/** three's share of the last cascade over which the sun's shadows end */
export const SHADOW_END_FADE = 0.1;

/**
 * three's sun shadow (WebGL) with that share open to change, as `SunLightShadowN.endFade` is on WebGPU. The shaders take
 * each cascade's fade from `_cascadeData` ( begin, end, fade start ), so a longer one costs nothing and builds no shader.
 */
export class SoftEndSunShadow extends SunLightShadow {
  endFade = SHADOW_END_FADE;

  override updateMatrices(light: THREE.Light, viewCamera?: THREE.Camera): void {
    super.updateMatrices(light, viewCamera);
    if (this.endFade === SHADOW_END_FADE) return;
    const { _cascadeData: data, _cascadeSplits: splits } = this as unknown as { _cascadeData: THREE.Vector4[]; _cascadeSplits: number[] };
    const last = data.length - 1;
    data[last].z = data[last].y - this.endFade * (data[last].y - splits[last]);
  }
}
