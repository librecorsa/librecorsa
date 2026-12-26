/**
 * Pure TypeScript CarPhysicsPatch composer and structural CarPhysicsConfig patcher.
 * Zero external imports; never mutates base vehicle configs.
 */
import { isClassicRndMode } from './eras';
import { fnv1aHex } from './prng';
import type {
  AeroConceptId,
  BaseChassisId,
  CarPatchDelta,
  CarPhysicsPatch,
  CareerTeam,
  EngineSupplier,
  EraConfig,
  PuConceptId,
  RegulationLoopholeId,
  TeamComponentPool,
  TechnicalDirective,
  TechnicalDirector,
} from './types';

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

/** Pre-season PU concept modifiers applied when era.rules.rndMode === 'hybrid_chaos'. */
export const PU_CONCEPT_EFFECTS: Readonly<Record<PuConceptId, CarPatchDelta>> = {
  conservative: {
    dIcePowerMult: 0.01,
    dCoolingEfficiency: 0.05,
    dReliabilityScore: 0.04,
  },
  split_turbo: {
    dIcePowerMult: 0.04,
    dErsHarvestMult: 0.04,
    dReliabilityScore: -0.04,
  },
  size_zero: {
    dDragMult: -0.04,
    dDownforceMult: 0.04,
    dCoolingEfficiency: -0.20,
    dReliabilityScore: -0.10,
  },
};

/** Pre-season Aero concept modifiers applied when era.rules.rndMode === 'hybrid_chaos'. */
export const AERO_CONCEPT_EFFECTS: Readonly<Record<AeroConceptId, CarPatchDelta>> = {
  downwash_stable: {
    dDownforceMult: 0.02,
    dTyreWindowStrictness: -0.10,
    dPorpoisingSeverity: 0,
  },
  extreme_concept: {
    dDownforceMult: 0.065,
    dTyreWindowStrictness: 0.45,
    dPorpoisingSeverity: 0.35,
    dDirtyAirSensitivityMult: 0.08,
  },
};

/** Classic era regulation loophole effects when a team unlocks one. */
export const CLASSIC_LOOPHOLE_EFFECTS: Readonly<Record<RegulationLoopholeId, CarPatchDelta>> = {
  double_diffuser: {
    dDownforceMult: 0.048,
    dDragMult: 0.004,
    dDirtyAirSensitivityMult: 0.04,
  },
  f_duct: {
    dDragMult: -0.032,
    dDownforceMult: 0.012,
  },
  coanda_exhaust: {
    dDownforceMult: 0.038,
    dFuelEfficiencyMult: -0.025,
    dCoolingEfficiency: -0.04,
  },
  flexi_floor: {
    dDownforceMult: 0.034,
    dPorpoisingSeverity: 0.05,
    dTyreWearMult: -0.02,
  },
};

export interface PatchCompositionContext {
  supplier?: EngineSupplier | null;
  technicalDirector?: TechnicalDirector | null;
  technicalDirectives?: readonly TechnicalDirective[];
}

const PATCH_DEFAULTS = {
  icePowerMult: 1.0,
  ersDeployMult: 1.0,
  ersHarvestMult: 1.0,
  fuelEfficiencyMult: 1.0,
  downforceMult: 1.0,
  dragMult: 1.0,
  aeroBalanceFrontDelta: 0.0,
  dirtyAirSensitivityMult: 1.0,
  porpoisingSeverity: 0.0,
  massDeltaKg: 0,
  mechanicalGripMult: 1.0,
  brakeTorqueMult: 1.0,
  tyreWearMult: 1.0,
  tyreWindowStrictness: 1.0,
  coolingEfficiency: 1.0,
  reliabilityScore: 0.95,
} as const;

export function createIdentityPhysicsPatch(
  baseChassisId: BaseChassisId,
  teamId = 'baseline',
): CarPhysicsPatch {
  return {
    patchId: `career:${baseChassisId}:${teamId}:identity`,
    teamId,
    baseChassisId,
    ...PATCH_DEFAULTS,
  };
}

