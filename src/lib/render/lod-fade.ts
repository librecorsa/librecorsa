import * as THREE from "three";
import { hasTemporalAa } from "./alpha-coverage";
import { markMovesVertices, patchStandIn } from "./depth-prepass";
import { applyNodePatch } from "./node-patches";
import { patchShader } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/*
 * Levels of detail that change tree by tree and pixel by pixel instead of a whole tile at once (scenery-instances.ts,
 * tiles whose node extras say `fade`). Up to each switch distance, over `lodFadeM`, the next level comes in over the one
 * that is drawn; from the switch distance on, the old one goes the same way. One of the two is always whole, so
 * nothing behind a tree ever shows through it. (three r188's `LOD.transition` and `lodDither` trade the two levels'
 * pixels one for one, for a whole object at once and on WebGPU only.) How a level is partly there:
 *  - on a multisampled buffer (High) a leaf's alpha carries it, as a share of the pixel's samples (alpha-coverage.ts), and
 *    a fixed pattern over the screen only decides between two neighbouring counts of them;
 *  - on Ultra whole pixels come and go in a pattern that is another one every frame, which its temporal AA averages;
 *  - else (Medium, Low, bark) whole pixels, in the fixed pattern.
 * Both levels take the distance from the tree's own foot. A tree wholly out of a level's range is folded to nothing in
 * the vertex shader.
 *
 * The distance is always the main view's, also in the mirrors and the reflection faces: the tiles hold the main view's
 * levels there too. Shadows know nothing of this: they have casters of their own (`poolTileShadows`).
 */

/** How far a change of level at `distance` spreads either side of it (m): a share of it, close by enough not to flash past */
export const lodFadeM = (distance: number): number => (distance > 0 ? Math.max(0.16 * distance, Math.min(12, 0.5 * distance)) : 0);

/** The main view's place, and in w what a distance is multiplied by before it is compared (1 / (zoom * reach)) */
const view = { value: new THREE.Vector4(0, 0, 0, 1) };

/** Where the pattern starts on the screen: elsewhere every frame while a temporal AA averages it (WebGPU's) */
const shift = { value: 0 };

export function setLodFadeView(position: THREE.Vector3, scale: number): void {
  view.value.set(position.x, position.y, position.z, scale);
  shift.value = hasTemporalAa() ? (shift.value + 5.588238) % (64 * 5.588238) : 0;
}

/**
 * Draws `mat`'s instances from `from` to `until` metres from the main view (0 and Infinity: no limit), whole between the
 * two. `last`: no level follows at `until`, and the tree is gone there
 */
export function lodFade(mat: THREE.Material, from: number, until: number, last = false): void {
  // Fade in over (x, y), out over (z, w)
  const range = new THREE.Vector4(-2, -1, 1e8, 2e8);
  if (from > 0) {
    range.x = from - lodFadeM(from);
    range.y = from;
  }
  if (Number.isFinite(until)) {
    range.z = last ? until - lodFadeM(until) : until;
    range.w = last ? until : until + lodFadeM(until);
  }
  const uRange = { value: range };
  const fade = (shader: THREE.WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uLcLodView = view;
    shader.uniforms.uLcLodRange = uRange;
    shader.vertexShader = patchShader(shader.vertexShader, [
      ["#include <common>", "#include <common>\nuniform vec4 uLcLodView;\nuniform vec4 uLcLodRange;\nvarying float vLcLod;"],
      [
        "#include <fog_vertex>",
        /* glsl */ `#include <fog_vertex>
	vLcLod = 1.0;
	#ifdef USE_INSTANCING
	{
		float lcLodM = distance( ( modelMatrix * vec4( instanceMatrix[ 3 ].xyz, 1.0 ) ).xyz, uLcLodView.xyz ) * uLcLodView.w;
		vLcLod = min( smoothstep( uLcLodRange.x, uLcLodRange.y, lcLodM ), 1.0 - smoothstep( uLcLodRange.z, uLcLodRange.w, lcLodM ) );
		if ( vLcLod <= 0.0 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
	}
	#endif`,
      ],
    ], "lod fade vertex");
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      ["#include <common>", "#include <common>\nvarying float vLcLod;"],
      [
        "#include <alphahash_fragment>",
        /* glsl */ `if ( vLcLod < 1.0 ) {
		float lcLodDither = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) );
		#if defined( USE_ALPHATEST ) && defined( ALPHA_TO_COVERAGE )
		diffuseColor.a *= clamp( vLcLod + ( lcLodDither - 0.5 ) * 0.25, 0.0, 1.0 );
		#else
		if ( lcLodDither >= vLcLod ) discard;
		#endif
	}
	#include <alphahash_fragment>`,
      ],
    ], "lod fade fragment");
  };
  chainShaderPatch(mat, "lod-fade-v2", fade);
  // Folded trees and dropped pixels: the depth pre-pass must leave out the same ones
  markMovesVertices(mat);
  patchStandIn(mat, (standIn) => chainShaderPatch(standIn, "lod-fade-v2", fade), true);
  applyNodePatch("lod-fade", mat, range, view, shift);
}
