import type { FollowedPose } from "@/lib/sim/f12026-car/VehiclePhysics";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import type { ControlInputs } from "@/types/f1";

/**
 * The session's own car, one frame on. Where V4 drives it (`v4Pose`) it is never integrated: it follows V4's car 0
 * (`followExternalPose`) for what still reads it (the session's fields, race control, its placements), and with no pose
 * of it yet (a spawn or a placement on its way) it stands where it was put. `v4Pose` null: the car steps itself
 */
export function advanceSessionCar(
  car: SimulatorCar,
  v4Pose: (() => FollowedPose | null) | null,
  dtS: number,
  inputs: Partial<ControlInputs>
): void {
  if (v4Pose === null) {
    car.step(dtS, inputs);
    return;
  }
  const pose = v4Pose();
  if (!pose) return;
  car.followExternalPose?.(pose, dtS);
  car.updateSessionTelemetry?.();
}