export function isIdentityPhysicsPatch(patch: CarPhysicsPatch): boolean {
  const eps = 1e-9;
  return (
    Math.abs(patch.icePowerMult - 1.0) <= eps &&
    Math.abs(patch.ersDeployMult - 1.0) <= eps &&
    Math.abs(patch.ersHarvestMult - 1.0) <= eps &&
    Math.abs(patch.fuelEfficiencyMult - 1.0) <= eps &&
    Math.abs(patch.downforceMult - 1.0) <= eps &&
    Math.abs(patch.dragMult - 1.0) <= eps &&
    Math.abs(patch.aeroBalanceFrontDelta) <= eps &&
    Math.abs(patch.dirtyAirSensitivityMult - 1.0) <= eps &&
    Math.abs(patch.porpoisingSeverity) <= eps &&
    Math.abs(patch.massDeltaKg) <= eps &&
    Math.abs(patch.mechanicalGripMult - 1.0) <= eps &&
    Math.abs(patch.brakeTorqueMult - 1.0) <= eps &&
    Math.abs(patch.tyreWearMult - 1.0) <= eps &&
    Math.abs(patch.tyreWindowStrictness - 1.0) <= eps &&
    Math.abs(patch.coolingEfficiency - 1.0) <= eps
  );
}

function addDelta(acc: CarPhysicsPatch, delta: CarPatchDelta): void {
  if (delta.dIcePowerMult) acc.icePowerMult += delta.dIcePowerMult;
  if (delta.dErsDeployMult) acc.ersDeployMult += delta.dErsDeployMult;
  if (delta.dErsHarvestMult) acc.ersHarvestMult += delta.dErsHarvestMult;
  if (delta.dFuelEfficiencyMult) acc.fuelEfficiencyMult += delta.dFuelEfficiencyMult;
  if (delta.dDownforceMult) acc.downforceMult += delta.dDownforceMult;
  if (delta.dDragMult) acc.dragMult += delta.dDragMult;
  if (delta.dAeroBalanceFrontDelta) acc.aeroBalanceFrontDelta += delta.dAeroBalanceFrontDelta;
  if (delta.dDirtyAirSensitivityMult) acc.dirtyAirSensitivityMult += delta.dDirtyAirSensitivityMult;
  if (delta.dPorpoisingSeverity) acc.porpoisingSeverity += delta.dPorpoisingSeverity;
  if (delta.dMassDeltaKg) acc.massDeltaKg += delta.dMassDeltaKg;
  if (delta.dMechanicalGripMult) acc.mechanicalGripMult += delta.dMechanicalGripMult;
  if (delta.dBrakeTorqueMult) acc.brakeTorqueMult += delta.dBrakeTorqueMult;
  if (delta.dTyreWearMult) acc.tyreWearMult += delta.dTyreWearMult;
  if (delta.dTyreWindowStrictness) acc.tyreWindowStrictness += delta.dTyreWindowStrictness;
  if (delta.dCoolingEfficiency) acc.coolingEfficiency += delta.dCoolingEfficiency;
  if (delta.dReliabilityScore) acc.reliabilityScore += delta.dReliabilityScore;
}

