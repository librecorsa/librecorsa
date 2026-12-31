/**
 * The qualifying of Race A, B and C as the server last told the game (`GET /api/races/waiting`), so a lap driven in one
 * finds its rules by the board's id. The game never works them out itself: which car and circuit a race is on is the
 * server's to say (series-rotation.ts).
 */
import { timeTrialEventById, type QualifyingChallenge, type TimeTrialEvent } from "./weekly-challenge";

const known = new Map<string, QualifyingChallenge>();

export function noteQualifying(events: readonly QualifyingChallenge[]): void {
  for (const e of events) known.set(e.id, e);
}

export const qualifyingEventById = (id: string): QualifyingChallenge | null => known.get(id) ?? null;

/** Any time trial by id: a week's, a permanent one, or a race's qualifying the server told of */
export const trialEventById = (id: string): TimeTrialEvent | null => timeTrialEventById(id) ?? qualifyingEventById(id);
