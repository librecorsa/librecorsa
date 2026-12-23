import * as THREE from "three";
import ROOMS from "./city-windows.json";
import type { CitySet } from "./city-scenery";
import type { ShaderPatch } from "./shader-patch";

/*
 * The lit windows of a city's buildings at night (city-night.ts puts them on).
 *
 * The models have no rooms and no lamps in them, only a facade texture; but its glass is smooth and dark and its wall
 * is not, so the two maps the material already reads tell a window from a wall (LC_ROOM_GLSL `pane`). What stands
 * behind a pane comes from a small table made from the same textures (scripts/tracks/city-windows.mjs): each model's
 * floors and the walls between the rooms along its four faces. So a room is lit or dark as a whole, and its light ends
 * at a wall or a window's frame.
 *
 * Which rooms are lit is drawn from the room's own number and the building's place on the map: the same ones every
 * night, others next door. Flats light up home by home in warm and mixed hues, offices by the floor in cooler ones,
 * and most ground floors are shops, lit bright. Close by, a room has depth: its back wall, ceiling and side walls are
 * found along the line of sight, and some have a blind half down or a curtain drawn.
 *
 * Costs nothing by day (a uniform), and two table reads and a few dozen operations on a facade's pixels at night.
 */

/** Table size: texels along a face or up it, and what they cover (m) */
const TABLE = 512;
const TABLE_UP_M = 112;
const TABLE_ALONG_M = 44;
/** A lit room's light as it leaves the window, against the scene's own (linear) */
const WINDOW_GAIN = 0.42;
/** Shares of the ground floors that are lit: warm, up to neutral, up to cool */
const SHOPS = [0.333, 0.592, 0.74] as const;
/** A level of detail with fewer triangles than this is a box with a picture of the facades on it */
const PAINTED_TRIANGLES = 100;

type RoomKey = "y" | "px" | "nx" | "pz" | "nz";
const FACES: readonly RoomKey[] = ["y", "px", "nx", "pz", "nz"];
const rooms = ROOMS as Record<string, Record<RoomKey, number[]>>;
const names = Object.keys(rooms).sort();

/** 0 flats, 1 offices, 2 a house */
const kindOf = (name: string): number => (/Skysc/.test(name) ? 1 : /House/.test(name) ? 2 : 0);

/** Whether a model has windows to light */
export const hasRooms = (name: string): boolean => name in rooms;

