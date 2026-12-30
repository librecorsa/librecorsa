"use client";

/**
 * Choosing a lap for one side of the data logger: one of the player's own of this circuit, a lap off the online board
 * (one page at a time, nothing read until the tab is opened), or a lap file.
 */
import React, { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { LapConditionBadges } from "@/components/board/LapConditionBadges";
import { BoardError, BoardSkeleton, BoardTable, type BoardRow } from "@/components/board/board-table";
import { formatLapTime } from "@/components/hud/hud-format";
import { usePageHandler } from "@/components/menu/useFocusNav";
import { Button, IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons/Icon";
import { Overlay } from "@/components/ui/Overlay";
import { Segmented } from "@/components/ui/Segmented";
import { Select } from "@/components/ui/Select";
import { cx } from "@/components/ui/styles";
import { BOARD_PAGE_SIZE, fetchBoardPage, type BoardPage } from "@/lib/net/board-client";
import { anyCarForVehicle, CARS } from "@/lib/cars/car-registry";
import type { LapChoice } from "@/lib/sim/lap-analysis";
import { importLapFile } from "@/lib/sim/ghost-store";
import { OFF_BOARD_VEHICLES, type LapRecording, type LeaderboardEntry } from "@/lib/sim/lap-types";
import type { VehicleModelId } from "@/types/f1";
import { LapGlyph } from "./LapCard";
import type { Side } from "./draw";

export interface LapPickerProps {
  open: boolean;
  side: Side;
  onClose: () => void;
  trackId: string;
  /** The player's own laps of the circuit */
  own: readonly LapChoice[];
  /** The car being driven: the board's first car */
  vehicle: VehicleModelId;
  carName: (rec: Pick<LapRecording, "trackId" | "vehicle" | "mod" | "modCar">) => string;
  onPickOwn: (choice: LapChoice) => void;
  onPickBoard: (entry: LeaderboardEntry) => void;
  onPickFile: (rec: LapRecording) => void;
}

/** The cars a board may be read for: the listed ones on it in menu order, plus the one being driven */
function boardCars(vehicle: VehicleModelId): { id: VehicleModelId; label: string }[] {
  const out = new Map<VehicleModelId, string>();
  for (const c of CARS) if (!OFF_BOARD_VEHICLES.has(c.physics) && !out.has(c.physics)) out.set(c.physics, c.title);
  const own = vehicle === "f12026-car" || OFF_BOARD_VEHICLES.has(vehicle) ? undefined : anyCarForVehicle(vehicle);
  if (own && !out.has(vehicle)) out.set(vehicle, own.title);
  return [...out].map(([id, label]) => ({ id, label }));
}

export const LapPicker: React.FC<LapPickerProps> = ({ open, side, onClose, trackId, own, vehicle, carName, onPickOwn, onPickBoard, onPickFile }) => {
  const tx = useTranslations("hud.dataLogger.picker");
  const tl = useTranslations("hud.dataLogger");
  const titleId = useId();
  const [tab, setTab] = useState<"mine" | "board">(own.length ? "mine" : "board");
  const cars = boardCars(vehicle);
  const [car, setCar] = useState<VehicleModelId>(cars.some((c) => c.id === vehicle) ? vehicle : (cars[0]?.id ?? vehicle));
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [read, setRead] = useState<{ key: string; board: BoardPage | null } | null>(null);
  const [fileWrong, setFileWrong] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const key = `${trackId}|${car}|${page}|${reload}`;

  // Read only while the board's tab is shown; no name, so the page is the edge's shared copy
  useEffect(() => {
    if (!open || tab !== "board") return;
    let live = true;
    void fetchBoardPage(trackId, car, { offset: (page - 1) * BOARD_PAGE_SIZE, limit: BOARD_PAGE_SIZE })
      .catch(() => null)
      .then((board) => {
        if (live) setRead({ key, board });
      });
    return () => {
      live = false;
    };
  }, [open, tab, key]);

  const board = read?.key === key ? read.board : null;
  const loading = read?.key !== key;
  const pages = board ? Math.max(1, Math.ceil(board.total / BOARD_PAGE_SIZE)) : 1;
  const turn = (step: number) => setPage((p) => Math.max(1, Math.min(pages, p + step)));
  usePageHandler(listRef, (step) => {
    if (tab !== "board" || pages <= 1) return false;
    turn(step);
    return true;
  });

  const rows: BoardRow[] = (board?.entries ?? []).map((e, i) => ({
    key: e.id ?? `${e.code}-${e.recordedAt}`,
    rank: (board?.offset ?? 0) + i + 1,
    code: e.code,
    title: e.name,
    input: e.conditions?.input,
    assists: e.conditions?.assists,
    meta: e.conditions ? <LapConditionBadges assists={e.conditions.assists} realism={e.conditions.realism} surface={e.conditions.surface} /> : undefined,
    detail: new Date(e.recordedAt).toLocaleDateString(),
    lapMs: e.lapTimeMs,
    fastest: i === 0 && page === 1,
    sectorsMs: e.sectorTimesMs,
    action: e.id ? (
      <IconButton
        size="sm"
        variant="secondary"
        icon={<Icon name="check" />}
        aria-label={tx("use", { driver: e.name })}
        title={tx("use", { driver: e.name })}
        onClick={() => onPickBoard(e)}
      />
    ) : undefined,
  }));

  const sorted = [...own].sort((a, b) => a.recording.lapTimeMs - b.recording.lapTimeMs);
  const sourceOf = (c: LapChoice) =>
    c.lapNumber !== undefined ? tl("source.sessionLap", { lap: c.lapNumber }) : c.kind === "latest" ? tl("source.latest") : c.kind === "session" ? tl("source.session") : tl("source.best");

  return (
    <Overlay
      open={open}
      onDismiss={onClose}
      aria-labelledby={titleId}
      initialFocus={["[data-nav-default]", "[data-picker-close]"]}
      layerClassName="p-4 phone:p-2"
      navOptions={{ onPrevTab: () => setTab("mine"), onNextTab: () => setTab("board") }}
      className="lc-glass flex max-h-full w-full max-w-[760px] flex-col overflow-hidden rounded-lc-sheet text-lc-chalk shadow-lc-sheet [backdrop-filter:none]"
    >
      <header className="flex items-center justify-between gap-3 border-b border-lc-line px-4 py-3">
        <h2 id={titleId} className="lc-h3 m-0 flex min-w-0 items-center gap-2">
          <LapGlyph side={side} />
          <span className="truncate">{side === "a" ? tx("titleA") : tx("titleB")}</span>
        </h2>
        <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tx("close")} data-picker-close="" onClick={onClose} />
      </header>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
        <Segmented
          aria-label={tx("from")}
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { id: "mine", label: tx("mine") },
            { id: "board", label: tx("board") },
          ]}
        />
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            void importLapFile(file)
              .catch(() => null)
              .then((rec) => {
                if (rec && rec.trackId === trackId) {
                  setFileWrong(false);
                  onPickFile(rec);
                } else setFileWrong(true);
              });
          }}
        />
        <Button size="sm" variant="ghost" icon={<Icon name="importFile" />} onClick={() => fileRef.current?.click()}>
          {tx("file")}
        </Button>
      </div>
      {fileWrong ? (
        <p role="alert" className="m-0 px-4 pt-2 text-lc-ui-sm text-lc-loss">
          {tx("fileWrong")}
        </p>
      ) : null}
      <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain px-4 py-3">
        {tab === "mine" ? (
          sorted.length === 0 ? (
            <p className="m-0 py-3 text-lc-ui text-lc-fog">{tx("noMine")}</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {sorted.map((c, i) => (
                <li key={c.id}>
                  <button
                    type="button"
                    data-nav-default={i === 0 ? "" : undefined}
                    onClick={() => onPickOwn(c)}
                    className={cx(
                      "group flex w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-lc-nub border border-lc-line bg-lc-carbon/80 px-3 py-2 text-start outline-none",
                      "hover:border-lc-keyline focus:border-transparent focus:bg-lc-volt focus:text-lc-void",
                    )}
                  >
                    <span className="lc-data text-lc-tile" dir="ltr">
                      {formatLapTime(c.recording.lapTimeMs)}
                    </span>
                    <span className="min-w-0 flex-1 truncate text-lc-ui-sm">
                      {carName(c.recording)}
                      <span className="block text-lc-micro opacity-70">
                        {sourceOf(c)} · {new Date(c.recording.recordedAt).toLocaleDateString()}
                        {c.valid ? "" : ` · ${tx("notCounted")}`}
                      </span>
                    </span>
                    {c.recording.conditions ? (
                      <LapConditionBadges assists={c.recording.conditions.assists} realism={c.recording.conditions.realism} surface={c.recording.conditions.surface} />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )
        ) : (
          <>
            <Select
              aria-label={tx("car")}
              className="w-72 max-w-full"
              value={car}
              onChange={(v) => {
                setCar(v);
                setPage(1);
              }}
              options={cars}
            />
            {loading && !board ? (
              <BoardSkeleton label={tl("loading")} named />
            ) : !board ? (
              <BoardError onRetry={() => setReload((n) => n + 1)}>{tx("boardFailed")}</BoardError>
            ) : rows.length === 0 ? (
              <p className="m-0 py-3 text-lc-ui text-lc-fog">{tx("empty")}</p>
            ) : (
              <>
                <BoardTable label={tx("board")} rows={rows} legend={false} showBadges={false} revealMine={false} />
                {pages > 1 ? (
                  <nav aria-label={tx("pages")} className="flex items-center justify-center gap-3">
                    <IconButton size="sm" variant="secondary" icon={<Icon name="previous" />} aria-label={tx("previousPage")} aria-disabled={page <= 1 || undefined} onClick={() => turn(-1)} />
                    <span className="lc-mono text-lc-ui-sm text-lc-fog" aria-live="polite" dir="ltr">
                      {page} / {pages}
                    </span>
                    <IconButton size="sm" variant="secondary" icon={<Icon name="next" />} aria-label={tx("nextPage")} aria-disabled={page >= pages || undefined} onClick={() => turn(1)} />
                  </nav>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </Overlay>
  );
};
