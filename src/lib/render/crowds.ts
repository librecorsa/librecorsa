import * as THREE from "three";
import { markMovesVertices } from "./depth-prepass";
import type { BuiltTrackData } from "@/lib/track-data";
import type { GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { POST_RE, forEachWorldTriangle, materialNames, placedMarshalStations, postsFromMeshes } from "./marshal-stations";
import { CrowdCheer, drawnMeshes, placeRoadsideCrowd, seededRandom, settleOnModel, type Settled } from "./roadside-crowd";
import { DETAIL_LAYER } from "./layers";
import { applyNodePatch } from "./node-patches";

/**
 * Animated spectators in the grandstands and along a hill climb's road, marshals at the marshal posts, and camera
 * flashes in the stands at night (off unless `?crowd-flashes=on`): one instanced draw for all of them, and one for the
 * people on foot next to the camera.
 *
 * The figure is self-made: twelve boxes (torso, hips, head, hair, upper arms, forearms, thighs, shins) and a flash
 * quad, about 120 triangles. Each vertex carries its body part, and the vertex shader poses the part (a rigid
 * twelve-bone rig evaluated per vertex, no bone texture): sitting, standing up, clapping, waving, cheering with
 * little jumps, filming the car, the head turning to follow the nearest one. Everything per instance (place, facing,
 * size, colours, the seed that picks the animation and its phase) is an instanced attribute, and everything per frame
 * is a uniform (the time, the nearest cars, the night share, a cheer, the near figures' reach), so a frame writes no
 * buffer but the near figures' own, when one comes or goes: the instances are re-picked round the camera a few times a
 * second (distance, a loose view cone, thinning with distance).
 *
 * The people on foot (along a hill climb's road, the marshals) have a near figure too, about 900 triangles: rounded
 * limbs that bend at the elbow, hands, a face, hair, hats, skirts and phones. The nearest few dozen in view are drawn
 * with it (`pickNear`), posed and coloured by the same shader from the same instance, so nothing but the outline
 * changes: over the last part of its reach it fills out inside the box figure, which then thins away inside it.
 *
 * Where they go, from the circuit's own model:
 * - circuits whose model already has its crowd (photo cards, 3D people) keep it: no figures are added there, only
 *   the camera flashes on those crowd meshes at night;
 * - otherwise the seat areas of the grandstands (upward faces of the seat and stand materials, thin steps and seat
 *   pans rather than roofs and decks) get seated spectators, facing the nearest point of the track;
 * - a circuit with marshal posts and no marshals of its own gets two at each post; one with neither gets marshals
 *   along the track behind the barriers, on the colliders' ground;
 * - a point-to-point course (a hill climb) gets standing spectators behind the barriers on both sides of its road
 *   (roadside-crowd.ts), except where its own crowd stands. Over the first seconds they are settled on the drawn
 *   ground, and the ones who would stand inside a car, a tree or a wall are left out.
 * Placeholder crowd meshes (flat boxes standing in for people) are hidden while the figures are drawn.
 *
 * The mesh lives on DETAIL_LAYER: the main view draws it, the sun's shadow cascades, the cars' reflection probe and
 * the mirrors do not, so it adds one draw to the main pass and nothing to the others. It is never added under the
 * circuit's root (physics, AI and the camera raycasts read that tree).
 *
 * Tiers: Low none; Medium sparse and near; High full; Ultra denser and further (the `crowds` Ultra extra).
 * The WebGPU twin of the shader is the `crowd-figure` node patch (webgpu/crowds.ts).
 */

export type CrowdTier = "off" | "medium" | "high" | "ultra";

/** Per-tier limits: the most instances drawn, how far, and the share of the placed seats kept */
const TIERS: Record<Exclude<CrowdTier, "off">, { cap: number; radius: number; density: number }> = {
  medium: { cap: 1500, radius: 140, density: 0.4 },
  high: { cap: 4000, radius: 230, density: 0.75 },
  ultra: { cap: 9000, radius: 340, density: 1 },
};
const MAX_CAP = TIERS.ultra.cap;
/**
 * The people standing along a hill climb's road: how far, and the share of them kept. They line a road and don't fill a
 * stand, so they are drawn further for the same few, and thin out to nearly none at the end of it: a car that comes up
 * to them at 60 m/s sees them appear one by one, not a stand's worth at a time.
 */
const ROADSIDE: Record<Exclude<CrowdTier, "off">, { radius: number; density: number }> = {
  medium: { radius: 190, density: 0.55 },
  high: { radius: 300, density: 0.85 },
  ultra: { radius: 420, density: 1 },
};

/**
 * The near figure takes the far one's place for the people on foot (standing, marshals) next to the camera: at most
 * this many, the nearest in view. In a thick crowd that is the front rows; elsewhere all of them within reach
 */
const NEAR_FIGURES: Record<Exclude<CrowdTier, "off">, number> = { medium: 40, high: 90, ultra: 160 };
/** Its reach (m) through a lens of NEAR_LENS_DEG or a wider one; a longer lens brings people nearer, up to NEAR_MOST_M */
const NEAR_REACH_M = 35;
const NEAR_LENS_DEG = 50;
const NEAR_MOST_M = 120;
/** The reach grows at most this fast (m/s) while the camera moves on: nobody changes at once. A cut takes it whole */
const NEAR_GROWS_M_S = 25;
/** Behind the camera: over 110 degrees off where it looks */
const BEHIND_COS = -0.35;
const BEHIND_SIN = Math.sqrt(1 - BEHIND_COS * BEHIND_COS);
/** The steps the reach is worked out in, out of its longest */
const NEAR_STEPS = 96;

/** Kinds of placed instance (aLook.y): the shader's modes */
const MODE_SEATED = 0;
const MODE_STANDING = 1;
const MODE_MARSHAL = 2;
const MODE_FLASH_ONLY = 3;

/** How many seats and flash points a circuit may hold at most (before the per-frame pick) */
const MAX_SEATS = 16000;
const MAX_FLASH_POINTS = 3000;
const MAX_MARSHALS = 160;
/** A flash point stands for several people (they are sparser than seats): its flashes come that much more often */
const FLASH_POINT_RATE = 5;

/** Materials of the circuit's own people (photo cards or 3D figures): a circuit with them keeps its crowd */
const CROWD_RE = /crowd|people|spectat|3d_?people|peoplesit|public/i;
/** Seat and grandstand materials whose upward faces can hold a seated spectator */
const SEAT_RE = /seat|grandst|gstand|tribun|bleach|woodstand|stair|pstand|stand_crowd|^stand[ab]$/i;
/** Parts of a stand nobody sits on */
const SEAT_EXCLUDE_RE =
  /canopy|roof|dach|frame|scaffold|banner|metal|conc|rail|marsh|food|trailer|windmill|alpha|fence|barr|light|sign|number|post|flare/i;
/** The circuit's own marshals (people, not the posts) */
const MARSHAL_PEOPLE_RE = /marshal(l)?s?$|marshal\d|dmarshal|^marsh_(or|p)\d|^workers?$/i;
/** Flat placeholder crowds that the figures replace (hidden while they are drawn) */
const PROXY_CROWD = new Set(["Stand_Crowd"]);
/** Below these many triangles a circuit's own crowd or marshal meshes are a stray prop, not a crowd */
const OWN_CROWD_MIN_TRIS = 1500;
/** ...or this much crowd surface (m2): photo cards are a few big quads */
const OWN_CROWD_MIN_AREA = 150;
const OWN_MARSHALS_MIN_TRIS = 300;
/** Nobody is added along a hill climb's road within a cell or so of the circuit's own people (m) */
const OWN_CROWD_CELL_M = 8;
/** The roadside crowd round a place (`roadsideNear`): as far as this (m), and how many, near ones for more, are a full one */
const HEARD_M = 40;
const HEARD_FULL = 420;
/** Settling the roadside crowd on the model takes at most this long a frame (ms) */
const SETTLE_MS = 1.2;

/** Linear shirt colours: whites, darks, team colours, fan-zone brights */
const SHIRTS: readonly [number, number, number][] = [
  [0.8, 0.8, 0.78], [0.75, 0.74, 0.7], [0.02, 0.02, 0.025], [0.05, 0.05, 0.06], [0.55, 0.02, 0.02], [0.03, 0.08, 0.45],
  [0.01, 0.02, 0.12], [0.75, 0.5, 0.01], [0.02, 0.3, 0.06], [0.8, 0.22, 0.01], [0.25, 0.25, 0.26], [0.25, 0.5, 0.75],
  [0.6, 0.12, 0.3], [0.5, 0.5, 0.48], [0.9, 0.86, 0.6], [0.01, 0.25, 0.3],
];
/**
 * What people wear by a hill climb's road on a summer's day (linear), with how many wear it: mostly navy, white, denim,
 * olive, beige and grey, and a bright one here and there
 */
const ROADSIDE_SHIRTS: readonly (readonly [weight: number, r: number, g: number, b: number])[] = [
  [11, 0.014, 0.024, 0.062], [6, 0.03, 0.045, 0.09], [9, 0.68, 0.68, 0.65], [6, 0.56, 0.51, 0.4], [7, 0.3, 0.41, 0.56], [6, 0.07, 0.12, 0.2],
  [6, 0.075, 0.078, 0.034], [4, 0.045, 0.07, 0.04], [6, 0.38, 0.3, 0.18], [4, 0.2, 0.15, 0.085], [6, 0.18, 0.18, 0.185], [7, 0.045, 0.047, 0.052],
  [5, 0.016, 0.016, 0.018], [5, 0.12, 0.014, 0.024], [3, 0.44, 0.25, 0.23], [2, 0.22, 0.27, 0.2], [2, 0.42, 0.022, 0.02], [1.5, 0.6, 0.38, 0.035],
  [1.5, 0.025, 0.09, 0.36], [1, 0.58, 0.16, 0.025], [1, 0.02, 0.2, 0.2],
];
const roadsideShirt = (share: number): readonly [number, number, number] => {
  let left = share * ROADSIDE_SHIRTS.reduce((sum, [weight]) => sum + weight, 0);
  const [, r, g, b] = ROADSIDE_SHIRTS.find(([weight]) => (left -= weight) < 0) ?? ROADSIDE_SHIRTS[0];
  return [r, g, b];
};
const MARSHAL_ORANGE: readonly [number, number, number] = [0.85, 0.2, 0.012];

export interface CrowdUniforms {
  uCrowdTime: { value: number };
  /** The nearest cars: xyz, w = 1 for a car present */
  uCrowdCars: { value: THREE.Vector4[] };
  /** 0 by day .. 1 at night: the camera flashes' share */
  uCrowdNight: { value: number };
  /** A cheer for everyone (race moments), 0..1 */
  uCrowdCheer: { value: number };
  /** The same as the last ones to join in have it: they come up after the others */
  uCrowdCheerLate: { value: number };
  /** The near figures: the camera (xyz, at the people's middle) and how far they reach from it (m, 0 for none) */
  uCrowdNear: { value: THREE.Vector4 };
}
export const CROWD_CARS = 6;

/**
 * The camera flashes in the stands at night are off unless `?crowd-flashes=on`: players found them distracting.
 * Off, the night share stays 0, so no flash quad lights and the flash-only points are never picked.
 */
const crowdFlashesOn = (): boolean =>
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("crowd-flashes") === "on";

/**
 * One set for every crowd material: WebGPU shares one node build between materials with the same cache key, so the
 * values it reads must not belong to one session's material (a later session would read a disposed one's)
 */
const crowdUniforms: CrowdUniforms = {
  uCrowdTime: { value: 0 },
  uCrowdCars: { value: Array.from({ length: CROWD_CARS }, () => new THREE.Vector4(0, -1e4, 0, 0)) },
  uCrowdNight: { value: 0 },
  uCrowdCheer: { value: 0 },
  uCrowdCheerLate: { value: 0 },
  uCrowdNear: { value: new THREE.Vector4() },
};

/** The figure's rig: GLSL (the WebGPU twin in webgpu/crowds.ts follows it line for line) */
const RIG_GLSL = /* glsl */ `
attribute vec4 aPlace;
attribute vec4 aLook;
attribute vec4 aCol;
attribute vec4 aRig;
uniform float uCrowdTime;
uniform vec4 uCrowdCars[${CROWD_CARS}];
uniform float uCrowdNight;
uniform float uCrowdCheer;
uniform float uCrowdCheerLate;
uniform vec4 uCrowdNear;
varying vec3 vCrowdColor;
varying float vCrowdFlash;
varying vec4 vCrowdAt;
float crowdHash(float n) { return fract(sin(n) * 43758.5453); }
vec3 crowdRotX(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x, v.y * c - v.z * s, v.y * s + v.z * c); }
vec3 crowdRotY(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x * c + v.z * s, v.y, -v.x * s + v.z * c); }
vec3 crowdRotZ(vec3 v, float a) { float c = cos(a); float s = sin(a); return vec3(v.x * c - v.y * s, v.x * s + v.y * c, v.z); }
float crowdIs(float part, float k) { return 1.0 - step(0.1, abs(part - k)); }
float crowdIn(float x, float a, float b) { return step(a, x) * (1.0 - step(b, x)); }
void crowdRig(out vec3 pos, out vec3 nrm) {
  float part = aRig.x;
  float tone = floor(aRig.y);
  float seed = aLook.x;
  float mode = aLook.y;
  vec3 base = aPlace.xyz;
  float yaw = aPlace.w;
  float t = uCrowdTime + seed * 37.0;
  // The nearest car
  float d = 1e4;
  vec3 toCar = vec3(0.0, 0.0, 1.0);
  for (int i = 0; i < ${CROWD_CARS}; i++) {
    vec4 c = uCrowdCars[i];
    vec3 dv = c.xyz - base;
    float dd = length(dv) + (1.0 - c.w) * 1e4;
    if (dd < d) { d = dd; toCar = dv; }
  }
  float passing = 1.0 - smoothstep(12.0, 80.0, d);
  float excite = clamp(passing + uCrowdCheer, 0.0, 1.0);
  float thr = crowdHash(seed * 91.7);
  float marshal = crowdIs(mode, 2.0);
  float flashOnly = crowdIs(mode, 3.0);
  float seated = crowdIs(mode, 0.0);
  float standing = crowdIs(mode, 1.0);
  float react = clamp((excite - thr * 0.7) * 2.5, 0.0, 1.0) * (1.0 - marshal);
  float stand = react * step(0.35, fract(seed * 5.3));
  float sitAmt = seated * (1.0 - stand);
  float anim = floor(fract(seed * 13.1) * 4.0);
  float clap = crowdIs(anim, 0.0) * react;
  float wave = crowdIs(anim, 1.0) * react;
  float cheer = crowdIs(anim, 2.0) * react;
  // Each arm: the upper arm forward (negative) and out to its side, the forearm forward, out and in across the chest.
  // Idle standing hangs and sways, seated rests the forearms on the lap
  float idleAx = mix(0.05 * sin(t * 0.7), -0.35, sitAmt);
  float idleFx = mix(-0.15, -1.1, sitAmt);
  float clapOsc = 0.5 + 0.5 * sin(t * 15.0);
  float shake = 0.2 * sin(t * 7.0) * cheer;
  vec2 upperL = vec2(mix(idleAx, -0.8, clap), 0.08 + 2.7 * cheer);
  vec2 upperR = vec2(upperL.x, upperL.y + 2.5 * wave);
  vec3 foreL = vec3(mix(idleFx, -0.6, clap), -shake, (0.5 + 0.35 * clapOsc) * clap);
  vec3 foreR = vec3(foreL.x, shake + 0.4 * sin(t * 9.0) * wave, foreL.z);
  float jump = max(0.0, sin(t * 8.5)) * 0.1 * cheer * (1.0 - sitAmt);
  // The head follows the nearest car
  vec3 ld = crowdRotY(toCar, -yaw);
  float watch = 1.0 - smoothstep(60.0, 250.0, d);
  float hy = clamp(atan(ld.x, ld.z), -1.3, 1.3) * watch;
  float hx = 0.0;
  float lean = 0.08 * react;
  float shift = 0.0;
  float phone = 0.0;
  float fist = 0.0;
  float mirror = 0.0;
  if (standing > 0.5) {
    // By the road. Their temperament, the pose they wait in, how late they are to a cheer, their pace
    vec4 who = fract(seed * vec4(13.1, 7.9, 3.7, 19.1));
    float pace = mix(0.8, 1.2, who.w);
    float lone = step(0.5, who.w);
    // A car going by stirs half of them, a small cheer a quarter, a whole one nearly all. Most who stir clap at first,
    // and the more there is to cheer the more of them have their arms up. Some film it
    float level = clamp(0.5 * passing + mix(uCrowdCheer, uCrowdCheerLate, who.z), 0.0, 1.0);
    float bold = level * level;
    float films = step(0.78, who.x);
    float stir = smoothstep(0.0, 0.08, level * 1.1 - 0.04 - thr * mix(1.0, 0.6, films));
    float film = stir * films;
    float armsUp = stir * (1.0 - smoothstep(-0.03, 0.03, who.x - 0.06 - 0.44 * bold));
    float waves = stir * (1.0 - smoothstep(-0.03, 0.03, who.x - 0.24 - 0.36 * bold)) - armsUp;
    float claps = stir - film - armsUp - waves;
    // The others watch, and while nothing comes they wait: a pose is kept for a quarter of a minute
    float turn = t * 0.06 + who.y;
    float held = smoothstep(0.0, 0.07, fract(turn)) * (1.0 - smoothstep(0.93, 1.0, fract(turn))) * (1.0 - stir);
    float pose = crowdHash(floor(turn) + seed * 1.7);
    float folds = held * crowdIn(pose, 0.0, 0.26);
    float hips = held * crowdIn(pose, 0.26, 0.38);
    float pockets = held * crowdIn(pose, 0.38, 0.52);
    float reads = held * crowdIn(pose, 0.52, 0.66) * (1.0 - watch);
    float talks = held * crowdIn(pose, 0.66, 0.86) * (1.0 - watch);
    phone = max(film, reads);
    // (an arm that goes up alone is the left one with half of them; a phone is in the right hand)
    mirror = step(0.5, fract(seed * 53.3)) * (1.0 - step(0.001, phone));
    fist = armsUp;
    // Arms go up, come half down and go up again, each in their own time
    float lift = mix(1.1, 2.05, smoothstep(0.1, 0.6, 0.5 + 0.5 * sin(t * 1.9 * pace)));
    float raised = mix(0.85, 1.5, who.y);
    float osc = 0.5 + 0.5 * sin(t * 14.0 * pace);
    float two = 1.0 - lone;
    float hangL = 1.0 - folds - hips * two - pockets - claps - armsUp * two - film * two;
    float hangR = 1.0 - folds - hips - pockets - reads - talks - claps - armsUp - waves - film;
    vec2 hangU = vec2(0.04 * sin(t * 0.7), 0.09);
    vec3 hangF = vec3(-0.22, -0.03, 0.15);
    upperL = hangL * hangU + folds * vec2(-0.46, 0.06) + hips * two * vec2(0.3, 0.72) + pockets * vec2(0.14, 0.2) + claps * vec2(-0.5, 0.1)
      + armsUp * two * vec2(-0.2, lift) + film * two * vec2(-1.0, 0.1);
    upperR = hangR * hangU + folds * vec2(-0.56, 0.08) + hips * vec2(0.3, 0.72) + pockets * vec2(0.14, 0.2) + reads * vec2(-0.4, 0.06)
      + talks * vec2(-0.3, 0.12) + claps * vec2(-0.5, 0.1) + armsUp * vec2(-0.2, lift) + waves * vec2(-0.45, raised) + film * vec2(-1.0, 0.1);
    foreL = hangL * hangF + folds * vec3(-1.25, 0.0, 1.2) + hips * two * vec3(-0.25, -1.5, 0.0) + pockets * vec3(-0.5, -0.3, 0.0)
      + claps * vec3(-1.3, 0.0, 0.42 + 0.3 * osc) + armsUp * two * vec3(-0.2, 3.15 - lift + 0.14 * sin(t * 6.0 * pace), 0.0) + film * two * vec3(-1.35, 0.0, 0.55);
    foreR = hangR * hangF + folds * vec3(-1.4, 0.0, 1.2) + hips * vec3(-0.25, -1.5, 0.0) + pockets * vec3(-0.5, -0.3, 0.0)
      + reads * vec3(-1.35, 0.0, 0.5) + talks * vec3(-1.15 + 0.3 * sin(t * 1.7) * sin(t * 0.9), 0.0, 0.25 + 0.3 * sin(t * 1.3))
      + claps * vec3(-1.3, 0.0, 0.42 + 0.3 * osc) + armsUp * vec3(-0.2, 3.15 - lift + 0.14 * sin(t * 6.0 * pace), 0.0)
      + waves * vec3(0.1, 3.1 - raised + 0.38 * sin(t * 7.5 * pace), 0.0) + film * vec3(-1.35, 0.0, 0.55);
    jump = max(0.0, sin(t * 8.5 * pace)) * 0.07 * armsUp * two * smoothstep(0.5, 0.9, level);
    // Watching the car, or else looking about, at the phone, at a neighbour
    float glance = t * 0.21;
    float about = mix(crowdHash(floor(glance) + seed), crowdHash(floor(glance) + 1.0 + seed), smoothstep(0.8, 1.0, fract(glance))) - 0.5;
    hy += about * 1.5 * (1.0 - watch) * (1.0 - reads);
    hy = mix(hy, who.x < 0.5 ? -1.0 : 1.0, talks);
    hx = watch * clamp(atan(1.6 * aLook.z - toCar.y - 0.7, length(toCar.xz)), -0.35, 0.45);
    hx += 0.55 * reads + 0.07 * sin(t * 2.3) * talks - 0.12 * armsUp;
    lean = 0.05 * stir + 0.07 * (who.z - 0.5);
    // Their weight goes from one foot to the other
    shift = clamp(1.7 * sin(t * 0.4 * pace), -1.0, 1.0);
  }
  float torsoYaw = hy * 0.35 * (1.0 - 0.5 * sitAmt);
  // Which part this vertex is
  float isRight = crowdIs(part, 4.0) + crowdIs(part, 5.0) + crowdIs(part, 8.0) + crowdIs(part, 9.0);
  float isArm = step(1.5, part) * step(part, 5.5);
  float isHead = crowdIs(part, 1.0);
  float isLeg = step(5.5, part) * step(part, 9.5);
  float isShin = crowdIs(part, 7.0) + crowdIs(part, 9.0);
  float isFlash = step(9.5, part);
  // (the share of its joint's turn a vertex takes, and of the torso's: the near figure bends smoothly)
  float isFore = (crowdIs(part, 3.0) + crowdIs(part, 5.0)) * aRig.z;
  float upper = aRig.w;
  float sx = mix(-1.0, 1.0, isRight);
  float other = abs(isRight - mirror);
  vec2 ua = mix(upperL, upperR, other) * vec2(1.0, sx) * isArm;
  vec3 fa = mix(foreL, foreR, other) * vec3(1.0, sx, -sx) * isFore;
  // (the foot with no weight on it stands with its knee bent)
  float loose = max(0.0, -sx * shift);
  float thighA = (-1.45 * sitAmt - 0.2 * loose) * isLeg;
  float shinA = (1.45 * sitAmt + 0.38 * loose) * isShin * aRig.z;
  float turned = hy * isHead * aRig.z;
  float nodded = hx * isHead * aRig.z;
  // Who they are: a woman, long hair, a hat (a cap or a straw one), a dress or shorts, long sleeves, an open jacket
  float nearFigure = step(aLook.w, -0.5);
  float slim = max(standing, nearFigure);
  float woman = standing * step(fract(seed * 11.3), 0.42);
  float longHair = woman * step(0.25, fract(seed * 17.9));
  float hat = standing * step(0.72, fract(seed * 4.3));
  float cap = step(0.5, fract(seed * 8.7));
  float legs = fract(seed * 6.1);
  float dress = woman * step(0.7, legs);
  float shorts = max(dress, standing * step(0.72, legs)) * isShin;
  float sleeves = standing * step(0.45, fract(seed * 19.3)) * (1.0 - dress);
  float jacket = sleeves * step(0.5, fract(seed * 23.9));
  float child = standing * (1.0 - smoothstep(0.66, 0.86, aLook.z));
  float girth = mix(1.0, mix(0.9, 1.14, fract(seed * 27.7)) - 0.04 * woman, standing);
  vec3 p = position;
  vec3 n = normal;
  vec3 at = position;
  // What they don't have closes up to a point. No phone is drawn far off
  float gone = (crowdIs(tone, 7.0) + crowdIs(tone, 8.0)) * (1.0 - hat) + crowdIs(tone, 9.0) * (1.0 - longHair) + crowdIs(tone, 12.0) * (1.0 - dress)
    + crowdIs(tone, 10.0) * (1.0 - step(0.3, phone) * step(distance(uCrowdNear.xyz, base), 40.0));
  // The peak of a cap is in front only, and dips
  float peak = crowdIs(tone, 8.0) * cap;
  float ahead = smoothstep(0.55, 0.95, p.z / max(length(p.xz), 0.001));
  p.xz *= mix(1.0, mix(0.54, 0.98, ahead), peak) * (1.0 - 0.2 * cap * crowdIs(tone, 7.0) * step(1.75, p.y));
  p.y -= 0.012 * peak * ahead + 0.008 * cap * crowdIs(tone, 7.0) * step(1.75, p.y);
  // Fingers closed to a fist
  float closed = fist * nearFigure * isArm * crowdIs(tone, 0.0) * step(p.y, 0.87);
  p = mix(p, vec3(p.x + (p.x - 0.245 * sx) * 0.9, 0.87 + (p.y - 0.87) * 0.62, p.z * 0.85), closed);
  // Their shoulders, waist and hips
  float isTorso = crowdIs(part, 0.0);
  p.x *= 1.0 + woman * isTorso * (0.05 - 0.13 * smoothstep(0.95, 1.12, p.y) + 0.01 * smoothstep(1.12, 1.3, p.y));
  p.z += woman * isTorso * nearFigure * 0.022 * step(0.0, p.z) * smoothstep(1.12, 1.26, p.y) * (1.0 - smoothstep(1.28, 1.4, p.y));
  // (under a skirt the shirt has no hem)
  p.xz *= 1.0 - 0.2 * dress * isTorso * nearFigure * (1.0 - crowdIs(tone, 12.0)) * (1.0 - smoothstep(0.98, 1.1, p.y));
  float armX = mix(0.245, mix(0.19, 0.172, woman), slim);
  p.x += sx * (armX - 0.245) * isArm;
  // The near figure fills out inside the far one as the camera comes up, then the far one thins away inside it
  float comes = clamp((uCrowdNear.w - distance(uCrowdNear.xyz, base)) / (0.18 * uCrowdNear.w + 0.001), 0.0, 1.0) * (standing + marshal);
  float thick = clamp(mix(2.0 - 2.0 * comes, 2.0 * comes, nearFigure), 0.0, 1.0);
  float axis = sx * (armX * isArm + 0.09 * isLeg);
  // By the road the far figure's boxes taper to shoulders, a chin, wrists and ankles, a straw hat widens to its brim,
  // and their light goes round them
  float soft = standing * (1.0 - nearFigure) * (1.0 - isFlash);
  float isHair = crowdIs(tone, 3.0);
  float high = isTorso * step(1.4, p.y) + isHead * step(1.7, p.y) * mix(1.0, step(1.76, p.y), isHair) + isArm * step(1.4, p.y);
  float low = isHead * (1.0 - isHair) * step(p.y, 1.52) + isArm * step(p.y, 0.84) + isShin * step(p.y, 0.01);
  float brim = isHair * hat * (1.0 - cap) * step(p.y, 1.73);
  // (its hair comes down behind)
  float mop = soft * isHair * (1.0 - hat);
  p.y -= mop * step(p.y, 1.73) * (0.1 + 0.2 * longHair) + 0.025 * soft * isHead * (1.0 - isHair) * step(1.7, p.y);
  p.z -= 0.04 * mop;
  thick *= 1.0 - soft * (high * mix(0.27, 0.34, isHair) + low * mix(0.34, 0.26, isHead) - 0.5 * brim);
  n = normalize(mix(n, vec3(p.x - axis, 0.0, p.z) * 9.0, 0.5 * soft * (1.0 - abs(n.y))));
  p.x = mix(axis, p.x, thick);
  p.z *= thick;
  p.xz /= mix(1.0, girth, isHead);
  // (a child's head is as big as a grown-up's)
  p = mix(p, vec3(0.0, 1.5, 0.0) + (p - vec3(0.0, 1.5, 0.0)) * (1.0 + 0.32 * child), isHead);
  p = mix(p, vec3(0.0, 1.5, 0.0), gone);
  vec3 elbow = vec3(armX * sx, 1.13, 0.0);
  vec3 shoulder = vec3(armX * sx, 1.42, 0.0);
  vec3 neck = vec3(0.0, 1.5, 0.0);
  vec3 hipC = vec3(0.0, 0.9, 0.0);
  vec3 knee = vec3(0.09 * sx, 0.48, 0.0);
  vec3 hip = vec3(0.09 * sx, 0.92, 0.0);
  p = elbow + crowdRotY(crowdRotZ(crowdRotX(p - elbow, fa.x), fa.y), fa.z);
  n = crowdRotY(crowdRotZ(crowdRotX(n, fa.x), fa.y), fa.z);
  p = shoulder + crowdRotZ(crowdRotX(p - shoulder, ua.x), ua.y);
  n = crowdRotZ(crowdRotX(n, ua.x), ua.y);
  // (a shoulder goes up with its arm)
  p.y += 0.035 * smoothstep(1.0, 2.2, abs(ua.y)) * slim;
  p = neck + crowdRotY(crowdRotX(p - neck, nodded), turned);
  n = crowdRotY(crowdRotX(n, nodded), turned);
  p = hipC + crowdRotY(crowdRotX(p - hipC, lean * upper), torsoYaw * upper);
  n = crowdRotY(crowdRotX(n, lean * upper), torsoYaw * upper);
  p = knee + crowdRotX(p - knee, shinA);
  n = crowdRotX(n, shinA);
  p = hip + crowdRotX(p - hip, thighA);
  n = crowdRotX(n, thighA);
  p += vec3(0.0, jump - 0.8 * sitAmt, -0.12 * sitAmt);
  p.x += shift * (0.035 * clamp(p.y / 0.9, 0.0, 1.0) - 0.02 * smoothstep(0.95, 1.5, p.y));
  // Only the flash of a flash point (a circuit's own crowd): the figure collapses to a point
  p *= 1.0 - flashOnly;
  p.xz *= girth;
  float scale = aLook.z;
  vec3 body = base + crowdRotY(p * scale, yaw);
  // The camera flash: a small diamond facing the camera, at the head, for a moment. By day none at all: the hash is
  // exactly 0 once in a few hundred times, which is not under a rate of 0 but passes the step
  float slot = floor(uCrowdTime * 12.0 + seed * 7.0);
  float rate = uCrowdNight * aLook.w * (0.0015 + 0.025 * excite);
  float on = step(crowdHash(slot * 1.37 + seed * 113.0), rate) * step(1e-6, rate);
  vec3 fc = base + crowdRotY(vec3(0.0, 1.62 - 0.8 * sitAmt, 0.28) * scale * (1.0 - flashOnly), yaw);
  vec3 toCam = normalize(cameraPosition - fc);
  vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam) + vec3(1e-4, 0.0, 0.0));
  vec3 up = cross(toCam, right);
  float size = on * 0.07 * (1.0 + length(cameraPosition - fc) / 45.0);
  vec3 flash = fc + (right * position.x + up * position.y) * size;
  pos = mix(body, flash, isFlash);
  nrm = normalize(mix(crowdRotY(n, yaw), toCam, isFlash));
  // Colours: skin, shirt, trousers, hair (marshals all orange)
  vec3 skin = mix(vec3(0.63, 0.42, 0.3), vec3(0.12, 0.06, 0.035), pow(crowdHash(seed * 3.1), 1.0 + 1.5 * standing));
  vec3 trousers = aCol.w > 1.5 ? aCol.rgb : mix(vec3(0.02, 0.03, 0.06), vec3(0.35, 0.3, 0.22), aCol.w);
  // By the road, in summer: jeans, chinos, grey, black and white; straw hats and caps
  vec3 jeans = mix(vec3(0.016, 0.03, 0.075), vec3(0.09, 0.15, 0.26), fract(aCol.w * 9.0));
  vec3 plain = mix(mix(mix(vec3(0.33, 0.26, 0.16), vec3(0.12, 0.12, 0.125), step(0.64, aCol.w)), vec3(0.016, 0.016, 0.018), step(0.8, aCol.w)), vec3(0.6, 0.58, 0.52), step(0.93, aCol.w));
  trousers = mix(trousers, mix(jeans, plain, step(0.48, aCol.w)), standing);
  trousers = mix(mix(trousers, aCol.rgb, dress), skin, shorts);
  vec3 hair = mix(vec3(0.01, 0.008, 0.006), vec3(0.35, 0.22, 0.08), pow(crowdHash(seed * 5.7), 3.0));
  hair = mix(hair, vec3(0.3, 0.29, 0.28), standing * step(0.8, fract(seed * 33.1)));
  float capHue = fract(seed * 41.3);
  vec3 capColor = mix(mix(mix(vec3(0.012, 0.018, 0.05), vec3(0.7, 0.7, 0.67), step(0.35, capHue)), vec3(0.24, 0.2, 0.12), step(0.6, capHue)), vec3(0.03, 0.065, 0.04), step(0.85, capHue));
  vec3 hatColor = mix(mix(vec3(0.6, 0.47, 0.27), vec3(0.62, 0.58, 0.5), step(0.6, capHue)), capColor, cap);
  // (the far figure's hair is its hat too)
  hair = mix(hair, hatColor, hat * (1.0 - nearFigure));
  vec3 under = mix(aCol.rgb, mix(vec3(0.7, 0.7, 0.68), vec3(0.28, 0.4, 0.58), step(0.6, fract(seed * 43.7))), jacket);
  vec3 shoes = mix(vec3(0.03, 0.022, 0.017), vec3(0.55, 0.55, 0.53), standing * step(0.68, fract(seed * 47.9)));
  vec3 col = skin * crowdIs(tone, 0.0) + aCol.rgb * (crowdIs(tone, 1.0) + crowdIs(tone, 12.0)) + trousers * crowdIs(tone, 2.0)
    + hair * (crowdIs(tone, 3.0) + crowdIs(tone, 9.0)) + shoes * crowdIs(tone, 5.0) + mix(skin, aCol.rgb, sleeves) * crowdIs(tone, 6.0)
    + hatColor * (crowdIs(tone, 7.0) + crowdIs(tone, 8.0)) + vec3(0.05, 0.06, 0.075) * crowdIs(tone, 10.0) + under * crowdIs(tone, 11.0);
  vCrowdColor = col * (1.0 - fract(aRig.y)) * (1.0 - isFlash);
  vCrowdFlash = isFlash * on;
  // What the fragment draws on it: 1 to 4 a face (with sunglasses, a beard, both), 5 cloth, 6 stripes, 7 checks
  float face = 1.0 + step(0.66, fract(seed * 29.7)) + 2.0 * (1.0 - woman) * step(child, 0.01) * step(0.68, fract(seed * 31.1));
  float pattern = fract(seed * 37.7);
  float shirt = (crowdIs(tone, 1.0) + crowdIs(tone, 11.0) + crowdIs(tone, 12.0) + crowdIs(tone, 6.0) * sleeves) * (1.0 - jacket) * standing;
  float cloth = 5.0 + shirt * (crowdIn(pattern, 0.0, 0.09) + 2.0 * crowdIn(pattern, 0.09, 0.2));
  float bare = max(crowdIs(tone, 6.0) * (1.0 - sleeves), crowdIs(tone, 2.0) * shorts);
  float drawn = crowdIs(tone, 0.0) * isHead * face + (crowdIs(tone, 1.0) + crowdIs(tone, 2.0) + crowdIs(tone, 6.0) + crowdIs(tone, 11.0) + crowdIs(tone, 12.0)) * (1.0 - bare) * cloth;
  vCrowdAt = vec4(at, drawn * nearFigure);
}
`;

/** What the near figure has drawn on it: its face, the folds and the pattern of its clothes */
const DETAIL_GLSL = /* glsl */ `
varying vec3 vCrowdColor;
varying float vCrowdFlash;
varying vec4 vCrowdAt;
float crowdSpot(vec2 v, vec2 r) { return 1.0 - smoothstep(0.65, 1.0, length(v / r)); }
vec3 crowdDrawn(vec3 c) {
  float kind = floor(vCrowdAt.w + 0.5);
  if (kind < 0.5) return c;
  vec3 p = vCrowdAt.xyz;
  if (kind < 4.5) {
    float front = smoothstep(0.03, 0.06, p.z);
    float glasses = step(1.5, kind) - step(2.5, kind) + step(3.5, kind);
    vec2 e = vec2(abs(p.x) - 0.031, p.y - 1.642);
    c *= 1.0 - 0.2 * front * crowdSpot(e, vec2(0.026, 0.017));
    c = mix(c, vec3(0.42, 0.4, 0.38), 0.55 * front * crowdSpot(e, vec2(0.0145, 0.0062)));
    c = mix(c, vec3(0.02, 0.014, 0.01), front * crowdSpot(e, vec2(0.0062, 0.0062)));
    c *= 1.0 - 0.65 * front * crowdSpot(e - vec2(0.002, 0.0185), vec2(0.021, 0.0045));
    c *= 1.0 - 0.3 * front * crowdSpot(vec2(p.x, p.y - 1.6), vec2(0.018, 0.006));
    float beard = step(2.5, kind) * smoothstep(0.0, 0.03, p.z) * (1.0 - smoothstep(1.585, 1.605, p.y - 0.5 * abs(p.x) + 0.02)) * step(1.52, p.y);
    c = mix(c, c * vec3(0.3, 0.26, 0.24), 0.85 * beard);
    c = mix(c, c * vec3(0.6, 0.36, 0.34), front * crowdSpot(vec2(p.x, p.y - 1.575), vec2(0.025, 0.0062)));
    float lens = max(crowdSpot(e - vec2(0.003, -0.002), vec2(0.029, 0.021)), step(abs(p.y - 1.65), 0.0035) * step(0.0, p.z));
    return mix(c, vec3(0.012, 0.012, 0.014), glasses * lens);
  }
  float stripe = smoothstep(-0.15, 0.15, sin(p.y * 130.0));
  float across = smoothstep(-0.15, 0.15, sin(p.x * 150.0));
  c *= 1.0 - (1.0 - step(0.1, abs(kind - 6.0))) * 0.4 * stripe;
  c *= 1.0 - (1.0 - step(0.1, abs(kind - 7.0))) * 0.22 * (stripe + across);
  // Folds
  float fold = sin(p.y * 34.0 + p.x * 26.0 + 2.0 * sin(p.x * 17.0 - p.z * 21.0)) * sin(p.y * 7.0 - p.x * 23.0 + p.z * 15.0);
  return c * (1.0 + 0.075 * fold);
}
`;

/**
 * What a vertex is the colour of (aRig.y): 0 skin, 1 shirt, 2 trousers, 3 hair, 4 the flash, 5 shoes, 6 a forearm (skin
 * or a sleeve), and on the near figure alone 7 a hat, 8 its brim, 9 long hair, 10 a phone, 11 the shirt in an open
 * jacket, 12 a skirt
 */
/** Box list of the figure: centre, size, part, tone */
const BOXES: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
  [0, 1.19, 0, 0.36, 0.56, 0.21, 0, 1], // torso
  [0, 0.86, 0, 0.32, 0.14, 0.2, 0, 2], // hips
  [0, 1.62, 0.01, 0.17, 0.22, 0.19, 1, 0], // head
  [0, 1.745, -0.005, 0.18, 0.05, 0.2, 1, 3], // hair
  [-0.245, 1.27, 0, 0.09, 0.3, 0.1, 2, 1], // left upper arm
  [-0.245, 0.98, 0, 0.08, 0.3, 0.09, 3, 6], // left forearm
  [0.245, 1.27, 0, 0.09, 0.3, 0.1, 4, 1], // right upper arm
  [0.245, 0.98, 0, 0.08, 0.3, 0.09, 5, 6], // right forearm
  [-0.09, 0.69, 0, 0.14, 0.46, 0.16, 6, 2], // left thigh
  [-0.09, 0.25, 0, 0.12, 0.5, 0.13, 7, 2], // left shin
  [0.09, 0.69, 0, 0.14, 0.46, 0.16, 8, 2], // right thigh
  [0.09, 0.25, 0, 0.12, 0.5, 0.13, 9, 2], // right shin
];

