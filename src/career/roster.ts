/**
 * Fictional constructor templates, deterministic driver roster generator, and
 * DriverDNA-to-AI bridge mapping. Never uses real F1 driver codes or team names.
 * Zero external imports.
 */
import type { DeterministicPrng } from './prng';
import {
  PU_COMPONENT_KINDS,
  type AeroConceptId,
  type CarPatchDelta,
  type CareerTeam,
  type DriverContract,
  type DriverDNA,
  type EngineSupplier,
  type EngineSupplierId,
  type EraConfig,
  type FactoryInfra,
  type PuComponentKind,
  type PuComponentUnit,
  type PuConceptId,
  type TeamComponentPool,
  type TeamPhilosophy,
  type TechnicalDirector,
  type TechnicalDirectorSpecialty,
  type WindTunnelLevel,
} from './types';

/** Real Formula 1 driver codes (never assigned to generated fictional drivers). */
export const FORBIDDEN_REAL_DRIVER_CODES: ReadonlySet<string> = new Set([
  'VER', 'HAM', 'LEC', 'NOR', 'PIA', 'RUS', 'SAI', 'ALO', 'GAS', 'OCO', 'ALB', 'STR', 'HUL', 'TSU', 'BOT', 'ZHO',
  'MAG', 'LAW', 'BEA', 'ANT', 'BOR', 'HAD', 'COL', 'DOO', 'PER', 'RIC', 'SAR', 'LAT', 'VET', 'RAI', 'KUB', 'GIO',
  'MSC', 'MAZ', 'KVY', 'GRO', 'BUT', 'MAS', 'ROS', 'WEB', 'BAR', 'KOB', 'DIR', 'VAN', 'ERI', 'NAS', 'HAR', 'GUT',
]);

interface EngineSupplierTemplate {
  id: EngineSupplierId;
  name: string;
  shortCode: string;
  country: string;
  worksTeamId: string;
  customerFeeUsd: number;
  basePowerMult: number;
  ersEfficiencyMult: number;
  fuelEfficiencyMult: number;
  reliabilityBase: number;
  puConcept: PuConceptId;
}

export const ENGINE_SUPPLIER_TEMPLATES: readonly EngineSupplierTemplate[] = [
  {
    id: 'vulcano_motori',
    name: 'Vulcano Motori',
    shortCode: 'VUL',
    country: 'ITA',
    worksTeamId: 'scuderia_rossa',
    customerFeeUsd: 16_000_000,
    basePowerMult: 1.022,
    ersEfficiencyMult: 1.015,
    fuelEfficiencyMult: 1.002,
    reliabilityBase: 0.935,
    puConcept: 'split_turbo',
  },
  {
    id: 'rhein_powertrains',
    name: 'Rhein Powertrains',
    shortCode: 'RHE',
    country: 'DEU',
    worksTeamId: 'silberpfeil_ms',
    customerFeeUsd: 17_500_000,
    basePowerMult: 1.016,
    ersEfficiencyMult: 1.028,
    fuelEfficiencyMult: 1.018,
    reliabilityBase: 0.968,
    puConcept: 'conservative',
  },
  {
    id: 'kurogane_works',
    name: 'Kurogane Works',
    shortCode: 'KUR',
    country: 'JPN',
    worksTeamId: 'cobalt_apex',
    customerFeeUsd: 15_000_000,
    basePowerMult: 1.02,
    ersEfficiencyMult: 1.012,
    fuelEfficiencyMult: 1.008,
    reliabilityBase: 0.922,
    puConcept: 'size_zero',
  },
  {
    id: 'lumiere_propulsion',
    name: 'Lumiere Propulsion',
    shortCode: 'LUM',
    country: 'FRA',
    worksTeamId: 'bleu_enstone',
    customerFeeUsd: 12_500_000,
    basePowerMult: 0.996,
    ersEfficiencyMult: 0.995,
    fuelEfficiencyMult: 1.004,
    reliabilityBase: 0.915,
    puConcept: 'split_turbo',
  },
] as const;

