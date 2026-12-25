import * as THREE from "three/webgpu";
import { abs, cameraViewMatrix, clamp, cross, dFdx, dFdy, dot, exp, float, Fn, length, lightPosition, lightShadowMatrix, max, normalWorld, positionView, positionWorld, pow, renderGroup, smoothstep, sqrt, uniform, vec4 } from "three/tsl";
import { BEAM_IRRADIANCE_MAX, type HeadlightSpotParams } from "../car-headlights";
import {
  CUTOFF_DEG,
  CUTOFF_SOFT_OVER,
  CUTOFF_SOFT_UNDER,
  CUTOFF_STEP_DEG,
  CUTOFF_STEP_FROM_DEG,
  CUTOFF_STEP_SLOPE,
  FALLOFF_DEG,
  FALLOFF_POWER,
  HOT_BAND_DEG,
  HOT_LEAN_DEG,
  HOT_SHARE,
  HOT_WIDTH_DEG,
  SPREAD_DEG,
  SPREAD_WIDEN,
  STRAY,
  STRAY_H_DEG,
  STRAY_V_DEG,
} from "../headlight-profile";
import { headlightCasters, useHeadlightCasters } from "./headlight-casters";

/*
 * Ultra's shaped headlight (the plan's `beams`): the player's low beam, its light shaped by the low beam's profile
 * (headlight-profile.ts, the same shape WebGL's spots take: a sharp cut-off a little above the axis that steps up on the
 * kerb side, the hot spot just under it, the foreground falling away), and casting a shadow, so the cars ahead and the
 * cones and barriers throw their own shadows down the road at night. One merged lamp at the nose's middle (the two
 * lamps' light, as Low and Medium have it), so one shadow map draws per frame.
 *
 * The profile is worked out per pixel from the light's projected coordinate (the spot's own frustum, as a projected
 * map reads it) through the light's colour node: no texture, so the night costs every lit material one sampled
 * texture less than an IES map did (the circuit's asphalt went past the 16 a stage may have on Ultra at night, and its
 * pipeline failed: the road drew flat). The rung switches the shadow off (its intensity to 0, its map no longer
 * drawn: car-headlights.ts drawSpotShadow) and keeps the light, whose projection is then brought up to date here.
 */

type Node = THREE.Node<"float">;

/** The low beam's relative brightness at `h` degrees right and `v` degrees above the axis (headlight-profile.ts lowBeam) */
function lowBeamNode(h: Node, v: Node): Node {
  const cut = float(CUTOFF_DEG).add(clamp(h.sub(CUTOFF_STEP_FROM_DEG).mul(CUTOFF_STEP_SLOPE), 0, CUTOFF_STEP_DEG));
  const d = cut.sub(v);
  const edge = smoothstep(-CUTOFF_SOFT_OVER, CUTOFF_SOFT_UNDER, d);
  const vert = float(1).div(float(1).add(pow(max(d.sub(HOT_BAND_DEG), 0).div(FALLOFF_DEG), FALLOFF_POWER)));
  const hotX = h.sub(HOT_LEAN_DEG).div(HOT_WIDTH_DEG);
  const wideX = h.div(float(SPREAD_DEG).add(max(d, 0).mul(SPREAD_WIDEN)));
  const stray = float(STRAY)
    .mul(exp(v.mul(v).div(-(STRAY_V_DEG * STRAY_V_DEG))))
    .mul(exp(h.mul(h).div(-(STRAY_H_DEG * STRAY_H_DEG))));
  const shape = exp(hotX.mul(hotX).negate()).mul(HOT_SHARE).add(exp(wideX.mul(wideX).negate()).mul(1 - HOT_SHARE));
  return edge.mul(vert).mul(shape).add(stray.mul(float(1).sub(edge)));
}

/** How far a surface leans from level ground before the beam's limit holds it in full (its normal's height) */
const LEVEL_NORMAL_Y = [0.6, 0.9] as const;
/** The same of the face itself: one this level is ground, whatever its normals say (painted lines have odd ones) */
const LEVEL_FACE_Y = [0.8, 0.95] as const;

