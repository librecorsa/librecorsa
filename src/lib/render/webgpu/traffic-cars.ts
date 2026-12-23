import type * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { registerNodePatch } from "../node-patches";
import type { TrafficUniforms } from "../traffic-material";
import { LAMP_BRAKE, LAMP_GLOW, LAMP_LEFT, LAMP_LIGHTS, LAMP_RIGHT } from "../traffic-material";
import { PART, PART_MAPPED } from "../traffic-models";
import { hookStep } from "./material-hooks";

/*
 * The WebGPU twin of the traffic's one material (traffic-material.ts): colours, roughness and picture from the
 * vertices, the paint and the lamps from the instance. The same maths and uniforms as the GLSL.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const { abs, attribute, diffuseColor, float, materialEmissive, mix, mod, positionLocal, positionPrevious, reference, select, step, texture, varying, vec3, vec4 } = TSL as N;

const colour = (c: readonly number[]): N => vec3(c[0], c[1], c[2]);

registerNodePatch("traffic-cars", (material, ...args) => {
  const u = args[0] as TrafficUniforms;
  const tint = attribute("aTint", "vec4");
  const car = attribute("aCar", "vec4");
  const mapped = step(PART_MAPPED - 0.5, tint.w);
  const part = tint.w.sub(mapped.mul(PART_MAPPED));
  const surface = varying(attribute("aSurface", "vec4"), "vLcTrafficSurface");
  const painted = varying(vec4(tint.rgb.mul(select(abs(part.sub(PART.Paint)).lessThan(0.5), car.rgb, vec3(1.0))), mapped), "vLcTrafficTint");
  const lights = step(LAMP_LIGHTS - 0.5, car.w);
  const right = step(LAMP_RIGHT - 0.5, mod(car.w, LAMP_LIGHTS));
  const left = step(LAMP_LEFT - 0.5, mod(car.w, LAMP_RIGHT));
  const brake = mod(car.w, 2 * LAMP_BRAKE);
  const from = (at: number, then: N, otherwise: N): N => select(part.greaterThan(at - 0.5), then, otherwise);
  const tail = colour(LAMP_GLOW.tail).mul(lights);
  const glow = varying(
    from(
      PART.Indicator_R,
      colour(LAMP_GLOW.turn).mul(right),
      from(
        PART.Indicator_L,
        colour(LAMP_GLOW.turn).mul(left),
        from(
          PART.Brake,
          colour(LAMP_GLOW.brake).mul(brake).add(tail.mul(float(1.0).sub(brake))),
          from(PART.Tail, tail, from(PART.Head, colour(LAMP_GLOW.head).mul(lights), vec3(0.0))),
        ),
      ),
    ),
    "vLcTrafficGlow",
  );
  // The motion vectors: three takes last frame's place from the same slot, which may have been another car's
  hookStep(material as unknown as THREE.Material, "setupPosition", {
    after: (_self, _result, builder) => {
      if ((builder as unknown as { needsPreviousData(): boolean }).needsPreviousData()) positionPrevious.assign(positionLocal.sub(attribute("aMove", "vec3")));
    },
  });
  const map = u.uLcTrafficMap.value;
  hookStep(material as unknown as THREE.Material, "setupDiffuseColor", {
    after: () => {
      diffuseColor.rgb.mulAssign(painted.rgb.mul(mix(vec3(1.0), texture(map, surface.xy).rgb, painted.a)));
    },
  });
  hookStep(material as unknown as THREE.Material, "setupVariants", {
    before: (self) => {
      self.roughnessNode = surface.z;
      self.metalnessNode = surface.w;
      self.emissiveNode = ((self.emissiveNode as N | null) ?? materialEmissive).add(glow.mul(reference("value", "float", u.uLcTrafficLamps)));
    },
  });
  // (one picture a session: a later one's material must not take this build)
  return String(map.id);
});