/** The figure (boxes without their bottoms, flat-shaded) and the flash diamond */
export function buildFigureGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nrm: number[] = [];
  const rig: number[] = [];
  const idx: number[] = [];
  const face = (c: THREE.Vector3, n: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, part: number, tone: number) => {
    const i0 = pos.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      pos.push(c.x + u.x * a + v.x * b, c.y + u.y * a + v.y * b, c.z + u.z * a + v.z * b);
      nrm.push(n.x, n.y, n.z);
      rig.push(part, tone, 1, part <= 5 ? 1 : 0);
    }
    idx.push(i0, i0 + 1, i0 + 2, i0, i0 + 2, i0 + 3);
  };
  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
  for (const [cx, cy, cz, sx, sy, sz, part, tone] of BOXES) {
    const hx = sx / 2, hy = sy / 2, hz = sz / 2;
    // u × v = n for counter-clockwise front faces
    face(V(cx, cy, cz + hz), V(0, 0, 1), V(hx, 0, 0), V(0, hy, 0), part, tone);
    face(V(cx, cy, cz - hz), V(0, 0, -1), V(-hx, 0, 0), V(0, hy, 0), part, tone);
    face(V(cx + hx, cy, cz), V(1, 0, 0), V(0, 0, -hz), V(0, hy, 0), part, tone);
    face(V(cx - hx, cy, cz), V(-1, 0, 0), V(0, 0, hz), V(0, hy, 0), part, tone);
    face(V(cx, cy + hy, cz), V(0, 1, 0), V(hx, 0, 0), V(0, 0, -hz), part, tone);
  }
  // The flash: a diamond in the quad's own plane (the shader turns it to the camera)
  const f0 = pos.length / 3;
  for (const [x, y] of [[0, 1], [-1, 0], [0, -1], [1, 0]]) {
    pos.push(x, y, 0);
    nrm.push(0, 0, 1);
    rig.push(10, 4, 0, 0);
  }
  idx.push(f0, f0 + 1, f0 + 2, f0, f0 + 2, f0 + 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute("aRig", new THREE.Float32BufferAttribute(rig, 4));
  g.setIndex(idx);
  return g;
}

