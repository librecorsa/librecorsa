/**
 * Predefined F1 era configurations and technical/sporting regulations.
 * Zero external imports.
 */
import type { EraConfig, EraId, RndMode } from './types';

export const DEFAULT_CAREER_CALENDAR_TRACK_IDS: readonly string[] = [
  'rwanda_official_short',
  'rwanda_official',
] as const;

const CLASSIC_ALLOCATION = {
  ice: 6,
  turbo: 0,
  mguK: 0,
  mguH: 0,
  energyStore: 0,
  controlElectronics: 4,
  gearbox: 6,
} as const;

const KERS_ALLOCATION = {
  ice: 8,
  turbo: 0,
  mguK: 0,
  mguH: 0,
  energyStore: 4,
  controlElectronics: 4,
  gearbox: 5,
} as const;

const HYBRID_2018_ALLOCATION = {
  ice: 3,
  turbo: 3,
  mguK: 2,
  mguH: 3,
  energyStore: 2,
  controlElectronics: 2,
  gearbox: 4,
} as const;

const GROUND_EFFECT_2025_ALLOCATION = {
  ice: 4,
  turbo: 4,
  mguK: 4,
  mguH: 4,
  energyStore: 2,
  controlElectronics: 2,
  gearbox: 5,
} as const;

const ACTIVE_AERO_2026_ALLOCATION = {
  ice: 4,
  turbo: 4,
  mguK: 3,
  mguH: 0,
  energyStore: 2,
  controlElectronics: 2,
  gearbox: 5,
} as const;

export const ERA_CONFIGS: Readonly<Record<EraId, EraConfig>> = {
  v10_2004: {
    id: 'v10_2004',
    name: '2004 V10 Refueling Era',
    seasonYear: 2004,
    baseChassisId: 'f1-2007',
    hudTheme: 'era_2000_classic',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'classic',
      refuelingAllowed: true,
      hasKers: false,
      hasErs: false,
      hasDrs: false,
      twoDryCompoundsRequired: false,
      pointsTable: [10, 8, 6, 5, 4, 3, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 0,
      componentAllocation: CLASSIC_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: null,
      minCarMassKg: 605,
    },
  },
  v8_2007: {
    id: 'v8_2007',
    name: '2007 V8 Two-Compound Era',
    seasonYear: 2007,
    baseChassisId: 'f1-2007',
    hudTheme: 'era_2007_v8',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'classic',
      refuelingAllowed: true,
      hasKers: false,
      hasErs: false,
      hasDrs: false,
      twoDryCompoundsRequired: true,
      pointsTable: [10, 8, 6, 5, 4, 3, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 0,
      componentAllocation: CLASSIC_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: null,
      minCarMassKg: 605,
    },
  },
  v8_kers_2011: {
    id: 'v8_kers_2011',
    name: '2011 V8 KERS & DRS Era',
    seasonYear: 2011,
    baseChassisId: 'f1-2007',
    hudTheme: 'era_2011_kers',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'classic',
      refuelingAllowed: false,
      hasKers: true,
      hasErs: false,
      hasDrs: true,
      twoDryCompoundsRequired: true,
      pointsTable: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 0,
      componentAllocation: KERS_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: null,
      minCarMassKg: 640,
    },
  },
  hybrid_2018: {
    id: 'hybrid_2018',
    name: '2018 Hybrid Turbo Era',
    seasonYear: 2018,
    baseChassisId: 'lc25',
    hudTheme: 'era_2018_modern',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'hybrid_chaos',
      refuelingAllowed: false,
      hasKers: false,
      hasErs: true,
      hasDrs: true,
      twoDryCompoundsRequired: true,
      pointsTable: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 32,
      componentAllocation: HYBRID_2018_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: null,
      minCarMassKg: 734,
    },
  },
  ground_effect_2025: {
    id: 'ground_effect_2025',
    name: '2025 Ground Effect Hybrid Era',
    seasonYear: 2025,
    baseChassisId: 'lc25',
    hudTheme: 'era_2018_modern',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'hybrid_chaos',
      refuelingAllowed: false,
      hasKers: false,
      hasErs: true,
      hasDrs: true,
      twoDryCompoundsRequired: true,
      pointsTable: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 16,
      componentAllocation: GROUND_EFFECT_2025_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: 135_000_000,
      minCarMassKg: 800,
    },
  },
  active_aero_2026: {
    id: 'active_aero_2026',
    name: '2026 Active Aero Hybrid Era',
    seasonYear: 2026,
    baseChassisId: 'lc26',
    hudTheme: 'era_2018_modern',
    defaultTrackIds: DEFAULT_CAREER_CALENDAR_TRACK_IDS,
    rules: {
      rndMode: 'hybrid_chaos',
      refuelingAllowed: false,
      hasKers: false,
      hasErs: true,
      hasDrs: true,
      twoDryCompoundsRequired: true,
      pointsTable: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
      fastestLapPoint: false,
      fastestLapTopTenOnly: false,
      puTokensPerSeason: 20,
      componentAllocation: ACTIVE_AERO_2026_ALLOCATION,
      firstExtraComponentGridPenalty: 10,
      subsequentExtraComponentGridPenalty: 5,
      costCapUsd: 140_000_000,
      minCarMassKg: 768,
    },
  },
};

export const ALL_ERA_IDS: readonly EraId[] = Object.keys(ERA_CONFIGS) as EraId[];

export function isClassicRndMode(mode: RndMode): boolean {
  return mode === 'classic' || mode === 'classic_linear';
}

export function getNextEraId(eraId: EraId): EraId | null {
  const idx = ALL_ERA_IDS.indexOf(eraId);
  if (idx < 0 || idx + 1 >= ALL_ERA_IDS.length) return null;
  return ALL_ERA_IDS[idx + 1];
}

export function isEraId(value: string): value is EraId {
  return Object.prototype.hasOwnProperty.call(ERA_CONFIGS, value);
}

export function getEraConfig(eraId: EraId): EraConfig {
  return ERA_CONFIGS[eraId];
}
