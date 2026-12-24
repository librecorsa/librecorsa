import * as THREE from "three";
import { BREAKS, DENT_HURTS, DENT_SHAPE } from "@/lib/traffic/dents";
import { applyNodePatch } from "./node-patches";
import { patchShader, type ShaderPatch } from "./shader-patch";
import { PART, PART_MAPPED } from "./traffic-models";
import { chainShaderPatch } from "./venue-night-lighting";

/**
 * One material for every car of the traffic (traffic-cars.ts): a model's own colours, roughness and picture come from
 * its vertices (traffic-models.ts), the paint, what the lamps do and what is bent (traffic/dents.ts) from the instance.
 * WebGPU's twin: webgpu/traffic-cars.ts.
 */

/** The bits of an instance's lamps (the fourth number of `aCar`) */
export const LAMP_BRAKE = 1;
export const LAMP_LEFT = 2;
export const LAMP_RIGHT = 4;
export const LAMP_LIGHTS = 8;
/** ... and above them its broken lamps: this times HEAD_L.. */
export const LAMP_BROKEN = 16;
export const HEAD_L = 1;
export const HEAD_R = 2;
export const TAIL_L = 4;
export const TAIL_R = 8;
/** A lamp nearer to the car's middle than this belongs to neither side (m) */
export const LAMP_MIDDLE_M = 0.25;

/** The light of each lamp (linear radiance, by day: it has to stand against the sun) */
export const LAMP_GLOW = {
  head: [7, 6.6, 5.9],
  tail: [1.1, 0.03, 0.02],
  brake: [6, 0.16, 0.1],
  turn: [6, 2.1, 0.12],
} as const;

/** Bent metal folds: this much of the push, and at most (m) */
export const FOLD = { share: 0.32, most: 0.055 } as const;
/** ... and the bonnet's edge comes up by this much of it, between these heights (m) */
export const LIFT = { share: 0.32, from: [0.55, 0.85], to: [1.0, 1.3] } as const;
/** The normals of what is bent: from places this far beside (m) */
export const BENT_STEP_M = 0.05;
/** What a pixel is part of, for what breaks (the fourth number of the glow) */
export const IS_PAINT = 1;
export const IS_GLASS = 2;
export const IS_LAMP = 3;
/** Bare metal and primer, crazed glass, and the hole where a lamp was (linear) */
export const HURT_COLOR = { bare: [0.13, 0.13, 0.135], crazed: [0.22, 0.24, 0.24], hole: [0.012, 0.012, 0.013] } as const;

export interface TrafficUniforms {
  /** The picture the models share (white without one) */
  uLcTrafficMap: { value: THREE.Texture };
  /** The lamps' strength for the light round them */
  uLcTrafficLamps: { value: number };
}

const f = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));
const glsl = (c: readonly number[]) => `vec3( ${c.map((v) => v.toFixed(3)).join(", ")} )`;