function applyFittedComponentWear(acc: CarPhysicsPatch, pool: TeamComponentPool): void {
  const iceIdx = pool.fittedIndex.ice;
  const iceUnit = iceIdx >= 0 ? pool.units.ice[iceIdx] : undefined;
  if (iceUnit) {
    if (iceUnit.failed) {
      acc.icePowerMult -= 0.15;
      acc.reliabilityScore -= 0.45;
    } else if (iceUnit.wear > 0.7) {
      const wearNorm = clamp((iceUnit.wear - 0.7) / 0.3, 0, 1);
      acc.icePowerMult -= 0.03 * wearNorm;
      acc.reliabilityScore -= 0.18 * wearNorm;
    }
    if (iceUnit.thermalDamage > 0) {
      acc.reliabilityScore -= 0.12 * clamp(iceUnit.thermalDamage, 0, 1);
    }
  }

  const turboIdx = pool.fittedIndex.turbo;
  const turboUnit = turboIdx >= 0 ? pool.units.turbo[turboIdx] : undefined;
  if (turboUnit) {
    if (turboUnit.failed) {
      acc.icePowerMult -= 0.10;
      acc.reliabilityScore -= 0.30;
    } else if (turboUnit.wear > 0.7) {
      const wearNorm = clamp((turboUnit.wear - 0.7) / 0.3, 0, 1);
      acc.icePowerMult -= 0.015 * wearNorm;
      acc.reliabilityScore -= 0.10 * wearNorm;
    }
  }

  const mguKIdx = pool.fittedIndex.mguK;
  const mguKUnit = mguKIdx >= 0 ? pool.units.mguK[mguKIdx] : undefined;
  if (mguKUnit && mguKUnit.wear > 0.7) {
    const wearNorm = clamp((mguKUnit.wear - 0.7) / 0.3, 0, 1);
    acc.ersDeployMult -= 0.04 * wearNorm;
    acc.ersHarvestMult -= 0.04 * wearNorm;
    acc.reliabilityScore -= 0.08 * wearNorm;
  }

  const mguHIdx = pool.fittedIndex.mguH;
  const mguHUnit = mguHIdx >= 0 ? pool.units.mguH[mguHIdx] : undefined;
  if (mguHUnit && mguHUnit.wear > 0.7) {
    const wearNorm = clamp((mguHUnit.wear - 0.7) / 0.3, 0, 1);
    acc.ersHarvestMult -= 0.05 * wearNorm;
    acc.reliabilityScore -= 0.10 * wearNorm;
  }
}

function canonicalPatchKey(patch: CarPhysicsPatch): string {
  return [
    patch.baseChassisId,
    patch.icePowerMult.toFixed(6),
    patch.ersDeployMult.toFixed(6),
    patch.ersHarvestMult.toFixed(6),
    patch.fuelEfficiencyMult.toFixed(6),
    patch.downforceMult.toFixed(6),
    patch.dragMult.toFixed(6),
    patch.aeroBalanceFrontDelta.toFixed(6),
    patch.dirtyAirSensitivityMult.toFixed(6),
    patch.porpoisingSeverity.toFixed(6),
    patch.massDeltaKg.toFixed(4),
    patch.mechanicalGripMult.toFixed(6),
    patch.brakeTorqueMult.toFixed(6),
    patch.tyreWearMult.toFixed(6),
    patch.tyreWindowStrictness.toFixed(6),
    patch.coolingEfficiency.toFixed(6),
    patch.reliabilityScore.toFixed(6),
  ].join('|');
}

