/**
 * Back on the road, on a free-roam map: the player's car put on the nearest street, in the right-hand lane, looking the
 * way nearest to how it looked, standing with its engine running. The player asks for it (a key, a button, the pause
 * menu), and it comes by itself for a car that fell off the ground, lies on its side or roof, or is wrecked.
 *
 * Here is where it goes and when it is needed; drive-session.ts moves the car. The rest of the game asks with
 * `putBackOnRoad()` and hears of every one with `onBackOnRoad()`, whoever asked. No DOM, no three.js.
 */
import type { StreetGate } from "@/lib/street-events/data";
import { lanePose, nearestStreet, streetPlaceAt, type LanePose, type StreetNetwork } from "@/lib/streets";

/**
 * A car goes no nearer to a street's end than this (m). The streets stop at the junctions' edges, so it stands clear of
 * the junction with room to pull away
 */
export const STREET_END_M = 8;
/** From one place tried to the next along a street (m) */
export const PLACE_STEP_M = 8;
/** Another car this near a place, along the lane and across it (m), has it: the one in the lane beside doesn't */
export const TAKEN_AHEAD_M = 8;
export const TAKEN_ASIDE_M = 2.2;
/**
 * Between streets about as near as each other, the one that runs the way the car looks: a street square across it counts
 * as this much further away (m). In a junction that is the street the driver was making for, not the one crossing it
 */
const SQUARE_ACROSS_M = 6;
/** The ground this far from the street's own height (m) is not the street: a bridge over it, a hole under it */
const STREET_GROUND_M = 1.5;
/** The ground is looked at under the car's middle and this far ahead and behind (m) */
const HALF_CAR_M = 2.5;

export interface RoadProbe {
  /** The height of the topmost ground at a point (what a car placed there stands on), null where there is none */
  groundY: (x: number, z: number) => number | null;
  /** Where the other cars are now */
  others: readonly { x: number; z: number }[];
}

/** The ground's height where a car can stand there: at the street's height under all of it, and no other car in the place */
function freeGroundY(at: LanePose, probe: RoadProbe): number | null {
  for (const o of probe.others) {
    const dx = o.x - at.x;
    const dz = o.z - at.z;
    if (Math.abs(dx * at.dirX + dz * at.dirZ) < TAKEN_AHEAD_M && Math.abs(dz * at.dirX - dx * at.dirZ) < TAKEN_ASIDE_M) return null;
  }
  let y: number | null = null;
  for (const d of [HALF_CAR_M, -HALF_CAR_M, 0]) {
    y = probe.groundY(at.x + at.dirX * d, at.z + at.dirZ * d);
    if (y === null || Math.abs(y - at.y) > STREET_GROUND_M) return null;
  }
  return y;
}

/**
 * Where a car at (x, z) looking along (lookX, lookZ) goes back on the road, on the ground there: on the nearest street
 * beside where it is, else at the nearest free place further along it (ahead first), else on the next street. Null when
 * no street has a free place with ground
 */
export function placeOnRoad(net: StreetNetwork, x: number, z: number, lookX: number, lookZ: number, probe: RoadProbe): LanePose | null {
  const look = Math.hypot(lookX, lookZ) || 1;
  const byNearness = net.streets
    .map((street) => {
      const near = nearestStreet({ ...net, streets: [street] }, x, z)!;
      const across = 1 - Math.abs((near.dirX * lookX + near.dirZ * lookZ) / look);
      return { street, s: near.s, farM: near.distanceM + SQUARE_ACROSS_M * across };
    })
    .sort((a, b) => a.farM - b.farM);
  for (const { street, s } of byNearness) {
    const endM = Math.min(STREET_END_M, street.lengthM / 2);
    const from = Math.min(Math.max(s, endM), street.lengthM - endM);
    // Which way it will look there is which way "ahead" is
    const first = streetPlaceAt(street, from);
    const start = lanePose(net, first, lookX, lookZ);
    const ahead = start.dirX * first.dirX + start.dirZ * first.dirZ > 0 ? 1 : -1;
    for (let n = 0; n * PLACE_STEP_M <= street.lengthM; n++) {
      for (const side of n === 0 ? [0] : [ahead, -ahead]) {
        const at = from + side * n * PLACE_STEP_M;
        if (at < endM || at > street.lengthM - endM) continue;
        const place = streetPlaceAt(street, at);
        // (along the street as it was at the start: a bend must not turn the car round halfway)
        const pose = lanePose(net, place, ahead * place.dirX, ahead * place.dirZ);
        const y = freeGroundY(pose, probe);
        if (y !== null) return { ...pose, y };
      }
    }
  }
  return null;
}

