import type * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import { PERSON_PART, PHONE_COLOUR, SHOWS_BAG, SHOWS_PHONE, TINT_MOST, TINTS_BOTTOM, TINTS_TOP, type PeopleUniforms } from "../people-material";
import { MESH_WIDTH } from "../people-models";
import { hookStep } from "./material-hooks";

/*
 * The WebGPU twin of the people's one material (people-material.ts): the corner from the figures' texture, two bones of
 * the baked frames, the colours from the instance. The same maths and textures as the GLSL.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const { attribute, diffuseColor, dot, float, floor, fract, int, ivec2, max, min, mix, normalLocal, positionLocal, positionPrevious, select, texture, textureLoad, varying, vec3, vec4 } = TSL as N;

registerNodePatch("people", (material, ...args) => {
  const u = args[0] as PeopleUniforms;
  const slot = attribute("aSlot", "vec2");
  const anim = attribute("aAnim", "vec4");
  const top = attribute("aTop", "vec4");
  const bottom = attribute("aBottom", "vec4");
  const bag = attribute("aBag", "vec4");
  const mesh = u.uLcPeopleMesh.value;
  const frames = u.uLcPeopleAnim.value;

  const at = int(slot.x).add(int(anim.w).mul(int(slot.y)));
  const texel = (i: N): N => textureLoad(mesh, ivec2(i.mod(int(MESH_WIDTH)), i.div(int(MESH_WIDTH))));
  const a = texel(at);
  const b = texel(at.add(int(1)));
  const c = texel(at.add(int(2)));
  const row = (bone: N, r: number): N => {
    const x = bone.mul(int(3)).add(int(r));
    return mix(textureLoad(frames, ivec2(x, int(anim.x))), textureLoad(frames, ivec2(x, int(anim.y))), anim.z);
  };
  const [bone0, bone1] = [int(b.w), int(c.w)];
  const [x, y, z] = [0, 1, 2].map((r) => mix(row(bone1, r), row(bone0, r), c.z));
  const place = vec4(a.xyz, 1.0);
  const moved = vec3(dot(x, place), dot(y, place), dot(z, place));
  const normal = vec3(dot(x.xyz, b.xyz), dot(y.xyz, b.xyz), dot(z.xyz, b.xyz));

  const part = floor(a.w);
  const bits = int(top.w.add(0.5));
  const is = (p: number): N => part.equal(float(p));
  const has = (bit: number): N => bits.bitAnd(int(bit)).notEqual(int(0));
  const hidden = is(PERSON_PART.bag).and(has(SHOWS_BAG).not()).or(is(PERSON_PART.phone).and(has(SHOWS_PHONE).not()));
  const shown = select(hidden, vec3(0.0), moved);
  const tint = select(
    is(PERSON_PART.skin),
    vec4(vec3(bottom.w), 0.0),
    select(
      is(PERSON_PART.hair),
      vec4(vec3(bag.w), 0.0),
      select(
        is(PERSON_PART.top).and(has(TINTS_TOP)),
        vec4(top.rgb, 1.0),
        select(
          is(PERSON_PART.bottom).and(has(TINTS_BOTTOM)),
          vec4(bottom.rgb, 1.0),
          select(is(PERSON_PART.bag), vec4(bag.rgb, 1.0), select(is(PERSON_PART.phone), vec4(vec3(PHONE_COLOUR), 1.0), vec4(1.0, 1.0, 1.0, 0.0))),
        ),
      ),
    ),
  );
  const uv = varying(c.xy, "vLcPeopleUv");
  const colour = varying(tint, "vLcPeopleTint");
  const lum = varying(fract(a.w).mul(2.0), "vLcPeopleLum");

  hookStep(material as unknown as THREE.Material, "setupPosition", {
    // before three's instancing, which then places what is set here
    before: () => {
      positionLocal.assign(shown);
      normalLocal.assign(normal);
    },
    // The motion vectors: three takes last frame's place from the same slot, which may have been another person's
    after: (_self, _result, builder) => {
      if ((builder as unknown as { needsPreviousData(): boolean }).needsPreviousData()) positionPrevious.assign(positionLocal.sub(attribute("aMove", "vec3")));
    },
  });
  const map = u.uLcPeopleMap.value;
  hookStep(material as unknown as THREE.Material, "setupDiffuseColor", {
    after: () => {
      const sample = texture(map, uv).rgb;
      const bright = min(dot(sample, vec3(0.2126, 0.7152, 0.0722)).div(max(lum, 0.004)), TINT_MOST);
      diffuseColor.rgb.mulAssign(colour.rgb.mul(mix(sample, vec3(bright), colour.a)));
    },
  });
  // (the textures are a session's own: a later one's material must not take this build)
  return `${mesh.id}-${frames.id}-${map.id}`;
});
