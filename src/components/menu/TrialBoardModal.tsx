"use client";

import React, { useEffect, useState } from "react";
import { useTranslations } from "use-intl/react";
import { formatCount, pinOwnRow } from "@/lib/net/board-client";
import { driverNameKey, type RemoteBoard } from "@/lib/net/leaderboard";
import { boardRestartNoted, challengeConditionsLabel, isPermanentChallenge, weekTrialKind, type WeekTrialKind } from "@/lib/net/weekly-challenge";
import { boardChoiceOf, boardChoices, revisionOnChoice } from "@/lib/sim/lap-types";
import type { VehicleModelId } from "@/types/f1";
import { LapConditionBadges } from "@/components/board/LapConditionBadges";
import { BoardError, BoardSkeleton, BoardTable, MyPlace, type BoardRow } from "@/components/board/board-table";
import { EmptyState, Modal, Select } from "@/components/ui";
import { Segmented } from "@/components/ui/Segmented";
import { Icon } from "@/components/ui/icons";
import type { ChallengeTrialItem } from "./ChallengePanel";

/** A time trial's whole board: its rules, the physics version its laps are of, the player's place and the ranking */
export const TrialBoardModal: React.FC<{
  /** The trial whose board is open; null: closed */
  trial: ChallengeTrialItem | null;
  /** Changes when a board may have changed (a lap went up) */
  boardVersion: number;
  driverName: string;
  now: number;
  onClose: () => void;
  onSelectDriver: (name: string) => void;
  onOpenBoard?: (trackId: string, vehicle: VehicleModelId) => void;
  circuitName: (trackId: string) => string;
}> = ({ trial, onClose, ...rest }) => {
  const tx = useTranslations("menu.challenge");
  // The last trial stays in the dialog while it closes
  const [last, setLast] = useState(trial);
  useEffect(() => {
    if (trial) setLast(trial);
  }, [trial]);
  const shown = trial ?? last;
  return (
    <Modal
      open={trial !== null}
      onClose={onClose}
      title={shown ? tx("title", { kind: trialKind(shown) }) : ""}
      subtitle={
        shown ? (
          <p className="lc-body m-0">
            {shown.trackName} · {shown.carTitle}
          </p>
        ) : null
      }
    >
      {shown ? <TrialBoard key={shown.event.id} trial={shown} {...rest} /> : null}
    </Modal>
  );
};

/** Which trial it is, for its name's message: a week's kind, or the permanent one */
export const trialKind = (t: ChallengeTrialItem): WeekTrialKind | "middleGear" => weekTrialKind(t.event) ?? "middleGear";

