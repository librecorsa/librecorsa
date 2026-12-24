import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { PeopleSim, STANDS, type Walker } from "@/lib/people/sim";
import { carShadowProxyMaterial } from "./car-shadow-proxy";
import { CONTACT_SHADOW_RENDER_ORDER, contactShadowMaterial } from "./contact-shadow";
import { SHADOW_PROXY_LAYER } from "./layers";
import { CLIPS, type ClipName, FRAMES, IDLE_S } from "./people-gait";
import { type PeopleMaterial, SHOWS_BAG, SHOWS_PHONE, TINTS_BOTTOM, TINTS_TOP } from "./people-material";
import { type PeopleModels, PEOPLE_LEVELS } from "./people-models";

/**
 * Draws a city's people (people/sim.ts): one instanced draw a level of detail for all figures, one for the shadows on
 * the ground and one for the sun's. Someone a car's outline reaches is left out, whatever the sim says.
 */

/** A level from this distance on (m); beyond the last nobody is drawn */
const FROM_M = [0, 16, 42];
const FAR_M = 160;
/** The sun's shadows and the soft ones on the ground, up to here (m) */
const CAST_M = 45;
const CONTACT_M = 70;
/** A level is kept until this much past the switch */
const HYSTERESIS = 0.06;
/** Room left round a car's outline (m) */
const CLEAR_M = 0.12;
/** The most at a level, and in the shadows */
const ROOM = 128;
const FLOATS = 20;

const linear = (colours: readonly number[]) => colours.map((hex) => new THREE.Color(hex).toArray());
/** What tops, trousers and bags come in (sRGB) */
const TOPS = linear([0xd8d6d0, 0x17181a, 0x6b6f73, 0x1f2c4a, 0x3a6399, 0x8a2522, 0x3c5a3e, 0xb5a287, 0x5e4432, 0xb8872e, 0xb97c86, 0x55416b, 0x9fb4c4, 0x2a2b2e]);
const BOTTOMS = linear([0x2e4466, 0x1c2433, 0x141414, 0x55585c, 0x8a7a5a, 0x4a3728, 0xa8997e, 0x202a44, 0x3c4f6e]);
const BAGS = linear([0x1a1a1c, 0x5a3b28, 0x8a1f1f, 0x26395c, 0x55565a, 0x8c6f4e, 0x2f4a33, 0x3a2c26]);
/** So many keep the colours their figure came with */
const OWN_TOP = 0.3;
const OWN_BOTTOM = 0.35;

interface Look {
  id: number;
  level: number;
  top: readonly number[];
  bottom: readonly number[];
  bag: readonly number[];
  bits: number;
  skin: number;
  hair: number;
  scale: number;
  width: number;
  phase: number;
  x: number;
  y: number;
  z: number;
}

/** 0..1 out of one that is, again and again */
const again = (v: number, k: number): number => (v * k) % 1;

/** One instanced draw with an instance's numbers: aAnim, aTop, aBottom, aBag, aMove */
class Draw {
  readonly mesh: THREE.InstancedMesh;
  readonly of: Float32Array | null;
  private readonly buffer: THREE.InstancedInterleavedBuffer | null;
  count = 0;

  constructor(parent: THREE.Object3D, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, dressed: boolean) {
    const mesh = new THREE.InstancedMesh(geometry, material, ROOM);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buffer = dressed ? new THREE.InstancedInterleavedBuffer(new Float32Array(ROOM * FLOATS), FLOATS) : null;
    if (this.buffer) {
      this.buffer.setUsage(THREE.DynamicDrawUsage);
      ["aAnim", "aTop", "aBottom", "aBag"].forEach((n, i) => geometry.setAttribute(n, new THREE.InterleavedBufferAttribute(this.buffer!, 4, i * 4)));
      geometry.setAttribute("aMove", new THREE.InterleavedBufferAttribute(this.buffer, 3, 16));
    }
    this.of = (this.buffer?.array as Float32Array | undefined) ?? null;
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = false;
    // (one of nothing until first filled, so that the loading's warm-up builds its program)
    mesh.count = 1;
    mesh.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0));
    parent.add(mesh);
    this.mesh = mesh;
  }

  end(): void {
    const { mesh, count, buffer } = this;
    mesh.count = count;
    mesh.visible = count > 0;
    if (!count) return;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, count * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (!buffer) return;
    buffer.clearUpdateRanges();
    buffer.addUpdateRange(0, count * FLOATS);
    buffer.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.dispose();
  }
}

/** What casts a person's shadow: legs, body and head */
function casterGeometry(): THREE.BufferGeometry {
  const box = (w: number, h: number, d: number, x: number, y: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, 0);
  const parts = [box(0.13, 0.9, 0.16, 0.1, 0.45), box(0.13, 0.9, 0.16, -0.1, 0.45), box(0.44, 0.62, 0.22, 0, 1.19), box(0.19, 0.24, 0.2, 0, 1.63)];
  for (const g of parts) {
    g.deleteAttribute("normal");
    g.deleteAttribute("uv");
  }
  return mergeGeometries(parts)!;
}