/** A ring of the near figure: its height, where its middle is, its half width and depth */
interface Ring {
  y: number;
  rx: number;
  rz: number;
  x?: number;
  z?: number;
  /** The share of its joint's turn (1), and of the torso's (0) */
  bend?: number;
  spine?: number;
  /** How much darker than its colour, where the body shades itself (0) */
  dark?: number;
}

/**
 * The near figure, for the ones the camera stands next to: rings round the bones of the same rig, about 900 triangles.
 * It stands as the boxes do (1.77 m, facing +z, the arms hanging 0.245 m out) and is posed by the same shader, which
 * closes up what somebody doesn't have: the hat, the long hair, the skirt, the phone.
 */
export function buildNearFigureGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const rig: number[] = [];
  const idx: number[] = [];
  /** Vertices of one smooth surface (they share a normal where they meet) */
  const surface: number[] = [];
  let surfaces = 0;
  const vertex = (x: number, y: number, z: number, part: number, tone: number, r: Partial<Ring>): number => {
    pos.push(x, y, z);
    rig.push(part, tone + (r.dark ?? 0), r.bend ?? 1, r.spine ?? 0);
    surface.push(surfaces);
    return pos.length / 3 - 1;
  };
  const TURN = Math.PI * 2;
  /** Round from the front by its left (+x). `square` under 1 is a rounded box */
  const point = (r: Ring, a: number, square: number): [number, number, number] => {
    const s = Math.sin(a), c = Math.cos(a);
    return [(r.x ?? 0) + r.rx * Math.sign(s) * Math.abs(s) ** square, r.y, (r.z ?? 0) + r.rz * Math.sign(c) * Math.abs(c) ** square];
  };
  /** Joins two rows of vertices, the first the upper one, facing out */
  const join = (top: readonly number[], under: readonly number[]) => {
    for (let i = 0; i + 1 < top.length; i++) idx.push(top[i], under[i], under[i + 1], top[i], under[i + 1], top[i + 1]);
  };
  /** Rings from the top down, closed round; `cap` closes the top (or the bottom) to a point */
  const tube = (rings: readonly Ring[], sides: number, part: number, tone: number, o: { square?: number; top?: number; bottom?: number; next?: boolean } = {}) => {
    if (!o.next) surfaces++;
    const rows = rings.map((r) => Array.from({ length: sides + 1 }, (_, i) => vertex(...point(r, ((i % sides) / sides) * TURN, o.square ?? 1), part, tone, r)));
    rows.slice(1).forEach((row, i) => join(rows[i], row));
    if (o.top !== undefined) {
      const tip = vertex(rings[0].x ?? 0, o.top, rings[0].z ?? 0, part, tone, rings[0]);
      for (let i = 0; i < sides; i++) idx.push(tip, rows[0][i], rows[0][i + 1]);
    }
    if (o.bottom !== undefined) {
      const last = rings.length - 1;
      const tip = vertex(rings[last].x ?? 0, o.bottom, rings[last].z ?? 0, part, tone, rings[last]);
      for (let i = 0; i < sides; i++) idx.push(tip, rows[last][i + 1], rows[last][i]);
    }
    return rows;
  };

  // The torso, in a shirt that hangs over the hips. The strip down the front is what an open jacket shows: wide at the
  // collar and narrow at the hem
  const torso: (Ring & { open: number })[] = [
    { y: 1.505, rx: 0.062, rz: 0.06, z: -0.008, spine: 1, open: 0.62, dark: 0.12 },
    { y: 1.472, rx: 0.118, rz: 0.078, z: -0.012, spine: 1, open: 0.42 },
    { y: 1.425, rx: 0.184, rz: 0.094, z: -0.01, spine: 1, open: 0.3 },
    { y: 1.32, rx: 0.186, rz: 0.12, z: 0.002, spine: 0.95, open: 0.26 },
    { y: 1.17, rx: 0.171, rz: 0.116, z: 0.004, spine: 0.65, open: 0.23, dark: 0.06 },
    { y: 0.99, rx: 0.165, rz: 0.114, z: 0.003, spine: 0.2, open: 0.26, dark: 0.06 },
    { y: 0.83, rx: 0.18, rz: 0.124, z: 0, spine: 0, open: 0.34, dark: 0.1 },
  ];
  const round = [0.8, 1.27, 1.75, 2.35];
  surfaces++;
  const back = torso.map((r) => [r.open, ...round, Math.PI, ...round.map((a) => TURN - a).reverse(), TURN - r.open].map((a) => vertex(...point(r, a, 0.82), 0, 1, r)));
  const front = torso.map((r) => [-r.open, r.open].map((a) => vertex(...point(r, a, 0.82), 0, 11, r)));
  for (let i = 1; i < torso.length; i++) {
    join(back[i - 1], back[i]);
    join(front[i - 1], front[i]);
  }
  tube([{ y: 1.05, rx: 0.171, rz: 0.121, z: 0.003, spine: 0.3 }, { y: 0.88, rx: 0.194, rz: 0.144 }, { y: 0.53, rx: 0.235, rz: 0.2, dark: 0.1 }], 10, 0, 12);

  // The neck takes half of the head's turn
  tube([{ y: 1.575, rx: 0.05, rz: 0.053, z: 0.002, spine: 1, bend: 0.8, dark: 0.35 }, { y: 1.485, rx: 0.056, rz: 0.055, z: -0.006, spine: 1, bend: 0.2, dark: 0.15 }], 8, 1, 0);
  const SIDES = 10;
  const face = tube(
    [
      { y: 1.722, rx: 0.07, rz: 0.086, z: 0.002, spine: 1 },
      { y: 1.64, rx: 0.074, rz: 0.092, z: 0.004, spine: 1 },
      { y: 1.6, rx: 0.069, rz: 0.086, z: 0.009, spine: 1 },
      { y: 1.565, rx: 0.058, rz: 0.075, z: 0.018, spine: 1, dark: 0.06 },
      { y: 1.538, rx: 0.036, rz: 0.046, z: 0.042, spine: 1, dark: 0.12 },
    ],
    SIDES, 1, 0, { bottom: 1.53, square: 0.92 }
  );
  // A nose, brows over the eyes, ears
  const move = (v: number, x: number, y: number, z: number) => {
    pos[v * 3] += x;
    pos[v * 3 + 1] += y;
    pos[v * 3 + 2] += z;
  };
  for (const v of [face[2][0], face[2][SIDES]]) move(v, 0, 0.008, 0.021);
  for (const v of [face[1][0], face[1][SIDES]]) move(v, 0, 0.004, 0.004);
  for (const [v, x] of [[face[1][2], 0.004], [face[1][3], 0.012], [face[1][7], -0.012], [face[1][8], -0.004]]) move(v, x, 0, 0);

  // Hair: short in front, over the ears at the sides, down to the neck behind
  const hairline = (a: number) => {
    const c = Math.cos(a);
    return c > 0 ? 1.67 + 0.048 * Math.min(1, c * 1.6) : 1.67 + 0.1 * c;
  };
  const skull = (y: number, a: number, out: number): [number, number, number] => {
    const k = y < 1.66 ? 1 - 1.6 * (1.66 - y) : Math.sqrt(Math.max(0, 1 - ((y - 1.66) / 0.112) ** 2));
    return [Math.sin(a) * (0.0745 * k + out), y, 0.002 + Math.cos(a) * (0.093 * k + out)];
  };
  surfaces++;
  const hair = [0.92, 0.45, 0].map((up, row) =>
    Array.from({ length: SIDES + 1 }, (_, i) => {
      const a = ((i % SIDES) / SIDES) * TURN;
      return vertex(...skull(hairline(a) + (1.757 - hairline(a)) * up, a, row === 2 ? 0.005 : 0.012), 1, 3, { spine: 1 });
    })
  );
  hair.slice(1).forEach((row, i) => join(hair[i], row));
  const crown = vertex(0, 1.776, 0, 1, 3, { spine: 1 });
  for (let i = 0; i < SIDES; i++) idx.push(crown, hair[0][i], hair[0][i + 1]);
  // Long hair, from the ears back and down to the shoulders, and its inside, seen beside the neck
  const LONG: readonly Ring[] = [{ y: 1.715, rx: 0.074, rz: 0.092 }, { y: 1.62, rx: 0.088, rz: 0.108, dark: 0.05 }, { y: 1.5, rx: 0.092, rz: 0.108, bend: 0.75, dark: 0.12 }, { y: 1.405, rx: 0.068, rz: 0.104, bend: 0.45, dark: 0.25 }];
  for (const inside of [false, true]) {
    surfaces++;
    const rows = LONG.slice(inside ? 1 : 0).map((r) =>
      [1.4, 1.95, 2.5, Math.PI, 3.78, 4.33, 4.88].map((a) => vertex(...point({ ...r, z: -0.01 }, a, 0.95), 1, 9, { ...r, spine: 1, dark: inside ? 0.45 : r.dark }))
    );
    rows.slice(1).forEach((row, i) => (inside ? join(row, rows[i]) : join(rows[i], row)));
  }
  // A hat: its crown, and a brim seen from over and under
  tube([{ y: 1.785, rx: 0.074, rz: 0.09, spine: 1 }, { y: 1.695, rx: 0.09, rz: 0.108, spine: 1, dark: 0.1 }], SIDES, 1, 7, { top: 1.797 });
  const band: Ring = { y: 1.698, rx: 0.086, rz: 0.104, spine: 1 };
  const edge: Ring = { y: 1.682, rx: 0.158, rz: 0.18, spine: 1 };
  for (const under of [false, true]) {
    surfaces++;
    const rows = [band, edge].map((r, tone) => Array.from({ length: SIDES + 1 }, (_, i) => vertex(...point({ ...r, dark: under ? 0.45 : 0 }, ((i % SIDES) / SIDES) * TURN, 1), 1, 7 + tone, { spine: 1, dark: under ? 0.45 : 0 })));
    if (under) join(rows[1], rows[0]);
    else join(rows[0], rows[1]);
  }

  for (const side of [-1, 1]) {
    const arm = side < 0 ? 2 : 4;
    const x = 0.245 * side;
    const limb = (y: number, rx: number, rz: number, bend: number, dark = 0, z = 0): Ring => ({ x, y, rx, rz, z, bend, spine: 1, dark });
    // (short sleeves end over the elbow; long ones go on in the shirt's colour)
    tube([limb(1.448, 0.034, 0.04, 0), limb(1.405, 0.051, 0.058, 0), limb(1.3, 0.05, 0.057, 0, 0.05), limb(1.165, 0.046, 0.051, 0)], 6, arm, 1, { top: 1.46 });
    tube([limb(1.2, 0.042, 0.046, 0), limb(1.13, 0.042, 0.045, 0.5), limb(1.075, 0.041, 0.043, 1), limb(0.9, 0.03, 0.032, 1)], 6, arm + 1, 6);
    // The hand hangs with its palm to the thigh, the fingers a little curled, the thumb in front
    const hand = (y: number, rx: number, rz: number, inward: number, z: number, dark = 0): Ring => ({ x: x - inward * side, y, rx, rz, z, spine: 1, dark });
    tube([hand(0.95, 0.021, 0.024, 0, 0), hand(0.845, 0.0185, 0.042, 0.002, 0.004), hand(0.745, 0.0125, 0.03, 0.014, -0.002, 0.08)], 6, arm + 1, 0, { bottom: 0.727, square: 0.8 });
    tube([hand(0.862, 0.012, 0.014, 0.004, 0.034), hand(0.81, 0.0095, 0.011, 0.014, 0.056)], 4, arm + 1, 0, { bottom: 0.783 });
    const leg = side < 0 ? 6 : 8;
    const lx = 0.09 * side;
    const shank = (y: number, rx: number, rz: number, bend: number, z = 0, dark = 0): Ring => ({ x: lx, y, rx, rz, z, bend, dark });
    tube([shank(0.9, 0.078, 0.086, 0), shank(0.7, 0.075, 0.087, 0, 0.002, 0.08), shank(0.51, 0.063, 0.07, 0, 0.006)], 6, leg, 2);
    tube([shank(0.55, 0.058, 0.065, 0, 0.006), shank(0.45, 0.056, 0.063, 1, 0.004), shank(0.3, 0.054, 0.062, 1, -0.01), shank(0.07, 0.048, 0.056, 1, -0.006, 0.12)], 6, leg + 1, 2);
    // The shoe: its sole's outline, narrower over it, up to the ankle
    tube([{ x: lx, y: 0.09, rx: 0.04, rz: 0.046, z: -0.008 }, { x: lx + 0.004 * side, y: 0.055, rx: 0.045, rz: 0.115, z: 0.045 }, { x: lx + 0.006 * side, y: 0, rx: 0.049, rz: 0.142, z: 0.057, dark: 0.3 }], 8, leg + 1, 5, { square: 0.85 });
  }
  // A phone in the right hand: a thin black slab across the fingers, its screen (+z, to its owner) a little lighter
  const [px, py, pz] = [0.215, 0.735, 0.012];
  for (const [nx, ny, nz, ux, uy, uz, vx, vy, vz] of [
    [0, 0, 0.0045, 0.074, 0, 0, 0, 0.036, 0], [0, 0, -0.0045, -0.074, 0, 0, 0, 0.036, 0],
    [0, 0.036, 0, 0.074, 0, 0, 0, 0, -0.0045], [0, -0.036, 0, 0.074, 0, 0, 0, 0, 0.0045],
    [0.074, 0, 0, 0, 0, -0.0045, 0, 0.036, 0], [-0.074, 0, 0, 0, 0, 0.0045, 0, 0.036, 0],
  ]) {
    surfaces++;
    const at = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => vertex(px + nx + ux * a + vx * b, py + ny + uy * a + vy * b, pz + nz + uz * a + vz * b, 5, 10, { spine: 1, dark: nz > 0 ? 0 : 0.7 }));
    idx.push(at[0], at[1], at[2], at[0], at[2], at[3]);
  }

  // Smooth normals: the faces' own, by area, summed where vertices of a surface meet
  const count = pos.length / 3;
  const sums = new Map<string, THREE.Vector3>();
  const key = (v: number) => `${surface[v]}:${pos[v * 3].toFixed(4)},${pos[v * 3 + 1].toFixed(4)},${pos[v * 3 + 2].toFixed(4)}`;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i < idx.length; i += 3) {
    a.fromArray(pos, idx[i] * 3);
    b.fromArray(pos, idx[i + 1] * 3).sub(a);
    c.fromArray(pos, idx[i + 2] * 3).sub(a);
    b.cross(c);
    for (let k = 0; k < 3; k++) {
      const at = key(idx[i + k]);
      const sum = sums.get(at);
      if (sum) sum.add(b);
      else sums.set(at, b.clone());
    }
  }
  const nrm = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) a.copy(sums.get(key(v))!).normalize().toArray(nrm, v * 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  g.setAttribute("aRig", new THREE.Float32BufferAttribute(rig, 4));
  g.setIndex(idx);
  return g;
}