export function createInitialEngineSuppliers(era: EraConfig): EngineSupplier[] {
  return ENGINE_SUPPLIER_TEMPLATES.map((tpl) => ({
    id: tpl.id,
    name: tpl.name,
    shortCode: tpl.shortCode,
    country: tpl.country,
    worksTeamId: tpl.worksTeamId,
    customerFeeUsd: tpl.customerFeeUsd,
    basePowerMult: tpl.basePowerMult,
    ersEfficiencyMult: tpl.ersEfficiencyMult,
    fuelEfficiencyMult: tpl.fuelEfficiencyMult,
    reliabilityBase: tpl.reliabilityBase,
    puConcept: tpl.puConcept,
    tokensRemaining: era.rules.puTokensPerSeason,
    upgrades: [],
  }));
}

interface FictionalTeamTemplate {
  id: string;
  name: string;
  shortCode: string;
  primaryColorHex: string;
  secondaryColorHex: string;
  budgetUsd: number;
  windTunnelLevel: WindTunnelLevel;
  puConcept: PuConceptId;
  aeroConcept: AeroConceptId;
  engineSupplierId: EngineSupplierId;
  isWorksTeam: boolean;
  philosophy: TeamPhilosophy;
  factoryInfra: FactoryInfra;
  tierRating: number;
  baselineDelta: CarPatchDelta;
}

