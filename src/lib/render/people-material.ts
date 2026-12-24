import * as THREE from "three";
import { applyNodePatch } from "./node-patches";
import { BONE_COUNT } from "./people-gait";
import { MESH_WIDTH, type PeopleModels } from "./people-models";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { chainShaderPatch } from "./venue-night-lighting";

/**
 * One material for all the people (people-draw.ts): the vertex shader takes its corner from the figures' texture and
 * moves it by two bones of the baked walk or stand, the instance says which figure, which frames and what colours.
 * WebGPU's twin: webgpu/people.ts.
 */

/** The parts of a body, as the figures' file has them */
export const PERSON_PART = { skin: 0, hair: 1, top: 2, bottom: 3, shoes: 4, eyes: 5, bag: 6, phone: 7 } as const;
/** An instance's bits (the fourth number of `aTop`) */
export const SHOWS_BAG = 1;
export const SHOWS_PHONE = 2;
export const TINTS_TOP = 4;
export const TINTS_BOTTOM = 8;

/** A tinted part keeps its picture's light and dark, up to this much over its own brightness */
export const TINT_MOST = 1.8;
export const PHONE_COLOUR = 0.012;

export interface PeopleUniforms {
  uLcPeopleMesh: { value: THREE.DataTexture };
  uLcPeopleAnim: { value: THREE.DataTexture };
  uLcPeopleMap: { value: THREE.Texture };
}

const VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
attribute vec2 aSlot;
attribute vec4 aAnim;
attribute vec4 aTop;
attribute vec4 aBottom;
attribute vec4 aBag;
uniform highp sampler2D uLcPeopleMesh;
uniform highp sampler2D uLcPeopleAnim;
varying vec2 vLcPeopleUv;
varying vec4 vLcPeopleTint;
varying float vLcPeopleLum;
vec3 lcPeoplePlace;
vec4 lcPeopleTexel( int i ) {
	return texelFetch( uLcPeopleMesh, ivec2( i % ${MESH_WIDTH}, i / ${MESH_WIDTH} ), 0 );
}
// (a row of a bone's matrix, between the instance's two frames)
vec4 lcPeopleRow( int bone, int row ) {
	int x = bone * 3 + row;
	return mix( texelFetch( uLcPeopleAnim, ivec2( x, int( aAnim.x ) ), 0 ), texelFetch( uLcPeopleAnim, ivec2( x, int( aAnim.y ) ), 0 ), aAnim.z );
}`,
  ],
  [
    "#include <beginnormal_vertex>",
    /* glsl */ `#include <beginnormal_vertex>
	{
		int lcAt = int( aSlot.x ) + int( aAnim.w ) * int( aSlot.y );
		vec4 lcA = lcPeopleTexel( lcAt ), lcB = lcPeopleTexel( lcAt + 1 ), lcC = lcPeopleTexel( lcAt + 2 );
		int lcBone0 = int( lcB.w ), lcBone1 = int( lcC.w );
		vec4 lcX = mix( lcPeopleRow( lcBone1, 0 ), lcPeopleRow( lcBone0, 0 ), lcC.z );
		vec4 lcY = mix( lcPeopleRow( lcBone1, 1 ), lcPeopleRow( lcBone0, 1 ), lcC.z );
		vec4 lcZ = mix( lcPeopleRow( lcBone1, 2 ), lcPeopleRow( lcBone0, 2 ), lcC.z );
		lcPeoplePlace = vec3( dot( lcX, vec4( lcA.xyz, 1.0 ) ), dot( lcY, vec4( lcA.xyz, 1.0 ) ), dot( lcZ, vec4( lcA.xyz, 1.0 ) ) );
		objectNormal = vec3( dot( lcX.xyz, lcB.xyz ), dot( lcY.xyz, lcB.xyz ), dot( lcZ.xyz, lcB.xyz ) );
		float lcPart = floor( lcA.w );
		int lcBits = int( aTop.w + 0.5 );
		vec4 lcTint = vec4( 1.0, 1.0, 1.0, 0.0 );
		if ( lcPart == ${PERSON_PART.skin}.0 ) lcTint.rgb = vec3( aBottom.w );
		else if ( lcPart == ${PERSON_PART.hair}.0 ) lcTint.rgb = vec3( aBag.w );
		else if ( lcPart == ${PERSON_PART.top}.0 && ( lcBits & ${TINTS_TOP} ) != 0 ) lcTint = vec4( aTop.rgb, 1.0 );
		else if ( lcPart == ${PERSON_PART.bottom}.0 && ( lcBits & ${TINTS_BOTTOM} ) != 0 ) lcTint = vec4( aBottom.rgb, 1.0 );
		else if ( lcPart == ${PERSON_PART.bag}.0 ) {
			lcTint = vec4( aBag.rgb, 1.0 );
			if ( ( lcBits & ${SHOWS_BAG} ) == 0 ) lcPeoplePlace = vec3( 0.0 );
		} else if ( lcPart == ${PERSON_PART.phone}.0 ) {
			lcTint = vec4( vec3( ${PHONE_COLOUR} ), 1.0 );
			if ( ( lcBits & ${SHOWS_PHONE} ) == 0 ) lcPeoplePlace = vec3( 0.0 );
		}
		vLcPeopleUv = lcC.xy;
		vLcPeopleTint = lcTint;
		vLcPeopleLum = fract( lcA.w ) * 2.0;
	}`,
  ],
  ["#include <begin_vertex>", "#include <begin_vertex>\n\ttransformed = lcPeoplePlace;"],
];

const FRAGMENT: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
uniform sampler2D uLcPeopleMap;
varying vec2 vLcPeopleUv;
varying vec4 vLcPeopleTint;
varying float vLcPeopleLum;`,
  ],
  [
    "#include <map_fragment>",
    /* glsl */ `#include <map_fragment>
	{
		vec3 lcMap = texture2D( uLcPeopleMap, vLcPeopleUv ).rgb;
		float lcBright = min( dot( lcMap, vec3( 0.2126, 0.7152, 0.0722 ) ) / max( vLcPeopleLum, 0.004 ), ${TINT_MOST.toFixed(2)} );
		diffuseColor.rgb *= vLcPeopleTint.rgb * mix( lcMap, vec3( lcBright ), vLcPeopleTint.a );
	}`,
  ],
];

export interface PeopleMaterial {
  material: THREE.MeshStandardMaterial;
  uniforms: PeopleUniforms;
}

export function createPeopleMaterial(models: PeopleModels): PeopleMaterial {
  if (BONE_COUNT * 3 !== models.anim.image.width) throw new Error("people: the frames' texture is not the bones'");
  let { map } = models;
  if (!map) {
    map = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    map.needsUpdate = true;
  }
  map.anisotropy = 4;
  const uniforms: PeopleUniforms = { uLcPeopleMesh: { value: models.mesh }, uLcPeopleAnim: { value: models.anim }, uLcPeopleMap: { value: map } };
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  material.name = "City_People";
  chainShaderPatch(material, "people-v1", (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, VERTEX, "people");
    shader.fragmentShader = patchShader(shader.fragmentShader, FRAGMENT, "people");
  });
  applyNodePatch("people", material, uniforms);
  return { material, uniforms };
}
