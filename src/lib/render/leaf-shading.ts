import * as THREE from "three";
import { patchStandIn } from "./depth-prepass";
import { applyNodePatch } from "./node-patches";
import { patchShader } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/** Leaves' specular against the stock material's, and how much each mip level the map is sampled at scales the alpha */
const SPECULAR = 0.2;
const ALPHA_PER_MIP = 0.6;
/**
 * The light that comes through a crown (WebGL; no leaf lets all of it stop): the sun's share a leaf passes on to its far
 * side, how far past the leaf's edge it reaches (wrap), and the colour it takes on the way (yellow-green, green leaves
 * only: the same cards carry crowds)
 */
const THROUGH = 0.34;
const THROUGH_WRAP = 0.5;
const THROUGH_TINT: readonly [number, number, number] = [1.08, 1.12, 0.55];
/**
 * A crown's own scattered light: the sky's light is taken this far towards the one from straight above, whatever way the
 * leaf faces, and this many times over
 */
const CROWN_UP = 0.6;
const CROWN_AMBIENT = 1.45;
/** Cards seen almost edge-on (material extra `edgeFade`): how much of their width is left when they are gone, and whole */
const EDGE_FADE: [number, number] = [0.12, 0.42];

/**
 * Leaf cards (Rwanda's instanced foliage, scenery-instances.ts, and the converted circuits' alpha-tested
 * double-sided cards, scan-materials.ts), four fixes in their shader:
 *  - Alpha-tested leaves thin out with distance: each smaller mip level averages the cut-outs' alpha down, until it
 *    falls under the alpha test and the crown disappears. Scaling the alpha up by the mip level the pixel samples
 *    keeps the leaf coverage at a distance (the canopy reads as a canopy from the helicopter camera); close up it is
 *    unchanged.
 *  - A card seen from behind keeps its own normal rather than having it flipped to face the camera, so the crown
 *    shades as one volume. Rwanda's cards are baked towards the crown's outward normal (scripts/tracks/rwanda-official/
 *    foliage.mjs); the converted circuits' trees carry upward normals on upright crossed cards, and many draw each
 *    card twice, back to back. Flipped, every card was lit on one side and dark on the other, and the two copies of a
 *    card fought over the depth buffer in light and dark blocks that changed with the smallest camera move.
 *  - Leaves let light through. A leaf facing away from the sun got none at all, and one facing down only the dark
 *    ground's: half of every crown was black at noon. The far side now takes part of the sun through the leaf, and the
 *    sky's light reaches into the whole crown.
 *  - Leaves are matte. With the sun low ahead the crowns' upward normals sit at the grazing angle where the standard
 *    Fresnel term climbs to full white: the canopy glinted silver-grey. Their specular is cut to a fifth.
 * Two glTF material extras for a kit whose crowns are many small cards at all angles: `edgeFade` (a card seen almost
 * edge-on smears its leaves into long strokes, so it thins out as it turns away) and `alphaPerMip` (its own scale: the
 * stock one fills such a card in, and the crown turns into solid lumps a few car lengths away).
 */
export function leafShading(mat: THREE.Material): void {
  const std = mat as THREE.MeshStandardMaterial;
  if (!std.isMeshStandardMaterial || !std.map || !(std.alphaTest > 0) || std.userData.leafShading) return;
  std.userData.leafShading = true;
  const edgeFade = std.userData.edgeFade === true;
  const alphaPerMip = typeof std.userData.alphaPerMip === "number" ? std.userData.alphaPerMip : ALPHA_PER_MIP;
  // The leaves' share of each pixel, in the shaded draw and in its stand-in in the depth pre-pass
  const alpha = /* glsl */ `
#ifdef USE_MAP
	vec2 leafTexel = vMapUv * vec2( textureSize( map, 0 ) );
	vec2 leafDx = dFdx( leafTexel );
	vec2 leafDy = dFdy( leafTexel );
	float leafMip = max( 0.0, 0.5 * log2( max( max( dot( leafDx, leafDx ), dot( leafDy, leafDy ) ), 1e-8 ) ) );
	diffuseColor.a *= 1.0 + leafMip * ${alphaPerMip.toFixed(3)};${
          edgeFade
            ? `
	float leafFacing = abs( leafDx.x * leafDy.y - leafDx.y * leafDy.x ) / max( max( dot( leafDx, leafDx ), dot( leafDy, leafDy ) ), 1e-8 );
	diffuseColor.a *= smoothstep( ${EDGE_FADE[0]}, ${EDGE_FADE[1]}, leafFacing );`
            : ""
        }
#endif
#include <alphatest_fragment>`;
  std.onBeforeCompile = (shader) => {
    shader.fragmentShader = patchShader(shader.fragmentShader, [
      [
        "#include <normal_fragment_begin>",
        patchShader(THREE.ShaderChunk.normal_fragment_begin, [["normal *= faceDirection;", ""]], "leaf normal chunk"),
      ],
      [
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>\n\tmaterial.specularColor *= ${SPECULAR};\n\tmaterial.specularColorBlended *= ${SPECULAR};\n\tmaterial.specularF90 *= ${SPECULAR};`,
      ],
      [
        "#include <lights_physical_pars_fragment>",
        patchShader(
          THREE.ShaderChunk.lights_physical_pars_fragment,
          [
            [
              "vec3 irradiance = dotNL * directLight.color;",
              `vec3 irradiance = dotNL * directLight.color;
	{
		float leafWrap = saturate( ( dot( geometryNormal, directLight.direction ) + ${THROUGH_WRAP.toFixed(2)} ) * ${(1 / (1 + THROUGH_WRAP)).toFixed(4)} );
		vec3 leafColor = material.diffuseColor;
		if ( leafColor.g > max( leafColor.r, leafColor.b ) ) leafColor *= vec3( ${THROUGH_TINT.map((c) => c.toFixed(2)).join(", ")} );
		reflectedLight.directDiffuse += directLight.color * ( max( leafWrap * leafWrap, 0.35 * leafWrap ) * ${THROUGH.toFixed(2)} ) * BRDF_Lambert( leafColor );
	}`,
            ],
          ],
          "leaf light chunk"
        ),
      ],
      [
        "#include <lights_fragment_maps>",
        `geometryNormal = normalize( mix( geometryNormal, viewMatrix[ 1 ].xyz, ${CROWN_UP.toFixed(2)} ) );
#include <lights_fragment_maps>
#if defined( RE_IndirectDiffuse )
	iblIrradiance *= ${CROWN_AMBIENT.toFixed(2)};
#endif`,
      ],
      [
        "#include <alphatest_fragment>",
        alpha,
      ],
    ], "scenery leaves");
  };
  const variant = `${edgeFade ? "-edge" : ""}${alphaPerMip === ALPHA_PER_MIP ? "" : `-${alphaPerMip}`}`;
  std.customProgramCacheKey = () => `scenery-leaf-v4${variant}`;
  std.needsUpdate = true;
  patchStandIn(std, (standIn) =>
    chainShaderPatch(standIn, `leaf-alpha${variant}`, (shader) => {
      shader.fragmentShader = patchShader(shader.fragmentShader, [["#include <alphatest_fragment>", alpha]], "leaf stand-in");
    })
  );
  applyNodePatch("leaf-shading", std, { specular: SPECULAR, alphaPerMip, edgeFade: edgeFade ? EDGE_FADE : null });
}
