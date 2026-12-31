"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { anyCarById, anyCarForVehicle, type CarDefinition, type CarId } from "@/lib/cars/car-registry";
import { carBoardTag } from "@/lib/cars/board-tag";
import { isVehicleModelId, type VehicleModelId } from "@/types/f1";
import { TRACKS, getTrackInfo, venueHeroUrl, venueOf } from "@/lib/track-registry";
import { withBasePath } from "@/lib/base-path";
import { driverNameKey, type RemoteBoard } from "@/lib/net/leaderboard";
import { fetchTrialSpread } from "@/lib/net/series-client";
import { nextTarget, type LapSpread } from "@/lib/net/trial-targets";
import { currentBoardBase } from "@/lib/sim/lap-types";
import { isPermanentChallenge, timeLeftLabel, type TimeTrialEvent } from "@/lib/net/weekly-challenge";
import { trialEventById } from "@/lib/net/qualifying-events";
import { CarThumb } from "@/components/menu/CarThumb";
import { TrackOutline, useCircuitOutline } from "@/components/menu/circuit-outline";
import { HallOfFame } from "@/components/board/HallOfFame";
import { DriverProfileModal } from "@/components/board/DriverProfileModal";
import { BoardKindNote } from "@/components/board/BoardKindNote";
import { Clipped } from "@/components/board/Clipped";
import { formatLapTime } from "@/components/hud/hud-format";
import { Button, Card, Modal, Skeleton, TextField } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Segmented } from "@/components/ui/Segmented";
import { cx, MOTION } from "@/components/ui/styles";
import { formatCount, pinOwnRow } from "@/lib/net/board-client";
import { sanitizeDriverName } from "@/lib/settings/player-settings";
import { TargetScale } from "./TargetScale";
import { TrialBoardModal, trialKind } from "./TrialBoardModal";

export interface ChallengeTrialItem {
  event: TimeTrialEvent;
  trackName: string;
  carTitle: string;
  /** This copy of the game has this trial's circuit and car */
  available: boolean;
  /**
   * Reads this trial's board of base revision `version` (lap-types.ts `BoardChoice`; `physics`: the car's revision, where it is
   * not that board's newest) with the player's place on it;
   * null when it can't be read
   */
  loadBoard: (version: number, physics?: number) => Promise<RemoteBoard | null>;
  /** Sets the game up to this trial's rules and goes out on track */
  onDrive: () => void;
}

export interface ChallengePanelProps {
  /** The open time trials: the week's (Race cars, Classics, Special stage), then the Middle Gear Lap Board */
  trials: readonly ChallengeTrialItem[];
  /** Changes when a board may have changed (a lap went up) */
  boardVersion: number;
  driverName: string;
  /** True while the player still only has an auto-generated default name */
  driverNameGenerated?: boolean;
  /** Claims / updates the driver name (returns an error string if rejected, or null on success) */
  onRenameDriver?: (name: string) => Promise<string | null>;
  /** Explicitly keeps the current auto-generated name so the prompt does not repeat */
  onConfirmDriverName?: () => void;
  /** Jumps to a record's board in the Lap Times panel when tapped in the FL popover / Hall of Fame */
  onOpenBoard?: (trackId: string, vehicle: VehicleModelId) => void;
}

const formatCircuitName = (id: string): string => {
  const t = TRACKS.find((x) => x.id === id);
  if (!t) return id.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  const layouts = venueOf(id)?.layouts.length ?? 1;
  return layouts > 1 && t.layout ? `${t.name} · ${t.layout}` : t.name;
};

/** The car a trial names, by its board's id (Middle Gear names its car another way) */
const trialCarOf = (eventId: string): string | undefined => trialEventById(eventId)?.car;

const formatCarName = (vehicle: string, eventId?: string): string => {
  const namedCar = eventId ? trialCarOf(eventId) : undefined;
  if (namedCar) {
    const title = anyCarById(namedCar as CarId)?.title;
    if (title) return title;
  }
  if (isVehicleModelId(vehicle)) {
    return anyCarForVehicle(vehicle)?.title ?? carBoardTag(vehicle).label;
  }
  return vehicle;
};

