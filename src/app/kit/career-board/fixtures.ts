/**
 * The career board kit's data: a stand-in source (CareerBoardSource) per state, built from the real ladder's series and
 * calendars so names and circuits read as they do in the game. No network.
 */
import type { CareerBoardSource } from "@/components/career/CareerBoard";
import type { CareerBoardCareer, CareerBoardPage, CareerBoardRead } from "@/lib/career/board-client";
import type { CareerBoardDetailSeason, CareerBoardRow, CareerBoardStatus } from "@/lib/career/board-payload";
import type { CareerRun } from "@/lib/career/career-state";
import { seriesOf, type CareerDisciplineId } from "@/lib/career/ladder";

export const KIT_DRIVER = { name: "Alex Kit", code: "KIT" };

const NAMES = ["Mara Lindqvist", "Tomás Herrera", "Yuki Aoyama", "Priya Raman", "Jonas Becker", "Leïla Haddad", "Sam O'Neill", "Chen Wei", "Ana Ribeiro", "Ola Nordmann"];
const STATUSES: CareerBoardStatus[] = ["active", "complete", "over"];

function rowsFor(discipline: CareerDisciplineId, count: number, opts: { from?: number; longNames?: boolean } = {}): CareerBoardRow[] {
  const series = seriesOf(discipline);
  const from = opts.from ?? 0;
  return Array.from({ length: count }, (_, k) => {
    const i = from + k;
    const top = series[Math.min(series.length - 1, Math.max(0, series.length - 1 - (i % series.length)))];
    const name = opts.longNames ? `${NAMES[i % NAMES.length]} Wolfeschlegelsteinhausenbergerdorff ${i + 1}` : `${NAMES[i % NAMES.length]}${i >= NAMES.length ? ` ${Math.floor(i / NAMES.length) + 1}` : ""}`;
    return {
      rank: i + 1 - (i === 4 ? 1 : 0),
      careerId: `kit${discipline}${i}`,
      name,
      code: name.replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase(),
      score: Math.max(1200, 410_000 - i * 23_517 + (i === 4 ? 23_517 : 0)),
      seasons: Math.max(1, 9 - Math.floor(i / 2)),
      oldSeasons: 0,
      topSeries: top.id,
      status: STATUSES[i % 3],
      updatedAt: 1_765_000_000_000 - i * 3_600_000,
    };
  });
}

function detailFor(row: CareerBoardRow, discipline: CareerDisciplineId): CareerBoardCareer {
  const ladder = seriesOf(discipline);
  const seasons: CareerBoardDetailSeason[] = Array.from({ length: Math.min(row.seasons, 4) }, (_, s) => {
    const series = ladder[Math.min(ladder.length - 1, s)];
    const circuits = series.calendar.slice(0, Math.min(series.calendar.length, 6));
    const rounds = circuits.map((trackId, k) => {
      const dnf = s === 1 && k === 2;
      const position = dnf ? 9 : 1 + ((k * 3 + s) % 6);
      return { trackId, grid: 1 + ((k + s) % 8), position, dnf, laps: 12, lapsCompleted: dnf ? 7 : 12, cleanLaps: dnf ? null : 10, incidents: dnf ? null : k % 3, mult: [21.5, 18.36, 26, 12.75][(k + s) % 4], score: dnf ? 0 : 9_000 - position * 800 };
    });
    return { seriesId: series.id, attempt: s === 2 ? 2 : 1, position: 1 + (s % 3), gridSize: Math.min(series.grid, 10), promoted: s % 3 !== 2, car: String(series.cars[0]), score: rounds.reduce((a, r) => a + r.score, 0) * 5, rounds };
  });
  return { row, detail: { seasons } };
}

const never = <T,>(): Promise<T> => new Promise<T>(() => {});
const fail = <T,>(problem: "off" | "offline" | "error"): Promise<CareerBoardRead<T>> => Promise.resolve({ ok: false, problem });