const FICTIONAL_TEAM_TEMPLATES: readonly FictionalTeamTemplate[] = [
  {
    id: 'scuderia_rossa',
    name: 'Scuderia Rossa',
    shortCode: 'SRO',
    primaryColorHex: '#dc2626',
    secondaryColorHex: '#fef3c7',
    budgetUsd: 138_000_000,
    windTunnelLevel: 5,
    puConcept: 'split_turbo',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'vulcano_motori',
    isWorksTeam: true,
    philosophy: {
      aeroVsPowerBias: -0.25,
      qualiVsRaceBias: 0.55,
      riskAppetite: 0.65,
      stubbornness: 0.72,
      orgStability: 0.62,
    },
    factoryInfra: { windTunnelLevel: 5, simulatorLevel: 5, coolingLabLevel: 4 },
    tierRating: 92,
    baselineDelta: {
      dIcePowerMult: 0.012,
      dDownforceMult: 0.02,
      dDragMult: -0.01,
      dMassDeltaKg: -5,
    },
  },
  {
    id: 'papaya_gp',
    name: 'Papaya Grand Prix',
    shortCode: 'PGP',
    primaryColorHex: '#f97316',
    secondaryColorHex: '#18181b',
    budgetUsd: 136_000_000,
    windTunnelLevel: 5,
    puConcept: 'conservative',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'rhein_powertrains',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: 0.55,
      qualiVsRaceBias: -0.35,
      riskAppetite: 0.58,
      stubbornness: 0.3,
      orgStability: 0.84,
    },
    factoryInfra: { windTunnelLevel: 5, simulatorLevel: 4, coolingLabLevel: 5 },
    tierRating: 91,
    baselineDelta: {
      dIcePowerMult: 0.01,
      dDownforceMult: 0.028,
      dDragMult: -0.008,
      dMassDeltaKg: -4,
      dTyreWearMult: -0.04,
    },
  },
  {
    id: 'silberpfeil_ms',
    name: 'Silberpfeil Motorsport',
    shortCode: 'SMS',
    primaryColorHex: '#cbd5e1',
    secondaryColorHex: '#14b8a6',
    budgetUsd: 134_000_000,
    windTunnelLevel: 4,
    puConcept: 'conservative',
    aeroConcept: 'extreme_concept',
    engineSupplierId: 'rhein_powertrains',
    isWorksTeam: true,
    philosophy: {
      aeroVsPowerBias: 0.15,
      qualiVsRaceBias: -0.2,
      riskAppetite: 0.78,
      stubbornness: 0.82,
      orgStability: 0.76,
    },
    factoryInfra: { windTunnelLevel: 4, simulatorLevel: 5, coolingLabLevel: 4 },
    tierRating: 87,
    baselineDelta: {
      dIcePowerMult: 0.008,
      dDownforceMult: 0.015,
      dDragMult: -0.005,
      dMassDeltaKg: -2,
    },
  },
  {
    id: 'cobalt_apex',
    name: 'Cobalt Apex Racing',
    shortCode: 'CAR',
    primaryColorHex: '#2563eb',
    secondaryColorHex: '#facc15',
    budgetUsd: 132_000_000,
    windTunnelLevel: 4,
    puConcept: 'size_zero',
    aeroConcept: 'extreme_concept',
    engineSupplierId: 'kurogane_works',
    isWorksTeam: true,
    philosophy: {
      aeroVsPowerBias: 0.72,
      qualiVsRaceBias: 0.15,
      riskAppetite: 0.82,
      stubbornness: 0.45,
      orgStability: 0.79,
    },
    factoryInfra: { windTunnelLevel: 4, simulatorLevel: 4, coolingLabLevel: 3 },
    tierRating: 86,
    baselineDelta: {
      dIcePowerMult: 0.004,
      dDownforceMult: 0.022,
      dDragMult: -0.012,
      dMassDeltaKg: 0,
    },
  },
  {
    id: 'emerald_gp',
    name: 'Emerald Racing GP',
    shortCode: 'EGP',
    primaryColorHex: '#059669',
    secondaryColorHex: '#ecfdf5',
    budgetUsd: 122_000_000,
    windTunnelLevel: 3,
    puConcept: 'conservative',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'rhein_powertrains',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: 0.35,
      qualiVsRaceBias: 0.25,
      riskAppetite: 0.62,
      stubbornness: 0.6,
      orgStability: 0.55,
    },
    factoryInfra: { windTunnelLevel: 3, simulatorLevel: 3, coolingLabLevel: 3 },
    tierRating: 78,
    baselineDelta: {
      dIcePowerMult: 0.0,
      dDownforceMult: 0.005,
      dDragMult: 0.005,
      dMassDeltaKg: 4,
    },
  },
  {
    id: 'bleu_enstone',
    name: 'Bleu Enstone GP',
    shortCode: 'BEG',
    primaryColorHex: '#0ea5e9',
    secondaryColorHex: '#f472b6',
    budgetUsd: 118_000_000,
    windTunnelLevel: 3,
    puConcept: 'split_turbo',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'lumiere_propulsion',
    isWorksTeam: true,
    philosophy: {
      aeroVsPowerBias: -0.45,
      qualiVsRaceBias: 0.1,
      riskAppetite: 0.48,
      stubbornness: 0.68,
      orgStability: 0.42,
    },
    factoryInfra: { windTunnelLevel: 3, simulatorLevel: 3, coolingLabLevel: 2 },
    tierRating: 74,
    baselineDelta: {
      dIcePowerMult: -0.004,
      dDownforceMult: 0.0,
      dDragMult: 0.008,
      dMassDeltaKg: 7,
    },
  },
  {
    id: 'bianco_corsa',
    name: 'Bianco Corsa',
    shortCode: 'BCO',
    primaryColorHex: '#e2e8f0',
    secondaryColorHex: '#1d4ed8',
    budgetUsd: 112_000_000,
    windTunnelLevel: 3,
    puConcept: 'conservative',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'rhein_powertrains',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: -0.68,
      qualiVsRaceBias: 0.05,
      riskAppetite: 0.44,
      stubbornness: 0.35,
      orgStability: 0.66,
    },
    factoryInfra: { windTunnelLevel: 3, simulatorLevel: 2, coolingLabLevel: 3 },
    tierRating: 71,
    baselineDelta: {
      dIcePowerMult: -0.008,
      dDownforceMult: -0.006,
      dDragMult: 0.01,
      dMassDeltaKg: 9,
    },
  },
  {
    id: 'titanium_gp',
    name: 'Titanium GP',
    shortCode: 'TGP',
    primaryColorHex: '#64748b',
    secondaryColorHex: '#ef4444',
    budgetUsd: 106_000_000,
    windTunnelLevel: 2,
    puConcept: 'split_turbo',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'vulcano_motori',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: -0.15,
      qualiVsRaceBias: 0.45,
      riskAppetite: 0.38,
      stubbornness: 0.5,
      orgStability: 0.6,
    },
    factoryInfra: { windTunnelLevel: 2, simulatorLevel: 2, coolingLabLevel: 3 },
    tierRating: 66,
    baselineDelta: {
      dIcePowerMult: -0.012,
      dDownforceMult: -0.012,
      dDragMult: 0.014,
      dMassDeltaKg: 12,
    },
  },
  {
    id: 'aurora_ms',
    name: 'Aurora Motorsport',
    shortCode: 'AMS',
    primaryColorHex: '#8b5cf6',
    secondaryColorHex: '#22d3ee',
    budgetUsd: 100_000_000,
    windTunnelLevel: 2,
    puConcept: 'size_zero',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'kurogane_works',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: 0.25,
      qualiVsRaceBias: -0.15,
      riskAppetite: 0.52,
      stubbornness: 0.4,
      orgStability: 0.58,
    },
    factoryInfra: { windTunnelLevel: 2, simulatorLevel: 3, coolingLabLevel: 2 },
    tierRating: 61,
    baselineDelta: {
      dIcePowerMult: -0.016,
      dDownforceMult: -0.02,
      dDragMult: 0.018,
      dMassDeltaKg: 15,
    },
  },
  {
    id: 'crest_gp',
    name: 'Crest Grand Prix',
    shortCode: 'CGP',
    primaryColorHex: '#eab308',
    secondaryColorHex: '#1e293b',
    budgetUsd: 94_000_000,
    windTunnelLevel: 1,
    puConcept: 'split_turbo',
    aeroConcept: 'downwash_stable',
    engineSupplierId: 'lumiere_propulsion',
    isWorksTeam: false,
    philosophy: {
      aeroVsPowerBias: 0.0,
      qualiVsRaceBias: -0.45,
      riskAppetite: 0.3,
      stubbornness: 0.25,
      orgStability: 0.48,
    },
    factoryInfra: { windTunnelLevel: 1, simulatorLevel: 2, coolingLabLevel: 2 },
    tierRating: 56,
    baselineDelta: {
      dIcePowerMult: -0.02,
      dDownforceMult: -0.028,
      dDragMult: 0.024,
      dMassDeltaKg: 18,
    },
  },
];

