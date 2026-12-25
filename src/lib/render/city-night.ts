import * as THREE from "three";
import type { StreetNetwork } from "@/lib/streets";
import { citySets, citySignals, type CitySet } from "./city-scenery";
import { buildingSeeds, hasRooms, placeRooms, ROOM_LOOK, ROOM_VERTEX_PATCHES, roomFragmentPatches, roomTable, shopLight, type BuildingPlace, type RoomUniforms } from "./city-windows";
import type { FloodlitNightLook } from "./golden-hour-environment";
import { FLOOD } from "./lighting-look";
import { applyNodePatch } from "./node-patches";
import { scalePointsWithRender } from "./point-scale";
import { patchShader, type ShaderPatch } from "./shader-patch";
import {
  chainShaderPatch,
  lampLight,
  linearToSrgb,
  POOL_HANDOFF_MAX,
  SRGB_TO_LINEAR,
  type VenueLampLight,
  type VenueNightLighting,
  type VenueWetLamp,
} from "./venue-night-lighting";

/*
 * Night in the free-roam city (city-scenery.ts). It is a VenueNightLighting as a circuit's lamps are
 * (venue-night-lighting.ts, mode "lamps": the moon stays the key light), so the cars, the wet road, the rain and the
 * time of day take it as they take a circuit's. What differs is where the light comes from and how it lands:
 *
 *  - The lamps are placements in the scenery file, two thousand of them over 2 x 2 km, not meshes of the track's model.
 *    Each street has its own kind (old sodium, warm or neutral LED), each lamp its own strength, and a few are out.
 *  - One map of the light on the ground, seen from above, for the whole city: every lamp's light as it falls off round
 *    its foot, longer along the street, the shops' light on the pavement in front of them, and a little of both thrown
 *    back by the road and the walls. Its alpha is the ground's height, so a wall is lit up to the lamps and hardly above
 *    them (a circuit's map lights whatever stands on the spot, however high), and it is read a few metres out from
 *    the wall, where the light that reaches it falls.
 *  - The windows (city-windows.ts), the lamps' glass, the billboards.
 *
 * Costs per frame: nothing here (the uniforms change only when the night share does); in the shaders one texture read
 * for the light, and the windows' on the buildings.
 */

/**
 * Between lit streets the moon is hardly there, and what is dark is lit by the glow in the haze, not by a blue sky; the
 * camera is set for the street, not for a country road (the exposure of a moonlit night is 1.85)
 */
export const CITY_NIGHT_LOOK: Readonly<FloodlitNightLook> = {
  keyColor: 0x8d9cc4,
  keyIntensity: 0.2,
  // as the moon's: the shadows stay where they were
  keyElevationDeg: 35,
  fillIntensity: 0.3,
  fillSky: 0x4d463f,
  fillGround: 0x4a3a28,
  environmentIntensity: 0.5,
  exposure: 1.5,
  fogColor: 0x1d1813,
  skyGlow: [0.052, 0.034, 0.019],
};

/** What a lamp's light is multiplied by: the map holds 0..1 */
const LIGHT_SCALE = 6;
/** Light on the ground under a lamp of strength 1, as a share of LIGHT_SCALE */
const LAMP_PEAK = 0.82;
/** How far a lamp lights along its street and across it (m): where its light has fallen to about a third */
const LAMP_ALONG_M = 9.5;
const LAMP_ACROSS_M = 7.2;
const LAMP_REACH_M = 32;
/** Share of the light the road and the walls throw back, and how far it spreads (m) */
const BOUNCE_SHARE = 0.11;
const BOUNCE_SPREAD_M = 26;
/** The shops' light on the pavement: strength, and how far out it reaches (m) */
const SHOP_SPILL = 0.75;
const SHOP_REACH_M = 9;
/** The halo round a lamp's head (m): close round it, and the wide faint one */
const GLOW_SIZE_M = 2.6;
const GLARE_SIZE_M = 7;
const WET_LAMP = 30;
/** A lamp's glass, as it is drawn (linear radiance) */
const LAMP_GLASS = 14;

/** Street lamps of a kind (linear colour) and how common */
const LAMP_KINDS: readonly { color: readonly [number, number, number]; share: number }[] = [
  // high-pressure sodium
  { color: [1, 0.5, 0.17], share: 0.42 },
  // LED, 3000 K and 4000 K
  { color: [1, 0.72, 0.42], share: 0.36 },
  { color: [1, 0.86, 0.68], share: 0.22 },
];

