import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { TrackSignal } from "@/lib/track-json";

/*
 * The free-roam city's traffic lights (track_data.json `signals`, scripts/tracks/signals_from_xodr.py): a post on the
 * kerb across the junction with a head on it and one on an arm over the road, as American cities have them. Drawn here,
 * as the city's own model has none. They take turns, slowly, by the clock on the wall, so players in one room see the
 * same ones; nothing stops for them.
 *
 * Three instanced draws (posts, lenses, halos), filled with the lights near the camera a few times a second.
 */

/** One round of a junction's lights (s): each of its two turns is green, then amber, then all wait a moment */
const GREEN_S = 22;
const AMBER_S = 3.5;
const CLEAR_S = 2;
const TURN_S = GREEN_S + AMBER_S + CLEAR_S;
/** Drawn up to here (m), and how often the draws are filled again (ms) or after how far (m) */
const REACH_M = 420;
const FILL_MS = 250;
const FILL_MOVE_M = 6;

const LENS_R = 0.13;
const LENS_GAP = 0.34;
/** The two heads, in the light's own frame (x: the way the waiting cars look, y up, z: to their right) */
const HEADS: readonly THREE.Vector3[] = [new THREE.Vector3(-0.2, 3.1, -0.06), new THREE.Vector3(-0.12, 5.75, -4.9)];
/** Red, amber, green, lit (linear; by day they have to stand against the sun, at night NIGHT_DIM is enough) and out */
const LIT = [new THREE.Color(3, 0.06, 0.03), new THREE.Color(3, 1.05, 0.04), new THREE.Color(0.04, 2.2, 0.95)];
const NIGHT_DIM = 0.42;
const OUT = [new THREE.Color(0.05, 0.006, 0.005), new THREE.Color(0.05, 0.022, 0.004), new THREE.Color(0.004, 0.036, 0.018)];

/** 0 red, 1 amber, 2 green: what a junction's `turn` (0 or 1) shows at `s` seconds of the clock */
export function signalAspect(s: number, junction: number, turn: number): 0 | 1 | 2 {
  // the junctions are out of step with each other, by a share of the round that looks like chance
  const at = (((s + ((junction * 0.618034) % 1) * 2 * TURN_S - turn * TURN_S) % (2 * TURN_S)) + 2 * TURN_S) % (2 * TURN_S);
  return at < GREEN_S ? 2 : at < GREEN_S + AMBER_S ? 1 : 0;
}

/** A post with its arm, both housings and the hoods over the lenses, in the light's own frame */
function postGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, x: number, y: number, z: number) => parts.push(g.translate(x, y, z));
  add(new THREE.CylinderGeometry(0.07, 0.11, 6.5, 8, 1), 0, 2.95, 0);
  add(new THREE.CylinderGeometry(0.17, 0.2, 0.5, 8, 1), 0, 0.2, 0);
  add(new THREE.CylinderGeometry(0.045, 0.06, 5, 6, 1).rotateX(-Math.PI / 2), 0, 6.1, -2.5);
  for (const h of HEADS) {
    add(new THREE.BoxGeometry(0.22, 3 * LENS_GAP + 0.06, 0.36), h.x + 0.12, h.y, h.z);
    for (let k = 0; k < 3; k++) add(new THREE.CylinderGeometry(LENS_R + 0.025, LENS_R + 0.025, 0.2, 10, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), h.x - 0.09, h.y + (1 - k) * LENS_GAP, h.z);
  }
  const merged = mergeGeometries(parts)!;
  for (const g of parts) g.dispose();
  return merged;
}

export interface CitySignals {
  group: THREE.Group;
  /** Once a frame, with the camera's place */
  update(eye: THREE.Vector3): void;
  setNight(share: number): void;
}

export function createCitySignals(signals: readonly TrackSignal[]): CitySignals {
  const group = new THREE.Group();
  group.name = "CitySignals";
  const n = signals.length;
  const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, name: string, coloured: boolean): THREE.InstancedMesh => {
    const mesh = new THREE.InstancedMesh(geometry, material, capacity);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (coloured) {
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
      mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
    }
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.count = 0;
    group.add(mesh);
    return mesh;
  };
  const posts = instanced(postGeometry(), Object.assign(new THREE.MeshStandardMaterial({ color: 0x1b1f1d, roughness: 0.55, metalness: 0.2, side: THREE.DoubleSide }), { name: "City_Signal_Post" }), n, "CitySignalPosts", false);
  const face = new THREE.CircleGeometry(LENS_R, 14).rotateY(-Math.PI / 2);
  const lenses = instanced(face, Object.assign(new THREE.MeshBasicMaterial({ color: 0xffffff }), { name: "City_Signal_Lens" }), n * HEADS.length * 3, "CitySignalLenses", true);
  const halo = Object.assign(new THREE.MeshBasicMaterial({ map: haloTexture(), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false }), { name: "City_Signal_Halo" });
  const halos = instanced(new THREE.PlaneGeometry(1.7, 1.7).rotateY(-Math.PI / 2), halo, n * HEADS.length, "CitySignalHalos", true);
  halos.renderOrder = 3;
  halos.visible = false;

  const base = signals.map(([x, y, z, look]) => new THREE.Matrix4().makeRotationY((-look * Math.PI) / 180).setPosition(x, y, z));
  const m = new THREE.Matrix4();
  const filledAt = new THREE.Vector3(Infinity, 0, 0);
  let filled = -Infinity;
  let night = 0;
  const c = new THREE.Color();
  const fill = (eye: THREE.Vector3) => {
    const s = Date.now() / 1000;
    let i = 0, l = 0, h = 0;
    for (let k = 0; k < n; k++) {
      const [x, , z, , junction, turn] = signals[k];
      if (Math.hypot(x - eye.x, z - eye.z) > REACH_M) continue;
      const aspect = signalAspect(s, junction, turn);
      posts.setMatrixAt(i++, base[k]);
      for (const head of HEADS) {
        for (let a = 0; a < 3; a++) {
          lenses.setMatrixAt(l, m.makeTranslation(head.x, head.y + (1 - a) * LENS_GAP, head.z).premultiply(base[k]));
          lenses.setColorAt(l++, a === aspect ? c.copy(LIT[a]).multiplyScalar(1 - (1 - NIGHT_DIM) * night) : OUT[a]);
        }
        // (just outside the hood)
        halos.setMatrixAt(h, m.makeTranslation(head.x - 0.22, head.y + (1 - aspect) * LENS_GAP, head.z).premultiply(base[k]));
        halos.setColorAt(h++, LIT[aspect]);
      }
    }
    for (const [mesh, count] of [[posts, i], [lenses, l], [halos, h]] as const) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    posts.visible = lenses.visible = i > 0;
  };
  return {
    group,
    update(eye): void {
      const now = performance.now();
      if (now - filled < FILL_MS && eye.distanceToSquared(filledAt) < FILL_MOVE_M * FILL_MOVE_M) return;
      filled = now;
      filledAt.copy(eye);
      fill(eye);
    },
    setNight(share): void {
      night = share;
      halo.opacity = 0.1 * share;
      halos.visible = share > 0.02;
    },
  };
}

/** A soft disc without an edge */
function haloTexture(): THREE.DataTexture {
  const N = 32;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const r = Math.min(1, Math.hypot(x - 15.5, y - 15.5) / 15.5);
      data.set([255, 255, 255, Math.round(255 * (1 - r) ** 2.8)], (y * N + x) * 4);
    }
  }
  const t = new THREE.DataTexture(data, N, N);
  t.magFilter = t.minFilter = THREE.LinearFilter;
  t.needsUpdate = true;
  return t;
}
