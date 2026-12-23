import * as THREE from "three/webgpu";
import {
  Fn,
  If,
  abs,
  cameraPosition,
  clamp,
  cos,
  diffuseColor,
  dot,
  exp,
  float,
  fract,
  int,
  ivec2,
  length,
  mat3,
  materialEmissive,
  materialRoughness,
  max,
  min,
  mix,
  normalGeometry,
  normalWorld,
  normalize,
  positionGeometry,
  positionWorld,
  reference,
  referenceAttribute,
  select,
  sin,
  smoothstep,
  step,
  texture,
  textureLoad,
  uint,
  uniform,
  uvec3,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { RoomLook, RoomUniforms } from "../city-windows";
import { registerNodePatch } from "../node-patches";
import { hookStep, perBuild, previousFromPlaced, wrapModel, type LightingModelLike } from "./material-hooks";
import type { F, V2, V3, V4 } from "./world-noise";

/*
 * The WebGPU twins of the free-roam city's night (city-windows.ts, city-night.ts): the lit rooms behind the facades'
 * windows, and the light map on everything in the city. The same maths, uniforms and tables as the GLSL.
 */

type B = THREE.Node<"bool">;
type I = THREE.Node<"int">;
type Value<T> = { value: T };
const f = (o: Value<number>) => reference("value", "float", o) as unknown as F;

// --- city-windows.ts ---------------------------------------------------------------------------------------------

/** lcDraw: 0..1 from a cell's three whole numbers and a salt */
const draw = Fn(([x, y, z, salt]: I[]) => {
  const q = uvec3(uint(x.add(64)), uint(y.add(64)), uint(z.add(64)));
  const h = q.x.mul(uint(374761393)).add(q.y.mul(uint(668265263))).add(q.z.mul(uint(2246822519))).add(uint(salt).mul(uint(3266489917))).toVar();
  h.assign(h.bitXor(h.shiftRight(uint(13))).mul(uint(1274126177)));
  return float(h.bitXor(h.shiftRight(uint(16))).bitAnd(uint(0xffff))).div(65536.0);
}).setLayout({
  name: "lcCityDraw",
  type: "float",
  inputs: [
    { name: "x", type: "int" },
    { name: "y", type: "int" },
    { name: "z", type: "int" },
    { name: "salt", type: "int" },
  ],
}) as unknown as (x: I, y: I, z: I, salt: I) => F;

/** lcLampHue */
const lampHue = (t: F): V3 =>
  select(t.lessThan(0.5), vec3(1.0, 0.51, 0.19), select(t.lessThan(0.76), vec3(1.0, 0.63, 0.32), select(t.lessThan(0.93), vec3(1.0, 0.8, 0.57), vec3(0.8, 0.92, 1.0)))) as unknown as V3;

/**
 * One of the building's numbers (placeRooms), the same for every placement: read once per object here. As the vertex
 * attributes the GLSL reads they were one input too many beside this frame's matrices and the last one's
 */
const ofBuilding = (name: string): V4 =>
  uniform(new THREE.Vector4()).onObjectUpdate(({ object }, self) => {
    const from = (object as THREE.Mesh | null)?.geometry?.getAttribute(name);
    if (from) for (let i = 0; i < from.itemSize; i++) self.value.setComponent(i, from.getComponent(0, i));
  }) as unknown as V4;

/** What ROOM_VERTEX_PATCHES work out per vertex */
function roomVaryings() {
  const frame = ofBuilding("aLcRoomFrame");
  const instance = referenceAttribute("instanceMatrix", "mat4") as unknown as { element(i: number): V4; mul(v: V4): V4 };
  const turn = mat3(normalize(instance.element(0).xyz), normalize(instance.element(1).xyz), normalize(instance.element(2).xyz)) as unknown as { element(i: number): V3 };
  const eye = instance.mul(vec4(positionGeometry, 1.0) as unknown as V4).xyz.sub(cameraPosition) as unknown as V3;
  const foot = instance.mul(vec4(frame.xyz.negate().div(frame.w), 1.0) as unknown as V4).xz as unknown as V2;
  const flat = (v: THREE.Node, name: string) => (varying(v as never, name) as unknown as { setInterpolation(t: string): THREE.Node }).setInterpolation(THREE.InterpolationSamplingType.FLAT);
  return {
    at: varying(positionGeometry.mul(frame.w).add(frame.xyz), "vLcRoomAt") as unknown as V3,
    // (a row vector times the matrix, as the GLSL: into the building's own axes)
    eye: varying(vec3(dot(eye, turn.element(0)), dot(eye, turn.element(1)), dot(eye, turn.element(2))), "vLcRoomEye") as unknown as V3,
    face: varying(normalGeometry, "vLcRoomFace") as unknown as V3,
    seed: flat(vec4(fract(dot(foot, vec2(0.731, 0.417))), fract(dot(foot, vec2(0.293, -0.619))), ofBuilding("aLcRoomRow").xy as unknown as V2), "vLcRoomSeed") as unknown as V4,
  };
}

/** lcRoomLight: the light that comes out of the window here, and how much of the surface is glass (a) */
function roomLight(u: RoomUniforms, look: RoomLook, albedo: V3, rough: F | null): V4 {
  const table = u.uLcRooms.value as THREE.Texture;
  const night = f(u.uLcRoomNight);
  const depth = f(u.uLcRoomDepth);
  const { at, eye, face, seed } = roomVaryings();
  return Fn(() => {
    const result = vec4(0.0).toVar();
    const pane = float(1.0).toVar();
    if (rough) {
      const lum = dot(albedo, vec3(0.3, 0.6, 0.1)).toVar();
      pane.assign(
        select(seed.w.greaterThan(0.5), smoothstep(0.03, 0.1, lum).oneMinus(), smoothstep(0.16, 0.32, rough).oneMinus().mul(smoothstep(0.06, 0.2, lum).oneMinus()))
      );
    }
    If(abs(face.y).lessThanEqual(0.5).and(pane.greaterThanEqual(0.02)), () => {
      const alongZ = abs(face.x).greaterThan(abs(face.z)).toVar() as unknown as B;
      const along = select(alongZ, at.z, at.x).toVar() as unknown as F;
      const side = select(alongZ, select(face.x.greaterThan(0.0), int(1), int(2)), select(face.z.greaterThan(0.0), int(3), int(4))).toVar() as unknown as I;
      const row = int(seed.z.add(0.5)).mul(look.rows).toVar() as unknown as I;
      const last = look.table - 1;
      const storey = (textureLoad(table, ivec2(int(clamp(at.y.mul(look.texelsPerMUp), 0.0, last)), row)) as unknown as V4).toVar();
      const room = (textureLoad(table, ivec2(int(clamp(along.mul(look.texelsPerMAlong).add(look.table / 2), 0.0, last)), row.add(side))) as unknown as V4).toVar();
      const kind = storey.w;
      const cx = int(room.x).toVar() as unknown as I;
      const cy = int(storey.x).toVar() as unknown as I;
      const cz = side.add(row).toVar() as unknown as I;
      const shop = storey.x.lessThan(0.5).and(kind.lessThan(1.5)).toVar() as unknown as B;

      // who is in
      const own = fract(draw(cx, cy, cz, int(1)).add(seed.x)).toVar();
      const flatOf = fract(draw(cx.add(cy.mod(int(2))).div(int(2)) as unknown as I, cy, cz, int(2)).add(seed.y)).toVar();
      const floorOf = fract(draw(int(0), cy, row, int(3)).add(seed.x)).toVar();
      const busy = fract(seed.y.mul(5.31)).mul(0.5).add(0.75);
      const share = float(0.0).toVar();
      const hue = float(0.0).toVar();
      const level = float(0.0).toVar();
      If(shop, () => {
        const open = fract(seed.x.mul(7.13)).toVar();
        share.assign(select(open.lessThan(look.shops[2]), 0.9, 0.12));
        hue.assign(select(open.lessThan(look.shops[0]), 0.6, select(open.lessThan(look.shops[1]), 0.85, 0.97)));
        level.assign(own.mul(1.1).add(1.5));
      })
        .ElseIf(kind.greaterThan(0.5).and(kind.lessThan(1.5)), () => {
          share.assign(select(floorOf.lessThan(0.14), 0.92, select(floorOf.lessThan(0.5), 0.4, 0.1)).mul(busy));
          own.assign(mix(own, flatOf, 0.5));
          hue.assign(fract(floorOf.mul(9.7)).mul(0.5).add(0.5));
          level.assign(fract(floorOf.mul(23.1)).mul(0.55).add(0.5));
        })
        .Else(() => {
          share.assign(select(flatOf.lessThan(busy.mul(0.7)), 0.7, 0.05));
          hue.assign(fract(flatOf.mul(13.7)).mul(select(own.lessThan(0.1), 1.0, 0.9)));
          level.assign(fract(own.mul(7.9)).mul(fract(flatOf.mul(5.3))).mul(0.85).add(0.35));
        });
      share.mulAssign(smoothstep(0.0, 0.7, night.add(fract(own.mul(31.0)).mul(0.25).mul(night))));
      const far = length(eye).toVar();
      const lit = mix(step(own, share), share, smoothstep(800.0, 1600.0, far)).toVar();
      If(lit.greaterThanEqual(0.004), () => {
        const inside = vec3(select(shop, float(0.62), fract(own.mul(17.3)).mul(0.42).add(0.4))).toVar();
        const near = depth.mul(smoothstep(70.0, 110.0, far).oneMinus()).toVar();
        If(near.greaterThan(0.0), () => {
          const w = max(room.z.sub(room.y), 1.0).toVar();
          const h = max(storey.z.sub(storey.y), 1.0).toVar();
          const p = vec2(along.sub(room.y), at.y.sub(storey.y)).toVar();
          const d = vec3(select(alongZ, eye.z, eye.x), eye.y, abs(select(alongZ, eye.x, eye.z)))
            .div(max(far, 1e-3))
            .toVar();
          const deep = select(shop, 7.0, select(kind.greaterThan(0.5), 6.0, 4.2)).toVar();
          const tx = select(d.x.greaterThan(0.0), w, 0.0)
            .sub(p.x)
            .div(select(abs(d.x).lessThan(1e-3), 1e-3, d.x))
            .toVar();
          const ty = select(d.y.greaterThan(0.0), h.sub(0.3), 0.15)
            .sub(p.y)
            .div(select(abs(d.y).lessThan(1e-3), 1e-3, d.y))
            .toVar();
          const tz = deep.div(max(d.z, 1e-3)).toVar();
          const t = max(0.0, min(tx, min(ty, tz))).toVar();
          const back = t.equal(tz).toVar() as unknown as B;
          const flat = t.equal(ty).toVar() as unknown as B;
          const hit = vec3(p, 0.0).add(d.mul(t)).toVar();
          const lampAt = vec3(w.mul(0.5), h.sub(0.5), deep.mul(0.55));
          const off = hit.sub(lampAt).toVar();
          const glow = float(1.15).div(dot(off, off).mul(0.16).add(1.0)).toVar();
          const wall = select(back, 0.95, select(flat, select(d.y.greaterThan(0.0), 1.15, 0.32), 0.75)).toVar();
          If(back, () => {
            const stand = draw(int(hit.x.mul(1.1)) as unknown as I, cy.mul(int(7)).add(cx) as unknown as I, cz.mul(int(7)).add(cx) as unknown as I, int(5)).toVar();
            If(hit.y.lessThan(stand.mul(1.4).add(0.7)), () => {
              wall.mulAssign(fract(stand.mul(11.0)).mul(0.45).add(0.4));
            });
          });
          If(
            shop
              .not()
              .and(flat)
              .and(d.y.greaterThan(0.0))
              .and(kind.greaterThan(0.5))
              .and(fract(hit.z.mul(0.42)).lessThan(0.18))
              .and(abs(fract(hit.x.mul(0.5)).sub(0.5)).lessThan(0.3)),
            () => {
              wall.assign(3.2);
            }
          );
          If(t.lessThan(ty), () => {
            wall.mulAssign(
              smoothstep(0.0, 0.9, min(min(hit.y, h.sub(hit.y)), select(back, min(hit.x, w.sub(hit.x)), deep.sub(hit.z))))
                .mul(0.38)
                .add(0.62)
            );
          });
          const seen = vec3(glow.add(0.22).mul(wall)).toVar();
          If(shop, () => {
            const run = select(back, hit.x, hit.z.add(40.0)).toVar();
            const shelves = fract(seed.y.mul(17.3)).lessThan(0.4).toVar() as unknown as B;
            If(t.lessThan(ty).and(shelves.not()), () => {
              const hung = draw(int(run.mul(0.45)) as unknown as I, cx, cz, int(7)).toVar();
              const edge = max(abs(fract(run.mul(0.45)).sub(0.5)).div(hung.mul(0.3).add(0.1)), abs(hit.y.sub(1.7)).div(0.42)).toVar();
              If(hit.y.lessThan(0.95), () => {
                seen.mulAssign(0.5);
              }).ElseIf(hung.lessThan(0.3).and(edge.lessThan(1.0)), () => {
                seen.mulAssign(select(edge.greaterThan(0.86), 0.12, smoothstep(hung.add(1.4), hung.add(1.65), hit.y).mul(0.4).add(0.3)));
              });
            });
            If(t.lessThan(ty).and(hit.y.lessThan(2.1)).and(shelves), () => {
              const board = hit.y.div(0.42).toVar();
              const shelf = [int(board), cx.mul(int(5)).add(row)] as unknown as [I, I];
              const a = draw(int(run.mul(8.0)) as unknown as I, ...shelf, int(7)).toVar();
              const b = draw(int(run.mul(1.3)) as unknown as I, ...shelf, int(8)).toVar();
              const thing = mix(vec3(0.42), cos(vec3(0.0, 0.33, 0.67).add(b).mul(6.283)).mul(0.5).add(0.5), 0.24).mul(a.mul(b).mul(0.7).add(0.2));
              seen.assign(glow.add(0.22).mul(select(fract(board).greaterThan(a.mul(0.3).add(0.6)), vec3(0.14), select(fract(board).lessThan(0.1), vec3(0.6), thing))));
            });
            If(flat.and(d.y.greaterThan(0.0)).and(abs(fract(hit.x.mul(0.55)).sub(0.5)).lessThan(0.09)).and(fract(hit.z.mul(0.7)).lessThan(0.6)), () => {
              seen.assign(vec3(3.4));
            });
          }).Else(() => {
            const dress = fract(own.mul(41.0).add(flatOf.mul(3.0))).toVar();
            If(dress.lessThan(0.24), () => {
              seen.assign(vec3(sin(p.x.mul(21.0)).mul(0.14).add(0.86).mul(p.y.mul(0.25).div(h).add(0.75)).mul(0.44)));
            }).ElseIf(dress.lessThan(0.5).and(p.y.greaterThan(h.mul(dress.sub(0.24).mul(0.9).add(0.35)))), () => {
              seen.assign(vec3(step(0.3, fract(p.y.mul(11.0))).mul(0.15).add(0.85).mul(0.5)));
            });
          });
          inside.assign(mix(inside, seen, near));
        });
        result.assign(vec4(lampHue(hue).mul(inside).mul(lit.mul(level).mul(pane)), pane.mul(lit)));
      });
    });
    return result;
  })() as unknown as V4;
}

const roomColour = perBuild<V3>();

registerNodePatch("city-rooms", (material, ...args) => {
  const a = args[0] as RoomUniforms & { look: RoomLook; pane: boolean };
  const table = a.uLcRooms.value;
  if (!table) return "none";
  hookStep(material, "setupDiffuseColor", {
    after: (self) => {
      const albedo = diffuseColor.rgb.toVar() as unknown as V3;
      const rough = a.pane ? null : ((materialRoughness as unknown as F).toVar() as unknown as F);
      const lit = vec4(0.0).toVar() as unknown as V4;
      If(f(a.uLcRoomNight).greaterThan(0.0), () => {
        lit.assign(roomLight(a, a.look, albedo, rough));
      });
      if (a.pane) diffuseColor.a.assign(max(diffuseColor.a, min(1.0, lit.a)));
      roomColour.set(self, lit.rgb.mul(a.look.gain) as unknown as V3);
    },
  });
  hookStep(material, "setupVariants", {
    before: (self) => {
      const c = roomColour.get(self);
      if (c) self.emissiveNode = ((self.emissiveNode as V3 | null) ?? (materialEmissive as unknown as V3)).add(c);
    },
  });
  // (one city's table a session: a later one's materials must not take this build)
  return `${table.id}${a.pane ? "-pane" : ""}`;
});

// --- city-scenery.ts ---------------------------------------------------------------------------------------------

/**
 * Last frame's place in the motion vectors is this frame's: three takes it from the same slot of last frame's matrices,
 * which was another building before the selection was made again (the walls smeared sideways until the next one)
 */
registerNodePatch("city-still", (material) => previousFromPlaced(material));

// --- city-night.ts -----------------------------------------------------------------------------------------------

interface CityLightArgs {
  uLcCityMap: Value<THREE.Texture>;
  uLcCityBox: Value<THREE.Vector4>;
  uLcCityGround: Value<THREE.Vector2>;
  uLcCityNight: Value<number>;
  uLcCityLight: Value<number>;
  glass: boolean;
  glassGain: number;
}

registerNodePatch("city-light", (material, ...args) => {
  const a = args[0] as CityLightArgs;
  const map = a.uLcCityMap.value;
  const night = f(a.uLcCityNight);
  const box = reference("value", "vec4", a.uLcCityBox) as unknown as V4;
  const at = positionWorld as unknown as V3;
  hookStep(material, "setupLightingModel", {
    after: (_self, model) => {
      const lm = model as LightingModelLike | null;
      if (!lm) return model;
      wrapModel(lm, "indirectDiffuse", (base, builder) => {
        const irradiance = (builder.context as unknown as { irradiance: V3 }).irradiance;
        // (read only at night, as the circuits' map is: Ultra sets this up on every session)
        If(night.greaterThan(0.0), () => {
          const up = normalWorld as unknown as V3;
          const ground = reference("value", "vec2", a.uLcCityGround) as unknown as V2;
          const light = (texture(map, at.xz.add(up.xz.mul(3.0)).sub(box.xy).mul(box.zw)) as unknown as V4).toVar();
          const above = at.y.sub(ground.x).sub(light.a.mul(ground.y)).toVar();
          const reach = max(smoothstep(4.5, 9.5, above).oneMinus(), exp(max(above, 0.0).mul(-0.06)).mul(0.1));
          const facing = select(up.y.greaterThan(0.0), mix(0.45, 1.0, up.y), mix(0.45, 0.2, up.y.negate()));
          irradiance.addAssign(light.rgb.mul(f(a.uLcCityLight).mul(night).mul(reach).mul(facing)));
        });
        base(builder);
      });
      return lm;
    },
  });
  if (a.glass)
    hookStep(material, "setupVariants", {
      before: (self) => {
        const lamp = (texture(map, at.xz.sub(box.xy).mul(box.zw)) as unknown as V4).rgb.toVar();
        const peak = max(lamp.r, max(lamp.g, lamp.b)).toVar();
        const lit = mix(lamp.div(max(peak, 1e-3)), vec3(1.0), 0.25).mul(night.mul(a.glassGain).mul(smoothstep(0.2, 0.55, peak)));
        self.emissiveNode = ((self.emissiveNode as V3 | null) ?? (materialEmissive as unknown as V3)).add(lit);
        diffuseColor.a.assign(mix(diffuseColor.a, 1.0, night));
      },
    });
  return `${map.id}${a.glass ? "-lamp" : ""}`;
});