export const FICTIONAL_TEAM_IDS: readonly string[] = FICTIONAL_TEAM_TEMPLATES.map((t) => t.id);

export function getTeamPhilosophyDefault(teamId: string): TeamPhilosophy {
  const tpl = FICTIONAL_TEAM_TEMPLATES.find((t) => t.id === teamId);
  return tpl
    ? { ...tpl.philosophy }
    : {
        aeroVsPowerBias: 0,
        qualiVsRaceBias: 0,
        riskAppetite: 0.5,
        stubbornness: 0.5,
        orgStability: 0.6,
      };
}

export function getDefaultEngineSupplierForTeam(teamId: string): EngineSupplierId {
  const tpl = FICTIONAL_TEAM_TEMPLATES.find((t) => t.id === teamId);
  return tpl ? tpl.engineSupplierId : 'rhein_powertrains';
}

export interface FictionalTeamPreview {
  id: string;
  name: string;
  shortCode: string;
  primaryColorHex: string;
  budgetUsd: number;
  engineSupplierId: EngineSupplierId;
  isWorksTeam: boolean;
  philosophy: TeamPhilosophy;
  factoryInfra: FactoryInfra;
  tierRating: number;
}

export const FICTIONAL_TEAM_PREVIEWS: readonly FictionalTeamPreview[] = FICTIONAL_TEAM_TEMPLATES.map(
  (t) => ({
    id: t.id,
    name: t.name,
    shortCode: t.shortCode,
    primaryColorHex: t.primaryColorHex,
    budgetUsd: t.budgetUsd,
    engineSupplierId: t.engineSupplierId,
    isWorksTeam: t.isWorksTeam,
    philosophy: { ...t.philosophy },
    factoryInfra: { ...t.factoryInfra },
    tierRating: t.tierRating,
  }),
);

const FIRST_NAMES: readonly string[] = [
  'Elias', 'Tomas', 'Nils', 'Ruben', 'Ivo', 'Jonah', 'Kenji', 'Dario',
  'Felix', 'Hugo', 'Arjun', 'Sami', 'Oskar', 'Marco', 'Leon', 'Caio',
  'Diego', 'Yuto', 'Rafael', 'Jan', 'Emil', 'Lena', 'Ines', 'Maya',
  'Sofia', 'Chloe', 'Aiko', 'Freya', 'Zara', 'Nadia', 'Amara', 'Priya',
  'Kai', 'Mateus', 'Anders', 'Pavel', 'Luca', 'Theo', 'Bruno', 'Omar',
  'Tariq', 'Jules', 'Mika', 'Rhea', 'Ilse', 'Selin', 'Noor', 'Hana',
];