export function computeTeamCarPhysicsPatch(
  team: CareerTeam,
  carIndex: 0 | 1,
  era: EraConfig,
  ctx?: PatchCompositionContext,
): CarPhysicsPatch {
  const acc: CarPhysicsPatch = createIdentityPhysicsPatch(era.baseChassisId, team.id);
  addDelta(acc, team.baselineDelta);

  const supplier = ctx?.supplier ?? null;
  const effectivePuConcept: PuConceptId = supplier?.puConcept ?? team.puConcept;

  // Engine Supplier shared performance + works packaging advantage + shared PU upgrades
  if (supplier) {
    addDelta(acc, {
      dIcePowerMult: (supplier.basePowerMult - 1) + (team.isWorksTeam ? 0.006 : 0),
      dErsDeployMult: supplier.ersEfficiencyMult - 1,
      dErsHarvestMult: supplier.ersEfficiencyMult - 1,
      dFuelEfficiencyMult: supplier.fuelEfficiencyMult - 1,
      dReliabilityScore: supplier.reliabilityBase - 0.95,
    });
    for (const upgrade of supplier.upgrades) {
      if (upgrade.status === 'active' && upgrade.actualDelta !== null) {
        addDelta(acc, upgrade.actualDelta);
      }
    }
  }

  // Team engineering philosophy (`designBias`)
  const b = team.philosophy.aeroVsPowerBias;
  const q = team.philosophy.qualiVsRaceBias;
  addDelta(acc, {
    dDownforceMult: 0.014 * b + 0.006 * q,
    dDragMult: 0.009 * b,
    dMechanicalGripMult: 0.004 * b,
    dTyreWearMult: 0.045 * q,
    dTyreWindowStrictness: 0.05 * q,
    dCoolingEfficiency: -0.03 * q,
  });

  // Factory infrastructure (Wind Tunnel impacts correlation, Simulator & Cooling Lab directly shape the car)
  const simOffset = team.factoryInfra.simulatorLevel - 3;
  const coolOffset = team.factoryInfra.coolingLabLevel - 3;
  addDelta(acc, {
    dMechanicalGripMult: simOffset * 0.004,
    dTyreWindowStrictness: -simOffset * 0.025,
    dCoolingEfficiency: coolOffset * 0.035,
    dReliabilityScore: coolOffset * 0.008,
  });

  // Contracted Technical Director bonus
  const td = ctx?.technicalDirector ?? null;
  if (td) {
    addDelta(acc, {
      dDownforceMult: td.aeroCeilingBonus * 0.35,
      ...(td.specialty === 'aero' ? { dDragMult: -0.003 } : {}),
      ...(td.specialty === 'chassis' ? { dMechanicalGripMult: 0.005 } : {}),
      ...(td.specialty === 'hybrid_packaging' ? { dCoolingEfficiency: 0.02 } : {}),
    });
  }

  // Era concept or classic regulation loophole
  if (era.rules.rndMode === 'hybrid_chaos') {
    addDelta(acc, PU_CONCEPT_EFFECTS[effectivePuConcept]);
    addDelta(acc, AERO_CONCEPT_EFFECTS[team.aeroConcept]);
  } else if (isClassicRndMode(era.rules.rndMode) && team.activeLoophole !== null) {
    addDelta(acc, CLASSIC_LOOPHOLE_EFFECTS[team.activeLoophole]);
  }

  // Active team R&D upgrades
  for (const upgrade of team.upgrades) {
    if (upgrade.status === 'active' && upgrade.actualDelta !== null) {
      addDelta(acc, upgrade.actualDelta);
    }
  }

  // Per-car fitted PU/gearbox wear and failures
  applyFittedComponentWear(acc, team.componentPools[carIndex]);

  // Mid-season Technical Directives (TDs) nerfing targeted concepts or loopholes
  const directives = ctx?.technicalDirectives;
  if (directives && directives.length > 0) {
    for (const directive of directives) {
      if (!directive.active) continue;
      const matchesAero =
        directive.targetAeroConcept !== undefined &&
        era.rules.rndMode === 'hybrid_chaos' &&
        directive.targetAeroConcept === team.aeroConcept;
      const matchesPu =
        directive.targetPuConcept !== undefined &&
        era.rules.rndMode === 'hybrid_chaos' &&
        directive.targetPuConcept === effectivePuConcept;
      const matchesLoophole =
        directive.targetLoophole !== undefined &&
        directive.targetLoophole === team.activeLoophole;
      if (matchesAero || matchesPu || matchesLoophole) {
        addDelta(acc, directive.penaltyDelta);
      }
    }
  }

  acc.icePowerMult = clamp(acc.icePowerMult, 0.80, 1.25);
  acc.ersDeployMult = clamp(acc.ersDeployMult, 0.50, 1.30);
  acc.ersHarvestMult = clamp(acc.ersHarvestMult, 0.50, 1.30);
  acc.fuelEfficiencyMult = clamp(acc.fuelEfficiencyMult, 0.75, 1.30);
  acc.downforceMult = clamp(acc.downforceMult, 0.75, 1.35);
  acc.dragMult = clamp(acc.dragMult, 0.75, 1.35);
  acc.aeroBalanceFrontDelta = clamp(acc.aeroBalanceFrontDelta, -0.06, 0.06);
  acc.dirtyAirSensitivityMult = clamp(acc.dirtyAirSensitivityMult, 0.50, 1.80);
  acc.porpoisingSeverity = clamp(acc.porpoisingSeverity, 0.0, 1.0);
  acc.massDeltaKg = clamp(acc.massDeltaKg, -40, 80);
  acc.mechanicalGripMult = clamp(acc.mechanicalGripMult, 0.85, 1.20);
  acc.brakeTorqueMult = clamp(acc.brakeTorqueMult, 0.80, 1.25);
  acc.tyreWearMult = clamp(acc.tyreWearMult, 0.50, 2.50);
  acc.tyreWindowStrictness = clamp(acc.tyreWindowStrictness, 0.60, 2.50);
  acc.coolingEfficiency = clamp(acc.coolingEfficiency, 0.50, 1.50);
  acc.reliabilityScore = clamp(acc.reliabilityScore, 0.05, 1.0);

  const hash = fnv1aHex(canonicalPatchKey(acc));
  acc.patchId = `career:${era.baseChassisId}:${team.id}:c${carIndex}:${hash}`;
  return acc;
}