const resolveTrialCar = (event: TimeTrialEvent): CarDefinition | undefined => {
  if (event.car) {
    const byId = anyCarById(event.car as CarId);
    if (byId) return byId;
  }
  return anyCarForVehicle(event.vehicle);
};

/** A trial's board and the spread of its laps, as the rows and the side board show them */
interface TrialTimes {
  board: RemoteBoard | null;
  spread: LapSpread | null;
}

/** Every trial's times, read when the screen opens and when a lap goes up; undefined while a trial's are read the first time */
function useTrialTimes(trials: readonly ChallengeTrialItem[], boardVersion: number): Readonly<Record<string, TrialTimes>> {
  const [times, setTimes] = useState<Readonly<Record<string, TrialTimes>>>({});
  useEffect(() => {
    let live = true;
    for (const { event, loadBoard } of trials) {
      void Promise.all([
        loadBoard(currentBoardBase(event.trackId)).catch(() => null),
        // Middle Gear has no target times
        isPermanentChallenge(event) ? null : fetchTrialSpread(event.id).catch(() => null),
      ]).then(([board, spread]) => {
        // (a read that failed keeps what is up)
        if (live) setTimes((prev) => ({ ...prev, [event.id]: { board: board ?? prev[event.id]?.board ?? null, spread: spread?.spread ?? prev[event.id]?.spread ?? null } }));
      });
    }
    return () => {
      live = false;
    };
  }, [trials, boardVersion]);
  return times;
}

const mono = (chunks: React.ReactNode) => <b className="lc-mono font-bold text-lc-chalk">{chunks}</b>;
const quiet = (chunks: React.ReactNode) => <span className="text-lc-slate">{chunks}</span>;

/** The player's lap on a trial's board and their place, or that they have none yet */
const YourTime: React.FC<{ board: RemoteBoard | null; className?: string }> = ({ board, className }) => {
  const tx = useTranslations("menu.challenge");
  const me = board?.me;
  return (
    <span className={cx("text-lc-ui-sm text-lc-chalk", className)}>
      {me && board
        ? tx.rich("yourTime", { time: formatLapTime(me.entry.lapTimeMs), rank: formatCount(me.rank), total: formatCount(board.total), b: mono, s: quiet })
        : tx("noTimeYet")}
    </span>
  );
};

/** Out on the trial, or why this copy of the game can't */
const DriveButton: React.FC<{ trial: ChallengeTrialItem; primary: boolean; onDrive: () => void; className?: string }> = ({ trial, primary, onDrive, className }) => {
  const tx = useTranslations("menu.challenge");
  return (
    <Button variant={primary && trial.available ? "primary" : "secondary"} className={className} disabledReason={trial.available ? undefined : tx("unavailable")} onClick={onDrive}>
      {tx("driveShort")}
    </Button>
  );
};

interface TrialRowProps {
  trial: ChallengeTrialItem;
  times: TrialTimes | undefined;
  selected: boolean;
  onSelect: () => void;
  onDrive: () => void;
  onBoard: () => void;
}

/**
 * One of the week's trials: its circuit and car, the target times with the player's lap among everybody's, and what is
 * missing to the next one. In a narrow panel (a phone) a card with the photo behind it, without the scale
 */