const LAST_NAMES: readonly string[] = [
  'Brandt', 'Kurek', 'Ekberg', 'Salgado', 'Petrak', 'Whitlock', 'Arakawa', 'Lucchesi',
  'Morrow', 'Lavigne', 'Mehta', 'Halonen', 'Lindqvist', 'Ferrante', 'Hartwig', 'Moreira',
  'Fuentes', 'Kaneda', 'Duarte', 'Novotny', 'Strand', 'Vogt', 'Carvalho', 'Okafor',
  'Brenner', 'Marchetti', 'Tanabe', 'Lund', 'Haddadi', 'Petrova', 'Mensah', 'Iyer',
  'Takeda', 'Quintero', 'Rask', 'Dvorak', 'Pellegrini', 'Aubert', 'Castellano', 'Saleh',
  'Benali', 'Fontaine', 'Koskela', 'Desai', 'Engel', 'Yilmaz', 'Rahimi', 'Delacroix',
];

const NATIONALITIES: readonly string[] = [
  'BRA', 'DEU', 'FRA', 'GBR', 'ITA', 'ESP', 'JPN', 'SWE', 'NOR', 'FIN',
  'CAN', 'AUS', 'POL', 'CZE', 'PRT', 'IND', 'MAR', 'TUR', 'CHE', 'AUT',
];

/** Curated non-real 3-letter fallback codes for collision resolution. */
const SPARE_ALT_CODES: readonly string[] = [
  'ZOL', 'VEK', 'ORA', 'TIB', 'MAV', 'QEN', 'XAR', 'NYL', 'BOK', 'RUV',
  'JEX', 'DAK', 'FYN', 'WEM', 'SUL', 'KAV', 'TUX', 'ZEM', 'POL', 'VYN',
  'GEX', 'HOK', 'LOZ', 'MYR', 'PAX', 'QUX', 'RIZ', 'SYK', 'TOV', 'UZA',
];

function clampRating(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value)));
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function sanitizeCodeFromName(lastName: string, firstName: string, used: Set<string>): string {
  const cleanLast = lastName.toUpperCase().replace(/[^A-Z]/g, '');
  const cleanFirst = firstName.toUpperCase().replace(/[^A-Z]/g, '');
  const candidates = [
    cleanLast.slice(0, 3),
    cleanLast.slice(0, 2) + cleanFirst.slice(0, 1),
    cleanFirst.slice(0, 1) + cleanLast.slice(0, 2),
    cleanLast.slice(1, 4),
    cleanFirst.slice(0, 2) + cleanLast.slice(0, 1),
  ];
  for (const cand of candidates) {
    if (cand.length === 3 && !used.has(cand) && !FORBIDDEN_REAL_DRIVER_CODES.has(cand)) {
      used.add(cand);
      return cand;
    }
  }
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  for (let i = 0; i < SPARE_ALT_CODES.length; i++) {
    const spare = SPARE_ALT_CODES[i];
    if (!used.has(spare) && !FORBIDDEN_REAL_DRIVER_CODES.has(spare)) {
      used.add(spare);
      return spare;
    }
  }
  for (let a = 0; a < 26; a++) {
    for (let b = 0; b < 26; b++) {
      for (let c = 0; c < 26; c++) {
        const code = letters[a] + letters[b] + letters[c];
        if (!used.has(code) && !FORBIDDEN_REAL_DRIVER_CODES.has(code)) {
          used.add(code);
          return code;
        }
      }
    }
  }
  throw new Error('Exhausted unique driver codes');
}

