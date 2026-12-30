"use client";

/*
 * The hot lap's target: one lap to beat and how far off it is (src/lib/net/hot-lap-ladder.ts), in the time trial
 * panel's style, with a few seconds' word when it is beaten.
 *
 * A leaf of the HUD with plain props, so the frame-by-frame renders pass it by. It reads the board as little as it can:
 * where the lap board is on screen, what that read; elsewhere the board as anyone reads it (kept by the browser and the
 * edge), once per circuit, car and weather, and by name only when a posted lap, or one the board is known to hold, is
 * beyond the rows of that read. Nothing on a timer, nothing per lap.
 */
import React, { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslations } from "use-intl/react";
import type { VehicleModelId } from "@/types/f1";
import type { SimRealism } from "@/lib/sim/sim-realism";
import { ASSIST_PRESETS, lapBoardClass, lapGoesOnBoards, lapPhysicsVersion } from "@/lib/sim/lap-types";
import { loadBestLap, subscribeBestLaps } from "@/lib/sim/ghost-store";
import { ownPaceFor, PROFILE_RACING_LINE } from "@/lib/sim/own-pace";
import { ACTIVE_TRACK_ID, getTrackData, planCheckFor, racingLineFor } from "@/lib/track-data";
import { driverNameKey, fetchBoardPage, type BoardFilter } from "@/lib/net/board-client";
import { loadBoardBest } from "@/lib/net/leaderboard";
import { beatsTarget, coversPlaceAbove, hotLapTarget, ladderBoard, withPostedLap, type HotLapTarget } from "@/lib/net/hot-lap-ladder";
import { formatDelta, formatLapTime, HUD_BEST, HUD_GAIN, HUD_GLASS, HUD_LBL } from "./hud-format";
import { BOARD_LAP_EVENT, type BoardLap, type BoardLapDetail } from "./board-data";
import { boardRead, boardReadKey, keepBoardRead, subscribeBoardReads } from "./board-reads";
import { skinCss, SkinPanel, useHudSkin } from "./styles/third-party-skin";

export interface HotLapProps {
  trackId: string;
  vehicle: VehicleModelId;
  /** A mod car's laps go on no board (lap-types.ts `lapModCar`): its target is its own best */
  modCar: string | null;
  driverName: string;
  realism: SimRealism;
  /** The racing line is wet: the board's wet laps and the player's own wet ones are the comparable ones */
  wet: boolean;
}

/** A read of the board this recent is used as it is (ms), as the lap board's */
const BOARD_TTL_MS = 4 * 60_000;
/** A board page holds this many rows at most: enough to find most players without asking by name */
const ROWS = 100;
/** How long the word on a beaten target stays up (ms) */
const BEATEN_MS = 6000;
/** An AI lap worked out from its own pace (no checked one here) is this much slower than the pace's plain sum */
const PACE_TO_LAP = 1.02;

interface Best {
  own: number | null;
  boardPace: number | null;
}
const NONE: Best = { own: null, boardPace: null };

const least = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.min(a, b));

/** The session's laps by what makes them comparable, kept while the HUD hides and comes back */
const sessionBests = new Map<string, Best>();
/** Reads under way, so a remount asks no second time */
const reading = new Set<string>();

/** The player's best saved laps of the kind that compares with a lap driven now, any assists (the open board mixes them) */
async function savedBest(trackId: string, vehicle: VehicleModelId, physics: number, realism: SimRealism, wet: boolean, modCar: string | null): Promise<Best> {
  const laps = await Promise.all(
    ASSIST_PRESETS.map((assists) => loadBestLap(trackId, vehicle, lapBoardClass({ physicsVersion: physics, assists, realism, surface: wet ? "wet" : "dry", compound: "soft" }), modCar)),
  );
  return laps.reduce<Best>((best, lap) => (lap ? { own: least(best.own, lap.lapTimeMs), boardPace: lapGoesOnBoards(lap) ? least(best.boardPace, lap.lapTimeMs) : best.boardPace } : best), NONE);
}

/** Whether this browser has put a lap of this kind on the board (`saveBoardBest`): then the player is on it */
function postedHere(trackId: string, vehicle: VehicleModelId, physics: number, realism: SimRealism, wet: boolean): boolean {
  return ASSIST_PRESETS.some((assists) =>
    // A dry board takes wet laps too
    (wet ? (["wet"] as const) : (["dry", "wet"] as const)).some(
      (surface) => loadBoardBest(`${trackId}|${vehicle}|${lapBoardClass({ physicsVersion: physics, assists, realism, surface, compound: "soft" })}`) !== null,
    ),
  );
}

