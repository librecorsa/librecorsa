import type * as THREE from "three/webgpu";
import * as TSL from "three/tsl";
import { BREAKS, DENT_HURTS, DENT_SHAPE } from "@/lib/traffic/dents";
import { registerNodePatch } from "../node-patches";
import type { TrafficUniforms } from "../traffic-material";
import { BENT_STEP_M, FOLD, HEAD_L, HURT_COLOR, IS_GLASS, IS_LAMP, IS_PAINT, LAMP_BRAKE, LAMP_BROKEN, LAMP_GLOW, LAMP_LEFT, LAMP_LIGHTS, LAMP_MIDDLE_M, LAMP_RIGHT, LIFT, TAIL_L } from "../traffic-material";
import { PART, PART_MAPPED } from "../traffic-models";
import { hookStep, perBuild } from "./material-hooks";

/*
 * The WebGPU twin of the traffic's one material (traffic-material.ts): colours, roughness and picture from the
 * vertices, the paint, the lamps and the dents from the instance. The same maths and uniforms as the GLSL.
 */

// TSL's typings cannot follow the type promotions of shader maths written this freely; three checks the graphs
type N = any;

const {
  abs, attribute, clamp, cross, diffuseColor, dot, float, floor, Fn, fract, If, length, materialEmissive, max, min, mix, mod, normalize, normalLocal, positionGeometry, positionLocal, positionPrevious, reference, select, sin,
  smoothstep, step, texture, varying, varyingProperty, vec3, vec4,
} = TSL as N;

const colour = (c: readonly number[]): N => vec3(c[0], c[1], c[2]);

/** How far one dent moves a place on the car, and how badly it is hurt there */
const dentShift = Fn(([p, dent]: [N, N]) => {
  const depth = max(length(dent.zw), 1e-4).toVar();
  const n = dent.zw.div(depth).toVar();
  const r = p.xz.sub(dent.xy).toVar();
  const s = DENT_SHAPE;
  const near = clamp(float(1.0).sub(dot(r, n).div(depth.mul(s.inPerM).add(s.inM))), 0.0, 1.0)
    .mul(float(1.0).sub(smoothstep(s.asideM[0], s.asideM[1], abs(r.x.mul(n.y).sub(r.y.mul(n.x))))))
    .mul(float(1.0).sub(smoothstep(s.upM[0], s.upM[1], p.y).mul(s.upLess)))
    .mul(step(0.001, depth))
    .toVar();
  const push = depth.mul(near).toVar();
  const fold = min(push.mul(FOLD.share), FOLD.most).toVar();
  const along = push.add(fold.mul(sin(p.x.mul(8.3).add(p.y.mul(5.1)))).mul(sin(p.z.mul(7.7).sub(p.y.mul(3.3))))).toVar();
  const up = fold
    .mul(0.7)
    .mul(sin(p.x.mul(5.9).sub(p.z.mul(6.7)).add(1.0)))
    .add(push.mul(LIFT.share).mul(smoothstep(LIFT.from[0], LIFT.from[1], p.y)).mul(float(1.0).sub(smoothstep(LIFT.to[0], LIFT.to[1], p.y))));
  return vec4(n.x.mul(along), up, n.y.mul(along), near.mul(min(1.0, depth.mul(DENT_HURTS.perM).add(DENT_HURTS.from))));
});

const dentShifts = Fn(([p, first, second, third]: [N, N, N, N]) => {
  const a = dentShift(p, first).toVar();
  const b = dentShift(p, second).toVar();
  const c = dentShift(p, third).toVar();
  return vec4(a.xyz.add(b.xyz).add(c.xyz), max(a.w, max(b.w, c.w)));
});

const hash = Fn(([at]: [N]) => {
  const p = fract(at.mul(vec3(0.1031, 0.103, 0.0973))).toVar();
  p.addAssign(dot(p, p.yxz.add(33.33)));
  return fract(p.x.add(p.y).mul(p.z));
});