function pickAltCode(used: Set<string>): string {
  for (let i = 0; i < SPARE_ALT_CODES.length; i++) {
    const spare = SPARE_ALT_CODES[i];
    if (!used.has(spare) && !FORBIDDEN_REAL_DRIVER_CODES.has(spare)) {
      used.add(spare);
      return spare;
    }
  }
  const letters = 'ZYXWVUTSRQPONMLKJIHGFEDCBA';
  for (let a = 0; a < 26; a++) {
    for (let b = 0; b < 26; b++) {
      for (let c = 0; c < 26; c++) {
        const code = letters[a] + letters[b] + letters[c];
        if (!used.has(code) && !FORBIDDEN_REAL_DRIVER_CODES.has(code)) {
          used.add(code);
          return code;
        }
      }
    }
  }
  throw new Error('Exhausted unique alt codes');
}

export function createInitialComponentPool(era: EraConfig): TeamComponentPool {
  const units = {} as Record<PuComponentKind, PuComponentUnit[]>;
  const fittedIndex = {} as Record<PuComponentKind, number>;
  const extraReplacementsTaken = {} as Record<PuComponentKind, number>;
  for (const kind of PU_COMPONENT_KINDS) {
    const alloc = era.rules.componentAllocation[kind];
    units[kind] =
      alloc > 0
        ? [
            {
              unitIndex: 1,
              kind,
              wear: 0,
              thermalDamage: 0,
              failed: false,
            },
          ]
        : [];
    fittedIndex[kind] = alloc > 0 ? 0 : -1;
    extraReplacementsTaken[kind] = 0;
  }
  return {
    units,
    fittedIndex,
    extraReplacementsTaken,
    pendingGridPenaltyPlaces: 0,
  };
}

function makeDriver(
  id: string,
  first: string,
  last: string,
  code: string,
  altCode: string,
  carNumber: number,
  targetRating: number,
  prng: DeterministicPrng,
): DriverDNA {
  const spread = (sigma: number) => clampRating(targetRating + prng.nextGaussian() * sigma);
  return {
    id,
    name: `${first} ${last}`,
    code,
    altCode,
    carNumber,
    nationality: NATIONALITIES[prng.nextInt(0, NATIONALITIES.length - 1)],
    age: prng.nextInt(19, 36),
    rawPace: clampRating(targetRating + prng.nextGaussian() * 3),
    qualifyingPace: spread(4),
    racecraft: spread(6),
    aggression: clampRating(50 + prng.nextGaussian() * 22),
    defense: spread(7),
    pressureComposure: spread(8),
    tyreManagement: spread(7),
    wetSkill: spread(10),
    startReaction: spread(6),
    technicalFeedback: spread(8),
    consistency: spread(6),
  };
}

export interface GeneratedRoster {
  teams: CareerTeam[];
  drivers: DriverDNA[];
  contracts: DriverContract[];
  engineSuppliers: EngineSupplier[];
  technicalDirectors: TechnicalDirector[];
  playerDriverId: string;
  playerTeamId: string;
}

export interface GenerateRosterOptions {
  era: EraConfig;
  playerName: string;
  playerCode: string;
  playerTeamId?: string;
}

const TD_SPECIALTIES: readonly TechnicalDirectorSpecialty[] = [
  'aero',
  'chassis',
  'hybrid_packaging',
] as const;