export interface CityLamp {
  /** The head */
  x: number;
  y: number;
  z: number;
  groundY: number;
  /** The street's direction at the lamp, and toward the road (unit) */
  alongX: number;
  alongZ: number;
  color: readonly [number, number, number];
  /** 0 a lamp that is out */
  strength: number;
}

/**
 * How much of the city's light is on with the sun this high (degrees), 0..1: it comes on before a circuit's does
 * (nightShareOf), as the streets are in the buildings' shade long before the sky is dark. All of it soon after sunset
 */
export function cityLightShare(elevationDeg: number): number {
  return 1 - THREE.MathUtils.smoothstep(elevationDeg, -1.5, 6);
}

/** 0..1 from two whole numbers, the same every time */
export function draw(a: number, b: number): number {
  let h = Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The nearest street's id and direction, from a grid of the streets' points (2,000 lamps x 216 streets otherwise) */
function streetLookup(net: StreetNetwork | null): (x: number, z: number) => { id: number; dirX: number; dirZ: number } | null {
  if (!net) return () => null;
  const CELL = 40;
  const grid = new Map<string, [street: number, point: number][]>();
  for (const street of net.streets) {
    for (let i = 0; i + 1 < street.at.length; i++) {
      const [x0, z0, x1, z1] = [street.points[i * 3], street.points[i * 3 + 2], street.points[i * 3 + 3], street.points[i * 3 + 5]];
      const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (CELL / 2)));
      let last = "";
      for (let s = 0; s <= steps; s++) {
        const key = `${Math.floor((x0 + ((x1 - x0) * s) / steps) / CELL)},${Math.floor((z0 + ((z1 - z0) * s) / steps) / CELL)}`;
        if (key === last) continue;
        last = key;
        const list = grid.get(key);
        if (list) list.push([street.id, i]);
        else grid.set(key, [[street.id, i]]);
      }
    }
  }
  return (x, z) => {
    let best: { id: number; dirX: number; dirZ: number } | null = null;
    let bestD = Infinity;
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let gz = cz - 1; gz <= cz + 1; gz++) {
      for (let gx = cx - 1; gx <= cx + 1; gx++) {
        for (const [id, i] of grid.get(`${gx},${gz}`) ?? []) {
          const p = net.streets[id].points;
          const [x0, z0] = [p[i * 3], p[i * 3 + 2]];
          const dx = p[i * 3 + 3] - x0;
          const dz = p[i * 3 + 5] - z0;
          const l2 = dx * dx + dz * dz || 1;
          const t = Math.min(1, Math.max(0, ((x - x0) * dx + (z - z0) * dz) / l2));
          const d = Math.hypot(x - x0 - dx * t, z - z0 - dz * t);
          if (d >= bestD) continue;
          bestD = d;
          const l = Math.sqrt(l2);
          best = { id, dirX: dx / l, dirZ: dz / l };
        }
      }
    }
    return best;
  };
}

const isLampGlass = (name: string): boolean => /^SM_StreetLight.*_GlassExt$/.test(name);
const isLampGlassOf = (name: string): boolean => /^SM_StreetLight.*_Glass(Ext|Int)$/.test(name);
const isLampPost = (name: string): boolean => /^SM_StreetLight\d+(_A)?$/.test(name);

