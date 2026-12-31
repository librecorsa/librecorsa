/**
 * The grip the race's field plans a V4 car with (`aiTyreGrip`): V4 runs the car's tyres and has no grip figure for
 * the page yet, so the plans take a new tyre's at the temperature it starts at.
 */
import { blanketTempC, compoundData, compoundForSlot, racesOnBlankets, type CarPhysicsConfig, type CompoundSlot, type TyresCompoundData } from "./f12026-car/F12026CarConfig";
import { evaluateDryOverheatGrip } from "./f12026-car/tyre-flash-thermal";
import { createTyreRuntime } from "./f12026-car/VehiclePhysics";
import { realismThermalGrip, type SimRealismFlags } from "./sim-realism";
import { evaluateWlfGripMultiplier, SLICK_TRAITS, wetnessFromWater } from "./wet-tyres";

/** A wet road's rubber is read at the slip of a corner at the limit (m/s) */
const LIMIT_SLIP_MS = 2;
const NO_FLASH: [number, number, number] = [0, 0, 0];
/** All the load on the middle band: the three are at one temperature */
const MIDDLE_BAND: [number, number, number] = [0, 1, 0];

/** What a tyre's start temperature and the road's water go by */
export interface FieldTyreConditions {
  /** The player's tyre blankets (null: the car's own way) */
  tyreBlankets: boolean | null;
  coldGarageStart: boolean;
  ambientC: number;
  realism: SimRealismFlags;
  waterMm: number;
  wheelWaterMm: readonly number[];
  wetness: number;
  totalMassKg: number;
}

/** The temperature a compound's tyres start at: blanket, air or their own cold reference */
function startTempC(t: TyresCompoundData, at: FieldTyreConditions): number {
  const p = t.pressureData;
  const own = racesOnBlankets(p);
  if (at.tyreBlankets ?? own) return blanketTempC(t);
  if (p.blanketC !== undefined || own) return at.coldGarageStart ? at.ambientC : (p.blanketC ?? p.coldRefC);
  return p.coldRefC;
}

/** One car's figures, the compound's two axles kept between calls */
export function fieldTyreGrip(config: CarPhysicsConfig): (slot: CompoundSlot, at: FieldTyreConditions) => number {
  let held: { slot: CompoundSlot; axles: ReturnType<typeof createTyreRuntime>[]; wet: typeof SLICK_TRAITS } | null = null;
  return (slot, at) => {
    if (held?.slot !== slot) {
      const data = compoundData(config, compoundForSlot(config.compoundSlots, slot));
      held = { slot, axles: [createTyreRuntime(data), createTyreRuntime(data, true)], wet: data.wetTraits ?? SLICK_TRAITS };
    }
    const ch = config.chassis;
    let grip = 1;
    for (let axle = 0; axle < 2; axle++) {
      const tyre = held.axles[axle];
      const c = startTempC(tyre.data, at);
      const temps: [number, number, number] = [c, c, c];
      const dry = evaluateDryOverheatGrip(temps, NO_FLASH, temps, MIDDLE_BAND, tyre.peakWindowC[1], tyre.dryOverheatSensitivity);
      const thermal = realismThermalGrip(tyre.thermal.evaluate(c) * dry, at.realism);
      const fz = (at.totalMassKg * 9.81 * (axle === 0 ? ch.frontWeightFraction : 1 - ch.frontWeightFraction)) / 2;
      let road = 0;
      for (let i = 2 * axle; i < 2 * axle + 2; i++) {
        const water = at.wheelWaterMm[i] > 0 ? at.wheelWaterMm[i] : at.waterMm;
        road += evaluateWlfGripMultiplier(held.wet, c, LIMIT_SLIP_MS, fz, water > 0 ? wetnessFromWater(water) : at.wetness) / 2;
      }
      grip = Math.min(grip, thermal * road);
    }
    return Number.isFinite(grip) ? Math.max(0, grip) : 1;
  };
}
