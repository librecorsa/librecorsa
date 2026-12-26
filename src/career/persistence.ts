/**
 * Deterministic savegame serialization and storage adapter helpers.
 * Device-local key (`lc.f1CareerSave`), never synced via account cloud sync.
 * Zero external imports.
 */
import { getEraConfig, isEraId } from './eras';
import {
  createInitialEngineSuppliers,
  getDefaultEngineSupplierForTeam,
  getTeamPhilosophyDefault,
} from './roster';
import type { CareerSaveGame, CareerTeam, PrngState } from './types';

export const F1_CAREER_STORAGE_KEY = 'lc.f1CareerSave';

export interface CareerStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function createMemoryCareerStorage(): CareerStorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidPrngState(value: unknown): value is PrngState {
  if (!isRecord(value)) return false;
  return (
    typeof value.a === 'number' && Number.isFinite(value.a) &&
    typeof value.b === 'number' && Number.isFinite(value.b) &&
    typeof value.c === 'number' && Number.isFinite(value.c) &&
    typeof value.d === 'number' && Number.isFinite(value.d)
  );
}

export function serializeCareerSave(save: CareerSaveGame): string {
  return JSON.stringify(save);
}

export function deserializeCareerSave(raw: string): CareerSaveGame {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) {
    throw new Error('Invalid career save: expected JSON object');
  }
  if (parsed.schemaVersion !== 1) {
    throw new Error(`Unsupported career save schemaVersion: ${String(parsed.schemaVersion)}`);
  }
  if (typeof parsed.saveId !== 'string' || parsed.saveId.length === 0) {
    throw new Error('Invalid career save: missing saveId');
  }
  if (typeof parsed.eraId !== 'string' || !isEraId(parsed.eraId)) {
    throw new Error(`Invalid career save: unknown eraId ${String(parsed.eraId)}`);
  }
  if (typeof parsed.initialSeed !== 'number' || !Number.isFinite(parsed.initialSeed)) {
    throw new Error('Invalid career save: invalid initialSeed');
  }
  if (!isValidPrngState(parsed.prngState)) {
    throw new Error('Invalid career save: invalid prngState');
  }
  if (!Array.isArray(parsed.teams) || parsed.teams.length === 0) {
    throw new Error('Invalid career save: teams must be a non-empty array');
  }
  if (!Array.isArray(parsed.drivers) || parsed.drivers.length === 0) {
    throw new Error('Invalid career save: drivers must be a non-empty array');
  }

  const save = parsed as unknown as CareerSaveGame;
  const era = getEraConfig(save.eraId);

  // Backfill Phase 3 fields only if loading an older Phase 1 save.
  if (!Array.isArray(save.engineSuppliers) || save.engineSuppliers.length === 0) {
    save.engineSuppliers = createInitialEngineSuppliers(era);
  }
  if (!save.weekendPhase) {
    save.weekendPhase = 'PRE_SEASON';
  }
  if (!Array.isArray(save.technicalDirectors)) {
    save.technicalDirectors = [];
  }
  if (!Array.isArray(save.technicalDirectives)) {
    save.technicalDirectives = [];
  }
  if (!Array.isArray(save.roundHistory)) {
    save.roundHistory = [];
  }
  if (!Array.isArray(save.seasonLog)) {
    save.seasonLog = [];
  }
  const supplierById = new Map(save.engineSuppliers.map((s) => [s.id, s]));
  for (const team of save.teams as CareerTeam[]) {
    if (!team.engineSupplierId) {
      team.engineSupplierId = getDefaultEngineSupplierForTeam(team.id);
    }
    const sup = supplierById.get(team.engineSupplierId);
    if (typeof team.isWorksTeam !== 'boolean') {
      team.isWorksTeam = sup ? sup.worksTeamId === team.id : false;
    }
    if (!team.philosophy) {
      team.philosophy = getTeamPhilosophyDefault(team.id);
    }
    if (!team.factoryInfra) {
      team.factoryInfra = {
        windTunnelLevel: team.windTunnelLevel,
        simulatorLevel: team.windTunnelLevel,
        coolingLabLevel: Math.max(1, Math.min(5, team.windTunnelLevel)) as 1 | 2 | 3 | 4 | 5,
      };
    }
    if (team.technicalDirectorId === undefined) {
      team.technicalDirectorId = null;
    }
    if (team.activeLoophole === undefined) {
      team.activeLoophole = null;
    }
    if (typeof team.regressionStreakRounds !== 'number') {
      team.regressionStreakRounds = 0;
    }
  }
  return save;
}

export function saveCareerGame(
  storage: CareerStorageAdapter,
  save: CareerSaveGame,
  key = F1_CAREER_STORAGE_KEY,
): void {
  storage.setItem(key, serializeCareerSave(save));
}

export function loadCareerGame(
  storage: CareerStorageAdapter,
  key = F1_CAREER_STORAGE_KEY,
): CareerSaveGame | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  return deserializeCareerSave(raw);
}