// ---------------------------------------------------------------------------
// Structural pure-TS config patcher (matches LibreCorsa CarPhysicsConfig shape)
// ---------------------------------------------------------------------------

type LutPair = readonly [number, number];
type LutArray = readonly LutPair[];

interface PatchableWing {
  name: string;
  positionZ: number;
  heightRef: 'front' | 'rear' | 'mean';
  lutAOA_CL: LutArray;
  lutAOA_CD: LutArray;
  lutGH_CL_mult: LutArray;
}

interface PatchableRhMap {
  clA: number;
  cdA: number;
  cl: readonly (readonly number[])[];
  balance: readonly (readonly number[])[];
  frontDelayS: number;
  rearDelayS: number;
}

interface PatchableTyreModel {
  Dy0: number;
  Dx0: number;
  dyCurve?: LutArray;
  dxCurve?: LutArray;
}

interface PatchableTyreThermal {
  optimalTempC: readonly [number, number];
  thermalPerformanceCurve: LutArray;
}

interface PatchableTyreWear {
  curve: LutArray;
  loadScaled?: boolean;
  loadRefN?: number;
}

interface PatchableTyreCompound {
  modelData: PatchableTyreModel;
  thermalData: PatchableTyreThermal;
  wear?: PatchableTyreWear;
  rearOverride?: {
    modelData?: Partial<PatchableTyreModel>;
    thermalData?: Partial<PatchableTyreThermal>;
    wear?: PatchableTyreWear;
  };
}

export interface PatchableCarConfig {
  chassis: {
    totalMassKg: number;
    unsprungMassFront: number;
    unsprungMassRear: number;
    inertia: { pitch: number; roll: number; yaw: number };
  };
  engine: {
    powerCurve: LutArray;
  };
  ers: {
    ERS_MAX_DEPLOY: number;
    torqueLut: LutArray;
    deployPerLapJ: number;
    maxHarvestW: number;
    topGearLiftHarvestW: number;
    harvestPerLapJ: number;
    mguH?: { maxHarvestW: number };
  };
  brakes: {
    maxTorqueNm: number;
    ductShare?: number;
  };
  aero: {
    front_lift: number;
    rear_lift: number;
    drag: number;
    wings: readonly PatchableWing[];
    rhMap?: PatchableRhMap;
    wakeSensitivity?: {
      damageDragMult: number;
      frontLiftWakeMult: number;
      diffuserDraftLiftMult: number;
    };
  };
  tyreCompounds: Readonly<Record<string, PatchableTyreCompound | undefined>>;
}

