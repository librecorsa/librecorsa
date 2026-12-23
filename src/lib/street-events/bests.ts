/**
 * The player's bests in a free-roam map's speed traps and sprints, per event and car: one small versioned entry in this
 * browser's storage (`librecorsa.streetBests`). Nothing of it is sent anywhere.
 */
export const STREET_BESTS_KEY = "librecorsa.streetBests";

/** A sprint whose route has changed length by more than this is another sprint: its old bests don't count (m) */
const SAME_ROUTE_M = 3;

export interface SprintBest {
  timeS: number;
  /** Its split times, in the order of the sprint's `splits` (s) */
  splits: number[];
}

/** As stored: event id -> car id -> km/h, or the route's length (m), the time and the split times (s) */
interface Stored {
  v: 1;
  traps: Record<string, Record<string, number>>;
  sprints: Record<string, Record<string, number[]>>;
}

type Store = Pick<Storage, "getItem" | "setItem">;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isPositive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** What the text holds that this version understands: an entry it cannot read is left out, never the others with it */
function read(text: string | null): Stored {
  const out: Stored = { v: 1, traps: {}, sprints: {} };
  let raw: unknown = null;
  try {
    raw = JSON.parse(text ?? "null");
  } catch {
    // Not ours to read: start again
  }
  if (!isRecord(raw) || raw.v !== 1) return out;
  const take = <T>(from: unknown, to: Record<string, Record<string, T>>, fits: (v: unknown) => v is T) => {
    if (!isRecord(from)) return;
    for (const [id, cars] of Object.entries(from)) {
      if (!isRecord(cars)) continue;
      const kept = Object.entries(cars).filter((e): e is [string, T] => fits(e[1]));
      if (kept.length > 0) to[id] = Object.fromEntries(kept);
    }
  };
  take(raw.traps, out.traps, isPositive);
  take(raw.sprints, out.sprints, (v): v is number[] => Array.isArray(v) && v.length >= 2 && v.every(isPositive));
  return out;
}

const round = (v: number, by: number): number => Math.round(v * by) / by;

/** A trap's speed as kept and shown: to 0.1 km/h */
export const trapKmh = (kmh: number): number => round(kmh, 10);
/** A sprint's time as kept and shown: to the millisecond */
export const sprintS = (timeS: number): number => round(timeS, 1000);

export class StreetBests {
  constructor(private readonly store: Store | null) {}

  trap(id: string, carId: string): number | null {
    return this.stored().traps[id]?.[carId] ?? null;
  }

  sprint(id: string, carId: string, lengthM: number): SprintBest | null {
    const kept = this.stored().sprints[id]?.[carId];
    if (!kept || Math.abs(kept[0] - lengthM) > SAME_ROUTE_M) return null;
    return { timeS: kept[1], splits: kept.slice(2) };
  }

  /** Keeps the speed if it is the car's best there; whether it is */
  offerTrap(id: string, carId: string, kmh: number): boolean {
    const speed = trapKmh(kmh);
    const all = this.stored();
    if (speed <= (all.traps[id]?.[carId] ?? 0)) return false;
    (all.traps[id] ??= {})[carId] = speed;
    this.write(all);
    return true;
  }

  /** Keeps the run if it is the car's best there; whether it is */
  offerSprint(id: string, carId: string, lengthM: number, run: SprintBest): boolean {
    const best = this.sprint(id, carId, lengthM);
    const timeS = sprintS(run.timeS);
    if (best && timeS >= best.timeS) return false;
    const all = this.stored();
    (all.sprints[id] ??= {})[carId] = [round(lengthM, 10), timeS, ...run.splits.map(sprintS)];
    this.write(all);
    return true;
  }

  // Read again each time: another tab, or the settings' reset, may have changed it since
  private stored(): Stored {
    try {
      return read(this.store?.getItem(STREET_BESTS_KEY) ?? null);
    } catch {
      return read(null);
    }
  }

  private write(all: Stored): void {
    try {
      this.store?.setItem(STREET_BESTS_KEY, JSON.stringify(all));
    } catch {
      // Storage full or off: the best stands for this visit's notice only
    }
  }
}
