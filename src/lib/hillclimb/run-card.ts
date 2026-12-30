/**
 * What the player is up against on a run, and what the run came to: the time to beat as they stand at the line, and
 * after the finish the place it is good for so far.
 *
 * No React, DOM or three.js.
 */
import { CAR_META_BY_ID } from "@/lib/cars/car-names";
import type { VehicleModelId } from "@/types/f1";
import { roadOf, type HillSessionId } from "./forecast";
import type { HillRun } from "./pace";
import { runMs } from "./pace";
import type { HillBatchId } from "./batches";
import { bestOf, cutMs, PLAYER_ID, playerTurn, QUALI_RUNS, qualifying, runningOrder, SHOOTOUT_ENTRIES, shootout, type HillRow, type HillWeekend } from "./weekend";

/** Whose time it is: the leader's, the player's own best, or the car's best known up this hill */
export type TargetKind = "leader" | "own" | "record";

export interface HillTarget {
  kind: TargetKind;
  /** The driver (hillDrivers' id), for the leader's */
  driver: string | null;
  ms: number;
  splits: [number | null, number | null];
  /** The car that set it, for the clock between the lines */
  physics: VehicleModelId;
}

/** The shootout as it stands when the player's turn comes; `unseen` of the runs before it have yet to be seen */
export const shootoutSoFar = (w: HillWeekend, i: number, unseen = 0): HillRow[] => shootout(w, w.entries[i].batch, Math.max(0, playerTurn(w, w.entries[i].batch) - unseen));

/** What a rival's shootout run is shown with: how the hill takes it, the time to beat by then, and whether all of it */
export interface HillAirRun {
  run: HillRun;
  /** 0 to 1: the lead brings the hill to its feet */
  applause: number;
  whole: boolean;
  lead: { ms: number; splits: readonly (number | null)[] } | null;
}

export function airRunOf(w: HillWeekend, batch: HillBatchId, id: string): HillAirRun | null {
  const at = runningOrder(w, batch).findIndex((r) => r.id === id);
  const run = w.rivals[batch].find((r) => r.id === id)?.final;
  if (at < 0 || !run) return null;
  const ms = runMs(run);
  const home = shootout(w, batch, at).filter((r) => r.ms !== null);
  const ahead = home.filter((r) => ms !== null && r.ms! < ms).length;
  return {
    run,
    applause: ms === null ? 0 : ahead === 0 ? 1 : ahead < 3 ? 0.7 : 0.45,
    // The run right before the player's is seen from start to finish
    whole: at === playerTurn(w, batch) - 1,
    lead: home.length ? { ms: home[0].ms!, splits: home[0].run?.splits ?? [] } : null,
  };
}

/** The time to beat on the entry's next run; `recordMs`: the player's best clean run in the car on a dry road */
export function targetOf(w: HillWeekend, i: number, session: HillSessionId, recordMs: number | null, unseen = 0): HillTarget | null {
  const e = w.entries[i];
  // (a dry record is no time to beat on a wet road)
  const ownBestMs = roadOf(w.forecast[session]).waterMm > 0 ? null : recordMs;
  const physicsOf = (r: HillRow): VehicleModelId => CAR_META_BY_ID[r.car as keyof typeof CAR_META_BY_ID]?.physics ?? e.physics;
  if (session !== "practice") {
    const rows = session === "final" ? shootoutSoFar(w, i, unseen) : qualifying(w, e.batch);
    const lead = rows.find((r) => r.ms !== null && r.id !== PLAYER_ID);
    if (lead?.run) return { kind: "leader", driver: lead.id, ms: lead.ms!, splits: lead.run.splits, physics: physicsOf(lead) };
  }
  const runs = [...e.practice, ...e.quali].filter((r) => runMs(r) !== null);
  const best = runs.reduce<HillRun | null>((b, r) => (b === null || runMs(r)! < runMs(b)! ? r : b), null);
  if (best && (ownBestMs === null || runMs(best)! <= ownBestMs)) return { kind: "own", driver: null, ms: runMs(best)!, splits: best.splits, physics: e.physics };
  return ownBestMs === null ? null : { kind: "record", driver: null, ms: ownBestMs, splits: [null, null], physics: e.physics };
}

export interface HillRunCard {
  session: HillSessionId;
  run: HillRun;
  /** Place this far, in qualifying or the shootout; null: no time, or practice */
  place: number | null;
  /** Of how many with a time */
  of: number;
  /** On Saturday: through as it stands, or the time it takes (null: a place is still free) */
  cut: { through: boolean; ms: number | null } | null;
  /** Against the time to beat (ms, minus: quicker), at each line and the finish */
  target: HillTarget | null;
  /** Against the player's own best of the weekend before it */
  toOwnMs: number | null;
  /** Runs left to the entry today, and mulligans to take this one back with */
  left: number;
}

/** The card for the run just recorded: `before` and `after` are the weekend either side of it */
export function runCard(before: HillWeekend, after: HillWeekend, i: number, session: HillSessionId, run: HillRun, target: HillTarget | null): HillRunCard {
  const batch = after.entries[i].batch;
  const b = before.entries[i];
  const ms = runMs(run);
  const own = bestOf([...b.practice, ...b.quali]);
  const base = { session, run, target, toOwnMs: ms !== null && own !== null ? ms - own : null };
  if (session === "practice") return { ...base, place: null, of: 0, cut: null, left: 0 };
  if (session === "final") {
    // Only the ones before the player have run
    const rows = shootout(after, batch, playerTurn(after, batch) + 1).filter((r) => r.ms !== null);
    const me = rows.findIndex((r) => r.id === PLAYER_ID);
    return { ...base, place: me < 0 ? null : me + 1, of: rows.length, cut: null, left: 0 };
  }
  const rows = qualifying(after, batch).filter((r) => r.ms !== null);
  const me = rows.findIndex((r) => r.id === PLAYER_ID);
  return { ...base, place: me < 0 ? null : me + 1, of: rows.length, cut: { through: me >= 0 && me < SHOOTOUT_ENTRIES, ms: cutMs(after, batch) }, left: QUALI_RUNS - after.entries[i].quali.length };
}
