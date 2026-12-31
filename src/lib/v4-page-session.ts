/**
 * What the drive does with a car before V4 takes it, in one place, so the headless lap tools
 * (scripts/physics/lib/v4-headless.ts) take the same steps: the car as a session takes it (drive-session.ts
 * `createCar`) and the sky and road V4 is told of each frame. An input the page starts to give a car belongs here, or
 * the tools' laps are no longer the page's
 */
import type { OvertakingRules } from "@/lib/sim/overtaking-rules";
import type { AeroSetupPreset, TireCompound, TyreSetup, VehicleModelId } from "@/types/f1";
import { evenRoad, type V4SessionState } from "@/lib/v4-session-inputs";
import { carById, carOvertakingRules, type CarId } from "@/lib/cars/car-registry";
import { switchedCarCompound } from "@/lib/cars/vehicle-models";
import { type ChassisSetup, loadChassisSetup } from "@/lib/sim/car-setup";
import { restsInNeutral } from "@/lib/sim/neutral-spawn";
import type { PlayerAidLevels } from "@/lib/sim/player-aids";
import { clampChassisToCarSheet } from "@/lib/sim/setup-sheet";
import type { SimulatorCar } from "@/lib/sim/simulator-car";
import type { TrackEnvironment } from "@/lib/sim/track-environment";
import { loadTyreSetup } from "@/lib/sim/tyre-setup";
import { solarIrradianceWm2, sunElevationDeg } from "@/lib/sim/weather";
import { isRainCompound, recommendedCompound } from "@/lib/sim/wet-tyres";
import type { PlayerSettings } from "@/lib/settings/player-settings";

/** Matches the aero package the track's target speeds / braking markers are computed for */
export const DEFAULT_AERO_PRESET: AeroSetupPreset = "balanced";

/** Slicks or rain tyres for the line's water; a car on slicks keeps its own slick */
export const autoCompoundFor = (lineWaterMm: number, current: TireCompound | undefined): TireCompound =>
  recommendedCompound(lineWaterMm, current && !isRainCompound(current) ? current : "soft");

/** An F1 car's overtaking aids by its year; other classes have none. The rules given, if any */
export function giveOvertakingRules(car: SimulatorCar, carId: CarId): OvertakingRules | undefined {
  const rules = carOvertakingRules(carById(carId));
  if (rules !== undefined) car.setOvertakingRules?.(rules);
  return rules;
}

export interface SessionCarFit {
  vehicle: VehicleModelId;
  /** The car driven until now, whose aero package and tyre the new one takes; null for the session's first */
  prev: SimulatorCar | null;
  settings: PlayerSettings;
  playerAids: PlayerAidLevels;
  /** V4 drives it: it starts on V4's compound (`v4StartCompound`) */
  v4: boolean;
  /** Water on the line (mm), asked for only for the session's first car */
  lineWaterMm(): number;
}

export interface FittedSessionCar {
  /** The tyre setup the car came with, and the one now on it (the player's saved one) */
  tyreDefaults: TyreSetup;
  tyreSetup: TyreSetup;
  chassis: ChassisSetup;
}

/** The player's preferences, the aero package, the tyre and the saved setups on a car just built, standing on the grid */
export function fitSessionCar(car: SimulatorCar, o: SessionCarFit): FittedSessionCar {
  const { vehicle, prev, settings } = o;
  car.aiAutopilot = false;
  // The player's preferences from their settings; the aero package and the tyre on from the car before
  car.assistPreset = settings.assistPreset;
  o.playerAids.onCar(car, vehicle);
  car.gamepadAssistEnabled = settings.gamepadAssist;
  car.autoGearbox = settings.autoGearbox;
  car.autoOvertake = settings.autoOvertake;
  car.autoClutch = settings.autoClutch;
  car.restInNeutral = restsInNeutral(settings);
  car.aeroPreset = prev?.aeroPreset ?? DEFAULT_AERO_PRESET;
  // (under V4 a GT or prototype car starts on its medium, `v4StartCompoundSlot`; the TS physics' own start stays)
  const startOn = (c: SimulatorCar): TireCompound => c.v4StartCompound ?? c.tyreCompounds?.[0] ?? "soft";
  if (prev) {
    car.tireCompound = o.v4
      ? switchedCarCompound(prev.tireCompound, [startOn(prev)], [startOn(car)])
      : switchedCarCompound(prev.tireCompound, prev.tyreCompounds, car.tyreCompounds);
  } else {
    if (o.v4) car.tireCompound = startOn(car);
    car.tireCompound = autoCompoundFor(o.lineWaterMm(), car.tireCompound);
  }
  car.resetToStartGrid(false);

  // Capture the car's defaults first, then apply its saved tyre setup (if any)
  const tyreDefaults = car.getTyreSetup();
  const tyreSetup = loadTyreSetup(vehicle, o.v4) ?? tyreDefaults;
  car.setTyreSetup(tyreSetup);
  // and its garage chassis setup (clamped to this car's own setup sheet)
  const chassis = clampChassisToCarSheet(vehicle, loadChassisSetup(vehicle));
  car.applyChassisSetup?.(chassis);
  return { tyreDefaults, tyreSetup, chassis };
}

/**
 * The sky over the circuit and the road's surface, as the page's track environment has them, for V4. `practice`: no race
 * and no qualifying with the AI, which is what makes the road even ({@link evenRoad})
 */
export function v4EnvironmentState(out: V4SessionState, env: TrackEnvironment, practice: boolean): void {
  const w = env.weather;
  out.trackTempC = w.trackTempC;
  out.hasSky = true;
  out.solarWm2 = solarIrradianceWm2(sunElevationDeg(w.clockH), w.cloudCover);
  out.cloud = w.cloudCover;
  out.humidity = w.humidityPct / 100;
  out.airC = w.ambientC;
  out.surfacePreset = w.conditions.surfacePreset ?? "natural";
  out.surfaceTimeScale = w.conditions.surfaceTimeScale ?? 1;
  out.roadEven = evenRoad(practice, out.surfacePreset);
  out.rain = w.rainIntensity;
  out.fullGripHeld = env.trackEvolution.fullGrip;
  out.roadRestarts = env.weatherRestarts;
}
