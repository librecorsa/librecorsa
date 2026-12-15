import type { VehicleModelId } from "@/types/f1";
import type { CarSimProfile } from "@/lib/sim/f12026-car/F12026CarSim";
import { vehicleModelSpec } from "@/lib/cars/vehicle-models";
import { revRangeFor } from "@/lib/sim/rev-range";

/** The car's figures the telemetry packet carries for outside shift lights and upshift cues (`TelemetryOutPacket`) */
export interface TelemetryCarFigures {
  /** Rev limiter (rpm) */
  limiterRpm: number;
  /** Shift point (rpm), never above the limiter */
  shiftRpm: number;
  /** Forward gears */
  gearCount: number;
}

/**
 * A car's rev limiter, shift point and forward gears for the telemetry packet, from the physics it drives on: a mod
 * car's own physics file (`modProfile`) where it has one, else its vehicle model's.
 * - limiterRpm: the limiter the in-game shift beep counts down to
 * - shiftRpm: where the car's rev lights are all lit and the wheel's shift cue fires (`revRangeFor`), held to the
 *   limiter, which a mod car's physics file can set below its model's lights
 * - gearCount: the number of forward ratios in its gearbox
 */
export function telemetryCarFigures(vehicle: VehicleModelId, modProfile?: CarSimProfile): TelemetryCarFigures {
  const model = vehicleModelSpec(vehicle);
  const limiterRpm = modProfile?.config.gearbox.gears.redline_rpm ?? model.limiterRpm;
  const profile = modProfile ?? model.simProfile;
  return {
    limiterRpm,
    shiftRpm: Math.min(revRangeFor(vehicle)[1], limiterRpm),
    gearCount: profile?.config.gearbox.ratios.length ?? 0,
  };
}