/** Every street lamp: its head (the glass is a model of its own), the ground under it, its street's kind of light */
export function cityLamps(sets: readonly Readonly<CitySet>[], net: StreetNetwork | null): CityLamp[] {
  const streetAt = streetLookup(net);
  // the posts' feet, to find the ground under a head (its own post stands within an arm's length)
  const CELL = 8;
  const feet = new Map<string, [x: number, y: number, z: number][]>();
  for (const set of sets) {
    if (!isLampPost(set.name)) continue;
    const level = set.levels[0];
    const box = new THREE.Box3();
    for (const mesh of level.view.meshes) {
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      box.union(mesh.geometry.boundingBox!);
    }
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (let i = 0; i < set.count; i++) {
      m.fromArray(level.matrices, i * 16);
      p.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2).applyMatrix4(m);
      const key = `${Math.floor(p.x / CELL)},${Math.floor(p.z / CELL)}`;
      const list = feet.get(key);
      if (list) list.push([p.x, p.y, p.z]);
      else feet.set(key, [[p.x, p.y, p.z]]);
    }
  }
  const lamps: CityLamp[] = [];
  for (const set of sets) {
    if (!isLampGlass(set.name)) continue;
    for (let i = 0; i < set.count; i++) {
      const x = set.spheres[i * 4];
      const y = set.spheres[i * 4 + 1];
      const z = set.spheres[i * 4 + 2];
      let groundY = y - 7.7;
      let best = 6;
      for (let gz = -1; gz <= 1; gz++) {
        for (let gx = -1; gx <= 1; gx++) {
          for (const f of feet.get(`${Math.floor(x / CELL) + gx},${Math.floor(z / CELL) + gz}`) ?? []) {
            const d = Math.hypot(f[0] - x, f[2] - z);
            if (d < best && f[1] < y) {
              best = d;
              groundY = f[1];
            }
          }
        }
      }
      const street = streetAt(x, z);
      let pick = draw(street?.id ?? 0, 17);
      let kind = 0;
      while (kind < LAMP_KINDS.length - 1 && pick >= LAMP_KINDS[kind].share) pick -= LAMP_KINDS[kind++].share;
      const px = Math.round(x * 4);
      const pz = Math.round(z * 4);
      // now and then a lamp of another kind among them, where one was replaced
      if (draw(px, pz) < 0.05) kind = (kind + 1) % LAMP_KINDS.length;
      const own = draw(pz, px);
      const hue = 0.94 + 0.12 * draw(px + 3, pz + 5);
      const c = LAMP_KINDS[kind].color;
      lamps.push({
        x,
        y,
        z,
        groundY,
        alongX: street?.dirX ?? 1,
        alongZ: street?.dirZ ?? 0,
        color: [c[0], Math.min(1, c[1] * hue), Math.min(1, c[2] * hue * hue)],
        // most within a fifth of each other, a few old and dim, one in sixty out
        strength: own < 0.017 ? 0 : own < 0.07 ? 0.45 : 0.82 + 0.36 * draw(px + 11, pz - 7),
      });
    }
  }
  return lamps;
}

/** The light on the ground, from above */
export interface CityLightMap {
  /** RGBA: the light's colour in sRGB, 1 = LIGHT_SCALE; the ground's height between `lowY` and `lowY + spanY` */
  data: Uint8Array;
  size: number;
  /** min x, min z, 1 / size x, 1 / size z */
  box: THREE.Vector4;
  lowY: number;
  spanY: number;
}

/** Light a distance from a lamp's foot, over the squared distance in units of its reach (a table: the splat reads it a few million times) */
const FALLOFF_N = 1024;
const FALLOFF_MAX = 18;
const FALLOFF = Float32Array.from({ length: FALLOFF_N + 1 }, (_, i) => {
  const q = (i / FALLOFF_N) * FALLOFF_MAX;
  const t = Math.max(0, 1 - q / FALLOFF_MAX);
  // the light of a small source above the ground, eased to nothing at the table's end
  return Math.pow(1 + q, -1.5) * (1 - (1 - t) * (1 - t) * (1 - t) * (1 - t));
});

/** Two box blurs each way, about a Gaussian of `radius` cells */
function blur(field: Float32Array, n: number, channels: number, radius: number): void {
  const tmp = new Float32Array(field.length);
  const norm = 1 / (2 * radius + 1);
  const pass = (src: Float32Array, dst: Float32Array, step: number, line: number) => {
    for (let l = 0; l < n; l++) {
      for (let ch = 0; ch < channels; ch++) {
        const start = l * line * channels + ch;
        const s = step * channels;
        let sum = 0;
        for (let i = 0; i <= radius && i < n; i++) sum += src[start + i * s];
        for (let i = 0; i < n; i++) {
          dst[start + i * s] = sum * norm;
          if (i + radius + 1 < n) sum += src[start + (i + radius + 1) * s];
          if (i - radius >= 0) sum -= src[start + (i - radius) * s];
        }
      }
    }
  };
  for (let k = 0; k < 2; k++) {
    pass(field, tmp, 1, n);
    pass(tmp, field, n, 1);
  }
}

