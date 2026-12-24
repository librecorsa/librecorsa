import * as THREE from "three";
import { markMovesVertices, patchStandIn } from "./depth-prepass";
import { applyNodePatch } from "./node-patches";
import { patchShader } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/*
 * Levels of detail that change tree by tree and pixel by pixel instead of a whole tile at once (scenery-instances.ts,
 * tiles whose node extras say `fade`). Around each switch distance, for LOD_FADE of it either way, both levels draw,
 * and a fixed pattern over the screen's pixels gives each pixel to one of the two: the further out, the more pixels
 * the lighter level has. Both take the distance from the tree's own foot, so no pixel is drawn twice or missed.
 * A tree wholly out of a level's range is folded to nothing in the vertex shader.
 *
 * The distance is always the main view's, also in the mirrors and the reflection faces: the tiles hold the main view's
 * levels there too. Shadows draw every tree of the levels a tile holds (their own materials know nothing of this).
 */

/** How far a change of level spreads either side of its distance, as a share of it */
export const LOD_FADE = 0.16;

/** The main view's place, and in w what a distance is multiplied by before it is compared (1 / (zoom * reach)) */
const view = { value: new THREE.Vector4(0, 0, 0, 1) };

export function setLodFadeView(position: THREE.Vector3, scale: number): void {
  view.value.set(position.x, position.y, position.z, scale);
}

/** Draws `mat`'s instances from `from` to `until` metres from the main view (0 and Infinity: no limit) */
export function lodFade(mat: THREE.Material, from: number, until: number): void {
  // Fade in over (x, y), out over (z, w)
  const range = new THREE.Vector4(-2, -1, 1e8, 2e8);
  if (from > 0) {
    range.x = from * (1 - LOD_FADE);
    range.y = from * (1 + LOD_FADE);
  }
  if (Number.isFinite(until)) {
    range.z = until * (1 - LOD_FADE);
    range.w = until * (1 + LOD_FADE);
  }
  const uRange = { value: range };
  const fade = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uLcLodView = view;
    shader.uniforms.uLcLodRange = uRange;
    shader.vertexShader = patchShader(shader.vertexShader, [
      ["#include <common>", "#include <common>\nuniform vec4 uLcLodView;\nuniform vec4 uLcLodRange;\nvarying vec2 vLcLod;"],
      [
        "#include <fog_vertex>",
        /* glsl */ `#include <fog_vertex>
	vLcLod = vec2( 1.0, 0.0 );
	#ifdef USE_INSTANCING
	{
		float lcLodM = distance( ( modelMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 ) ).xyz, uLcLodView.xyz ) * uLcLodView.w;
		vLcLod = vec2( smoothstep( uLcLodRange.x, uLcLodRange.y, lcLodM ), smoothstep( uLcLodRange.z, uLcLodRange.w, lcLodM ) );
		if ( vLcLod.x <= 0.0 || vLcLod.y >= 1.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	}
	#endif`,
      ],
    ], "lod fade vertex");
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ["#include <common>", "#include <common>\nvarying vec2 vLcLod;"],
      [
        "#include <clipping_planes_fragment>",
        /* glsl */ `#include <clipping_planes_fragment>
	{
		float lcLodDither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
		if ( lcLodDither >= vLcLod.x || lcLodDither < vLcLod.y ) discard;
	}`,
      ],
    ], "lod fade fragment");
  };
  chainShaderPatch(mat, "lod-fade-v1", fade);
  // Folded trees and dropped pixels: the depth pre-pass must leave out the same ones
  markMovesVertices(mat);
  patchStandIn(mat, (standIn) => chainShaderPatch(standIn, "lod-fade-v1", fade), true);
  applyNodePatch("lod-fade", mat, range, view);
}