/** A car going to a sprint's start stands this far before its line (m), or the nearest of the others that is free */
const RUN_UP_M = [14, 18, 11, 22, 8, 26];

/**
 * Where a car goes to start a sprint: on the gate's street, in its lane, before the line and facing across it, so that
 * pulling away starts the sprint. Null when there is no free place with ground there
 */
export function placeBeforeGate(net: StreetNetwork, gate: StreetGate, probe: RoadProbe): LanePose | null {
  const near = nearestStreet(net, gate.x, gate.z);
  if (!near) return null;
  const street = net.streets[near.street];
  const way = near.dirX * gate.dirX + near.dirZ * gate.dirZ >= 0 ? 1 : -1;
  for (const back of RUN_UP_M) {
    const s = near.s - way * back;
    if (s < HALF_CAR_M || s > street.lengthM - HALF_CAR_M) continue;
    const pose = lanePose(net, streetPlaceAt(street, s), gate.dirX, gate.dirZ);
    // (a one-way street against the gate, or a bend that leaves the car past the line, would start nothing)
    if (pose.dirX * gate.dirX + pose.dirZ * gate.dirZ < 0.7) continue;
    if ((pose.x - gate.x) * gate.dirX + (pose.z - gate.z) * gate.dirZ > -HALF_CAR_M) continue;
    const y = freeGroundY(pose, probe);
    if (y !== null) return { ...pose, y };
  }
  return null;
}

/** A car leaning further than this (the cosine: 60°) lies on its side or roof; so long without moving, it stays there (s) */
export const LYING_UP_Y = 0.5;
export const LYING_S = 3;
/** Within this of where it was, it lies still (m) */
const LYING_STILL_M = 1;

/** The player's car on its side or roof, sliding no more: nobody can drive it from there */
export class LyingCarWatch {
  private forS = 0;
  private x = NaN;
  private z = NaN;

  reset(): void {
    this.forS = 0;
    this.x = this.z = NaN;
  }

  /** One driving frame of `dtS`: `upY` is how far up the car's own up points (1 level, 0 on its side, -1 on its roof) */
  step(dtS: number, upY: number, x: number, z: number): boolean {
    if (!(upY < LYING_UP_Y)) {
      this.reset();
      return false;
    }
    if (!(Math.hypot(x - this.x, z - this.z) < LYING_STILL_M)) {
      this.forS = 0;
      this.x = x;
      this.z = z;
    }
    if (dtS > 0) this.forS += dtS;
    if (this.forS < LYING_S) return false;
    this.reset();
    return true;
  }
}

/** Why the car was put back: the player (or another part of the game) asked, it fell off the ground, lay over, or was wrecked */
export type BackOnRoadReason = "asked" | "fell" | "lying" | "wrecked";
export interface BackOnRoad extends LanePose {
  reason: BackOnRoadReason;
}

let mover: (() => boolean) | null = null;
const listeners = new Set<(at: BackOnRoad) => void>();

/**
 * Puts the player's car back on the road. False when it can't be: not on a free-roam map, in a replay, watching, or put
 * back a moment ago
 */
export const putBackOnRoad = (): boolean => mover?.() ?? false;

/** Calls `listener` each time the player's car was put back on the road, whatever for; returns how to stop */
export function onBackOnRoad(listener: (at: BackOnRoad) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The drive session's side: what moves its car (null: no session). Returns how to take it back, for that session's end */
export function setRoadMover(move: () => boolean): () => void {
  mover = move;
  return () => {
    // (the next session may have its own in place already)
    if (mover === move) mover = null;
  };
}
/** The car was put there */
export function announceBackOnRoad(at: BackOnRoad): void {
  for (const listener of [...listeners]) listener(at);
}