/** Placed instances (all of them; the per-frame pick draws a subset) */
interface Placement {
  count: number;
  place: Float32Array;
  look: Float32Array;
  col: Float32Array;
  /** A share in 0..1 per instance: kept when below the tier's density (spectators only; marshals and flashes always) */
  keep: Float32Array;
}

function triangleCount(mesh: THREE.Mesh): number {
  const g = mesh.geometry;
  const n = g.index ? g.index.count : (g.getAttribute("position")?.count ?? 0);
  return Math.floor(n / 3) * ((mesh as THREE.InstancedMesh).isInstancedMesh ? (mesh as THREE.InstancedMesh).count : 1);
}

export interface CrowdSurvey {
  seats: number;
  /** Standing along a hill climb's road (before the ones inside something are left out: `Crowds.settled`) */
  roadside: number;
  marshals: number;
  flashPoints: number;
  ownCrowd: boolean;
  ownMarshals: boolean;
  posts: number;
  /** Diagnostics: seat meshes, their triangles facing up, those thin enough to sit on, the points sampled on them */
  seatMeshes: number;
  upTris: number;
  thinTris: number;
  candidates: number;
}

/**
 * Finds where the crowd goes in the circuit's model (see the file comment). `ground` seats the fallback marshals on
 * the colliders' ground; without it they are left out.
 */
