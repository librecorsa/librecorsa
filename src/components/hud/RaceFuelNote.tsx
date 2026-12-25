"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { carForVehicle } from "@/lib/cars/car-registry";
import { isVehicleModelId } from "@/lib/cars/vehicle-models";
import { shownKg, type RaceFuelState } from "@/lib/sim/race-fuel";

/**
 * On the grid until the lights: whether a race set to burn fuel does (`RaceStatus.raceFuel`), and if not, why and how far
 * the car's tank would go. In the HUD's top-centre column, as a scheduled race's rules (RaceRulesBanner)
 */
export const RaceFuelNote: React.FC<{ fuel: RaceFuelState }> = ({ fuel }) => {
  const tx = useTranslations("hud.raceFuel");
  const text = fuel.on
    ? tx("on")
    : fuel.reason === "tank"
      ? tx("offTank", {
          need: shownKg(fuel.needKg ?? 0, "up"),
          tank: shownKg(fuel.tankKg ?? 0, "down"),
          laps: fuel.lapsPossible ?? 0,
          car: isVehicleModelId(fuel.vehicle) ? carForVehicle(fuel.vehicle).title : (fuel.vehicle ?? ""),
        })
      : tx("offUnmeasured");
  return (
    <div
      role="status"
      aria-live="polite"
      className="lc-toast-in max-w-md rounded-lc-tile border border-lc-line bg-lc-carbon/95 px-3 py-2 text-center text-lc-ui-sm text-lc-chalk shadow-lc-pop"
    >
      {text}
    </div>
  );
};
