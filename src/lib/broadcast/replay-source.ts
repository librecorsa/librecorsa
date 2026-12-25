import type { ReplayFrame } from "@/lib/sim/lap-types";
import type { ReplayBuffer } from "@/lib/sim/replay-buffer";
import type { ReplayTiming } from "./replay-timing";
import type { CarId } from "@/lib/cars/car-registry";

/** A car of the replay, as the drive knows it */
export interface ReplaySourceCar {
  id: string;
  code: string;
  /** What the driver is called, when that is more than the code */
  name?: string;
  color: string;
  isPlayer: boolean;
  carId: CarId;
  /** Where its revs end (rpm) */
  limiterRpm: number;
}

/**
 * The open replay as the broadcast's graphics read it (drive-session.ts `replayBroadcast`): one object for as long as
 * the replay stays open, with its moment brought up to date on every read
 */
export interface ReplayBroadcastSource {
  readonly buffer: ReplayBuffer;
  readonly timing: ReplayTiming;
  readonly cars: readonly ReplaySourceCar[];
  /** One lap, or a hill climb from its start line to its finish (m) */
  readonly lengthM: number;
  /** The race's length (laps); null when it has none, or isn't a race */
  readonly totalLaps: number | null;
  /** The centreline, evenly spaced */
  readonly outline: readonly { x: number; z: number }[];
  /** A hill climb: the outline has two ends */
  readonly oneWay?: boolean;
  /** Now: the replay's clock (s), the car followed, and every car then */
  timeS: number;
  focusId: string;
  frame: ReplayFrame | null;
}