const TrialBoard: React.FC<{
  trial: ChallengeTrialItem;
  boardVersion: number;
  driverName: string;
  now: number;
  onSelectDriver: (name: string) => void;
  onOpenBoard?: (trackId: string, vehicle: VehicleModelId) => void;
  circuitName: (trackId: string) => string;
}> = ({ trial, boardVersion, driverName, now, onSelectDriver, onOpenBoard, circuitName }) => {
  const tx = useTranslations("menu.challenge");
  const { event } = trial;
  const permanent = isPermanentChallenge(event);
  const [reload, setReload] = useState(0);
  const choices = boardChoices(event.trackId, event.vehicle);
  const [boardPick, setBoardPick] = useState<string | null>(null);
  const choice = boardChoiceOf(event.trackId, boardPick, event.vehicle);
  const older = !choice.current;
  const version = choice.base;
  // The car's revision there: not the board's newest on one a restart of the car's boards closed
  const physics = revisionOnChoice(choice, event.vehicle);

  const [state, setState] = useState<{ of: number; board: RemoteBoard | null; loading: boolean; error: boolean }>({ of: physics, board: null, loading: true, error: false });
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    void trial.loadBoard(version, physics).then((board) => {
      if (!live) return;
      setState((s) => ({ of: physics, board: board ?? (s.of === physics ? s.board : null), loading: false, error: board === null }));
    });
    return () => {
      live = false;
    };
  }, [trial, boardVersion, reload, version, physics]);
  const board = state.of === physics ? state.board : null;
  const loading = state.loading || state.of !== physics;

  const myKey = driverNameKey(driverName);
  const me = board?.me ?? null;
  const ahead = me && me.rank >= 2 ? (board?.entries[me.rank - 2] ?? null) : null;
  const aboveMs = me && me.rank >= 2 ? (me.aboveMs ?? ahead?.lapTimeMs ?? null) : null;

  return (
    <>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-1.5" aria-label={tx("rules")}>
          <LapConditionBadges assists={event.assists} />
          <span className="lc-mono text-lc-caption text-lc-fog">{challengeConditionsLabel(event.vehicle)}</span>
        </div>
        {/* What is the same for everyone: from 2026-W50 a week's setup too */}
        <p className="lc-hint m-0">{permanent ? tx("aboutMiddleGear") : event.fixedSetup ? tx("about") : tx("aboutOwnSetup")}</p>
        {boardRestartNoted(event, now) ? <p className="lc-hint m-0">{tx("restarted")}</p> : null}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {choices.length <= 2 ? (
          <Segmented aria-label={tx("physicsVersion")} size="sm" value={choice.id} onChange={setBoardPick} options={choices} />
        ) : (
          <Select aria-label={tx("physicsVersion")} className="w-52 max-w-full" value={choice.id} onChange={setBoardPick} options={choices} />
        )}
        {board ? <span className="lc-mono text-lc-caption text-lc-slate">{tx("drivers", { total: board.total, count: formatCount(board.total) })}</span> : null}
      </div>
      {me ? (
        <MyPlace
          rank={me.rank}
          total={board?.total ?? me.rank}
          lapMs={me.entry.lapTimeMs}
          detail={
            me.rank === 1
              ? tx(permanent ? "fastestPermanent" : "fastest")
              : aboveMs === null
                ? ""
                : ahead && ahead.lapTimeMs === aboveMs
                  ? tx("behindDriver", { gap: ((me.entry.lapTimeMs - aboveMs) / 1000).toFixed(3), driver: ahead.name })
                  : tx("behindPlace", { gap: ((me.entry.lapTimeMs - aboveMs) / 1000).toFixed(3), place: String(me.rank - 1) })
          }
        />
      ) : null}
      {loading && !board ? (
        <BoardSkeleton label={tx("loadingTrialTimes")} named />
      ) : state.error && !board ? (
        <BoardError onRetry={() => setReload((n) => n + 1)}>{tx("loadFailed")}</BoardError>
      ) : !board || board.entries.length === 0 ? (
        <EmptyState icon={<Icon name="challenge" />}>{older ? tx("noTimesVersion", { version: choice.label }) : tx("noTimes")}</EmptyState>
      ) : (
        <BoardTable
          revealMine={false}
          label={older ? tx("tableLabelVersion", { version: choice.label }) : tx("tableLabel")}
          badgeContext={{ scope: "vehicle", vehicle: event.vehicle }}
          circuitName={circuitName}
          onOpenRecordBoard={onOpenBoard}
          onSelectDriver={onSelectDriver}
          rows={pinOwnRow(
            board.entries.map(
              (e, i): BoardRow => ({
                key: e.id ?? `${e.code}-${i}`,
                rank: i + 1,
                code: e.code,
                title: e.name,
                input: e.conditions?.input,
                // The week's rules fix the assists; damage is the driver's own choice
                damage: e.conditions?.damage,
                lapMs: e.lapTimeMs,
                fastest: i === 0,
                mine: myKey !== "" && driverNameKey(e.name) === myKey,
              }),
            ),
            // Below the top 20: the player's own place and best, pinned at the bottom (#9)
            me
              ? { key: "me", rank: me.pos ?? me.rank, code: me.entry.code, title: me.entry.name, input: me.entry.conditions?.input, damage: me.entry.conditions?.damage, lapMs: me.entry.lapTimeMs }
              : null,
          )}
        />
      )}
    </>
  );
};