export function buildCityLightMap(lamps: readonly CityLamp[], shops: readonly { place: BuildingPlace; color: readonly [number, number, number] }[], size: number): CityLightMap {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, lowY = Infinity, highY = -Infinity;
  for (const l of lamps) {
    minX = Math.min(minX, l.x);
    maxX = Math.max(maxX, l.x);
    minZ = Math.min(minZ, l.z);
    maxZ = Math.max(maxZ, l.z);
    lowY = Math.min(lowY, l.groundY);
    highY = Math.max(highY, l.groundY);
  }
  if (!lamps.length) minX = minZ = lowY = 0, maxX = maxZ = highY = 1;
  const span = Math.max(maxX - minX, maxZ - minZ) + 2 * LAMP_REACH_M;
  minX = (minX + maxX - span) / 2;
  minZ = (minZ + maxZ - span) / 2;
  lowY -= 1;
  const spanY = highY + 1 - lowY;
  const perM = size / span;
  const light = new Float32Array(size * size * 3);
  const ground = new Float32Array(size * size * 2);
  /** A light laid down round (cx, cz): `at` gives its strength for an offset in metres; `share`: how much of it lands, by texel */
  const lay = (cx: number, cz: number, y: number, reach: number, r: number, g: number, b: number, at: (dx: number, dz: number) => number, share?: Float32Array) => {
    const x0 = Math.max(0, Math.floor((cx - reach - minX) * perM));
    const x1 = Math.min(size - 1, Math.ceil((cx + reach - minX) * perM));
    const z0 = Math.max(0, Math.floor((cz - reach - minZ) * perM));
    const z1 = Math.min(size - 1, Math.ceil((cz + reach - minZ) * perM));
    for (let pz = z0; pz <= z1; pz++) {
      const dz = (pz + 0.5) / perM + minZ - cz;
      for (let px = x0; px <= x1; px++) {
        const o = pz * size + px;
        const v = share ? (share[o] > 0 ? share[o] * at((px + 0.5) / perM + minX - cx, dz) : 0) : at((px + 0.5) / perM + minX - cx, dz);
        if (v <= 0) continue;
        light[o * 3] += r * v;
        light[o * 3 + 1] += g * v;
        light[o * 3 + 2] += b * v;
        ground[o * 2] += y * v;
        ground[o * 2 + 1] += v;
      }
    }
  };
  for (const l of lamps) {
    const k = LAMP_PEAK * l.strength;
    // a dead lamp still knows the ground under it
    const w = Math.max(k, 1e-4);
    lay(l.x, l.z, l.groundY, LAMP_REACH_M, l.color[0] * w, l.color[1] * w, l.color[2] * w, (dx, dz) => {
      const a = (dx * l.alongX + dz * l.alongZ) / LAMP_ALONG_M;
      const c = (dz * l.alongX - dx * l.alongZ) / LAMP_ACROSS_M;
      const q = a * a + c * c;
      return q >= FALLOFF_MAX ? 0 : FALLOFF[(q * (FALLOFF_N / FALLOFF_MAX)) | 0];
    });
  }
  // The shops' windows look at the street: they light the pavement where the lamps do, not the yards behind
  const street = new Float32Array(size * size);
  for (let i = 0; i < street.length; i++) street[i] = Math.min(1, light[i * 3] * 20);
  for (const { place: p, color } of shops) {
    const reach = Math.hypot(p.halfX, p.halfZ) + SHOP_REACH_M;
    lay(p.x, p.z, p.y, reach, color[0] * SHOP_SPILL, color[1] * SHOP_SPILL, color[2] * SHOP_SPILL, (dx, dz) => {
      const a = Math.abs(dx * p.axisX + dz * p.axisZ) - p.halfX;
      const c = Math.abs(dz * p.axisX - dx * p.axisZ) - p.halfZ;
      // out from the nearest wall; inside the building there is nothing to light
      const d = a > 0 && c > 0 ? Math.hypot(a, c) : Math.max(a, c);
      return d < -1.5 || d > SHOP_REACH_M ? 0 : Math.exp(-Math.max(0, d) / 2.6) * (1 - Math.max(0, d) / SHOP_REACH_M);
    }, street);
  }

  // What the road and the walls throw back: the light spread wide, at an eighth of the resolution
  const small = Math.max(1, Math.round(size / 8));
  const cell = size / small;
  const back = new Float32Array(small * small * 3);
  // ... and the ground's height where no lamp reaches: its neighbourhood's
  const lie = new Float32Array(small * small * 2);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const o = z * size + x;
      const k = Math.floor(z / cell) * small + Math.floor(x / cell);
      back[k * 3] += light[o * 3];
      back[k * 3 + 1] += light[o * 3 + 1];
      back[k * 3 + 2] += light[o * 3 + 2];
      lie[k * 2] += ground[o * 2];
      lie[k * 2 + 1] += ground[o * 2 + 1];
    }
  }
  for (let i = 0; i < back.length; i++) back[i] *= BOUNCE_SHARE / (cell * cell);
  blur(back, small, 3, Math.max(1, Math.round((BOUNCE_SPREAD_M * perM) / cell / 1.4)));
  blur(lie, small, 2, Math.max(1, Math.round((3 * LAMP_REACH_M * perM) / cell)));

  const data = new Uint8Array(size * size * 4);
  // linear to sRGB bytes through a table: 12 million values
  const N = 4096;
  const encode = Uint8Array.from({ length: N + 1 }, (_, i) => Math.round(255 * linearToSrgb(i / N)));
  for (let z = 0; z < size; z++) {
    const fz = Math.min(small - 1.001, Math.max(0, (z + 0.5) / cell - 0.5));
    const z0 = Math.floor(fz);
    const tz = fz - z0;
    for (let x = 0; x < size; x++) {
      const o = z * size + x;
      const fx = Math.min(small - 1.001, Math.max(0, (x + 0.5) / cell - 0.5));
      const x0 = Math.floor(fx);
      const tx = fx - x0;
      const k = (z0 * small + x0) * 3;
      const r = small > 1 ? small * 3 : 0;
      const c = small > 1 ? 3 : 0;
      let peak = 0;
      const v = [0, 0, 0];
      for (let ch = 0; ch < 3; ch++) {
        const a = back[k + ch] + (back[k + c + ch] - back[k + ch]) * tx;
        const b = back[k + r + ch] + (back[k + r + c + ch] - back[k + r + ch]) * tx;
        v[ch] = light[o * 3 + ch] + a + (b - a) * tz;
        if (v[ch] > peak) peak = v[ch];
      }
      // where pools meet they add up; eased in at the top by the strongest channel, so the hue stays
      const fit = peak > 0.6 ? (0.6 + 0.4 * (1 - Math.exp(-(peak - 0.6) / 0.4))) / peak : 1;
      for (let ch = 0; ch < 3; ch++) data[o * 4 + ch] = encode[Math.min(N, Math.round(v[ch] * fit * N))];
      const near = ground[o * 2 + 1] + lie[(k / 3) * 2 + 1] * 1e-3;
      const y = near > 0 ? (ground[o * 2] + lie[(k / 3) * 2] * 1e-3) / near : lowY;
      data[o * 4 + 3] = Math.min(255, Math.max(0, Math.round(((y - lowY) / spanY) * 255)));
    }
  }
  return { data, size, box: new THREE.Vector4(minX, minZ, 1 / span, 1 / span), lowY, spanY };
}