export class PeopleDraw {
  readonly group = new THREE.Group();
  private readonly levels: Draw[];
  private readonly contact: Draw | null;
  private readonly casters: Draw;
  private readonly looks: Look[] = [];
  private readonly eye = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  private clockS = 0;

  constructor(
    private readonly models: PeopleModels,
    private readonly surface: PeopleMaterial,
  ) {
    this.group.name = "CityPeople";
    this.group.matrixAutoUpdate = false;
    this.levels = models.levels.map((geometry, i) => new Draw(this.group, `People_${i}`, geometry, surface.material, true));
    for (const l of this.levels) l.mesh.receiveShadow = true;
    this.casters = new Draw(this.group, "PeopleShadow", casterGeometry(), carShadowProxyMaterial(), false);
    this.casters.mesh.layers.set(SHADOW_PROXY_LAYER);
    this.casters.mesh.castShadow = true;
    const soft = contactShadowMaterial();
    this.contact = soft ? new Draw(this.group, "PeopleContactShadow", new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), soft, false) : null;
    if (this.contact) this.contact.mesh.renderOrder = CONTACT_SHADOW_RENDER_ORDER;
  }

  /** Those of each level in the last frame */
  get drawn(): number[] {
    return this.levels.map((l) => l.count);
  }

  /** Once a drawn frame; `dtS` of the world's time */
  update(sim: PeopleSim, camera: THREE.PerspectiveCamera, dtS: number): void {
    const { eye, ahead, levels, contact, casters } = this;
    eye.setFromMatrixPosition(camera.matrixWorld);
    ahead.setFromMatrixColumn(camera.matrixWorld, 2).negate();
    // A long lens brings a person nearer
    const zoom = 1 / Math.min(Math.max(camera.projectionMatrix.elements[5] / 1.7, 1), 5);
    this.clockS += dtS;
    for (const l of levels) l.count = 0;
    casters.count = 0;
    if (contact) contact.count = 0;
    const { alpha } = sim;
    for (let i = 0; i < sim.walkers.length; i++) {
      const w = sim.walkers[i];
      if (!w.on) continue;
      const x = w.lastX + (w.x - w.lastX) * alpha;
      const y = w.lastY + (w.y - w.lastY) * alpha;
      const z = w.lastZ + (w.z - w.lastZ) * alpha;
      const [dx, dy, dz] = [x - eye.x, y + 1 - eye.y, z - eye.z];
      const far = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const d = far * zoom;
      if (d > FAR_M || this.underACar(sim, x, y, z)) continue;
      const look = this.lookOf(i, w);
      let level = 0;
      while (level + 1 < PEOPLE_LEVELS && d >= FROM_M[level + 1]) level++;
      if (look.level < level && d < FROM_M[level] * (1 + HYSTERESIS)) level = look.level;
      look.level = level;
      // Behind the camera only the mirrors see them, and they are small there
      if (level === 0 && far > 10 && dx * ahead.x + dy * ahead.y + dz * ahead.z < -0.3 * far) level = 1;
      const draw = levels[level];
      const n = draw.count;
      if (n >= ROOM) continue;
      let dirX = w.lastDirX + (w.dirX - w.lastDirX) * alpha;
      let dirZ = w.lastDirZ + (w.dirZ - w.lastDirZ) * alpha;
      const long = Math.hypot(dirX, dirZ) || 1;
      dirX /= long;
      dirZ /= long;
      const matrix = draw.mesh.instanceMatrix.array as Float32Array;
      place(matrix, n * 16, x, y, z, dirX, dirZ, look.width, look.scale);
      const out = draw.of!;
      const k = n * FLOATS;
      this.frames(out, k, w, look, alpha);
      out.set(look.top, k + 4);
      // (a phone only shows while they stand still with it)
      out[k + 7] = look.bits + (w.phone && w.state === STANDS && w.move < 0.2 ? SHOWS_PHONE : 0);
      out.set(look.bottom, k + 8);
      out[k + 11] = look.skin;
      out.set(look.bag, k + 12);
      out[k + 15] = look.hair;
      const fresh = Number.isNaN(look.x);
      out[k + 16] = fresh ? 0 : x - look.x;
      out[k + 17] = fresh ? 0 : y - look.y;
      out[k + 18] = fresh ? 0 : z - look.z;
      look.x = x;
      look.y = y;
      look.z = z;
      draw.count = n + 1;

      if (far < CAST_M && casters.count < ROOM) place(casters.mesh.instanceMatrix.array as Float32Array, casters.count++ * 16, x, y, z, dirX, dirZ, look.width, look.scale);
      if (contact && far < CONTACT_M && contact.count < ROOM) place(contact.mesh.instanceMatrix.array as Float32Array, contact.count++ * 16, x, y + 0.015, z, dirX, dirZ, 0.8, 1, 0.8);
    }
    for (const l of levels) l.end();
    casters.end();
    contact?.end();
  }

  /** The last thing between a person and being seen inside a car */
  private underACar(sim: PeopleSim, x: number, y: number, z: number): boolean {
    for (let i = 0; i < sim.threatCount; i++) {
      const t = sim.threats[i];
      if (Math.abs(t.y - y) < 3 && PeopleSim.under(t, x, z, CLEAR_M)) return true;
    }
    return false;
  }

  private lookOf(i: number, w: Walker): Look {
    let look = this.looks[i];
    if (look?.id === w.id) return look;
    const pick = (list: readonly (readonly number[])[], v: number) => list[Math.floor(v * list.length) % list.length];
    const own = (v: number) => again(v, 37.31);
    let bits = again(w.tall, 53.7) < 0.55 ? SHOWS_BAG : 0;
    if (own(w.top) >= OWN_TOP) bits += TINTS_TOP;
    if (own(w.bottom) >= OWN_BOTTOM) bits += TINTS_BOTTOM;
    const scale = 0.94 + w.tall * 0.11;
    look = this.looks[i] = {
      id: w.id,
      level: PEOPLE_LEVELS - 1,
      top: pick(TOPS, w.top),
      bottom: pick(BOTTOMS, w.bottom),
      bag: pick(BAGS, again(w.skin, 91.7)),
      bits,
      skin: 0.82 + w.skin * 0.3,
      hair: 0.55 + again(w.skin, 17.3) * 0.9,
      scale,
      width: scale * (0.96 + again(w.top, 7.9) * 0.09),
      phase: again(w.skin, 29.1),
      x: NaN,
      y: NaN,
      z: NaN,
    };
    return look;
  }

  /** The two frames to draw from and how far between: `aAnim` with the figure */
  private frames(out: Float32Array, k: number, w: Walker, look: Look, alpha: number): void {
    const row = w.figure * FRAMES;
    const { walk, run } = this.models.stride[w.figure];
    const move = w.lastMove + (w.move - w.lastMove) * alpha;
    const gone = w.lastGone + (w.gone - w.lastGone) * alpha;
    const gait: ClipName = w.run >= 0.5 ? "run" : "walk";
    const moving = gone / ((gait === "run" ? run : walk) * look.scale);
    const still: ClipName = w.phone ? "phone" : "idle";
    const standing = this.clockS / IDLE_S + look.phase;
    if (move > 0.98 && (w.run < 0.02 || w.run > 0.98)) between(out, k, row, gait, moving);
    else if (move < 0.02) between(out, k, row, still, standing);
    else {
      // From one clip to another: a frame of each
      const slow = move <= 0.98;
      out[k] = row + (slow ? nearest(still, standing) : nearest("walk", gone / (walk * look.scale)));
      out[k + 1] = row + (slow ? nearest(gait, moving) : nearest("run", gone / (run * look.scale)));
      out[k + 2] = slow ? move : w.run;
    }
    out[k + 3] = w.figure;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const l of this.levels) l.dispose();
    this.casters.dispose();
    this.contact?.dispose();
    this.surface.material.dispose();
    const { uLcPeopleMesh, uLcPeopleAnim, uLcPeopleMap } = this.surface.uniforms;
    for (const t of [uLcPeopleMesh.value, uLcPeopleAnim.value, uLcPeopleMap.value]) t.dispose();
  }
}

