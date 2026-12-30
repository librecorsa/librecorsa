/**
 * What the television graphics of a shootout show (hud/HillBroadcast.tsx) while one run is on the hill: on Sunday's
 * screen, and over the run of the car ahead while the player waits at the start.
 */
import { carTitle } from "@/components/career/career-ui";
import type { HillAirLeader, HillBroadcast } from "@/components/hud/HillBroadcast";
import type { HillBatchId } from "@/lib/hillclimb/batches";
import { runMs, type HillRun } from "@/lib/hillclimb/pace";
import { PLAYER_ID, shootout, type HillRow, type HillWeekend } from "@/lib/hillclimb/weekend";
import { timingRows, type HillTx, type HillWho, type TimingRow } from "./hill-ui";

type Air = Pick<React.ComponentProps<typeof HillBroadcast>, "title" | "batch" | "count" | "rows" | "runner" | "leader" | "gates" | "lead" | "best">;

/** The shootout's order with the first `n` home: those in their places, then those still to go, with their qualifying */
export function shootoutRows(o: { table: readonly HillRow[]; order: readonly HillRow[]; n: number; running: boolean; who: (id: string) => HillWho; tx: HillTx }): TimingRow[] {
  const { table, order, n, running, who, tx } = o;
  return [
    ...timingRows(table, who, tx),
    ...order.slice(n).map((r, k) => ({ id: r.id, who: who(r.id), detail: r.car ? carTitle(r.car) : "", place: null, ms: r.ms, gapMs: null, waiting: true, live: running && k === 0, regular: r.regular })),
  ];
}

export const gateLabels = (names: readonly [string | null, string | null], tx: HillTx): [string, string, string] => [names[0] ?? tx("gate", { n: 1 }), names[1] ?? tx("gate", { n: 2 }), tx("finish")];

/** The graphics with `n` cars home and the next one `step` gates up the hill */
export function shootoutAir(o: {
  weekend: HillWeekend;
  batch: HillBatchId;
  order: readonly HillRow[];
  n: number;
  run: HillRun | null;
  step: number;
  /** It has stopped on the way */
  out: boolean;
  filmed: boolean;
  gateNames: readonly [string | null, string | null];
  who: (id: string) => HillWho;
  tx: HillTx;
}): Air {
  const { weekend, batch, order, n, run, who, tx } = o;
  const table = shootout(weekend, batch, n);
  const lead = table.find((r) => r.ms !== null) ?? null;
  const quickest = (at: (r: HillRow) => number | null): number | null => {
    const all = table.map(at).filter((x): x is number => x !== null);
    return all.length ? Math.min(...all) : null;
  };
  const row = order[n];
  const ms = runMs(run);
  return {
    title: tx("shootout"),
    batch: tx(`batch.${batch}`),
    count: tx("runsDone", { done: n + 1, of: order.length }),
    rows: shootoutRows({ table, order, n, running: true, who, tx }),
    runner: {
      who: who(row.id),
      car: row.car ? carTitle(row.car) : "",
      run,
      step: o.step,
      out: o.out,
      filmed: o.filmed,
      place: ms === null ? null : 1 + table.filter((r) => r.ms !== null && r.ms < ms).length,
    },
    gates: gateLabels(o.gateNames, tx),
    lead: lead ? { name: who(lead.id).name, ms: lead.ms! } : null,
    best: [quickest((r) => r.run?.splits[0] ?? null), quickest((r) => r.run?.splits[1] ?? null), quickest((r) => r.ms)],
  };
}

/** The graphics over the leader's spot, `n` cars home: the player, their time and how it stands */
export function leaderAir(o: { weekend: HillWeekend; batch: HillBatchId; order: readonly HillRow[]; n: number; mood: HillAirLeader["mood"]; who: (id: string) => HillWho; tx: HillTx }): Air {
  const { weekend, batch, order, n, who, tx } = o;
  const table = shootout(weekend, batch, n);
  const mine = table.find((r) => r.id === PLAYER_ID)!;
  return {
    title: tx("shootout"),
    batch: tx(`batch.${batch}`),
    count: tx("runsDone", { done: n, of: order.length }),
    rows: shootoutRows({ table, order, n, running: false, who, tx }),
    runner: null,
    leader: { who: who(PLAYER_ID), car: mine.car ? carTitle(mine.car) : "", mood: o.mood, ms: mine.ms!, place: mine.place, final: n === order.length, gapMs: mine.ms! - table[0].ms! },
    gates: [],
    lead: null,
    best: [],
  };
}
