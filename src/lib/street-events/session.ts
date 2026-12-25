/**
 * A drive session's speed traps and sprints: what stands in the street (render/street-event-props.ts) and what they do
 * (runtime.ts), as one object the session makes with the circuit, updates each drawn frame and disposes of.
 */
import type * as THREE from "three";
import { createStreetEventProps } from "@/lib/render/street-event-props";
import { currentUnits } from "@/lib/settings/ui-prefs";
import { speedIn } from "@/lib/settings/units";
import type { GroundQuery } from "@/lib/sim/f12026-car/TrackColliderQuery";
import { StreetBests } from "./bests";
import { activeStreetEvents } from "./data";
import { StreetEventsRuntime, type StreetCar } from "./runtime";

export interface StreetEventsSession {
  readonly group: THREE.Object3D;
  /** `v4`: the player's car as V4 has it this frame, null while they are not driving it; `sunDeg`: the sun's height */
  update(v4: StreetCar | null, carId: string, autopilot: boolean, sunDeg: number, nowMs: number): void;
  /** The player gives the sprint under way up */
  giveUp(): void;
  dispose(): void;
}

function browserStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    // Blocked by the browser: nothing is kept
    return null;
  }
}

/** Null on a map without any (every circuit) */
export function createStreetEvents(ground: GroundQuery | null): StreetEventsSession | null {
  const events = activeStreetEvents();
  if (!events) return null;
  const props = createStreetEventProps(events, ground);
  const runtime = new StreetEventsRuntime(events, new StreetBests(browserStore()));
  return {
    group: props.group,
    update(v4, carId, autopilot, sunDeg, nowMs) {
      props.setSun(sunDeg);
      runtime.update(v4, carId, autopilot, nowMs);
      const pose = v4?.pose;
      if (!pose?.vel) return;
      const { car } = runtime;
      props.update(car.x, car.z, pose.vel[0], pose.vel[2], speedIn(car.speedMs * 3.6, currentUnits().speed), nowMs);
    },
    giveUp: () => runtime.giveUp(),
    dispose() {
      runtime.dispose();
      props.dispose();
    },
  };
}