/**
 * Keeps the projection the beam's shape reads (the light's shadow matrix) on the lamp while its shadow is off. three
 * works it out as it draws the shadow map, and otherwise only for a light that casts none: with the shadow's rung taken
 * it stayed where the car was then, and what lay outside it further on took the lamp's whole light, unshaped (three's
 * spot light node leaves it so there): road, boards and cars burnt white
 */
function followLampUnshadowed(light: THREE.SpotLight): void {
  const matrix = lightShadowMatrix(light);
  const own = matrix.update.bind(matrix);
  matrix.update = (frame: THREE.NodeFrame) => {
    if (light.castShadow && light.shadow.intensity === 0) light.shadow.updateMatrices(light);
    return own(frame);
  };
}

/**
 * How wide the light's projection is, as the tangent of half its angle, as the light is each frame: the session's lamp
 * is made before the car's, at a stand-in angle, and takes each car's own later
 */
export function projectionTan(light: THREE.SpotLight) {
  return uniform(0)
    .setGroup(renderGroup)
    .onRenderUpdate(() => Math.tan(light.angle * light.shadow.focus));
}

/**
 * Shapes a headlight spot light as a low beam: its light times the profile at each lit point's angles off the beam's
 * axis, read from the spot's projected coordinate (its frustum spans the cone: tan of the half-angle across). The up
 * is the world's, as the projection's camera has it.
 *
 * What stands up in the beam (a board, a wall, the car ahead) takes no more of it than BEAM_IRRADIANCE_MAX, as on
 * WebGL: it meets the beam square on, and at 40 m took forty times the road's light, a white block with a halo. The
 * ground keeps all of it
 */
export function shapeHeadlightSpot(light: THREE.SpotLight): void {
  const tanHalf = projectionTan(light);
  const strength = uniform(0).setGroup(renderGroup).onRenderUpdate(() => light.intensity);
  followLampUnshadowed(light);
  // A TSL function (callable, and a node for the lights' cache key, as three's spot light node wants it)
  (light as THREE.SpotLight & { colorNode: unknown }).colorNode = Fn(([coord]: [THREE.Node<"vec3">]) => {
    const toDeg = tanHalf.mul(57.29578);
    const h = coord.x.mul(2).sub(1).mul(toDeg) as Node;
    const v = coord.y.mul(2).sub(1).mul(toDeg) as Node;
    const beam = lowBeamNode(h, v).toVar();
    const toLamp = lightPosition(light).sub(positionWorld);
    const dist = max(length(toLamp), 0.1);
    const facing = max(normalWorld.dot(toLamp).div(dist), 0);
    // The face's own normal, from the view's positions: near the camera, so exact anywhere on the circuit. Its length
    // goes to 0 on a face seen edge-on: held above it (0/0 is a black block once bloom spreads it), such a face isn't level
    const face = cross(dFdx(positionView), dFdy(positionView)).toVar();
    const faceY = abs(dot(face, cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz)).div(max(length(face), 1e-12));
    const upright = float(1)
      .sub(smoothstep(LEVEL_NORMAL_Y[0], LEVEL_NORMAL_Y[1], normalWorld.y))
      .mul(float(1).sub(smoothstep(LEVEL_FACE_Y[0], LEVEL_FACE_Y[1], faceY)));
    const over = strength.mul(beam).mul(facing).mul(upright).div(pow(dist, light.decay)).div(BEAM_IRRADIANCE_MAX);
    return beam.div(sqrt(over.mul(over).add(1)));
  });
}

const SHADOW_SIZE = 1024;

/** The player's merged headlight: a spot light shaped as a low beam, casting a shadow */
export function makeShapedHeadlight(p: HeadlightSpotParams): THREE.SpotLight {
  const light = new THREE.SpotLight(p.color, p.intensity, p.distance, p.angle, p.penumbra, p.decay);
  shapeHeadlightSpot(light);
  light.castShadow = true;
  light.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  light.shadow.camera.near = 0.4;
  light.shadow.camera.far = p.distance;
  light.shadow.bias = -0.0006;
  light.shadow.normalBias = 0.03;
  light.shadow.radius = 2;
  // The circuit's static casters drawn as two merged stand-ins in its shadow (headlight-casters.ts)
  useHeadlightCasters(light.shadow.camera);
  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("profile")) {
    (window as unknown as { __lcHeadlightCasters?: unknown }).__lcHeadlightCasters = headlightCasters;
  }
  return light;
}