const VERTEX: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
attribute vec4 aSurface;
attribute vec4 aTint;
attribute vec4 aCar;
attribute vec4 aDentA;
attribute vec4 aDentB;
attribute vec4 aDentC;
varying vec4 vLcTrafficSurface;
varying vec4 vLcTrafficTint;
varying vec4 vLcTrafficGlow;
varying vec4 vLcTrafficHurt;
// How far one dent moves a place on the car, and how badly it is hurt there
vec4 lcDent( vec3 p, vec4 dent ) {
	float depth = length( dent.zw );
	if ( depth < 0.001 ) return vec4( 0.0 );
	vec2 n = dent.zw / depth;
	vec2 r = p.xz - dent.xy;
	float near = clamp( 1.0 - dot( r, n ) / ( depth * ${f(DENT_SHAPE.inPerM)} + ${f(DENT_SHAPE.inM)} ), 0.0, 1.0 )
		* ( 1.0 - smoothstep( ${f(DENT_SHAPE.asideM[0])}, ${f(DENT_SHAPE.asideM[1])}, abs( r.x * n.y - r.y * n.x ) ) )
		* ( 1.0 - ${f(DENT_SHAPE.upLess)} * smoothstep( ${f(DENT_SHAPE.upM[0])}, ${f(DENT_SHAPE.upM[1])}, p.y ) );
	float push = depth * near;
	float fold = min( push * ${f(FOLD.share)}, ${f(FOLD.most)} );
	float along = push + fold * sin( p.x * 8.3 + p.y * 5.1 ) * sin( p.z * 7.7 - p.y * 3.3 );
	float up = fold * 0.7 * sin( p.x * 5.9 - p.z * 6.7 + 1.0 )
		+ push * ${f(LIFT.share)} * smoothstep( ${f(LIFT.from[0])}, ${f(LIFT.from[1])}, p.y ) * ( 1.0 - smoothstep( ${f(LIFT.to[0])}, ${f(LIFT.to[1])}, p.y ) );
	return vec4( n.x * along, up, n.y * along, near * min( 1.0, ${f(DENT_HURTS.from)} + ${f(DENT_HURTS.perM)} * depth ) );
}
vec4 lcDents( vec3 p ) {
	vec4 a = lcDent( p, aDentA );
	vec4 b = lcDent( p, aDentB );
	vec4 c = lcDent( p, aDentC );
	return vec4( a.xyz + b.xyz + c.xyz, max( a.w, max( b.w, c.w ) ) );
}`,
  ],
  [
    "#include <beginnormal_vertex>",
    /* glsl */ `#include <beginnormal_vertex>
	bool lcBent = dot( aDentA.zw, aDentA.zw ) > 0.0;
	vec4 lcShift = vec4( 0.0 );
	if ( lcBent ) {
		lcShift = lcDents( position );
		vec3 lcT = normalize( cross( objectNormal, abs( objectNormal.y ) < 0.9 ? vec3( 0.0, 1.0, 0.0 ) : vec3( 1.0, 0.0, 0.0 ) ) ) * ${f(BENT_STEP_M)};
		vec3 lcB = cross( objectNormal, lcT );
		vec3 lcU = lcT + lcDents( position + lcT ).xyz - lcShift.xyz;
		vec3 lcV = lcB + lcDents( position + lcB ).xyz - lcShift.xyz;
		objectNormal = normalize( cross( lcU, lcV ) );
	}`,
  ],
  [
    "#include <begin_vertex>",
    /* glsl */ `#include <begin_vertex>
	transformed += lcShift.xyz;
	vLcTrafficHurt = vec4( position, lcShift.w );
	{
		float lcMapped = step( ${(PART_MAPPED - 0.5).toFixed(1)}, aTint.w );
		float lcPart = aTint.w - ${PART_MAPPED.toFixed(1)} * lcMapped;
		vLcTrafficSurface = aSurface;
		vLcTrafficTint = vec4( aTint.rgb * ( abs( lcPart - ${PART.Paint.toFixed(1)} ) < 0.5 ? aCar.rgb : vec3( 1.0 ) ), lcMapped );
		float lcLights = step( ${(LAMP_LIGHTS - 0.5).toFixed(1)}, mod( aCar.w, ${LAMP_BROKEN.toFixed(1)} ) );
		float lcRight = step( ${(LAMP_RIGHT - 0.5).toFixed(1)}, mod( aCar.w, ${LAMP_LIGHTS.toFixed(1)} ) );
		float lcLeft = step( ${(LAMP_LEFT - 0.5).toFixed(1)}, mod( aCar.w, ${LAMP_RIGHT.toFixed(1)} ) );
		float lcBrake = mod( aCar.w, ${LAMP_LEFT.toFixed(1)} );
		float lcIs = abs( lcPart - ${PART.Paint.toFixed(1)} ) < 0.5 ? ${f(IS_PAINT)} : abs( lcPart - ${PART.Glass.toFixed(1)} ) < 0.5 ? ${f(IS_GLASS)} : lcPart > ${PART.Head - 0.5} ? ${f(IS_LAMP)} : 0.0;
		vLcTrafficGlow = vec4( 0.0, 0.0, 0.0, lcIs );
		if ( lcPart > ${PART.Indicator_R - 0.5} ) vLcTrafficGlow.rgb = ${glsl(LAMP_GLOW.turn)} * lcRight;
		else if ( lcPart > ${PART.Indicator_L - 0.5} ) vLcTrafficGlow.rgb = ${glsl(LAMP_GLOW.turn)} * lcLeft;
		else if ( lcPart > ${PART.Brake - 0.5} ) vLcTrafficGlow.rgb = ${glsl(LAMP_GLOW.brake)} * lcBrake + ${glsl(LAMP_GLOW.tail)} * lcLights * ( 1.0 - lcBrake );
		else if ( lcPart > ${PART.Tail - 0.5} ) vLcTrafficGlow.rgb = ${glsl(LAMP_GLOW.tail)} * lcLights;
		else if ( lcPart > ${PART.Head - 0.5} ) vLcTrafficGlow.rgb = ${glsl(LAMP_GLOW.head)} * lcLights;
		if ( aCar.w > ${(LAMP_BROKEN - 0.5).toFixed(1)} && abs( position.x ) > ${f(LAMP_MIDDLE_M)} ) {
			float lcCorner = ( position.z > 0.0 ? ${f(HEAD_L)} : ${f(TAIL_L)} ) * ( position.x > 0.0 ? 1.0 : 2.0 );
			vLcTrafficGlow.rgb *= 1.0 - mod( floor( aCar.w / ( ${LAMP_BROKEN.toFixed(1)} * lcCorner ) ), 2.0 );
		}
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
varying vec4 vLcTrafficGlow;
varying vec4 vLcTrafficHurt;
float lcHash( vec3 p ) {
	p = fract( p * vec3( 0.1031, 0.103, 0.0973 ) );
	p += dot( p, p.yxz + 33.33 );
	return fract( ( p.x + p.y ) * p.z );
}
float lcNoise( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix(
		mix( mix( lcHash( i ), lcHash( i + vec3( 1.0, 0.0, 0.0 ) ), f.x ), mix( lcHash( i + vec3( 0.0, 1.0, 0.0 ) ), lcHash( i + vec3( 1.0, 1.0, 0.0 ) ), f.x ), f.y ),
		mix( mix( lcHash( i + vec3( 0.0, 0.0, 1.0 ) ), lcHash( i + vec3( 1.0, 0.0, 1.0 ) ), f.x ), mix( lcHash( i + vec3( 0.0, 1.0, 1.0 ) ), lcHash( i + vec3( 1.0 ) ), f.x ), f.y ),
		f.z );
}`,
  ],
  [
    "#include <map_fragment>",
    /* glsl */ `#include <map_fragment>
	diffuseColor.rgb *= vLcTrafficTint.rgb * mix( vec3( 1.0 ), texture2D( uLcTrafficMap, vLcTrafficSurface.xy ).rgb, vLcTrafficTint.a );
	// What the hit did to it: paint scraped off along the car's sides, dirt in the folds, crazed windows, lamps gone
	float lcRough = vLcTrafficSurface.z;
	float lcMetal = vLcTrafficSurface.w;
	float lcHurt = vLcTrafficHurt.w;
	if ( lcHurt > 0.01 ) {
		vec3 lcAt = vLcTrafficHurt.xyz;
		float lcIs = floor( vLcTrafficGlow.w + 0.5 );
		if ( lcIs == ${f(IS_GLASS)} ) {
			// (crazed all over, with a hole it has fallen out of where it was hit)
			float lcWorn = lcHurt + 0.09 * ( lcNoise( lcAt * 9.0 ) - 0.5 );
			float lcCrazed = smoothstep( ${f(BREAKS.glass)}, ${f(BREAKS.glass + BREAKS.eases)}, lcWorn );
			float lcOut = step( ${f(BREAKS.glass + BREAKS.band)}, lcWorn );
			vec3 lcPane = ${glsl(HURT_COLOR.crazed)} * ( 0.25 + 1.1 * lcNoise( lcAt * 85.0 ) );
			diffuseColor.rgb = mix( diffuseColor.rgb, mix( lcPane, ${glsl(HURT_COLOR.hole)}, lcOut ), lcCrazed );
			lcRough = mix( lcRough, mix( 0.5, 0.95, lcOut ), lcCrazed );
			lcMetal *= 1.0 - lcCrazed;
		} else if ( lcIs == ${f(IS_LAMP)} ) {
			float lcGone = step( ${f(BREAKS.lamp)}, lcHurt + 0.1 * ( lcNoise( lcAt * 24.0 ) - 0.5 ) );
			diffuseColor.rgb = mix( diffuseColor.rgb, ${glsl(HURT_COLOR.hole)} * ( 0.5 + 3.0 * lcNoise( lcAt * 40.0 ) ), lcGone );
			lcRough = mix( lcRough, 0.8, lcGone );
			lcMetal *= 1.0 - lcGone;
		} else {
			// (thin scratches along the car, here and there where it was hit hardest)
			float lcLines = 0.7 * lcNoise( lcAt * vec3( 1.7, 210.0, 1.7 ) ) + 0.3 * lcNoise( lcAt * vec3( 5.0, 70.0, 5.0 ) );
			float lcThere = smoothstep( 0.5, 0.95, lcHurt ) * smoothstep( 0.35, 0.7, lcNoise( lcAt * 4.3 ) );
			float lcBare = lcIs == ${f(IS_PAINT)} ? lcThere * smoothstep( 0.5, 0.68, lcLines ) : 0.0;
			diffuseColor.rgb = mix( diffuseColor.rgb, ${glsl(HURT_COLOR.bare)}, lcBare * 0.6 ) * ( 1.0 - 0.4 * lcHurt * lcNoise( lcAt * 5.0 ) );
			lcRough = mix( lcRough, 0.6, max( lcBare, 0.5 * lcHurt ) );
		}
	}`,
  ],
  ["#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\n\troughnessFactor = lcRough;"],
  ["#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n\tmetalnessFactor = lcMetal;"],
  ["#include <emissivemap_fragment>", `#include <emissivemap_fragment>\n\ttotalEmissiveRadiance += vLcTrafficGlow.rgb * uLcTrafficLamps * ( 1.0 - step( ${f(BREAKS.lamp)}, vLcTrafficHurt.w ) );`],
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
  chainShaderPatch(material, "traffic-cars-v2", (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = patchShader(shader.vertexShader, VERTEX, "traffic cars");
    shader.fragmentShader = patchShader(shader.fragmentShader, FRAGMENT, "traffic cars");
  });
  applyNodePatch("traffic-cars", material, uniforms);
  return { material, uniforms };
}