const LIGHT_VERTEX_PATCHES: readonly ShaderPatch[] = [
  ["#include <common>", "#include <common>\nvarying vec3 vLcCityAt;"],
  [
    "#include <project_vertex>",
    /* glsl */ `#include <project_vertex>
	{
		vec4 lcCityAt = vec4( transformed, 1.0 );
		#ifdef USE_BATCHING
			lcCityAt = batchingMatrix * lcCityAt;
		#endif
		#ifdef USE_INSTANCING
			lcCityAt = instanceMatrix * lcCityAt;
		#endif
		vLcCityAt = ( modelMatrix * lcCityAt ).xyz;
	}`,
  ],
];

const LIGHT_FRAGMENT_PATCHES: readonly ShaderPatch[] = [
  [
    "#include <common>",
    /* glsl */ `#include <common>
uniform sampler2D uLcCityMap;
uniform vec4 uLcCityBox;
uniform vec2 uLcCityGround;
uniform float uLcCityNight;
uniform float uLcCityLight;
varying vec3 vLcCityAt;
// The lamps' and the shops' light on a surface facing \`up\` (world): read a little way out from a wall, where the light
// that reaches it stands, whole on the ground, less on a wall, little on what faces down; and hardly any above the lamps
vec3 lcCityLight( const in vec3 up ) {
	vec4 light = texture2D( uLcCityMap, ( vLcCityAt.xz + up.xz * 3.0 - uLcCityBox.xy ) * uLcCityBox.zw );
	float above = vLcCityAt.y - uLcCityGround.x - light.a * uLcCityGround.y;
	float reach = max( 1.0 - smoothstep( 4.5, 9.5, above ), 0.1 * exp( -0.06 * max( above, 0.0 ) ) );
	float facing = up.y > 0.0 ? mix( 0.45, 1.0, up.y ) : mix( 0.45, 0.2, - up.y );
	return light.rgb * ( uLcCityLight * uLcCityNight * reach * facing );
}`,
  ],
  [
    "#include <lights_fragment_end>",
    /* glsl */ `
	#if defined( RE_IndirectDiffuse )
		if ( uLcCityNight > 0.0 ) irradiance += lcCityLight( inverseTransformDirection( normal, viewMatrix ) );
	#endif
#include <lights_fragment_end>`,
  ],
];