/** Every building model's floors and rooms: five rows a model (up, then its four faces), a texel its room's number, both ends (m) and the kind */
export function roomTable(): THREE.DataTexture {
  const data = new Uint16Array(TABLE * names.length * FACES.length * 4);
  names.forEach((name, n) => {
    FACES.forEach((face, f) => {
      const cuts = rooms[name][face];
      const perM = face === "y" ? TABLE / TABLE_UP_M : TABLE / TABLE_ALONG_M;
      const from = face === "y" ? 0 : TABLE / 2;
      let k = 0;
      for (let x = 0; x < TABLE; x++) {
        const at = ((x + 0.5 - from) / perM) * 10;
        while (k < cuts.length - 2 && at >= cuts[k + 1]) k++;
        const o = ((n * FACES.length + f) * TABLE + x) * 4;
        data[o] = THREE.DataUtils.toHalfFloat(k);
        data[o + 1] = THREE.DataUtils.toHalfFloat(cuts[k] / 10);
        data[o + 2] = THREE.DataUtils.toHalfFloat(cuts[k + 1] / 10);
        data[o + 3] = THREE.DataUtils.toHalfFloat(kindOf(name));
      }
    });
  });
  const texture = new THREE.DataTexture(data, TABLE, names.length * FACES.length, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.magFilter = texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Where a building stands: the middle of its foot, its half size and which way its x axis points (unit) */
export interface BuildingPlace {
  x: number;
  y: number;
  z: number;
  halfX: number;
  halfZ: number;
  axisX: number;
  axisZ: number;
}

const m0 = new THREE.Matrix4();
const mk = new THREE.Matrix4();
const at = new THREE.Vector3();
const box = new THREE.Box3();

/**
 * Gives every level of a building's geometry the numbers that turn its own coordinates into metres from the middle of
 * the building's foot (the levels are stored in units of their own). One value a draw: an instanced attribute with the
 * same value for each placement, which both renderers can read. Returns where each placement stands
 */
export function placeRooms(set: Readonly<CitySet>): BuildingPlace[] {
  const row = names.indexOf(set.name);
  const near = set.levels[0];
  box.makeEmpty();
  for (const mesh of near.view.meshes) {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    box.union(mesh.geometry.boundingBox!);
  }
  m0.fromArray(near.matrices);
  const unit = at.setFromMatrixColumn(m0, 0).length();
  const foot = new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2);
  m0.invert();
  set.levels.forEach((level) => {
    // this level's coordinates in the nearest level's
    mk.fromArray(level.matrices).premultiply(m0);
    const e = mk.elements;
    const scale = Math.hypot(e[0], e[1], e[2]) * unit;
    const frame = [(e[12] - foot.x) * unit, (e[13] - foot.y) * unit, (e[14] - foot.z) * unit, scale];
    // a box with the facade painted on it: its glass is told by its colour alone
    const triangles = level.view.meshes.reduce((n, mesh) => n + (mesh.geometry.index?.count ?? mesh.geometry.getAttribute("position").count) / 3, 0);
    const painted = triangles < PAINTED_TRIANGLES ? 1 : 0;
    const frames = new Float32Array(set.count * 4);
    const rows = new Float32Array(set.count * 2);
    for (let i = 0; i < set.count; i++) {
      frames.set(frame, i * 4);
      rows.set([row, painted], i * 2);
    }
    const frameAttribute = new THREE.InstancedBufferAttribute(frames, 4);
    const rowAttribute = new THREE.InstancedBufferAttribute(rows, 2);
    for (const mesh of [...level.view.meshes, ...(level.around?.meshes ?? [])]) {
      // a geometry of its own over the same buffers: two models can share one (Apt25_E and _O)
      const own = new THREE.BufferGeometry();
      own.setIndex(mesh.geometry.index);
      for (const [name, attribute] of Object.entries(mesh.geometry.attributes)) own.setAttribute(name, attribute);
      own.setAttribute("aLcRoomFrame", frameAttribute);
      own.setAttribute("aLcRoomRow", rowAttribute);
      own.boundingBox = mesh.geometry.boundingBox;
      own.boundingSphere = mesh.geometry.boundingSphere;
      mesh.geometry = own;
    }
  });
  const places: BuildingPlace[] = [];
  const halfX = ((box.max.x - box.min.x) / 2) * unit;
  const halfZ = ((box.max.z - box.min.z) / 2) * unit;
  for (let i = 0; i < set.count; i++) {
    m0.fromArray(near.matrices, i * 16);
    at.copy(foot).applyMatrix4(m0);
    const e = m0.elements;
    const len = Math.hypot(e[0], e[2]) || 1;
    places.push({ x: at.x, y: at.y, z: at.z, halfX, halfZ, axisX: e[0] / len, axisZ: e[2] / len });
  }
  return places;
}

const fract = (v: number): number => v - Math.floor(v);
/** The two numbers (0..1) a building draws its rooms with, from its place (m). As the shader has them */
export const buildingSeeds = (x: number, z: number): readonly [number, number] => [fract(x * 0.731 + z * 0.417), fract(x * 0.293 - z * 0.619)];
/** Whether the building's ground floor is a shop that is lit, and the light's hue there (linear) */
export function shopLight(seedA: number): readonly [number, number, number] | null {
  const open = fract(seedA * 7.13);
  if (open >= SHOPS[2]) return null;
  return open < SHOPS[0] ? [1, 0.68, 0.38] : open < SHOPS[1] ? [1, 0.82, 0.6] : [0.86, 0.94, 1];
}

/** What the WebGPU twin (webgpu/city-night.ts) needs of the above */
export const ROOM_LOOK = { table: TABLE, texelsPerMUp: TABLE / TABLE_UP_M, texelsPerMAlong: TABLE / TABLE_ALONG_M, rows: FACES.length, gain: WINDOW_GAIN, shops: SHOPS } as const;
export type RoomLook = typeof ROOM_LOOK;

/** What the shader is steered by; one set for every building material */
export interface RoomUniforms {
  uLcRooms: { value: THREE.Texture | null };
  /** The night share: the rooms come on one by one as it rises */
  uLcRoomNight: { value: number };
  /** Rooms with depth, blinds and curtains (0 on Low) */
  uLcRoomDepth: { value: number };
}

export const ROOM_VERTEX_PATCHES: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
attribute vec4 aLcRoomFrame;
attribute vec2 aLcRoomRow;
varying vec3 vLcRoomAt;
varying vec3 vLcRoomEye;
varying vec3 vLcRoomFace;
flat varying vec4 vLcRoomSeed;`,
  ],
  [
    "#include <project_vertex>",
    /* glsl */ `#include <project_vertex>
	#ifdef USE_INSTANCING
	{
		// metres from the middle of the building's foot, along its own axes
		vLcRoomAt = position * aLcRoomFrame.w + aLcRoomFrame.xyz;
		vLcRoomFace = normal;
		mat3 lcTurn = mat3( instanceMatrix );
		lcTurn = mat3( normalize( lcTurn[ 0 ] ), normalize( lcTurn[ 1 ] ), normalize( lcTurn[ 2 ] ) );
		vLcRoomEye = ( ( instanceMatrix * vec4( position, 1.0 ) ).xyz - cameraPosition ) * lcTurn;
		// drawn from the building's place, so the same rooms are lit every night and at every level of detail
		vec2 lcFoot = ( instanceMatrix * vec4( - aLcRoomFrame.xyz / aLcRoomFrame.w, 1.0 ) ).xz;
		vLcRoomSeed = vec4( fract( dot( lcFoot, vec2( 0.731, 0.417 ) ) ), fract( dot( lcFoot, vec2( 0.293, -0.619 ) ) ), aLcRoomRow );
	}
	#else
		vLcRoomAt = vLcRoomEye = vec3( 0.0 );
		vLcRoomFace = vec3( 0.0, 1.0, 0.0 );
		vLcRoomSeed = vec4( 0.0 );
	#endif`,
  ],
];