/** The AI's lap in this car here (ms): the checked lap of its plan, else its own pace round the line. Null: neither */
function aiLapMs(trackId: string, vehicle: VehicleModelId): number | null {
  if (trackId !== ACTIVE_TRACK_ID) return null;
  try {
    const line = racingLineFor(PROFILE_RACING_LINE[vehicle], vehicle);
    const plan = planCheckFor(vehicle, line);
    if (plan?.ok) return Math.round(plan.physicsLapS * 1000);
    const pace = ownPaceFor(getTrackData(), vehicle, line);
    if (!pace) return null;
    let s = 0;
    for (const v of pace.expected) s += pace.ds / Math.max(5, v);
    return Math.round(s * PACE_TO_LAP * 1000);
  } catch {
    // A circuit whose plan can't be worked out has no AI lap to offer
    return null;
  }
}

export const HotLapPanel = memo(function HotLapPanel({ trackId, vehicle, modCar, driverName, realism, wet, shared }: HotLapProps & { /** The lap board is on screen: it reads the open board */ shared: boolean }) {
  const tx = useTranslations("hud.hotLap");
  const tc = useTranslations("hud.timingPanels.challenge");
  const tw = useTranslations("board.conditions");
  const skin = useHudSkin();
  const physics = lapPhysicsVersion(vehicle, trackId);
  const name = driverName.trim();
  const myKey = driverNameKey(name);
  const kind = `${trackId}|${vehicle}|${modCar ?? ""}|${physics}|${realism}|${wet ? "wet" : "dry"}`;
  // A mod car's laps go on no board
  const boardWanted = modCar === null;
  // The lap board reads the open Full board (every surface): a wet target needs the wet laps, and another realism its
  // own board, read here
  const widget = shared && !wet && realism === "full";
  const storeKey = widget ? boardReadKey(trackId, vehicle, physics, realism, name) : `hot|${kind}|${myKey}`;
  const read = useSyncExternalStore(subscribeBoardReads, () => boardRead(storeKey), () => null);
  const filter: BoardFilter = useMemo(() => ({ realism, ...(wet ? { surface: "wet" as const } : {}) }), [realism, wet]);

  // The player's own laps: the saved ones, then this session's
  const [saved, setSaved] = useState<{ kind: string; best: Best } | null>(null);
  useEffect(() => {
    let live = true;
    const load = () =>
      void savedBest(trackId, vehicle, physics, realism, wet, modCar).then((best) => {
        if (live) setSaved({ kind, best });
      });
    load();
    const unsubscribe = subscribeBestLaps(load);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [kind, trackId, vehicle, physics, realism, wet, modCar]);

  // Read the board once, where the lap board doesn't
  useEffect(() => {
    if (!boardWanted || widget) return;
    const known = boardRead(storeKey);
    if ((known && Date.now() - known.at < BOARD_TTL_MS) || reading.has(storeKey)) return;
    reading.add(storeKey);
    void (async () => {
      let page = await fetchBoardPage(trackId, vehicle, { physics, filter, limit: ROWS }).catch(() => null);
      // On the board, past the rows read: asked for by name, once
      if (page && myKey && !ladderBoard(page, myKey).me && page.total > page.entries.length && postedHere(trackId, vehicle, physics, realism, wet))
        page = (await fetchBoardPage(trackId, vehicle, { physics, filter, name, limit: 1, near: 1 }).catch(() => null)) ?? page;
      reading.delete(storeKey);
      keepBoardRead(storeKey, { at: Date.now(), page, totals: null });
    })();
  }, [boardWanted, widget, storeKey, trackId, vehicle, physics, realism, wet, filter, name, myKey]);

  // The place a posted lap just took, until the board is read again
  const [posted, setPosted] = useState<{ kind: string; rank: number; ms: number } | null>(null);
  const [, setLapSeq] = useState(0);
  const [beaten, setBeaten] = useState<{ text: string; seq: number } | null>(null);

  const board = useMemo(() => {
    if (!boardWanted || !read?.page) return null;
    const b = ladderBoard(read.page, myKey);
    // (a posted lap's place is the open board's: not a wet board's)
    return posted && posted.kind === kind && !wet ? withPostedLap(b, posted.rank, posted.ms) : b;
  }, [boardWanted, read, myKey, posted, kind, wet]);

  const best = saved?.kind === kind ? saved.best : null;
  const session = sessionBests.get(kind) ?? NONE;
  const own = least(best?.own ?? null, session.own);
  const boardPace = least(best?.boardPace ?? null, session.boardPace);
  const needsAi = !board?.me && own === null && !wet && modCar === null && realism === "full";
  const aiMs = useMemo(() => (needsAi ? aiLapMs(trackId, vehicle) : null), [needsAi, trackId, vehicle]);
  // Nothing until the player's laps and the board (or its failure) are in: a target that then changes would mislead
  const ready = best !== null && (!boardWanted || read !== null);
  const target: HotLapTarget | null = ready ? hotLapTarget({ board, boardPaceMs: boardPace, ownMs: own, aiMs }) : null;

  // What a lap's end needs, as of the last render
  const now = useRef({ target, kind, widget, wet, board });
  now.current = { target, kind, widget, wet, board };
  useEffect(() => {
    const mine = (lap: BoardLap) => lap.trackId === trackId && lap.vehicle === vehicle && lap.modCar === modCar && lap.realism === realism && lap.physics === physics;
    const onLap = (e: Event) => {
      const detail = (e as CustomEvent<BoardLapDetail>).detail;
      if (!detail || !mine(detail.lap)) return;
      const { lap } = detail;
      const current = now.current;
      if (detail.kind === "result") {
        setPosted({ kind: current.kind, rank: detail.rank, ms: lap.ms });
        // The lap board reads its own; here a new place beyond the rows read is asked for by name, once
        if (boardWanted && !current.widget && myKey && (current.wet || !current.board || !coversPlaceAbove(current.board, detail.rank))) {
          void fetchBoardPage(trackId, vehicle, { physics, filter, name, limit: 1, near: 1 })
            .then((page) => {
              if (page) keepBoardRead(storeKey, { at: Date.now(), page, totals: null });
            })
            .catch(() => {});
        }
        return;
      }
      const surfaceKind = `${trackId}|${vehicle}|${modCar ?? ""}|${physics}|${realism}|${lap.wet ? "wet" : "dry"}`;
      const was = sessionBests.get(surfaceKind) ?? NONE;
      sessionBests.set(surfaceKind, { own: least(was.own, lap.ms), boardPace: lap.onBoards ? least(was.boardPace, lap.ms) : was.boardPace });
      setLapSeq((n) => n + 1);
      const aim = current.target;
      if (aim && surfaceKind === current.kind && beatsTarget(aim, lap)) {
        const text = aim.kind === "place" ? tx("beatName", { name: `\u2068${aim.name}\u2069` }) : aim.kind === "ai" ? tx("beatAi") : tx("newBest");
        setBeaten((b) => ({ text, seq: (b?.seq ?? 0) + 1 }));
      }
    };
    window.addEventListener(BOARD_LAP_EVENT, onLap);
    return () => window.removeEventListener(BOARD_LAP_EVENT, onLap);
  }, [trackId, vehicle, modCar, realism, physics, boardWanted, myKey, name, filter, storeKey, tx]);

  useEffect(() => {
    if (!beaten) return;
    const id = window.setTimeout(() => setBeaten(null), BEATEN_MS);
    return () => window.clearTimeout(id);
  }, [beaten]);

  if (!target) return null;

  const lbl = skin ? `text-[9px] font-bold tracking-[0.08em] uppercase ${skinCss.inkDim}` : HUD_LBL;
  const column = (label: string, time: number | null, color?: string, end?: boolean) => (
    <div className={end ? "text-end" : undefined}>
      <div className={lbl}>{wet ? `${label} · ${tw("wet")}` : label}</div>
      <div className={`lc-data text-[15px] ${skin ? skinCss.ink : "text-lc-chalk"}`} style={color ? { color } : undefined}>
        {formatLapTime(time)}
      </div>
    </div>
  );
  const two = target.kind === "place" || target.kind === "ai";
  const content = (
    <>
      <div className="flex items-start justify-between gap-2">
        {column(tc("yourBest"), target.mineMs)}
        {two ? column(target.kind === "ai" ? tx("aiLap") : tx("target"), target.ms, HUD_BEST, true) : null}
      </div>
      <div
        role="status"
        className={`lc-data mt-2 flex items-baseline justify-between gap-2 border-t pt-2 text-[12px] ${skin ? `${skinCss.divider} ${skinCss.inkSoft}` : "border-lc-line text-lc-fog"}`}
      >
        {beaten ? (
          <span className="min-w-0 font-bold" style={{ color: HUD_GAIN }}>
            {beaten.text}
          </span>
        ) : target.kind === "place" ? (
          <>
            {/* The place and the driver to beat, then how far off their lap the player's best is */}
            <span className="min-w-0 truncate">
              {tx("place", { pos: target.pos })} · <bdi>{target.name}</bdi>
            </span>
            {target.mineMs !== null ? (
              <span className="shrink-0" dir="ltr">
                {formatDelta((target.mineMs - target.ms) / 1000)}
              </span>
            ) : null}
          </>
        ) : (
          <span className="min-w-0">{target.kind === "first" ? tx("first") : target.kind === "ai" ? tx("beatTheAi") : tx("beatYours")}</span>
        )}
      </div>
    </>
  );
  const label = tx("title");
  return skin ? (
    <SkinPanel cut="sm" className="pointer-events-auto w-[256px]" innerClassName="px-3.5 py-3">
      <section aria-label={label} data-hud-hot-lap="">
        {content}
      </section>
    </SkinPanel>
  ) : (
    <section aria-label={label} data-hud-hot-lap="" className={`pointer-events-auto w-[256px] rounded-lc-card px-3.5 py-3 ${HUD_GLASS}`}>
      {content}
    </section>
  );
});