function placeCrowd(
  root: THREE.Object3D,
  track: BuiltTrackData,
  ground: GroundQuery | null,
  seed: number
): { placement: Placement; proxies: THREE.Mesh[]; survey: CrowdSurvey; roadsideFrom: number } {
  root.updateMatrixWorld(true);
  const crowdMeshes: THREE.Mesh[] = [];
  const seatMeshes: THREE.Mesh[] = [];
  const postMeshes: THREE.Mesh[] = [];
  const proxies: THREE.Mesh[] = [];
  let crowdTris = 0;
  let marshalTris = 0;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const names = materialNames(mesh);
    const tris = triangleCount(mesh);
    for (const name of names) {
      if (PROXY_CROWD.has(name)) {
        proxies.push(mesh);
        seatMeshes.push(mesh);
      } else if (CROWD_RE.test(name)) {
        crowdTris += tris;
        crowdMeshes.push(mesh);
      } else if (SEAT_RE.test(name) && !SEAT_EXCLUDE_RE.test(name)) seatMeshes.push(mesh);
      if (MARSHAL_PEOPLE_RE.test(name)) marshalTris += tris;
      else if (POST_RE.test(name)) postMeshes.push(mesh);
      break;
    }
  });
  let crowdArea = 0;
  if (crowdTris < OWN_CROWD_MIN_TRIS) {
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      crowdArea += n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).length() / 2;
    });
  }
  const ownCrowd = crowdTris >= OWN_CROWD_MIN_TRIS || crowdArea >= OWN_CROWD_MIN_AREA;
  const ownMarshals = marshalTris >= OWN_MARSHALS_MIN_TRIS;
  // (seeded, so a circuit's crowd sits the same every session)
  const random = seededRandom(seed);
  const place: number[] = [];
  const look: number[] = [];
  const col: number[] = [];
  const keep: number[] = [];
  const projectYaw = (x: number, z: number): { yaw: number; lateral: number; halfWidth: number; trackY: number } => {
    const proj = track.projectWorldToTrack(x, z);
    const sp = proj.sample.position;
    return {
      yaw: Math.atan2(sp.x - x, sp.z - z),
      lateral: Math.abs(proj.lateralOffset),
      halfWidth: proj.sample.width / 2,
      trackY: sp.y,
    };
  };
  /** `rate` scales the instance's camera flashes (none for marshals, more for the sparser flash points) */
  const push = (
    x: number, y: number, z: number, yaw: number, mode: number, shirt: readonly number[], trousers: number, k: number, rate: number,
    scale?: number
  ) => {
    place.push(x, y, z, yaw);
    look.push(random() * 100, mode, scale ?? 0.92 + random() * 0.16, rate);
    col.push(shirt[0], shirt[1], shirt[2], trousers);
    keep.push(k);
  };

  // Seated spectators on the empty stands; on a circuit with its own crowd (often painted on the stands), flash
  // points in their place
  let seats = 0;
  let flashPoints = 0;
  let upTris = 0, thinTris = 0, candidateCount = 0;
  if (seatMeshes.length > 0) {
    const cells = new Set<string>();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3(), q = new THREE.Vector3();
    const candidates: number[] = [];
    /** Candidates on upright seat panels: the panel's horizontal normal, to put the person on the track's side */
    const panelNormals = new Map<number, [number, number]>();
    const keyOf = (v: THREE.Vector3) => `${Math.round(v.x / 0.5)},${Math.round(v.y / 0.5)},${Math.round(v.z / 0.5)}`;
    for (const mesh of seatMeshes) {
      // Seats modelled as upright panels (their backs alone): a person sits in front of each, at its foot
      const panels = materialNames(mesh).some((name) => /seat/i.test(name));
      forEachWorldTriangle(mesh, (a, b, c, flip) => {
        e1.subVectors(b, a);
        e2.subVectors(c, a);
        n.crossVectors(e1, e2);
        const len = n.length();
        if (len < 1e-6) return;
        const ny = (n.y / len) * (flip ? -1 : 1);
        if (panels && Math.abs(ny) < 0.25) {
          const footY = Math.min(a.y, b.y, c.y);
          let count = (len / 2) * 1.2;
          count = Math.floor(count) + (random() < count - Math.floor(count) ? 1 : 0);
          for (let i = 0; i < count; i++) {
            let u = random(), v = random();
            if (u + v > 1) { u = 1 - u; v = 1 - v; }
            q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
            q.y = footY;
            const key = keyOf(q);
            if (cells.has(key)) continue;
            cells.add(key);
            // Which side of the panel is decided against the track when the seat is placed
            candidates.push(q.x, q.y, q.z);
            panelNormals.set(candidates.length / 3 - 1, [n.x / len, n.z / len]);
          }
          return;
        }
        if (ny < 0.8) return;
        upTris++;
        const area = len / 2;
        // A raked face (a stand modelled as a slope) holds people whatever its size; of the level ones, thin steps
        // and small seat pans do, wide flat faces (decks, roofs, concourses) do not
        const raked = ny < 0.96;
        const longest = Math.max(e1.length(), e2.length(), c.distanceTo(b));
        if (!raked && area > 1.5 && (2 * area) / longest > 1.6) return;
        thinTris++;
        // Rows on a rake: across the slope every 0.8 m (horizontally), the height back on the face's plane
        const sgn = flip ? -1 : 1;
        const nx = (n.x / len) * sgn, nz = (n.z / len) * sgn, nyy = ny;
        const h = Math.hypot(nx, nz);
        const dx = h > 1e-4 ? nx / h : 0, dz = h > 1e-4 ? nz / h : 0;
        let count = area * 1.6;
        count = Math.floor(count) + (random() < count - Math.floor(count) ? 1 : 0);
        for (let i = 0; i < count; i++) {
          let u = random(), v = random();
          if (u + v > 1) { u = 1 - u; v = 1 - v; }
          q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
          if (raked && h > 1e-4) {
            const r = q.x * dx + q.z * dz;
            const shift = (Math.round(r / 0.8 - 0.5) + 0.5) * 0.8 - r;
            q.x += dx * shift;
            q.z += dz * shift;
            q.y = a.y - (nx * (q.x - a.x) + nz * (q.z - a.z)) / nyy;
          }
          const key = keyOf(q);
          if (cells.has(key)) continue;
          cells.add(key);
          candidates.push(q.x, q.y, q.z);
        }
      });
    }
    // A random subset when there are more than the circuit may hold
    const total = candidates.length / 3;
    candidateCount = total;
    const order = Array.from({ length: total }, (_, i) => i);
    for (let i = total - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const i of order) {
      if (seats >= MAX_SEATS || flashPoints >= MAX_FLASH_POINTS / 2) break;
      let x = candidates[i * 3], z = candidates[i * 3 + 2];
      const y = candidates[i * 3 + 1];
      let pr = projectYaw(x, z);
      const pn = panelNormals.get(i);
      if (pn) {
        const h = Math.hypot(pn[0], pn[1]) || 1;
        const side = pn[0] * Math.sin(pr.yaw) + pn[1] * Math.cos(pr.yaw) >= 0 ? 1 : -1;
        x += (pn[0] / h) * side * 0.3;
        z += (pn[1] / h) * side * 0.3;
        pr = projectYaw(x, z);
      }
      // Off the road, near enough to watch it, not on a roof high over it
      if (pr.lateral < pr.halfWidth + 2.5 || pr.lateral > 320 || y - pr.trackY > 45) continue;
      if (ownCrowd) {
        push(x, y + 1.2, z, 0, MODE_FLASH_ONLY, SHIRTS[0], 0, 0, FLASH_POINT_RATE);
        flashPoints++;
        continue;
      }
      const shirt = SHIRTS[Math.floor(random() * SHIRTS.length)];
      push(x, y, z, pr.yaw + (random() - 0.5) * 0.3, MODE_SEATED, shirt, random(), random(), 1);
      seats++;
    }
  }

  // Camera flashes on the circuit's own crowd meshes
  if (ownCrowd) {
    let area = 0;
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      area += n.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a)).length() / 2;
    });
    const perM2 = Math.min(1 / 3, MAX_FLASH_POINTS / Math.max(area, 1));
    const q = new THREE.Vector3();
    for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      if (flashPoints >= MAX_FLASH_POINTS) return;
      e1.subVectors(b, a);
      e2.subVectors(c, a);
      const cnt = (n.crossVectors(e1, e2).length() / 2) * perM2;
      const k = Math.floor(cnt) + (random() < cnt - Math.floor(cnt) ? 1 : 0);
      for (let i = 0; i < k && flashPoints < MAX_FLASH_POINTS; i++) {
        let u = random(), v = random();
        if (u + v > 1) { u = 1 - u; v = 1 - v; }
        q.copy(a).addScaledVector(e1, u).addScaledVector(e2, v);
        push(q.x, q.y, q.z, 0, MODE_FLASH_ONLY, SHIRTS[0], 0, 0, FLASH_POINT_RATE);
        flashPoints++;
      }
    });
  }

  // Marshals: two at each post, or along the track behind the barriers
  let marshals = 0;
  let posts = 0;
  if (!ownMarshals) {
    const pushMarshal = (x: number, y: number, z: number, yaw: number) => {
      if (marshals >= MAX_MARSHALS) return;
      push(x, y, z, yaw, MODE_MARSHAL, MARSHAL_ORANGE, 2, 0, 0);
      marshals++;
    };
    if (postMeshes.length > 0) {
      // The posts' triangles clustered into posts (marshal-stations.ts), two marshals beside each on the track's side
      for (const post of postsFromMeshes(postMeshes, track)) {
        posts++;
        const fx = Math.sin(post.yaw), fz = Math.cos(post.yaw);
        for (const side of [-1, 1]) pushMarshal(post.x + fx * 2 + fz * side * 1.1, post.y, post.z + fz * 2 - fx * side * 1.1, post.yaw + side * 0.25);
      }
    } else if (ground) {
      for (const st of placedMarshalStations(track, ground)) pushMarshal(st.x, st.y, st.z, st.yaw);
    }
  }

  // Standing spectators along a hill climb's road, last in the list: the settling moves them, and only them
  const roadsideFrom = keep.length;
  if (track.pointToPoint && ground) {
    const own = new Set<string>();
    if (ownCrowd) for (const mesh of crowdMeshes) forEachWorldTriangle(mesh, (a, b, c) => {
      const ix = Math.floor((a.x + b.x + c.x) / 3 / OWN_CROWD_CELL_M), iz = Math.floor((a.z + b.z + c.z) / 3 / OWN_CROWD_CELL_M);
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) own.add(`${ix + dx},${iz + dz}`);
    });
    const people = placeRoadsideCrowd(track, ground, seed, {
      // (the flag panels hang at the same stations: flag-panels.ts)
      posts: postMeshes.length > 0 ? postsFromMeshes(postMeshes, track) : placedMarshalStations(track, ground),
      taken: own.size ? (x, z) => own.has(`${Math.floor(x / OWN_CROWD_CELL_M)},${Math.floor(z / OWN_CROWD_CELL_M)}`) : undefined,
    });
    // (along the road, so that the pick can pass over a stretch of them at once)
    people.sort((a, b) => a.s - b.s);
    for (const p of people) push(p.x, p.y, p.z, p.yaw, MODE_STANDING, roadsideShirt(random()), random(), p.keep, 1, p.scale);
  }

  const count = keep.length;
  return {
    roadsideFrom,
    placement: {
      count,
      place: new Float32Array(place),
      look: new Float32Array(look),
      col: new Float32Array(col),
      keep: new Float32Array(keep),
    },
    proxies,
    survey: {
      seats, roadside: count - roadsideFrom, marshals, flashPoints, ownCrowd, ownMarshals, posts,
      seatMeshes: seatMeshes.length, upTris, thinTris, candidates: candidateCount,
    },
  };
}