function scaleLutY(lut: LutArray, mult: number): [number, number][] {
  return lut.map(([x, y]) => [x, y * mult]);
}

function scaleWearCurve(lut: LutArray, wearMult: number): [number, number][] {
  const out: [number, number][] = [];
  let prevX = -1;
  for (let i = 0; i < lut.length; i++) {
    const [distKm, gripPct] = lut[i];
    const scaledX = i === 0 ? 0 : distKm / wearMult;
    const x = i === 0 ? 0 : Math.max(prevX + 1e-6, scaledX);
    out.push([x, gripPct]);
    prevX = x;
  }
  return out;
}

function scaleThermalWindow(
  window: readonly [number, number],
  strictness: number,
): { next: [number, number]; mid: number } {
  const mid = 0.5 * (window[0] + window[1]);
  const half = Math.max(2, (0.5 * (window[1] - window[0])) / strictness);
  return { next: [mid - half, mid + half], mid };
}

function scaleThermalCurve(lut: LutArray, mid: number, strictness: number): [number, number][] {
  const out: [number, number][] = [];
  let prevX = -Infinity;
  for (let i = 0; i < lut.length; i++) {
    const [tempC, grip] = lut[i];
    const rawX = mid + (tempC - mid) / strictness;
    const x = i === 0 ? rawX : Math.max(prevX + 1e-3, rawX);
    out.push([x, grip]);
    prevX = x;
  }
  return out;
}

/**
 * Applies a CarPhysicsPatch to a CarPhysicsConfig-compatible structure without
 * mutating any input object, array, or lookup table.
 */