interface KitOptions {
  /** Careers on each board */
  total?: number;
  /** The player's own row: its place (1-based), or null for none */
  mePlace?: number | null;
  /** Seasons of the player's career raced under the old scoring */
  oldSeasons?: number;
  longNames?: boolean;
  /** How a drill-down answers */
  detail?: "ready" | "loading" | "error" | "gone";
}

function listSource(opts: KitOptions): CareerBoardSource {
  const total = opts.total ?? 42;
  return {
    page: async (discipline, { offset = 0, limit = 20 }) => {
      const rows = rowsFor(discipline, Math.max(0, Math.min(limit, total - offset)), { from: offset, longNames: opts.longNames });
      let me: CareerBoardRow | null = null;
      if (opts.mePlace) {
        const [base] = rowsFor(discipline, 1, { from: opts.mePlace - 1, longNames: opts.longNames });
        me = { ...base, name: KIT_DRIVER.name, code: KIT_DRIVER.code, oldSeasons: opts.oldSeasons ?? 0 };
        const at = rows.findIndex((r) => r.careerId === me!.careerId);
        if (at >= 0) rows[at] = me;
      }
      const page: CareerBoardPage = { discipline, rows, total, offset, me };
      return { ok: true, value: page };
    },
    career: (careerId) => {
      if (opts.detail === "loading") return never();
      if (opts.detail === "error") return fail("offline");
      if (opts.detail === "gone") return fail("error");
      const discipline = (["road", "historic", "formula", "sportsCar"] as const).find((d) => careerId.startsWith(`kit${d}`)) ?? "road";
      const i = Number(careerId.replace(/^kit[a-zA-Z]+/, "")) || 0;
      const [row] = rowsFor(discipline, 1, { from: i, longNames: opts.longNames });
      return Promise.resolve({ ok: true, value: detailFor(row, discipline) });
    },
  };
}

/** A career with seasons but no version 2 season (the kit only needs its discipline and a history) */
const OLD_RUN = { id: "old1", discipline: "road", history: [{ scoring: 1 }] } as unknown as CareerRun;

export interface KitState {
  label: string;
  source: CareerBoardSource;
  runs?: CareerRun[];
  driver?: typeof KIT_DRIVER | null;
}

export const KIT_STATES: Record<string, () => KitState> = {
  list: () => ({ label: "A board with the player in the first page", source: listSource({ mePlace: 3 }) }),
  pinned: () => ({ label: "The player's row pinned under the page", source: listSource({ mePlace: 37 }) }),
  mixed: () => ({ label: "A mixed career (old seasons left out) and an old-only career", source: listSource({ mePlace: 8, oldSeasons: 3 }), runs: [OLD_RUN] }),
  "not-on-board": () => ({ label: "No row for the player", source: listSource({ mePlace: null }), runs: [OLD_RUN] }),
  "no-driver": () => ({ label: "No driver name set", source: listSource({ mePlace: null }), driver: null }),
  short: () => ({ label: "A short board (no Show more)", source: listSource({ total: 5, mePlace: 2 }) }),
  "long-names": () => ({ label: "Worst-case names", source: listSource({ mePlace: 31, longNames: true }) }),
  empty: () => ({ label: "An empty board", source: listSource({ total: 0, mePlace: null }) }),
  loading: () => ({ label: "Loading", source: { page: () => never(), career: () => never() } }),
  error: () => ({ label: "An answer that couldn't be read", source: { page: () => fail("error"), career: () => fail("error") } }),
  offline: () => ({ label: "Out of reach", source: { page: () => fail("offline"), career: () => fail("offline") } }),
  closed: () => ({ label: "Switched off on the server", source: { page: () => fail("off"), career: () => fail("off") } }),
  "detail-loading": () => ({ label: "A drill-down loading (open a row)", source: listSource({ mePlace: 3, detail: "loading" }) }),
  "detail-error": () => ({ label: "A drill-down out of reach (open a row)", source: listSource({ mePlace: 3, detail: "error" }) }),
  "detail-gone": () => ({ label: "A drill-down of a removed career (open a row)", source: listSource({ mePlace: 3, detail: "gone" }) }),
};