/** The lamps' glass: as bright as its lamp, in its lamp's colour (both out of the light map, under the head) */
const LAMP_GLASS_PATCHES: readonly ShaderPatch[] = [
  [
    "#include <emissivemap_fragment>",
    /* glsl */ `#include <emissivemap_fragment>
	if ( uLcCityNight > 0.0 ) {
		vec3 lcLamp = texture2D( uLcCityMap, ( vLcCityAt.xz - uLcCityBox.xy ) * uLcCityBox.zw ).rgb;
		float lcPeak = max( lcLamp.r, max( lcLamp.g, lcLamp.b ) );
		totalEmissiveRadiance += mix( lcLamp / max( lcPeak, 1e-3 ), vec3( 1.0 ), 0.25 ) * ( ${LAMP_GLASS.toFixed(1)} * uLcCityNight * smoothstep( 0.2, 0.55, lcPeak ) );
		diffuseColor.a = mix( diffuseColor.a, 1.0, uLcCityNight );
	}`,
  ],
];

/** What is lit from inside or by lamps of its own: its picture at this strength at night */
const GLOWING: readonly { material: RegExp; strength: number }[] = [
  { material: /^M_Building_Master_Inst$/, strength: 0.75 },
  { material: /^MI_FoodCart_Ads$/, strength: 0.6 },
];

