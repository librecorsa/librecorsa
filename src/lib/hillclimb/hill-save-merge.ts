/**
 * Two devices' hill climb saves made one (account/save-model.ts): reads only what it needs of the text, so the account
 * code takes none of the game with it.
 *
 *  - The weekend under way: the copy last changed, unless either side has ended it. A copy that only wrote off a run the
 *    other side was driving gives way to the side that drove it
 *  - Finished weekends, trophies: every one either side has
 *  - Records: the quicker of the two
 */
export const HILL_STORAGE_KEY = "librecorsa.hillclimb";

/** Finished weekends, trophies and ended ids kept: the save stays small in the account's document */
export const HILL_KEPT = { past: 30, trophies: 200, ended: 60 } as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((x): x is Obj => isObj(x) && typeof x.id === "string") : []);
const at = (x: Obj): number => (typeof x.at === "number" ? x.at : 0);

function read(text: string): Obj | null {
  try {
    const v: unknown = JSON.parse(text);
    return isObj(v) && typeof v.v === "number" ? v : null;
  } catch {
    return null;
  }
}

/** Every entry of both lists once, newest first, at most `kept` */
const union = (a: unknown, b: unknown, kept: number): Obj[] => {
  const byId = new Map<string, Obj>();
  for (const x of [...list(a), ...list(b)]) if (!byId.has(x.id as string)) byId.set(x.id as string, x);
  return [...byId.values()].sort((x, y) => at(y) - at(x) || (x.id as string).localeCompare(y.id as string)).slice(0, kept);
};

type Records = Record<string, Record<string, { ms: number }>>;

function quickest(a: unknown, b: unknown): Records {
  const out: Records = {};
  for (const side of [a, b]) {
    if (!isObj(side)) continue;
    for (const [track, byBatch] of Object.entries(side)) {
      if (!isObj(byBatch)) continue;
      const mine = (out[track] ??= {});
      for (const [batch, rec] of Object.entries(byBatch)) {
        if (!isObj(rec) || typeof rec.ms !== "number") continue;
        if (!mine[batch] || rec.ms < mine[batch].ms) mine[batch] = rec as { ms: number };
      }
    }
  }
  return out;
}

/** Of one weekend's two copies, the later first: the one to go on with */
function goesOn(late: Obj | undefined, early: Obj | undefined): Obj | null {
  if (!late || !early || late.id !== early.id || typeof late.settled !== "number") return late ?? null;
  return typeof early.settled !== "number" && Number(early.updatedAt ?? 0) > late.settled ? early : late;
}

export function combineHillclimb(cloud: string, local: string): string {
  const c = read(cloud);
  const l = read(local);
  if (!c || !l) return c ? cloud : local;
  // A later build's save is not this one's to take apart: the newer format stays whole
  if (c.v !== l.v) return (c.v as number) > (l.v as number) ? cloud : local;
  const ended = [...new Set([...(Array.isArray(c.ended) ? c.ended : []), ...(Array.isArray(l.ended) ? l.ended : [])])]
    .filter((x): x is string => typeof x === "string")
    .sort()
    .slice(-HILL_KEPT.ended);
  const open = [c.weekend, l.weekend]
    .filter((w): w is Obj => isObj(w) && typeof w.id === "string" && !ended.includes(w.id))
    .sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
  return JSON.stringify({
    v: c.v,
    weekend: goesOn(open[0], open[1]),
    past: union(c.past, l.past, HILL_KEPT.past),
    trophies: union(c.trophies, l.trophies, HILL_KEPT.trophies),
    records: quickest(c.records, l.records),
    ended,
  });
}

/** The save holds something the player did */
export function hasHillclimb(text: string): boolean {
  const v = read(text);
  return !!v && (isObj(v.weekend) || list(v.past).length > 0 || list(v.trophies).length > 0 || (isObj(v.records) && Object.keys(v.records).length > 0));
}