export interface Crowds {
  readonly mesh: THREE.Mesh;
  readonly survey: CrowdSurvey;
  /** How many of the roadside's spectators are left out for standing in something; null while it is worked out */
  readonly settled: number | null;
  setTier(tier: CrowdTier): void;
  /**
   * Everyone cheers: `level` 0..1 (a part of the crowd at a low one), up at once and dying down over a few seconds. A
   * smaller one than what is under way changes nothing
   */
  cheer(level: number): void;
  /**
   * How many of a hill climb's spectators stand round a place, for what is heard of them: 0 nobody, 1 as many as at the
   * start. The same on every quality, Low included, where none are drawn
   */
  roadsideNear(x: number, z: number): number;
  /** Per frame: the time, the nearest cars, the night share; re-picks the instances round the camera now and then */
  update(nowMs: number, camera: THREE.Camera, cars: readonly THREE.Vector3[], nightShare: number): void;
  dispose(): void;
}

/** Runs of neighbours of one kind in the placed list, each in a sphere: from, to, mode, x, y, z, radius */
const RUN_MOST = 48;
const RUN_VALUES = 7;
function runsOf({ count, place, look }: Placement): Float32Array {
  const runs: number[] = [];
  for (let from = 0; from < count; ) {
    const mode = look[from * 4 + 1];
    let to = from + 1;
    while (to < count && to - from < RUN_MOST && look[to * 4 + 1] === mode) to++;
    const middle = [0, 1, 2].map((k) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += place[i * 4 + k];
      return sum / (to - from);
    });
    let radius = 0;
    for (let i = from; i < to; i++) radius = Math.max(radius, Math.hypot(place[i * 4] - middle[0], place[i * 4 + 1] - middle[1], place[i * 4 + 2] - middle[2]));
    // (settling the roadside on the drawn ground moves them up or down by less than a metre)
    runs.push(from, to, mode, ...middle, radius + 1);
    from = to;
  }
  return new Float32Array(runs);
}