/** @param pane the material is glass all over (a shop's window, a glass door), not a facade with windows in its texture */
export const roomFragmentPatches = (pane: boolean): readonly ShaderPatch[] => [
  [
    "#include <common>",
    /* glsl */ `#include <common>
uniform highp sampler2D uLcRooms;
uniform float uLcRoomNight;
uniform float uLcRoomDepth;
varying vec3 vLcRoomAt;
varying vec3 vLcRoomEye;
varying vec3 vLcRoomFace;
flat varying vec4 vLcRoomSeed;
float lcDraw( const in ivec3 cell, const in uint salt ) {
	uvec3 q = uvec3( cell + 64 );
	uint h = q.x * 374761393u + q.y * 668265263u + q.z * 2246822519u + salt * 3266489917u;
	h = ( h ^ ( h >> 13u ) ) * 1274126177u;
	return float( ( h ^ ( h >> 16u ) ) & 0xffffu ) / 65536.0;
}
// Incandescent to daylight, as lamps are sold
vec3 lcLampHue( const in float t ) {
	return t < 0.5 ? vec3( 1.0, 0.51, 0.19 ) : t < 0.76 ? vec3( 1.0, 0.63, 0.32 ) : t < 0.93 ? vec3( 1.0, 0.8, 0.57 ) : vec3( 0.8, 0.92, 1.0 );
}
// The light that comes out of the window here, and how much of the surface is glass (a)
vec4 lcRoomLight( const in vec3 albedo, const in float rough ) {
	vec3 face = vLcRoomFace;
	if ( abs( face.y ) > 0.5 ) return vec4( 0.0 );
	${
    pane
      ? "float pane = 1.0;"
      : /* glsl */ `// glass is smooth and dark in the maps; the far boxes have a picture of the facade and no roughness
	float lum = dot( albedo, vec3( 0.3, 0.6, 0.1 ) );
	float pane = vLcRoomSeed.w > 0.5 ? 1.0 - smoothstep( 0.03, 0.1, lum ) : ( 1.0 - smoothstep( 0.16, 0.32, rough ) ) * ( 1.0 - smoothstep( 0.06, 0.2, lum ) );
	if ( pane < 0.02 ) return vec4( 0.0 );`
  }
	bool alongZ = abs( face.x ) > abs( face.z );
	float u = alongZ ? vLcRoomAt.z : vLcRoomAt.x;
	int side = alongZ ? ( face.x > 0.0 ? 1 : 2 ) : ( face.z > 0.0 ? 3 : 4 );
	int row = int( vLcRoomSeed.z + 0.5 ) * ${FACES.length};
	vec4 storey = texelFetch( uLcRooms, ivec2( clamp( vLcRoomAt.y * ${(TABLE / TABLE_UP_M).toFixed(4)}, 0.0, ${TABLE - 1}.0 ), row ), 0 );
	vec4 room = texelFetch( uLcRooms, ivec2( clamp( u * ${(TABLE / TABLE_ALONG_M).toFixed(4)} + ${TABLE / 2}.0, 0.0, ${TABLE - 1}.0 ), row + side ), 0 );
	float kind = storey.w;
	ivec3 cell = ivec3( room.x, storey.x, side + row );
	bool shop = storey.x < 0.5 && kind < 1.5;

	// who is in: a home is two rooms or so, an office floor works late as a whole or hardly at all
	float own = fract( lcDraw( cell, 1u ) + vLcRoomSeed.x );
	float flatOf = fract( lcDraw( ivec3( ( cell.x + cell.y % 2 ) / 2, cell.yz ), 2u ) + vLcRoomSeed.y );
	float floorOf = fract( lcDraw( ivec3( 0, cell.y, row ), 3u ) + vLcRoomSeed.x );
	float busy = 0.75 + 0.5 * fract( vLcRoomSeed.y * 5.31 );
	float share;
	float hue;
	float level;
	if ( shop ) {
		float open = fract( vLcRoomSeed.x * 7.13 );
		share = open < ${SHOPS[2].toFixed(3)} ? 0.9 : 0.12;
		hue = open < ${SHOPS[0].toFixed(3)} ? 0.6 : open < ${SHOPS[1].toFixed(3)} ? 0.85 : 0.97;
		level = 1.5 + 1.1 * own;
	} else if ( kind > 0.5 && kind < 1.5 ) {
		share = ( floorOf < 0.14 ? 0.92 : floorOf < 0.5 ? 0.4 : 0.1 ) * busy;
		own = mix( own, flatOf, 0.5 );
		hue = 0.5 + 0.5 * fract( floorOf * 9.7 );
		level = 0.5 + 0.55 * fract( floorOf * 23.1 );
	} else {
		share = flatOf < 0.7 * busy ? 0.7 : 0.05;
		hue = fract( flatOf * 13.7 ) * ( own < 0.1 ? 1.0 : 0.9 );
		level = 0.35 + 0.85 * fract( own * 7.9 ) * fract( flatOf * 5.3 );
	}
	// the lamps go on one after the other as it gets dark
	share *= smoothstep( 0.0, 0.7, uLcRoomNight + 0.25 * fract( own * 31.0 ) * uLcRoomNight );
	vec3 tint = lcLampHue( hue );
	// too far to tell the rooms apart: what the wall gives on average, instead of a shimmer
	float far = length( vLcRoomEye );
	float lit = mix( step( own, share ), share, smoothstep( 800.0, 1600.0, far ) );
	if ( lit < 0.004 ) return vec4( 0.0 );
	vec3 inside = vec3( shop ? 0.62 : 0.4 + 0.42 * fract( own * 17.3 ) );

	// close by: the room itself
	float near = uLcRoomDepth * ( 1.0 - smoothstep( 70.0, 110.0, far ) );
	if ( near > 0.0 ) {
		float w = max( room.z - room.y, 1.0 );
		float h = max( storey.z - storey.y, 1.0 );
		vec2 p = vec2( u - room.y, vLcRoomAt.y - storey.y );
		// the sight line in the room's axes: along the face, up, in
		vec3 d = vec3( alongZ ? vLcRoomEye.z : vLcRoomEye.x, vLcRoomEye.y, abs( alongZ ? vLcRoomEye.x : vLcRoomEye.z ) );
		d = d / max( far, 1e-3 );
		float deep = shop ? 7.0 : kind > 0.5 ? 6.0 : 4.2;
		float tx = ( ( d.x > 0.0 ? w : 0.0 ) - p.x ) / ( abs( d.x ) < 1e-3 ? 1e-3 : d.x );
		float ty = ( ( d.y > 0.0 ? h - 0.3 : 0.15 ) - p.y ) / ( abs( d.y ) < 1e-3 ? 1e-3 : d.y );
		float tz = deep / max( d.z, 1e-3 );
		float t = max( 0.0, min( tx, min( ty, tz ) ) );
		vec3 hit = vec3( p, 0.0 ) + d * t;
		// lit by a lamp under the ceiling, brighter near it
		vec3 lampAt = vec3( w * 0.5, h - 0.5, deep * 0.55 );
		float glow = 1.15 / ( 1.0 + 0.16 * dot( hit - lampAt, hit - lampAt ) );
		float wall = t == tz ? 0.95 : t == ty ? ( d.y > 0.0 ? 1.15 : 0.32 ) : 0.75;
		// something stands along the back wall
		if ( t == tz ) {
			float stand = lcDraw( ivec3( int( hit.x * 1.1 ), cell.yz * 7 + cell.x ), 5u );
			if ( hit.y < 0.7 + 1.4 * stand ) wall *= 0.4 + 0.45 * fract( stand * 11.0 );
		}
		if ( ! shop && t == ty && d.y > 0.0 && kind > 0.5 && fract( hit.z * 0.42 ) < 0.18 && abs( fract( hit.x * 0.5 ) - 0.5 ) < 0.3 ) wall = 3.2;
		// the corners of a room are its darkest places
		if ( t < ty ) wall *= 0.62 + 0.38 * smoothstep( 0.0, 0.9, min( min( hit.y, h - hit.y ), t == tz ? min( hit.x, w - hit.x ) : deep - hit.z ) );
		vec3 seen = vec3( ( 0.22 + glow ) * wall );
		if ( shop ) {
			float along = t == tz ? hit.x : hit.z + 40.0;
			bool shelves = fract( vLcRoomSeed.y * 17.3 ) < 0.4;
			// two shops in five have shelves full of things along their walls
			if ( t < ty && hit.y < 2.1 && shelves ) {
				float board = hit.y / 0.42;
				// goods of a kind stand together, none two alike
				ivec3 item = ivec3( int( along * 8.0 ), int( board ), cell.x * 5 + row );
				float a = lcDraw( item, 7u );
				float b = lcDraw( ivec3( int( along * 1.3 ), item.yz ), 8u );
				vec3 thing = mix( vec3( 0.42 ), 0.5 + 0.5 * cos( 6.283 * ( b + vec3( 0.0, 0.33, 0.67 ) ) ), 0.24 ) * ( 0.2 + 0.7 * a * b );
				seen = ( 0.22 + glow ) * ( fract( board ) > 0.6 + 0.3 * a ? vec3( 0.14 ) : fract( board ) < 0.1 ? vec3( 0.6 ) : thing );
			}
			// ... the others are lobbies and offices: a counter's height of darker panelling, a framed picture here and there
			if ( t < ty && ! shelves ) {
				float hung = lcDraw( ivec3( int( along * 0.45 ), cell.x, cell.z ), 7u );
				float edge = max( abs( fract( along * 0.45 ) - 0.5 ) / ( 0.1 + 0.3 * hung ), abs( hit.y - 1.7 ) / 0.42 );
				if ( hit.y < 0.95 ) seen *= 0.5;
				else if ( hung < 0.3 && edge < 1.0 ) seen *= edge > 0.86 ? 0.12 : 0.3 + 0.4 * smoothstep( 1.4 + hung, 1.65 + hung, hit.y );
			}
			// rows of lamps in the ceiling
			if ( t == ty && d.y > 0.0 && abs( fract( hit.x * 0.55 ) - 0.5 ) < 0.09 && fract( hit.z * 0.7 ) < 0.6 ) seen = vec3( 3.4 );
		} else {
			float dress = fract( own * 41.0 + flatOf * 3.0 );
			// a curtain drawn, lit from behind; a blind part of the way down
			if ( dress < 0.24 ) seen = vec3( 0.44 * ( 0.86 + 0.14 * sin( p.x * 21.0 ) ) * ( 0.75 + 0.25 * p.y / h ) );
			else if ( dress < 0.5 && p.y > h * ( 0.35 + 0.9 * ( dress - 0.24 ) ) ) seen = vec3( 0.5 * ( 0.85 + 0.15 * step( 0.3, fract( p.y * 11.0 ) ) ) );
		}
		inside = mix( inside, seen, near );
	}
	return vec4( tint * inside * ( lit * level * pane ), pane * lit );
}`,
  ],
  [
    "#include <emissivemap_fragment>",
    /* glsl */ `#include <emissivemap_fragment>
	if ( uLcRoomNight > 0.0 ) {
		vec4 lcRoom = lcRoomLight( diffuseColor.rgb, roughnessFactor );
		totalEmissiveRadiance += lcRoom.rgb * ${WINDOW_GAIN.toFixed(2)};${pane ? "\n\t\tdiffuseColor.a = max( diffuseColor.a, min( 1.0, lcRoom.a ) );" : ""}
	}`,
  ],
];