const TrialRow: React.FC<TrialRowProps> = ({ trial, times, selected, onSelect, onDrive, onBoard }) => {
  const tx = useTranslations("menu.challenge");
  const { event } = trial;
  const car = resolveTrialCar(event);
  const venue = venueOf(event.trackId);
  const [photoFailed, setPhotoFailed] = useState(false);
  const board = times?.board ?? null;
  const fastestMs = board?.entries[0]?.lapTimeMs ?? null;
  const lapMs = board?.me?.entry.lapTimeMs ?? null;
  const next = nextTarget(lapMs, fastestMs);
  return (
    <article
      role="listitem"
      aria-label={tx("title", { kind: trialKind(trial) })}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      onFocusCapture={onSelect}
      className={cx(
        "relative isolate flex min-w-0 flex-col overflow-hidden rounded-lc-card border bg-lc-carbon/82 inset-shadow-lc-edge",
        "@3xl:min-h-41 @3xl:flex-row @3xl:items-center @3xl:gap-4 @3xl:pe-4.5",
        MOTION,
        selected ? "border-white/65" : "border-white/9",
      )}
    >
      <div aria-hidden className="absolute inset-0 -z-10 overflow-hidden @3xl:relative @3xl:z-0 @3xl:w-36 @3xl:shrink-0 @3xl:self-stretch @6xl:w-41">
        {venue && !photoFailed ? (
          <img
            src={withBasePath(venueHeroUrl(venue.id, 960))}
            alt=""
            onError={() => setPhotoFailed(true)}
            className="absolute inset-0 size-full object-cover object-center"
          />
        ) : null}
        <div className="absolute inset-0 bg-linear-to-b from-lc-carbon/70 to-lc-carbon @3xl:from-lc-void/20 @3xl:to-lc-void/45" />
        {car ? (
          <div className="absolute end-1 top-2 flex h-28 w-48 items-center @3xl:inset-x-1 @3xl:top-auto @3xl:bottom-2 @3xl:h-24 @3xl:w-auto">
            <CarThumb car={car} className="drop-shadow-[0_6px_14px_rgba(0,0,0,0.75)]" />
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-1 px-3.5 pt-3.5 @3xl:w-52 @3xl:shrink-0 @3xl:p-0 @3xl:py-4">
        <div className="flex min-h-26 min-w-0 flex-col gap-1 pe-44 @3xl:min-h-0 @3xl:pe-0">
          <h3 className="lc-h3 m-0 text-lc-stat leading-tight">{tx("title", { kind: trialKind(trial) })}</h3>
          <Clipped text={trial.trackName} className="line-clamp-2 text-lc-ui font-semibold" />
          <Clipped text={trial.carTitle} className="line-clamp-2 text-lc-ui-sm text-lc-slate @3xl:line-clamp-1" />
        </div>
        {/* An empty board says it once, in the line below */}
        {times && fastestMs === null ? null : <YourTime board={board} className="@3xl:hidden" />}
        <span className="text-lc-ui-sm text-lc-fog">
          {!times ? (
            <Skeleton shape="line" className="my-1 w-24" />
          ) : fastestMs === null ? (
            tx("noTimes")
          ) : next === null ? (
            tx("goldReached")
          ) : next.gapMs === null ? (
            tx("targetIs", { target: next.target, time: formatLapTime(next.ms) })
          ) : (
            tx("toTarget", { target: next.target, gap: (next.gapMs / 1000).toFixed(3) })
          )}
        </span>
      </div>
      <div className="hidden min-w-0 flex-1 @3xl:block">
        {fastestMs !== null ? <TargetScale fastestMs={fastestMs} spread={times?.spread ?? null} lapMs={lapMs} /> : null}
      </div>
      <div className="grid shrink-0 grid-cols-2 gap-2 p-3.5 @3xl:grid-cols-1 @3xl:p-0">
        <DriveButton trial={trial} primary={selected} onDrive={onDrive} />
        {/* Beside the rows on a wide screen, the board is there already */}
        <Button variant="secondary" className="@6xl:hidden" onClick={onBoard}>
          {tx("board")}
        </Button>
      </div>
    </article>
  );
};

/** The Middle Gear Lap Board: always open, in a strip of its own under the week's trials */
const MiddleGearStrip: React.FC<TrialRowProps> = ({ trial, times, selected, onSelect, onDrive, onBoard }) => {
  const tx = useTranslations("menu.challenge");
  const car = resolveTrialCar(trial.event);
  return (
    <article
      role="listitem"
      aria-label={tx("title", { kind: "middleGear" })}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
      onFocusCapture={onSelect}
      className={cx(
        "flex min-w-0 flex-wrap items-center gap-x-4 gap-y-3 rounded-lc-card border bg-lc-carbon/82 px-3.5 py-3 inset-shadow-lc-edge @3xl:flex-nowrap @3xl:pe-4.5",
        MOTION,
        selected ? "border-white/65" : "border-white/9",
      )}
    >
      {car ? (
        <div aria-hidden className="relative flex h-14 w-24 shrink-0 items-center @3xl:h-18 @3xl:w-28">
          <CarThumb car={car} />
        </div>
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 lang="en" className="lc-h3 m-0">
            {tx("title", { kind: "middleGear" })}
          </h3>
          <Badge size="sm" tone={{ color: "amber" }}>
            {tx("alwaysOpen")}
          </Badge>
        </span>
        <p className="lc-hint m-0 @max-3xl:hidden">
          {tx.rich("middleGearLine", {
            circuit: trial.trackName,
            car: trial.carTitle,
            badge: () => (
              <Badge size="sm" variant="solid" tone={{ color: "chalk" }}>
                {/* Latin letters with dots: left to right, or a right-to-left page shows ".S.T.I.G" */}
                <bdi dir="ltr">{tx("stigBadge")}</bdi>
              </Badge>
            ),
          })}
        </p>
        <YourTime board={times?.board ?? null} className="@3xl:hidden" />
      </div>
      <YourTime board={times?.board ?? null} className="shrink-0 @max-3xl:hidden" />
      <div className="grid w-full shrink-0 grid-cols-2 gap-2 @3xl:flex @3xl:w-auto">
        <DriveButton trial={trial} primary={selected} onDrive={onDrive} />
        <Button variant="secondary" className="@6xl:hidden" onClick={onBoard}>
          {tx("board")}
        </Button>
      </div>
    </article>
  );
};

/** Drivers the side board names; the whole board is a button away */
const SIDE_ROWS = 10;

/** The selected trial's top times beside the rows, the player's own under them */
const SideBoard: React.FC<{ trial: ChallengeTrialItem; times: TrialTimes | undefined; driverName: string; onBoard: () => void }> = ({ trial, times, driverName, onBoard }) => {
  const tx = useTranslations("menu.challenge");
  const outline = useCircuitOutline(getTrackInfo(trial.event.trackId), true, true);
  const board = times?.board ?? null;
  const myKey = driverNameKey(driverName);
  const me = board?.me ?? null;
  const rows = pinOwnRow(
    (board?.entries ?? []).slice(0, SIDE_ROWS).map((e, i): SideRow => ({ rank: i + 1, name: e.name, lapMs: e.lapTimeMs, mine: myKey !== "" && driverNameKey(e.name) === myKey })),
    me ? { rank: me.pos ?? me.rank, name: me.entry.name, lapMs: me.entry.lapTimeMs } : null,
  );
  return (
    <Card
      className="hidden self-start @6xl:flex"
      title={trial.trackName}
      description={board ? tx("drivers", { total: board.total, count: formatCount(board.total) }) : trial.carTitle}
      action={outline ? <TrackOutline map={outline} thin className="h-11 w-20 text-lc-chalk" /> : null}
      bodyClassName="gap-3"
    >
      {!times ? (
        <div aria-hidden className="flex flex-col">
          {Array.from({ length: SIDE_ROWS }, (_, i) => (
            <span key={i} className="flex h-9 items-center gap-3 border-b border-white/5 px-2">
              <Skeleton shape="line" className="w-5" />
              <Skeleton shape="line" className="w-2/5" />
              <Skeleton shape="line" className="ms-auto w-18" />
            </span>
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="lc-hint m-0">{tx(board ? "noTimes" : "loadFailed")}</p>
      ) : (
        <ol className="m-0 flex list-none flex-col p-0">
          {rows.map((r) => (
            <li
              key={`${r.rank}-${r.name}`}
              aria-current={r.mine ? "true" : undefined}
              className={cx("flex h-9 items-center gap-3 px-2 text-lc-ui", r.mine ? "rounded-lc-nub bg-lc-volt font-semibold text-lc-void" : "border-b border-white/5 text-lc-chalk")}
            >
              <span className={cx("lc-mono min-w-7 shrink-0 text-lc-ui-sm", !r.mine && "text-lc-slate")}>{formatCount(r.rank)}</span>
              <Clipped dir="auto" text={r.name} className="min-w-0 flex-1 truncate" />
              <span className="lc-mono shrink-0">{formatLapTime(r.lapMs)}</span>
            </li>
          ))}
        </ol>
      )}
      <Button variant="secondary" block onClick={onBoard}>
        {tx("fullBoard")}
      </Button>
      <p className="lc-hint m-0">{tx(isPermanentChallenge(trial.event) ? "aboutMiddleGear" : "medalsNote")}</p>
    </Card>
  );
};

interface SideRow {
  rank: number;
  name: string;
  lapMs: number;
  mine?: boolean;
  gapBefore?: boolean;
}

type ChallengeTab = "week" | "hof";

/**
 * The Time trials screen: the week's trials as rows with their Bronze, Silver and Gold times, the Middle Gear Lap Board
 * in a strip under them, the selected one's top times beside them on a wide screen, and the Hall of Fame tab
 */
export const ChallengePanel: React.FC<ChallengePanelProps> = ({
  trials,
  boardVersion,
  driverName,
  driverNameGenerated = false,
  onRenameDriver,
  onConfirmDriverName,
  onOpenBoard,
}) => {
  const tx = useTranslations("menu.challenge");
  const [tab, setTab] = useState<ChallengeTab>("week");
  const [profileDriver, setProfileDriver] = useState<string | null>(null);
  const [nameModal, setNameModal] = useState<{ mode: "drive"; trial: ChallengeTrialItem } | { mode: "edit" } | null>(null);
  const [nameDraft, setNameDraft] = useState(driverName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaving, setNameSaving] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const openNamePrompt = (target: { mode: "drive"; trial: ChallengeTrialItem } | { mode: "edit" }) => {
    setNameDraft(driverName);
    setNameError(null);
    setNameSaving(false);
    setNameModal(target);
  };

  const handleDriveClick = (trial: ChallengeTrialItem) => {
    if (driverNameGenerated && (onRenameDriver || onConfirmDriverName)) {
      openNamePrompt({ mode: "drive", trial });
      return;
    }
    trial.onDrive();
  };

  const handleKeepName = () => {
    const driveTrial = nameModal?.mode === "drive" ? nameModal.trial : null;
    onConfirmDriverName?.();
    setNameModal(null);
    driveTrial?.onDrive();
  };

  const handleSaveName = async () => {
    const driveTrial = nameModal?.mode === "drive" ? nameModal.trial : null;
    const cleaned = sanitizeDriverName(nameDraft);
    if (cleaned === driverName || !onRenameDriver) {
      handleKeepName();
      return;
    }
    setNameSaving(true);
    setNameError(null);
    const problem = await onRenameDriver(nameDraft);
    setNameSaving(false);
    if (problem !== null) {
      setNameError(problem);
      return;
    }
    setNameModal(null);
    driveTrial?.onDrive();
  };

  const times = useTrialTimes(trials, boardVersion);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [boardOf, setBoardOf] = useState<ChallengeTrialItem | null>(null);
  if (trials.length === 0) return null;
  const myKey = driverNameKey(driverName);
  const selected = trials.find((t) => t.event.id === selectedId) ?? trials[0];
  const weekEndsMs = trials.flatMap((t) => (isPermanentChallenge(t.event) ? [] : [t.event.endsMs]))[0];
  const rowProps = (trial: ChallengeTrialItem): TrialRowProps => ({
    trial,
    times: times[trial.event.id],
    selected: trial === selected,
    onSelect: () => setSelectedId(trial.event.id),
    onDrive: () => handleDriveClick(trial),
    onBoard: () => setBoardOf(trial),
  });

  return (
    <div className="flex flex-col gap-3.5">
      {/* Header row: Time trials / Hall of Fame toggle + compact Driver identity */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <Segmented
          aria-label={tx("view")}
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { id: "week", label: tx("timeTrials") },
            { id: "hof", label: tx("hallOfFame") },
          ]}
        />
        {weekEndsMs !== undefined && tab === "week" ? (
          <span className="me-auto ps-2 text-lc-ui-sm text-lc-slate">{tx("newTrials", { timeLeft: timeLeftLabel(weekEndsMs, now) })}</span>
        ) : null}
        {driverName ? (
          <div className="flex items-center gap-2 rounded-lc-row border border-lc-line bg-lc-well/65 py-1 ps-3 pe-1.5">
            <span className="max-w-[14rem] truncate text-lc-ui-sm text-lc-fog">
              {tx.rich("postingAs", {
                name: driverName,
                b: (chunks) => <span className="font-semibold text-lc-chalk">{chunks}</span>,
              })}
            </span>
            {onRenameDriver ? (
              <Button size="sm" variant="ghost" onClick={() => openNamePrompt({ mode: "edit" })}>
                {tx("changeName")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {tab === "hof" ? (
        <HallOfFame
          description={<BoardKindNote kind="hallOfFame" />}
          circuitName={formatCircuitName}
          carName={formatCarName}
          driverName={driverName}
          refreshKey={boardVersion}
          onOpenBoard={onOpenBoard}
        />
      ) : (
        <div className="@container min-w-0">
          <div className="grid grid-cols-1 gap-4 @6xl:grid-cols-[minmax(0,1fr)_21.5rem]">
            <div role="list" aria-label={tx("timeTrials")} className="flex min-w-0 flex-col gap-3.5">
              {trials.map((trial) =>
                isPermanentChallenge(trial.event) ? <MiddleGearStrip key={trial.event.id} {...rowProps(trial)} /> : <TrialRow key={trial.event.id} {...rowProps(trial)} />,
              )}
            </div>
            <SideBoard trial={selected} times={times[selected.event.id]} driverName={driverName} onBoard={() => setBoardOf(selected)} />
          </div>
        </div>
      )}

      <TrialBoardModal
        trial={boardOf}
        boardVersion={boardVersion}
        driverName={driverName}
        now={now}
        onClose={() => setBoardOf(null)}
        onSelectDriver={setProfileDriver}
        onOpenBoard={onOpenBoard}
        circuitName={formatCircuitName}
      />

      <DriverProfileModal
        driverName={profileDriver}
        onClose={() => setProfileDriver(null)}
        isMe={Boolean(profileDriver && myKey !== "" && driverNameKey(profileDriver) === myKey)}
        circuitName={formatCircuitName}
        carTag={carBoardTag}
        onOpenBoard={onOpenBoard}
      />

      <Modal
        open={nameModal !== null}
        onClose={() => {
          if (!nameSaving) setNameModal(null);
        }}
        title={tx("namePrompt.title")}
        size="md"
      >
        <p className="lc-body m-0 text-lc-fog">{tx("namePrompt.bodyTrial")}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleSaveName();
          }}
          className="flex flex-col gap-4"
        >
          <TextField
            label={tx("namePrompt.label")}
            hint={tx("namePrompt.hint")}
            maxLength={16}
            autoComplete="nickname"
            spellCheck={false}
            autoFocus
            value={nameDraft}
            disabled={nameSaving}
            error={nameError ?? undefined}
            onChange={(v) => {
              setNameDraft(v);
              setNameError(null);
            }}
          />
          <div className="flex flex-wrap items-center justify-end gap-2">
            {nameModal?.mode === "drive" && sanitizeDriverName(nameDraft) !== driverName ? (
              <Button type="button" variant="secondary" disabled={nameSaving} onClick={handleKeepName}>
                {tx("namePrompt.keepAndDrive")}
              </Button>
            ) : (
              <Button type="button" variant="secondary" disabled={nameSaving} onClick={() => setNameModal(null)}>
                {tx("namePrompt.cancel")}
              </Button>
            )}
            <Button type="submit" variant="primary" loading={nameSaving}>
              {nameSaving
                ? tx("namePrompt.saving")
                : nameModal?.mode === "drive"
                  ? sanitizeDriverName(nameDraft) === driverName
                    ? tx("namePrompt.keepAndDrive")
                    : tx("namePrompt.saveAndDrive")
                  : tx("namePrompt.save")}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
};
