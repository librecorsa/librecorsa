/**
 * The AI drivers: codes, colours, pace and temperament. A table of its own so the lobby (room-ai-roster.ts) reads it
 * without the AI field and its physics.
 */
import type { CarId } from '@/lib/cars/car-registry';

export interface AiDriverDef {
  code: string;
  teamColorHex: string;
  /** Fraction of the car's limit the driver runs at (at the default skill level) */
  pace: number;
  /** Racecraft temperament: -1 waits for a clear gap and rarely defends ... +1 late lunges and covers every inside */
  aggression?: number;
  /** Lap-to-lap repeatability against the field's `consistency` (-0.1 ... +0.1) */
  consistencyBias?: number;
  /** The driver's full name, shown in the results (a career's rivals); absent: the code */
  name?: string;
  /** The car they race (a grid of several cars of a class: cars/race-groups.ts); absent: the player's */
  car?: CarId;
}

/** Field in grid order (pole first); the player lines up behind them */
export const AI_DRIVERS: AiDriverDef[] = [
  { code: 'KIG', teamColorHex: '#ff8000', pace: 0.975, aggression: 0.2, consistencyBias: 0.05 },
  { code: 'MUS', teamColorHex: '#ee1a10', pace: 0.968, aggression: 0.5, consistencyBias: -0.05 },
  { code: 'NYA', teamColorHex: '#27f4d2', pace: 0.961, aggression: -0.3, consistencyBias: 0.08 },
  { code: 'RUB', teamColorHex: '#636af4', pace: 0.954, aggression: 0.3, consistencyBias: -0.03 },
  { code: 'HUY', teamColorHex: '#b6babd', pace: 0.947, aggression: -0.5, consistencyBias: 0 },
];

/** Further down the order, for a bigger field (`aiDriversFor`) */
export const AI_RESERVE_DRIVERS: AiDriverDef[] = [
  { code: 'GIS', teamColorHex: '#109e75', pace: 0.951, aggression: 0.6, consistencyBias: -0.06 },
  { code: 'KAR', teamColorHex: '#ff87bc', pace: 0.944, aggression: 0.1, consistencyBias: 0.04 },
  { code: 'NYU', teamColorHex: '#38a6ff', pace: 0.958, aggression: -0.1, consistencyBias: 0.02 },
  { code: 'BUT', teamColorHex: '#e2bc42', pace: 0.94, aggression: 0.4, consistencyBias: -0.02 },
  { code: 'RUH', teamColorHex: '#eef2f6', pace: 0.936, aggression: -0.4, consistencyBias: 0.06 },
  { code: 'KIB', teamColorHex: '#dc4468', pace: 0.947, aggression: 0.8, consistencyBias: -0.08 },
];

/**
 * Further down still, only for a V4 race's bigger grid (`?sim=v4&v4field=1`, up to MAX_V4_FIELD_OPPONENTS): made-up
 * codes, as the field's are
 */
export const AI_V4_FIELD_DRIVERS: AiDriverDef[] = [
  { code: 'GIC', teamColorHex: '#8f5cff', pace: 0.949, aggression: 0.3, consistencyBias: 0.01 },
  { code: 'NGO', teamColorHex: '#f25c2a', pace: 0.945, aggression: -0.2, consistencyBias: 0.05 },
  { code: 'KAY', teamColorHex: '#2ad1f2', pace: 0.942, aggression: 0.5, consistencyBias: -0.04 },
  { code: 'RWA', teamColorHex: '#9be22a', pace: 0.939, aggression: 0, consistencyBias: 0.03 },
  { code: 'NYG', teamColorHex: '#f2d22a', pace: 0.937, aggression: 0.7, consistencyBias: -0.07 },
  { code: 'KIR', teamColorHex: '#c0c4ff', pace: 0.934, aggression: -0.6, consistencyBias: 0.07 },
  { code: 'MUH', teamColorHex: '#ff5ca8', pace: 0.931, aggression: 0.2, consistencyBias: -0.01 },
  { code: 'BUG', teamColorHex: '#5cffb0', pace: 0.928, aggression: -0.1, consistencyBias: 0.02 },
];

/** A field of `n` AI drivers: the five regulars, then the reserves */
export function aiDriversFor(n: number): AiDriverDef[] {
  return [...AI_DRIVERS, ...AI_RESERVE_DRIVERS].slice(0, Math.max(1, Math.min(n, AI_DRIVERS.length + AI_RESERVE_DRIVERS.length)));
}

/** A quick race's field of `n` (`aiDriversFor`), and past its eleven the V4 grid's drivers (`AI_V4_FIELD_DRIVERS`) */
export function raceDriversFor(n: number): AiDriverDef[] {
  if (n <= AI_DRIVERS.length + AI_RESERVE_DRIVERS.length) return aiDriversFor(n);
  return [...AI_DRIVERS, ...AI_RESERVE_DRIVERS, ...AI_V4_FIELD_DRIVERS].slice(0, Math.min(n, AI_DRIVERS.length + AI_RESERVE_DRIVERS.length + AI_V4_FIELD_DRIVERS.length));
}

/**
 * Codes a driver races under when the player's own code is theirs: made up, as the field's are (no real driver's), and
 * none of the drivers above
 */
const AI_SPARE_CODES = ['ZOL', 'VEK', 'ORA', 'TIB', 'MAV', 'QEN'];

/**
 * The codes the AI drivers race under beside the player's: their own, except a driver whose code is the player's, who
 * takes the first spare code nobody in the race has
 */
export function aiRaceCodes(aiCodes: readonly string[], playerCode: string): string[] {
  const taken = new Set([...aiCodes, playerCode]);
  const free = AI_SPARE_CODES.filter((c) => !taken.has(c));
  return aiCodes.map((code) => (code === playerCode ? (free.shift() ?? code) : code));
}

