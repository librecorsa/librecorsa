import * as THREE from "three";
import { applyNodePatch } from "./node-patches";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { PART, PART_MAPPED } from "./traffic-models";
import { chainShaderPatch } from "./venue-night-lighting";

/**
 * One material for every car of the traffic (traffic-cars.ts): a model's own colours, roughness and picture come from
 * its vertices (traffic-models.ts), the paint and what the lamps do from the instance. WebGPU's twin:
 * webgpu/traffic-cars.ts.
 */

/** The bits of an instance's lamps (the fourth number of `aCar`) */
export const LAMP_BRAKE = 1;
export const LAMP_LEFT = 2;
export const LAMP_RIGHT = 4;
export const LAMP_LIGHTS = 8;

/** The light of each lamp (linear radiance, by day: it has to stand against the sun) */
export const LAMP_GLOW = {
  head: [7, 6.6, 5.9],
  tail: [1.1, 0.03, 0.02],
  brake: [6, 0.16, 0.1],
  turn: [6, 2.1, 0.12],
} as const;

export interface TrafficUniforms {
  /** The picture the models share (white without one) */
  uLcTrafficMap: { value: THREE.Texture };
  /** The lamps' strength for the light round them */
  uLcTrafficLamps: { value: number };
}

const glsl = (c: readonly number[]) => `vec3( ${c.map((v) => v.toFixed(3)).join(", ")} )`;

const VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
attribute vec4 aSurface;
attribute vec4 aTint;
attribute vec4 aCar;
varying vec4 vLcTrafficSurface;
varying vec4 vLcTrafficTint;
varying vec3 vLcTrafficGlow;`,
  ],
  [
    "#include <begin_vertex>",
    /* glsl */ `#include <begin_vertex>
	{
		float lcMapped = step( ${(PART_MAPPED - 0.5).toFixed(1)}, aTint.w );
		float lcPart = aTint.w - ${PART_MAPPED.toFixed(1)} * lcMapped;
		vLcTrafficSurface = aSurface;
		vLcTrafficTint = vec4( aTint.rgb * ( abs( lcPart - ${PART.Paint.toFixed(1)} ) < 0.5 ? aCar.rgb : vec3( 1.0 ) ), lcMapped );
		float lcLights = step( ${(LAMP_LIGHTS - 0.5).toFixed(1)}, aCar.w );
		float lcRight = step( ${(LAMP_RIGHT - 0.5).toFixed(1)}, mod( aCar.w, ${LAMP_LIGHTS.toFixed(1)} ) );
		float lcLeft = step( ${(LAMP_LEFT - 0.5).toFixed(1)}, mod( aCar.w, ${LAMP_RIGHT.toFixed(1)} ) );
		float lcBrake = mod( aCar.w, ${LAMP_LEFT.toFixed(1)} );
		vLcTrafficGlow = vec3( 0.0 );
		if ( lcPart > ${PART.Indicator_R - 0.5} ) vLcTrafficGlow = ${glsl(LAMP_GLOW.turn)} * lcRight;
		else if ( lcPart > ${PART.Indicator_L - 0.5} ) vLcTrafficGlow = ${glsl(LAMP_GLOW.turn)} * lcLeft;
		else if ( lcPart > ${PART.Brake - 0.5} ) vLcTrafficGlow = ${glsl(LAMP_GLOW.brake)} * lcBrake + ${glsl(LAMP_GLOW.tail)} * lcLights * ( 1.0 - lcBrake );
		else if ( lcPart > ${PART.Tail - 0.5} ) vLcTrafficGlow = ${glsl(LAMP_GLOW.tail)} * lcLights;
		else if ( lcPart > ${PART.Head - 0.5} ) vLcTrafficGlow = ${glsl(LAMP_GLOW.head)} * lcLights;
	}`,
  ],
];

const FRAGMENT: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
uniform sampler2D uLcTrafficMap;
uniform float uLcTrafficLamps;
varying vec4 vLcTrafficSurface;
varying vec4 vLcTrafficTint;
varying vec3 vLcTrafficGlow;`,
  ],
  [
    "#include <map_fragment>",
    "#include <map_fragment>\n\tdiffuseColor.rgb *= vLcTrafficTint.rgb * mix( vec3( 1.0 ), texture2D( uLcTrafficMap, vLcTrafficSurface.xy ).rgb, vLcTrafficTint.a );",
  ],
  ["#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n\troughnessFactor = vLcTrafficSurface.z;"],
  ["#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n\tmetalnessFactor = vLcTrafficSurface.w;"],
  ["#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vLcTrafficGlow * uLcTrafficLamps;"],
];

export interface TrafficMaterial {
  material: THREE.MeshStandardMaterial;
  uniforms: TrafficUniforms;
}

/** `map`: the models' picture, or null */
export function createTrafficMaterial(map: THREE.Texture | null): TrafficMaterial {
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  white.needsUpdate = true;
  if (map) {
    // (how a packed file scales its coordinates is in the vertices already)
    map.repeat.set(1, 1);
    map.offset.set(0, 0);
    map.rotation = 0;
  }
  const uniforms: TrafficUniforms = { uLcTrafficMap: { value: map ?? white }, uLcTrafficLamps: { value: 1 } };
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff });
  material.name = "City_Traffic";
  chainShaderPatch(material, "traffic-cars-v1", (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, VERTEX, "traffic cars");
    shader.fragmentShader = patchShader(shader.fragmentShader, FRAGMENT, "traffic cars");
  });
  applyNodePatch("traffic-cars", material, uniforms);
  return { material, uniforms };
}