export function patchCarConfigData<T extends PatchableCarConfig>(
  baseConfig: T,
  patch: CarPhysicsPatch,
): T {
  if (isIdentityPhysicsPatch(patch)) {
    return baseConfig;
  }

  // Chassis mass and inertia scaling
  const baseChassis = baseConfig.chassis;
  const minSafeMassKg = 2 * (baseChassis.unsprungMassFront + baseChassis.unsprungMassRear) + 120;
  const totalMassKg = Math.max(minSafeMassKg, baseChassis.totalMassKg + patch.massDeltaKg);
  const massScale = totalMassKg / baseChassis.totalMassKg;
  const chassis = {
    ...baseChassis,
    totalMassKg,
    inertia: {
      pitch: baseChassis.inertia.pitch * massScale,
      roll: baseChassis.inertia.roll * massScale,
      yaw: baseChassis.inertia.yaw * massScale,
    },
  };

  // Engine power curve scaling
  const engine = {
    ...baseConfig.engine,
    powerCurve: scaleLutY(baseConfig.engine.powerCurve, patch.icePowerMult),
  };

  // ERS / MGU scaling (only when ERS is enabled on the chassis; preserve Infinity caps)
  const baseErs = baseConfig.ers;
  const ers =
    baseErs.ERS_MAX_DEPLOY > 0
      ? {
          ...baseErs,
          ERS_MAX_DEPLOY: baseErs.ERS_MAX_DEPLOY * patch.ersDeployMult,
          torqueLut: scaleLutY(baseErs.torqueLut, patch.ersDeployMult),
          deployPerLapJ: Number.isFinite(baseErs.deployPerLapJ)
            ? baseErs.deployPerLapJ * patch.ersDeployMult
            : baseErs.deployPerLapJ,
          maxHarvestW: baseErs.maxHarvestW * patch.ersHarvestMult,
          topGearLiftHarvestW: baseErs.topGearLiftHarvestW * patch.ersHarvestMult,
          harvestPerLapJ: Number.isFinite(baseErs.harvestPerLapJ)
            ? baseErs.harvestPerLapJ * patch.ersHarvestMult
            : baseErs.harvestPerLapJ,
          ...(baseErs.mguH
            ? {
                mguH: {
                  ...baseErs.mguH,
                  maxHarvestW: baseErs.mguH.maxHarvestW * patch.ersHarvestMult,
                },
              }
            : {}),
        }
      : { ...baseErs };

  // Brakes torque & cooling efficiency
  const brakes = {
    ...baseConfig.brakes,
    maxTorqueNm: baseConfig.brakes.maxTorqueNm * patch.brakeTorqueMult,
    ductShare: clamp((baseConfig.brakes.ductShare ?? 1) * patch.coolingEfficiency, 0.5, 1.5),
  };

  // Aero downforce, drag, balance, porpoising, and dirty air wake sensitivity
  const baseAero = baseConfig.aero;
  const frontScale = patch.downforceMult * (1 + patch.aeroBalanceFrontDelta);
  const rearScale = patch.downforceMult * (1 - patch.aeroBalanceFrontDelta);
  const porpDrop = 1 - 0.28 * patch.porpoisingSeverity;

  const wings = baseAero.wings.map((wing) => {
    const balanceFactor =
      wing.positionZ > 0
        ? 1 + patch.aeroBalanceFrontDelta
        : wing.positionZ < 0
          ? 1 - patch.aeroBalanceFrontDelta
          : 1;
    const isFloorElement = wing.name === 'VENTURI_FLOOR' || wing.heightRef === 'mean';
    const lutGH_CL_mult =
      patch.porpoisingSeverity > 0 && isFloorElement
        ? wing.lutGH_CL_mult.map(([rh, mult]): [number, number] => [
            rh,
            rh <= 0.015 ? mult * porpDrop : mult,
          ])
        : wing.lutGH_CL_mult.map(([rh, mult]): [number, number] => [rh, mult]);
    return {
      ...wing,
      lutAOA_CL: scaleLutY(wing.lutAOA_CL, patch.downforceMult * balanceFactor),
      lutAOA_CD: scaleLutY(wing.lutAOA_CD, patch.dragMult),
      lutGH_CL_mult,
    };
  });

  const rhMap = baseAero.rhMap
    ? {
        ...baseAero.rhMap,
        clA: baseAero.rhMap.clA * patch.downforceMult,
        cdA: baseAero.rhMap.cdA * patch.dragMult,
        cl: baseAero.rhMap.cl.map((row, r) =>
          row.map((val, c) =>
            patch.porpoisingSeverity > 0 && (r === 0 || c === 0) ? val * porpDrop : val,
          ),
        ),
        balance: baseAero.rhMap.balance.map((row) =>
          row.map((val) => clamp(val + patch.aeroBalanceFrontDelta, 0.05, 0.95)),
        ),
        frontDelayS: baseAero.rhMap.frontDelayS + 0.015 * patch.porpoisingSeverity,
        rearDelayS: baseAero.rhMap.rearDelayS + 0.015 * patch.porpoisingSeverity,
      }
    : undefined;

  const baseWake = baseAero.wakeSensitivity;
  const aero = {
    ...baseAero,
    front_lift: baseAero.front_lift * frontScale,
    rear_lift: baseAero.rear_lift * rearScale,
    drag: baseAero.drag * patch.dragMult,
    wings,
    ...(rhMap ? { rhMap } : {}),
    wakeSensitivity: {
      damageDragMult: baseWake?.damageDragMult ?? 1,
      frontLiftWakeMult: (baseWake?.frontLiftWakeMult ?? 1) * patch.dirtyAirSensitivityMult,
      diffuserDraftLiftMult: (baseWake?.diffuserDraftLiftMult ?? 1) * patch.dirtyAirSensitivityMult,
    },
  };

  // Tyres: mechanical grip, wear rate, and thermal operating window strictness
  const tyreCompounds: Record<string, PatchableTyreCompound | undefined> = {};
  for (const [key, compound] of Object.entries(baseConfig.tyreCompounds)) {
    if (!compound) continue;
    const modelData = {
      ...compound.modelData,
      Dy0: compound.modelData.Dy0 * patch.mechanicalGripMult,
      Dx0: compound.modelData.Dx0 * patch.mechanicalGripMult,
      ...(compound.modelData.dyCurve
        ? { dyCurve: scaleLutY(compound.modelData.dyCurve, patch.mechanicalGripMult) }
        : {}),
      ...(compound.modelData.dxCurve
        ? { dxCurve: scaleLutY(compound.modelData.dxCurve, patch.mechanicalGripMult) }
        : {}),
    };

    const win = scaleThermalWindow(compound.thermalData.optimalTempC, patch.tyreWindowStrictness);
    const thermalData = {
      ...compound.thermalData,
      optimalTempC: win.next,
      thermalPerformanceCurve: scaleThermalCurve(
        compound.thermalData.thermalPerformanceCurve,
        win.mid,
        patch.tyreWindowStrictness,
      ),
    };

    const wear = compound.wear
      ? {
          ...compound.wear,
          curve: scaleWearCurve(compound.wear.curve, patch.tyreWearMult),
        }
      : undefined;

    let rearOverride: PatchableTyreCompound['rearOverride'] | undefined;
    if (compound.rearOverride) {
      const rModel = compound.rearOverride.modelData
        ? {
            ...compound.rearOverride.modelData,
            ...(compound.rearOverride.modelData.Dy0 !== undefined
              ? { Dy0: compound.rearOverride.modelData.Dy0 * patch.mechanicalGripMult }
              : {}),
            ...(compound.rearOverride.modelData.Dx0 !== undefined
              ? { Dx0: compound.rearOverride.modelData.Dx0 * patch.mechanicalGripMult }
              : {}),
            ...(compound.rearOverride.modelData.dyCurve
              ? { dyCurve: scaleLutY(compound.rearOverride.modelData.dyCurve, patch.mechanicalGripMult) }
              : {}),
            ...(compound.rearOverride.modelData.dxCurve
              ? { dxCurve: scaleLutY(compound.rearOverride.modelData.dxCurve, patch.mechanicalGripMult) }
              : {}),
          }
        : undefined;

      let rThermal: Partial<PatchableTyreThermal> | undefined;
      if (compound.rearOverride.thermalData) {
        const baseRWin = compound.rearOverride.thermalData.optimalTempC ?? compound.thermalData.optimalTempC;
        const rWin = scaleThermalWindow(baseRWin, patch.tyreWindowStrictness);
        rThermal = {
          ...compound.rearOverride.thermalData,
          ...(compound.rearOverride.thermalData.optimalTempC
            ? { optimalTempC: rWin.next }
            : {}),
          ...(compound.rearOverride.thermalData.thermalPerformanceCurve
            ? {
                thermalPerformanceCurve: scaleThermalCurve(
                  compound.rearOverride.thermalData.thermalPerformanceCurve,
                  rWin.mid,
                  patch.tyreWindowStrictness,
                ),
              }
            : {}),
        };
      }

      const rWear = compound.rearOverride.wear
        ? {
            ...compound.rearOverride.wear,
            curve: scaleWearCurve(compound.rearOverride.wear.curve, patch.tyreWearMult),
          }
        : undefined;

      rearOverride = {
        ...compound.rearOverride,
        ...(rModel ? { modelData: rModel } : {}),
        ...(rThermal ? { thermalData: rThermal } : {}),
        ...(rWear ? { wear: rWear } : {}),
      };
    }

    tyreCompounds[key] = {
      ...compound,
      modelData,
      thermalData,
      ...(wear ? { wear } : {}),
      ...(rearOverride ? { rearOverride } : {}),
    };
  }

  return {
    ...baseConfig,
    chassis,
    engine,
    ers,
    brakes,
    aero,
    tyreCompounds,
  };
}