const noise = Fn(([p]: [N]) => {
  const i = floor(p).toVar();
  const f = fract(p).toVar();
  f.assign(f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
  const at = (x: number, y: number, z: number): N => hash(i.add(vec3(x, y, z)));
  return mix(
    mix(mix(at(0, 0, 0), at(1, 0, 0), f.x), mix(at(0, 1, 0), at(1, 1, 0), f.x), f.y),
    mix(mix(at(0, 0, 1), at(1, 0, 1), f.x), mix(at(0, 1, 1), at(1, 1, 1), f.x), f.y),
    f.z,
  );
});

interface Surface {
  rough: N;
  metal: N;
}

registerNodePatch("traffic-cars", (material, ...args) => {
  const u = args[0] as TrafficUniforms;
  const tint = attribute("aTint", "vec4");
  const car = attribute("aCar", "vec4");
  const dents = [attribute("aDentA", "vec4"), attribute("aDentB", "vec4"), attribute("aDentC", "vec4")];
  const mapped = step(PART_MAPPED - 0.5, tint.w);
  const part = tint.w.sub(mapped.mul(PART_MAPPED));
  const surface = varying(attribute("aSurface", "vec4"), "vLcTrafficSurface");
  const painted = varying(vec4(tint.rgb.mul(select(abs(part.sub(PART.Paint)).lessThan(0.5), car.rgb, vec3(1.0))), mapped), "vLcTrafficTint");
  const lights = step(LAMP_LIGHTS - 0.5, mod(car.w, LAMP_BROKEN));
  const right = step(LAMP_RIGHT - 0.5, mod(car.w, LAMP_LIGHTS));
  const left = step(LAMP_LEFT - 0.5, mod(car.w, LAMP_RIGHT));
  const brake = mod(car.w, 2 * LAMP_BRAKE);
  const from = (at: number, then: N, otherwise: N): N => select(part.greaterThan(at - 0.5), then, otherwise);
  const tail = colour(LAMP_GLOW.tail).mul(lights);
  const is = select(abs(part.sub(PART.Paint)).lessThan(0.5), float(IS_PAINT), select(abs(part.sub(PART.Glass)).lessThan(0.5), float(IS_GLASS), select(part.greaterThan(PART.Head - 0.5), float(IS_LAMP), float(0.0))));
  const at = positionGeometry;
  const corner = select(at.z.greaterThan(0.0), float(HEAD_L), float(TAIL_L)).mul(select(at.x.greaterThan(0.0), float(1.0), float(2.0)));
  const whole = float(1.0).sub(step(LAMP_MIDDLE_M, abs(at.x)).mul(mod(floor(car.w.div(corner.mul(LAMP_BROKEN))), 2.0)));
  const glow = varying(
    vec4(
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
      ).mul(whole),
      is,
    ),
    "vLcTrafficGlow",
  );
  /** Where on the car as it was made, and how badly it is hurt there */
  const hurt = varyingProperty("vec4", "vLcTrafficHurt");
  hookStep(material as unknown as THREE.Material, "setupPosition", {
    // (before the instance puts it in its place)
    before: () => {
      Fn(() => {
        const at = vec3(positionLocal).toVar();
        const shift = vec4(0.0).toVar();
        If(dot(dents[0].zw, dents[0].zw).greaterThan(0.0), () => {
          const n = vec3(normalLocal).toVar();
          shift.assign(dentShifts(at, dents[0], dents[1], dents[2]));
          const t = normalize(cross(n, select(abs(n.y).lessThan(0.9), vec3(0.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0)))).mul(BENT_STEP_M).toVar();
          const b = cross(n, t).toVar();
          const along = t.add(dentShifts(at.add(t), dents[0], dents[1], dents[2]).xyz).sub(shift.xyz).toVar();
          const across = b.add(dentShifts(at.add(b), dents[0], dents[1], dents[2]).xyz).sub(shift.xyz).toVar();
          normalLocal.assign(normalize(cross(along, across)));
          positionLocal.assign(at.add(shift.xyz));
        });
        hurt.assign(vec4(at, shift.w));
      }, "void")();
    },
    // The motion vectors: three takes last frame's place from the same slot, which may have been another car's
    after: (_self, _result, builder) => {
      if ((builder as unknown as { needsPreviousData(): boolean }).needsPreviousData()) positionPrevious.assign(positionLocal.sub(attribute("aMove", "vec3")));
    },
  });
  const map = u.uLcTrafficMap.value;
  const surfaces = perBuild<Surface>();
  hookStep(material as unknown as THREE.Material, "setupDiffuseColor", {
    after: (self) => {
      diffuseColor.rgb.mulAssign(painted.rgb.mul(mix(vec3(1.0), texture(map, surface.xy).rgb, painted.a)));
      // What the hit did to it: paint scraped off along the car's sides, dirt in the folds, crazed windows, lamps gone
      const rough = float(surface.z).toVar();
      const metal = float(surface.w).toVar();
      Fn(() => {
        If(hurt.w.greaterThan(0.01), () => {
          const what = floor(glow.w.add(0.5)).toVar();
          If(what.equal(IS_GLASS), () => {
            // (crazed all over, with a hole it has fallen out of where it was hit)
            const worn = hurt.w.add(noise(hurt.xyz.mul(9.0)).sub(0.5).mul(0.09)).toVar();
            const crazed = smoothstep(BREAKS.glass, BREAKS.glass + BREAKS.eases, worn).toVar();
            const out = step(BREAKS.glass + BREAKS.band, worn).toVar();
            const pane = colour(HURT_COLOR.crazed).mul(noise(hurt.xyz.mul(85.0)).mul(1.1).add(0.25));
            diffuseColor.rgb.assign(mix(diffuseColor.rgb, mix(pane, colour(HURT_COLOR.hole), out), crazed));
            rough.assign(mix(rough, mix(0.5, 0.95, out), crazed));
            metal.mulAssign(float(1.0).sub(crazed));
          })
            .ElseIf(what.equal(IS_LAMP), () => {
              const gone = step(BREAKS.lamp, hurt.w.add(noise(hurt.xyz.mul(24.0)).sub(0.5).mul(0.1))).toVar();
              diffuseColor.rgb.assign(mix(diffuseColor.rgb, colour(HURT_COLOR.hole).mul(noise(hurt.xyz.mul(40.0)).mul(3.0).add(0.5)), gone));
              rough.assign(mix(rough, 0.8, gone));
              metal.mulAssign(float(1.0).sub(gone));
            })
            .Else(() => {
              // (thin scratches along the car, here and there where it was hit hardest)
              const lines = noise(hurt.xyz.mul(vec3(1.7, 210.0, 1.7))).mul(0.7).add(noise(hurt.xyz.mul(vec3(5.0, 70.0, 5.0))).mul(0.3));
              const there = smoothstep(0.5, 0.95, hurt.w).mul(smoothstep(0.35, 0.7, noise(hurt.xyz.mul(4.3))));
              const bare = select(what.equal(IS_PAINT), there.mul(smoothstep(0.5, 0.68, lines)), 0.0).toVar();
              diffuseColor.rgb.assign(mix(diffuseColor.rgb, colour(HURT_COLOR.bare), bare.mul(0.6)).mul(float(1.0).sub(hurt.w.mul(noise(hurt.xyz.mul(5.0))).mul(0.4))));
              rough.assign(mix(rough, 0.6, max(bare, hurt.w.mul(0.5))));
            });
        });
      }, "void")();
      surfaces.set(self, { rough, metal });
    },
  });
  hookStep(material as unknown as THREE.Material, "setupVariants", {
    before: (self) => {
      const s = surfaces.get(self);
      self.roughnessNode = s?.rough ?? surface.z;
      self.metalnessNode = s?.metal ?? surface.w;
      const lit = glow.rgb.mul(reference("value", "float", u.uLcTrafficLamps)).mul(float(1.0).sub(step(BREAKS.lamp, hurt.w)));
      self.emissiveNode = ((self.emissiveNode as N | null) ?? materialEmissive).add(lit);
    },
  });
  // (one picture a session: a later one's material must not take this build)
  return String(map.id);
});