export function generateCareerRoster(
  prng: DeterministicPrng,
  opts: GenerateRosterOptions,
): GeneratedRoster {
  const normalizedPlayerCode = opts.playerCode.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'PLY';
  const usedCodes = new Set<string>([normalizedPlayerCode]);
  const usedFirstLast = new Set<string>();
  const usedNumbers = new Set<number>([1]);

  const drawName = (): [string, string] => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const first = FIRST_NAMES[prng.nextInt(0, FIRST_NAMES.length - 1)];
      const last = LAST_NAMES[prng.nextInt(0, LAST_NAMES.length - 1)];
      const key = `${first} ${last}`;
      if (!usedFirstLast.has(key)) {
        usedFirstLast.add(key);
        return [first, last];
      }
    }
    return ['Alex', `Racer${usedFirstLast.size}`];
  };

  const drawCarNumber = (): number => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const num = prng.nextInt(2, 99);
      if (!usedNumbers.has(num)) {
        usedNumbers.add(num);
        return num;
      }
    }
    for (let num = 2; num <= 99; num++) {
      if (!usedNumbers.has(num)) {
        usedNumbers.add(num);
        return num;
      }
    }
    return 99;
  };

  const playerTeamId =
    opts.playerTeamId && FICTIONAL_TEAM_TEMPLATES.some((t) => t.id === opts.playerTeamId)
      ? opts.playerTeamId
      : FICTIONAL_TEAM_TEMPLATES[3].id;

  const playerDriverId = 'drv_player';
  const playerDriver: DriverDNA = {
    id: playerDriverId,
    name: opts.playerName.trim() || 'Player Driver',
    code: normalizedPlayerCode,
    altCode: normalizedPlayerCode,
    carNumber: 1,
    nationality: 'BRA',
    age: 22,
    rawPace: 80,
    qualifyingPace: 80,
    racecraft: 80,
    aggression: 55,
    defense: 75,
    pressureComposure: 78,
    tyreManagement: 75,
    wetSkill: 76,
    startReaction: 80,
    technicalFeedback: 72,
    consistency: 80,
  };

  const engineSuppliers = createInitialEngineSuppliers(opts.era);
  const supplierById = new Map<EngineSupplierId, EngineSupplier>(
    engineSuppliers.map((s) => [s.id, s]),
  );

  const drivers: DriverDNA[] = [playerDriver];
  const contracts: DriverContract[] = [];
  const teams: CareerTeam[] = [];

  for (let t = 0; t < FICTIONAL_TEAM_TEMPLATES.length; t++) {
    const tpl = FICTIONAL_TEAM_TEMPLATES[t];
    const isPlayerTeam = tpl.id === playerTeamId;
    const supplier = supplierById.get(tpl.engineSupplierId)!;

    const [f1, l1] = drawName();
    const code1 = sanitizeCodeFromName(l1, f1, usedCodes);
    const alt1 = pickAltCode(usedCodes);
    const drv1 = makeDriver(
      `drv_${tpl.id}_1`,
      f1,
      l1,
      code1,
      alt1,
      drawCarNumber(),
      tpl.tierRating + 2,
      prng,
    );
    drivers.push(drv1);

    let seat2Id: string;
    if (isPlayerTeam) {
      seat2Id = playerDriverId;
      contracts.push({
        driverId: drv1.id,
        teamId: tpl.id,
        role: 'number_one',
        salaryUsd: Math.round(tpl.budgetUsd * 0.08),
        seasonsRemaining: 2,
        morale: 80,
      });
      contracts.push({
        driverId: playerDriverId,
        teamId: tpl.id,
        role: 'equal',
        salaryUsd: Math.round(tpl.budgetUsd * 0.05),
        seasonsRemaining: 1,
        morale: 85,
      });
    } else {
      const [f2, l2] = drawName();
      const code2 = sanitizeCodeFromName(l2, f2, usedCodes);
      const alt2 = pickAltCode(usedCodes);
      const drv2 = makeDriver(
        `drv_${tpl.id}_2`,
        f2,
        l2,
        code2,
        alt2,
        drawCarNumber(),
        tpl.tierRating - 3,
        prng,
      );
      drivers.push(drv2);
      seat2Id = drv2.id;
      contracts.push({
        driverId: drv1.id,
        teamId: tpl.id,
        role: 'number_one',
        salaryUsd: Math.round(tpl.budgetUsd * 0.08),
        seasonsRemaining: 2,
        morale: 80,
      });
      contracts.push({
        driverId: drv2.id,
        teamId: tpl.id,
        role: 'number_two',
        salaryUsd: Math.round(tpl.budgetUsd * 0.045),
        seasonsRemaining: 1,
        morale: 75,
      });
    }

    teams.push({
      id: tpl.id,
      name: tpl.name,
      shortCode: tpl.shortCode,
      primaryColorHex: tpl.primaryColorHex,
      secondaryColorHex: tpl.secondaryColorHex,
      budgetUsd: tpl.budgetUsd,
      windTunnelLevel: tpl.factoryInfra.windTunnelLevel,
      puConcept: supplier.puConcept,
      aeroConcept: tpl.aeroConcept,
      puTokensRemaining: opts.era.rules.puTokensPerSeason,
      baselineDelta: { ...tpl.baselineDelta },
      upgrades: [],
      driverIds: [drv1.id, seat2Id],
      componentPools: [
        createInitialComponentPool(opts.era),
        createInitialComponentPool(opts.era),
      ],
      engineSupplierId: tpl.engineSupplierId,
      isWorksTeam: tpl.isWorksTeam,
      philosophy: { ...tpl.philosophy },
      factoryInfra: { ...tpl.factoryInfra },
      technicalDirectorId: null,
      activeLoophole: null,
      regressionStreakRounds: 0,
    });
  }

  // Generate 4 reserve drivers (20 race drivers + 4 reserves = 24 total AI drivers + player).
  for (let r = 0; r < 4; r++) {
    const [fr, lr] = drawName();
    const code = sanitizeCodeFromName(lr, fr, usedCodes);
    const alt = pickAltCode(usedCodes);
    const reserve = makeDriver(
      `drv_reserve_${r + 1}`,
      fr,
      lr,
      code,
      alt,
      drawCarNumber(),
      68 - r * 3,
      prng,
    );
    drivers.push(reserve);
    const hostTeam = teams[r % teams.length];
    hostTeam.reserveDriverId = reserve.id;
    contracts.push({
      driverId: reserve.id,
      teamId: hostTeam.id,
      role: 'reserve',
      salaryUsd: 1_000_000,
      seasonsRemaining: 1,
      morale: 70,
    });
  }

  // Generate 13 fictional Technical Directors strictly after driver PRNG draws so driver codes stay intact.
  const technicalDirectors: TechnicalDirector[] = [];
  for (let i = 0; i < 13; i++) {
    const [f, l] = drawName();
    const nationality = NATIONALITIES[prng.nextInt(0, NATIONALITIES.length - 1)];
    const assignedTeam = i < teams.length ? teams[i] : null;
    const tierNorm = assignedTeam ? clamp((10 - i) / 10, 0.2, 1.0) : 0.45 + prng.nextFloat() * 0.4;
    const aeroCeilingBonus = Number(clamp(0.006 + tierNorm * 0.022 + prng.nextFloat() * 0.007, 0.005, 0.035).toFixed(4));
    const correlationPrecision = Number(clamp(0.28 + tierNorm * 0.52 + (prng.nextFloat() - 0.5) * 0.14, 0.2, 0.95).toFixed(3));
    const specialty = TD_SPECIALTIES[i % TD_SPECIALTIES.length];
    const salaryUsd = Math.round(2_000_000 + tierNorm * 6_500_000);
    const poachCostUsd = assignedTeam ? Math.round(salaryUsd * 1.4) : Math.round(salaryUsd * 0.65);
    const tdId = `td_${i + 1}`;
    if (assignedTeam) {
      assignedTeam.technicalDirectorId = tdId;
    }
    technicalDirectors.push({
      id: tdId,
      name: `${f} ${l}`,
      nationality,
      aeroCeilingBonus,
      correlationPrecision,
      specialty,
      salaryUsd,
      contractTeamId: assignedTeam ? assignedTeam.id : null,
      poachCostUsd,
    });
  }

  return {
    teams,
    drivers,
    contracts,
    engineSuppliers,
    technicalDirectors,
    playerDriverId,
    playerTeamId,
  };
}

/**
 * Projects DriverDNA into the existing AiDriverDef fields used by AiOpponentField.
 * Maps rawPace (blended with wetSkill in wet sessions) -> [0.930, 0.985],
 * aggression -> [-0.8, 0.9], consistency -> [-0.08, 0.08].
 */
export function driverDnaToAiBridgeFields(
  dna: DriverDNA,
  isWet = false,
): { pace: number; aggression: number; consistencyBias: number } {
  const effectivePaceRating = isWet
    ? dna.rawPace * 0.65 + dna.wetSkill * 0.35
    : dna.rawPace;
  const paceNorm = clamp(effectivePaceRating / 100, 0, 1);
  const aggrNorm = clamp(dna.aggression / 100, 0, 1);
  const consNorm = clamp(dna.consistency / 100, 0, 1);
  return {
    pace: Number((0.930 + paceNorm * 0.055).toFixed(4)),
    aggression: Number((-0.8 + aggrNorm * 1.7).toFixed(3)),
    consistencyBias: Number((-0.08 + consNorm * 0.16).toFixed(4)),
  };
}