/** A figure with room for `most` of it, none drawn yet */
function instancedFigure(figure: THREE.BufferGeometry, most: number) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = figure.index;
  for (const name of ["position", "normal", "aRig"]) geometry.setAttribute(name, figure.getAttribute(name));
  const attribute = (name: string) => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4);
    a.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute(name, a);
    return a;
  };
  const place = attribute("aPlace"), look = attribute("aLook"), col = attribute("aCol");
  geometry.instanceCount = 0;
  /** The first `n` are drawn, as their arrays have them now */
  const draw = (n: number) => {
    geometry.instanceCount = n;
    for (const a of [place, look, col]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, Math.max(n, 1) * 4);
      a.needsUpdate = true;
    }
  };
  return { geometry, most, place: place.array as Float32Array, look: look.array as Float32Array, col: col.array as Float32Array, draw };
}

/** `?crowds=off` leaves the crowd out (A/B measuring) */
export function crowdsRequested(): boolean {
  if (typeof window === "undefined") return true;
  return new URLSearchParams(window.location.search).get("crowds") !== "off";
}

export function createCrowds(
  root: THREE.Object3D,
  track: BuiltTrackData,
  ground: GroundQuery | null,
  seed: number
): Crowds | null {
  const { placement, proxies, survey, roadsideFrom } = placeCrowd(root, track, ground, seed);
  if (placement.count === 0) return null;
  const capacity = Math.min(MAX_CAP, placement.count);
  const far = instancedFigure(buildFigureGeometry(), capacity);
  const near = instancedFigure(buildNearFigureGeometry(), Math.min(NEAR_FIGURES.ultra, capacity));

  const uniforms = crowdUniforms;
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0, name: "LC_Crowd" });
  // (its vertex stage places each spectator: the depth pre-pass leaves it out)
  markMovesVertices(material);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${RIG_GLSL}`)
      .replace(
        "#include <beginnormal_vertex>",
        "vec3 crowdPos; vec3 crowdNrm; crowdRig(crowdPos, crowdNrm);\nvec3 objectNormal = crowdNrm;\n#ifdef USE_TANGENT\nvec3 objectTangent = vec3(tangent.xyz);\n#endif"
      )
      .replace("#include <begin_vertex>", "vec3 transformed = crowdPos;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${DETAIL_GLSL}`)
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb *= crowdDrawn(vCrowdColor);")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vCrowdFlash * vec3(40.0, 38.0, 35.0);"
      );
  };
  material.customProgramCacheKey = () => "lc-crowd-figure-v3";
  applyNodePatch("crowd-figure", material, uniforms);

  const meshOf = (geometry: THREE.BufferGeometry, name: string) => {
    const made = new THREE.Mesh(geometry, material);
    made.name = name;
    made.frustumCulled = false;
    made.castShadow = false;
    made.receiveShadow = true;
    made.matrixAutoUpdate = false;
    made.layers.set(DETAIL_LAYER);
    return made;
  };
  const mesh = meshOf(far.geometry, "LC_Crowds");
  mesh.visible = false;
  mesh.add(meshOf(near.geometry, "LC_CrowdsNear"));
  // For the perf harness and tuning (`?profile` reads it through the scene)
  mesh.userData.crowdUniforms = uniforms;

  let tier: CrowdTier = "off";
  let lastPickMs = -Infinity;
  const lastPickPos = new THREE.Vector3(1e9, 0, 0);
  const lastPickDir = new THREE.Vector3();
  let lastNightOn = false;
  const flashes = crowdFlashesOn();
  const camPos = new THREE.Vector3();
  const camDir = new THREE.Vector3();

  const runs = runsOf(placement);
  // The people on foot among those drawn: where they are in the far figure's list, and how far off, for `pickNear`
  let onFoot = 0;
  const footAt = new Uint16Array(capacity);
  const footD = new Float32Array(capacity);
  const nearAt = new Uint16Array(near.most);
  const nearSteps = new Uint16Array(NEAR_STEPS);
  const nearDir = new THREE.Vector3();
  let nearLongest = 0;
  /** How many near figures are drawn; -1 when they must be written again */
  let nearDrawn = -1;

  const heard = { x: Infinity, z: Infinity, share: 0 };
  const cheering = new CrowdCheer();
  let lastUpdateMs: number | null = null;
  const carSlots = new Int16Array(CROWD_CARS);

  // The roadside crowd settled on the model, a little each frame once it is drawn. The meshes are the ones drawn now:
  // later some are hidden by where the camera is
  let settled: number | null = null;
  const roadside: Settled = { blocked: new Uint8Array(survey.roadside), groundY: new Float32Array(survey.roadside) };
  let settling =
    survey.roadside > 0
      ? settleOnModel(drawnMeshes(root), placement.place.slice(roadsideFrom * 4), Array.from({ length: survey.roadside }, (_, i) => placement.look[(roadsideFrom + i) * 4 + 2]), roadside)
      : null;
  const settle = () => {
    if (!settling) return;
    const until = performance.now() + SETTLE_MS;
    while (performance.now() < until) {
      if (!settling.next().done) continue;
      settling = null;
      settled = 0;
      for (let i = 0; i < survey.roadside; i++) {
        const at = roadsideFrom + i;
        if (roadside.blocked[i]) {
          // (past every tier's density: never drawn)
          placement.keep[at] = 2;
          settled++;
        } else if (!Number.isNaN(roadside.groundY[i])) placement.place[at * 4 + 1] = roadside.groundY[i];
      }
      lastPickMs = -Infinity;
      return;
    }
  };

  const setProxiesVisible = (visible: boolean) => {
    for (const p of proxies) p.visible = visible;
  };

  const pick = () => {
    if (tier === "off") return;
    const t = TIERS[tier];
    const road = ROADSIDE[tier];
    let n = 0;
    const P = placement.place, L = placement.look, C = placement.col;
    const { place: dp, look: dl, col: dc } = far;
    onFoot = 0;
    // Marshals and flash points first, so the spectators never crowd them out of the cap
    for (let pass = 0; pass < 2; pass++) for (let run = 0; run < runs.length; run += RUN_VALUES) {
      const mode = runs[run + 2];
      const standing = mode === MODE_STANDING;
      if ((mode === MODE_SEATED || standing) !== (pass === 1)) continue;
      if (mode === MODE_FLASH_ONLY && !lastNightOn) continue;
      const radius = standing ? road.radius : t.radius;
      // The run as a whole: out of range, or behind the camera
      const rx = runs[run + 3] - camPos.x, ry = runs[run + 4] - camPos.y, rz = runs[run + 5] - camPos.z, round = runs[run + 6];
      const off = Math.sqrt(rx * rx + ry * ry + rz * rz);
      if (off - round > radius) continue;
      const share = round / off;
      if (off - round > 25 && (rx * camDir.x + ry * camDir.y + rz * camDir.z) / off < BEHIND_COS * Math.sqrt(1 - share * share) - BEHIND_SIN * share) continue;
      // Spectators thin out with the tier and with distance
      const density = standing ? road.density : mode === MODE_SEATED ? t.density : Infinity;
      const full = radius * (standing ? 0.3 : 0.35);
      const thins = (standing ? 0.92 : 0.6) / (radius - full);
      const nearest = density * (1 - thins * Math.max(0, off - round - full));
      const to = runs[run + 1];
      for (let i = runs[run]; i < to && n < capacity; i++) {
        const keep = placement.keep[i];
        if (keep >= nearest) continue;
        const from = i * 4;
        const dx = P[from] - camPos.x, dy = P[from + 1] - camPos.y, dz = P[from + 2] - camPos.z;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > radius || (d > full && keep >= density * (1 - thins * (d - full)))) continue;
        // A loose view cone: what is behind the camera beyond a few metres is left out
        if (d > 25 && dx * camDir.x + dy * camDir.y + dz * camDir.z < BEHIND_COS * d) continue;
        const at = n * 4;
        for (let k = 0; k < 4; k++) {
          dp[at + k] = P[from + k];
          dl[at + k] = L[from + k];
          dc[at + k] = C[from + k];
        }
        if (standing || mode === MODE_MARSHAL) footAt[onFoot++] = n;
        n++;
      }
    }
    far.draw(n);
    // (the near figures are of these: they are written again)
    nearDrawn = -1;
  };

  /**
   * Every frame: the nearest people on foot in view, of those the pick drew. The far figure of everyone within reach is
   * closed up by the shader, which has the same camera and the same reach
   */
  const pickNear = (camera: THREE.Camera, dtS: number) => {
    if (tier === "off") return;
    const at = uniforms.uCrowdNear.value;
    const m = camera.matrixWorld.elements;
    const lens = camera.projectionMatrix.elements;
    const wide = (1 + Math.abs(lens[8])) / lens[0], tall = (1 + Math.abs(lens[9])) / lens[5];
    const longest = Math.min(NEAR_MOST_M, NEAR_REACH_M * Math.max(1, Math.tan((NEAR_LENS_DEG * Math.PI) / 360) / tall));
    const x = camPos.x, y = camPos.y - 1, z = camPos.z;
    const cut = (x - at.x) ** 2 + (y - at.y) ** 2 + (z - at.z) ** 2 > 25 || camDir.dot(nearDir) < 0.9 || Math.abs(longest - nearLongest) > 0.2 * longest;
    const step = longest / NEAR_STEPS;
    nearSteps.fill(0);
    for (let k = 0; k < onFoot; k++) {
      const i = footAt[k] * 4;
      const dx = far.place[i] - x, dy = far.place[i + 1] - y, dz = far.place[i + 2] - z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      footD[k] = Infinity;
      if (d >= longest) continue;
      // In view, or within arm's reach of it (dy is from the camera's height less one metre to the feet: to the middle)
      const ahead = -(dx * m[8] + dy * m[9] + dz * m[10]);
      if (ahead < -1.3 || Math.abs(dx * m[0] + dy * m[1] + dz * m[2]) > ahead * wide + 1.3 || Math.abs(dx * m[4] + dy * m[5] + dz * m[6]) > ahead * tall + 1.3) continue;
      footD[k] = d;
      nearSteps[Math.floor(d / step)]++;
    }
    let reach = 0;
    for (let s = 0, sum = 0; s < NEAR_STEPS && (sum += nearSteps[s]) <= Math.min(NEAR_FIGURES[tier], near.most); s++) reach = (s + 1) * step;
    if (!cut) reach = Math.min(reach, at.w + NEAR_GROWS_M_S * dtS);
    at.set(x, y, z, reach);
    nearDir.copy(camDir);
    nearLongest = longest;
    // Written again only when somebody comes or goes
    let n = 0;
    let same = nearDrawn >= 0;
    for (let k = 0; k < onFoot; k++) {
      if (footD[k] >= reach) continue;
      if (nearAt[n] !== footAt[k]) {
        same = false;
        nearAt[n] = footAt[k];
      }
      n++;
    }
    if (same && n === nearDrawn) return;
    nearDrawn = n;
    for (let j = 0; j < n; j++) {
      const i = nearAt[j] * 4;
      for (let k = 0; k < 4; k++) {
        near.place[j * 4 + k] = far.place[i + k];
        near.look[j * 4 + k] = far.look[i + k];
        near.col[j * 4 + k] = far.col[i + k];
      }
      // (it has no camera flash: this says which figure it is)
      near.look[j * 4 + 3] = -1;
    }
    near.draw(n);
  };

  return {
    mesh,
    survey,
    get settled() {
      return settled;
    },
    cheer(level) {
      cheering.raise(level);
    },
    roadsideNear(x, z) {
      // (asked every frame: counted again once the place has moved a little)
      if ((x - heard.x) ** 2 + (z - heard.z) ** 2 < 9) return heard.share;
      let n = 0;
      for (let i = roadsideFrom; i < placement.count; i++) {
        const d2 = (placement.place[i * 4] - x) ** 2 + (placement.place[i * 4 + 2] - z) ** 2;
        if (d2 < HEARD_M * HEARD_M) n += 1 - d2 / (HEARD_M * HEARD_M);
      }
      heard.x = x;
      heard.z = z;
      return (heard.share = Math.min(1, n / HEARD_FULL));
    },
    setTier(next) {
      if (next === tier) return;
      tier = next;
      setProxiesVisible(tier === "off");
      // Shown whenever a tier is on, empty until the first pick, so the scene's shader warm-up compiles it
      mesh.visible = tier !== "off";
      if (tier === "off") {
        far.geometry.instanceCount = near.geometry.instanceCount = 0;
        uniforms.uCrowdNear.value.w = 0;
      }
      lastPickMs = -Infinity;
    },
    update(nowMs, camera, cars, nightShare) {
      // (a pause or a stalled frame is no time for a cheer to pass in)
      const dtS = lastUpdateMs === null ? 0 : Math.min(0.1, Math.max(0, (nowMs - lastUpdateMs) / 1000));
      uniforms.uCrowdCheer.value = cheering.step(dtS);
      uniforms.uCrowdCheerLate.value = cheering.late;
      lastUpdateMs = nowMs;
      if (tier === "off") return;
      settle();
      uniforms.uCrowdTime.value = (nowMs / 1000) % 3600;
      uniforms.uCrowdNight.value = flashes ? THREE.MathUtils.smoothstep(nightShare, 0.4, 0.9) : 0;
      camera.getWorldPosition(camPos);
      camera.getWorldDirection(camDir);
      // The nearest cars to the camera
      const slots = uniforms.uCrowdCars.value;
      for (let s = 0; s < CROWD_CARS; s++) {
        let best = -1, bestD = Infinity;
        for (let i = 0; i < cars.length; i++) {
          let used = false;
          for (let k = 0; k < s; k++) used ||= carSlots[k] === i;
          if (used) continue;
          const d = cars[i].distanceToSquared(camPos);
          if (d < bestD) { bestD = d; best = i; }
        }
        carSlots[s] = best;
        if (best < 0) slots[s].set(0, -1e4, 0, 0);
        else {
          const c = cars[best];
          slots[s].set(c.x, c.y, c.z, 1);
        }
      }
      const nightOn = uniforms.uCrowdNight.value > 0;
      if (
        nightOn !== lastNightOn ||
        nowMs - lastPickMs > 250 ||
        camPos.distanceToSquared(lastPickPos) > 100 ||
        camDir.dot(lastPickDir) < 0.9
      ) {
        lastNightOn = nightOn;
        lastPickMs = nowMs;
        lastPickPos.copy(camPos);
        lastPickDir.copy(camDir);
        pick();
      }
      pickNear(camera, dtS);
    },
    dispose() {
      setProxiesVisible(true);
      // (the uniforms are the next session's too)
      uniforms.uCrowdCheer.value = uniforms.uCrowdCheerLate.value = uniforms.uCrowdNear.value.w = 0;
      mesh.removeFromParent();
      far.geometry.dispose();
      near.geometry.dispose();
      material.dispose();
    },
  };
}