const nearest = (clip: ClipName, at: number): number => CLIPS[clip].from + (Math.round((at - Math.floor(at)) * CLIPS[clip].frames) % CLIPS[clip].frames);

function between(out: Float32Array, k: number, row: number, clip: ClipName, at: number): void {
  const { from, frames } = CLIPS[clip];
  const f = (at - Math.floor(at)) * frames;
  const a = Math.floor(f) % frames;
  out[k] = row + from + a;
  out[k + 1] = row + from + ((a + 1) % frames);
  out[k + 2] = f - Math.floor(f);
}

/** A matrix on the ground looking along (dirX, dirZ): +z of the model ahead, +x to its left; `deep` defaults to `wide` */
function place(m: Float32Array, at: number, x: number, y: number, z: number, dirX: number, dirZ: number, wide: number, high: number, deep = wide): void {
  m[at] = dirZ * wide;
  m[at + 1] = 0;
  m[at + 2] = -dirX * wide;
  m[at + 3] = 0;
  m[at + 4] = 0;
  m[at + 5] = high;
  m[at + 6] = 0;
  m[at + 7] = 0;
  m[at + 8] = dirX * deep;
  m[at + 9] = 0;
  m[at + 10] = dirZ * deep;
  m[at + 11] = 0;
  m[at + 12] = x;
  m[at + 13] = y;
  m[at + 14] = z;
  m[at + 15] = 1;
}