/** A halo that has no edge, however dark what is behind it: `strength` in the middle, falling with the power `fall` */
function haloSprite(strength: number, fall: number): THREE.Texture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  for (let i = 0; i <= 16; i++) g.addColorStop(i / 16, `rgba(255,255,255,${(strength * (1 - i / 16) ** fall).toFixed(4)})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

const isStandard = (m: THREE.Material): m is THREE.MeshStandardMaterial => (m as THREE.MeshStandardMaterial).isMeshStandardMaterial === true;

export interface CityNightOptions {
  streets: StreetNetwork | null;
  /** WebGL's nearest lamps as real lights on the cars take their part out of the cars' light (setPoolHandoff) */
  poolHandoff?: boolean;
}

/** The light map's side (px): two metres each over this city, a quarter of a lamp's pool */
const MAP_SIZE = 1024;

/** Sets up the city's night under the circuit's root. null without a city or its lamps. Call once its model is in */
export function createCityNight(root: THREE.Object3D, opts: CityNightOptions): VenueNightLighting | null {
  const sets = citySets();
  const lamps = cityLamps(sets, opts.streets);
  if (!lamps.length) return null;
  const group = new THREE.Group();
  group.name = "CityNight";
  const disposables: { dispose(): void }[] = [];

  // --- The windows ----------------------------------------------------------------
  const shops: { place: BuildingPlace; color: readonly [number, number, number] }[] = [];
  const roomUniforms: RoomUniforms = { uLcRooms: { value: null }, uLcRoomNight: { value: 0 }, uLcRoomDepth: { value: 1 } };
  const facades = new Set<THREE.Material>();
  /** The buildings' glass: materials of its own, as street lamps and fountains wear the same one */
  const panes = new Map<THREE.Material, THREE.Material>();
  for (const set of sets) {
    if (!hasRooms(set.name)) continue;
    for (const place of placeRooms(set)) {
      const color = /House/.test(set.name) ? null : shopLight(buildingSeeds(place.x, place.z)[0]);
      if (color) shops.push({ place, color });
    }
    for (const level of set.levels) {
      for (const mesh of [...level.view.meshes, ...(level.around?.meshes ?? [])]) {
        const mat = mesh.material as THREE.Material;
        if (!isStandard(mat)) continue;
        if (/Glass|MaterialInstanceDynamic/.test(mat.name)) {
          let own = panes.get(mat);
          if (!own) {
            own = mat.clone();
            panes.set(mat, own);
            disposables.push(own);
          }
          mesh.material = own;
        } else if (!/Facade/.test(mat.name)) facades.add(mat);
      }
    }
  }
  if (facades.size || panes.size) {
    const table = roomTable();
    roomUniforms.uLcRooms.value = table;
    disposables.push(table);
    const patchRooms = (mat: THREE.Material, pane: boolean) => {
      const fragment = roomFragmentPatches(pane);
      chainShaderPatch(mat, `city-rooms-v1${pane ? "-pane" : ""}`, (shader) => {
        Object.assign(shader.uniforms, roomUniforms);
        shader.vertexShader = patchShader(shader.vertexShader, ROOM_VERTEX_PATCHES, "city rooms");
        shader.fragmentShader = patchShader(shader.fragmentShader, fragment, "city rooms");
      });
      applyNodePatch("city-rooms", mat, { ...roomUniforms, look: ROOM_LOOK, pane });
    };
    for (const mat of facades) patchRooms(mat, false);
    for (const mat of panes.values()) patchRooms(mat, true);
  }

  // --- The light on the ground and the walls -------------------------------------------------
  const map = buildCityLightMap(lamps, shops, MAP_SIZE);
  const texture = new THREE.DataTexture(map.data, map.size, map.size, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  disposables.push(texture);
  const uniforms = {
    uLcCityMap: { value: texture },
    uLcCityBox: { value: map.box },
    uLcCityGround: { value: new THREE.Vector2(map.lowY, map.spanY) },
    uLcCityNight: { value: 0 },
    uLcCityLight: { value: LIGHT_SCALE },
  };
  const glowing: { mat: THREE.MeshStandardMaterial; strength: number }[] = [];
  const lampGlass = new Set<THREE.Material>();
  for (const set of sets) {
    if (!isLampGlassOf(set.name)) continue;
    // (the outer glass alone: the inner one is the same shape inside it, and a building's doors wear its material)
    if (isLampGlass(set.name)) for (const level of set.levels) for (const mesh of level.view.meshes) lampGlass.add(mesh.material as THREE.Material);
  }
  const patched = new Set<THREE.Material>();
  const light = (under: THREE.Object3D) => under.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (patched.has(mat) || !isStandard(mat)) continue;
      patched.add(mat);
      const glass = lampGlass.has(mat);
      chainShaderPatch(mat, `city-light-v1${glass ? "-lamp" : ""}`, (shader) => {
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = patchShader(shader.vertexShader, LIGHT_VERTEX_PATCHES, "city light");
        shader.fragmentShader = patchShader(shader.fragmentShader, glass ? [...LIGHT_FRAGMENT_PATCHES, ...LAMP_GLASS_PATCHES] : LIGHT_FRAGMENT_PATCHES, "city light");
      });
      applyNodePatch("city-light", mat, { ...uniforms, glass, glassGain: LAMP_GLASS });
      const glow = GLOWING.find((g) => g.material.test(mat.name));
      if (glow && mat.map) {
        mat.emissiveMap = mat.map;
        mat.emissive.setRGB(1, 1, 1);
        mat.emissiveIntensity = 0;
        glowing.push({ mat, strength: glow.strength });
      }
    }
  });
  light(root);

  // --- The lamps' halos: one draw of glow points, one of glare --------------------------------------------
  const alight = lamps.filter((l) => l.strength > 0);
  const positions = new Float32Array(alight.length * 3);
  const colors = new Float32Array(alight.length * 3);
  alight.forEach((l, i) => {
    positions.set([l.x, l.y - 0.12, l.z], i * 3);
    // toward white in the middle of the halo, as a bright lamp is
    colors.set(l.color.map((c) => (0.8 * c + 0.2) * Math.min(1, l.strength)), i * 3);
  });
  const points = new THREE.BufferGeometry();
  points.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  points.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  disposables.push(points);
  const halo = (name: string, map: THREE.Texture | null, size: number, fog: boolean, order: number): THREE.PointsMaterial | null => {
    if (!map) return null;
    disposables.push(map);
    const material = scalePointsWithRender(
      new THREE.PointsMaterial({ map, vertexColors: true, size, sizeAttenuation: true, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog })
    );
    material.name = name;
    const mesh = new THREE.Points(points, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = order;
    group.add(mesh);
    disposables.push(material);
    return material;
  };
  const glow = halo("CityLampGlow", haloSprite(1, 2.6), GLOW_SIZE_M, false, 3);
  const glare = halo("CityLampGlare", haloSprite(0.6, 3.2), GLARE_SIZE_M, true, 4);

  // --- The lamps as lights: on the cars (flood-lights.ts), and for a wet road to mirror ---------------------------
  const wetLamps: VenueWetLamp[] = [];
  const lampLights: VenueLampLight[] = [];
  const lampOf = new Map<VenueLampLight, CityLamp>();
  for (const l of alight) {
    const color = new THREE.Color().setRGB(l.color[0], l.color[1], l.color[2]);
    wetLamps.push({ x: l.x, y: l.y - 0.1, z: l.z, color: color.clone().multiplyScalar(WET_LAMP * l.strength), radiusM: 0.35 });
    const light = lampLight(l, { x: l.x, y: l.groundY, z: l.z }, 16, color, LIGHT_SCALE * LAMP_PEAK * l.strength);
    lampLights.push(light);
    lampOf.set(light, l);
  }

  let night = -1;
  let high = true;
  const handed: { lamp: CityLamp; weight: number }[] = [];
  const apply = () => {
    const k = Math.max(0, night);
    uniforms.uLcCityNight.value = k;
    roomUniforms.uLcRoomNight.value = k;
    for (const { mat, strength } of glowing) mat.emissiveIntensity = strength * k;
    citySignals()?.setNight(k);
    // with bloom (High) the heads make their own halo: the glow points only hint at it
    if (glow) {
      glow.opacity = (high ? 0.55 : 1) * k;
      glow.visible = k > 0.02;
    }
    if (glare) {
      glare.opacity = FLOOD.glareStrength * k;
      glare.visible = k > 0.02;
    }
  };

  const api: VenueNightLighting = {
    group,
    look: CITY_NIGHT_LOOK,
    mode: "lamps",
    wetLamps,
    lampLights,
    light,
    // The map keeps the lamps on every renderer: Ultra's clustered lights hold half of them at most
    setLampPools(): void {},
    setPoolHandoff(slots): void {
      handed.length = 0;
      if (!opts.poolHandoff) return;
      for (const s of slots) {
        const lamp = lampOf.get(s.light);
        if (lamp && s.weight > 0 && handed.length < POOL_HANDOFF_MAX) handed.push({ lamp, weight: s.weight });
      }
    },
    lightAt(x: number, z: number, out: THREE.Color, media = false): THREE.Color {
      const k = Math.max(0, night);
      const { size, box, data } = map;
      const fx = (x - box.x) * box.z * size - 0.5;
      const fz = (z - box.y) * box.w * size - 0.5;
      if (k <= 0 || fx < 0 || fz < 0 || fx > size - 1 || fz > size - 1) return out.setRGB(0, 0, 0);
      const x0 = Math.min(size - 2, Math.floor(fx));
      const z0 = Math.min(size - 2, Math.floor(fz));
      const tx = fx - x0;
      const tz = fz - z0;
      const scale = LIGHT_SCALE * k;
      const at = (ch: number) => {
        const o = (z0 * size + x0) * 4 + ch;
        const a = SRGB_TO_LINEAR[data[o]];
        const b = SRGB_TO_LINEAR[data[o + 4]];
        const c = SRGB_TO_LINEAR[data[o + size * 4]];
        const d = SRGB_TO_LINEAR[data[o + size * 4 + 4]];
        return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
      };
      out.setRGB(at(0) * scale, at(1) * scale, at(2) * scale);
      if (media) return out;
      // the lamps that light the cars as real lights now leave the map's light
      for (const { lamp: l, weight } of handed) {
        const a = ((x - l.x) * l.alongX + (z - l.z) * l.alongZ) / LAMP_ALONG_M;
        const c = ((z - l.z) * l.alongX - (x - l.x) * l.alongZ) / LAMP_ACROSS_M;
        const q = a * a + c * c;
        if (q >= FALLOFF_MAX) continue;
        const v = FALLOFF[(q * (FALLOFF_N / FALLOFF_MAX)) | 0] * LAMP_PEAK * l.strength * scale * weight;
        out.setRGB(Math.max(0, out.r - l.color[0] * v), Math.max(0, out.g - l.color[1] * v), Math.max(0, out.b - l.color[2] * v));
      }
      return out;
    },
    setNight(share: number): void {
      const k = THREE.MathUtils.clamp(share, 0, 1);
      if (Math.abs(k - night) < 0.004) return;
      night = k;
      apply();
    },
    setQuality(quality): void {
      high = quality === "high";
      roomUniforms.uLcRoomDepth.value = quality === "low" ? 0 : 1;
      apply();
    },
    dispose(): void {
      group.removeFromParent();
      for (const d of disposables) d.dispose();
    },
  };
  api.setNight(0);
  return api;
}
