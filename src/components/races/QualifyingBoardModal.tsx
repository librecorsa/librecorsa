"use client";

import React, { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { driverNameKey, pinOwnRow } from "@/lib/net/board-client";
import type { RemoteBoard } from "@/lib/net/leaderboard";
import type { SeriesCardData } from "@/lib/net/series-client";
import { type BoardRow, BoardSkeleton, BoardTable, MyPlace } from "@/components/board/board-table";
import { EmptyState, Modal } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { LOCAL_TIME_ZONE, minuteDate } from "./local-time";

/** The times a race's grid is set by, its qualifying's or its pair's open board's, the player's own pinned under them */
export const QualifyingBoardModal: React.FC<{
  /** The race whose board is open; null: closed */
  card: SeriesCardData | null;
  /** Its board as the cards read it; undefined while it is read, null when it can't be */
  times: RemoteBoard | null | undefined;
  circuit: string;
  driverName: string;
  onClose: () => void;
}> = ({ card, times, circuit, driverName, onClose }) => {
  const tx = useTranslations("hud.openRaces");
  const format = useFormatter();
  // The last board stays in the dialog while it closes
  const [shown, setShown] = useState({ card, times, circuit });
  useEffect(() => {
    if (card) setShown({ card, times, circuit });
  }, [card, times, circuit]);
  const s = card ? { card, times, circuit } : shown;
  const mine = driverNameKey(driverName);
  const me = s.times?.me ?? null;
  const qualifying = s.card?.qualifying ?? null;
  return (
    <Modal
      open={card !== null}
      onClose={onClose}
      size="md"
      title={!s.card ? "" : qualifying ? tx("qualifyingTitle", { series: s.card.series }) : tx("lapsTitle")}
      subtitle={<p className="lc-body m-0">{s.circuit}</p>}
    >
      {me ? <MyPlace rank={me.rank} total={s.times?.total ?? me.rank} lapMs={me.entry.lapTimeMs} detail="" /> : null}
      {s.times === undefined ? (
        <BoardSkeleton label={tx(qualifying ? "qualifyingTable" : "lapsTitle")} rows={8} />
      ) : s.times === null ? (
        <EmptyState icon={<Icon name="offline" />}>{tx(qualifying ? "qualifyingFailed" : "lapsFailed")}</EmptyState>
      ) : s.times.entries.length === 0 ? (
        <EmptyState icon={<Icon name="time" />}>{tx(qualifying ? "qualifyingNone" : "lapsNone")}</EmptyState>
      ) : (
        <BoardTable
          revealMine={false}
          label={tx(qualifying ? "qualifyingTable" : "lapsTitle")}
          legend={false}
          rows={pinOwnRow(
            s.times.entries.map(
              (e, i): BoardRow => ({
                key: e.id ?? `${e.code}-${i}`,
                rank: i + 1,
                code: e.code,
                title: e.name,
                input: e.conditions?.input,
                lapMs: e.lapTimeMs,
                fastest: i === 0,
                mine: mine !== "" && driverNameKey(e.name) === mine,
              }),
            ),
            me ? { key: "me", rank: me.pos ?? me.rank, code: me.entry.code, title: me.entry.name, input: me.entry.conditions?.input, lapMs: me.entry.lapTimeMs } : null,
          )}
        />
      )}
      {s.card ? (
        <p className="lc-hint m-0">
          {qualifying
            ? tx("qualifyingNote", {
                date: format.dateTime(minuteDate(qualifying.endsMs), { weekday: "long", hour: "2-digit", minute: "2-digit", timeZone: LOCAL_TIME_ZONE }),
              })
            : tx("lapsNote")}
        </p>
      ) : null}
    </Modal>
  );
};
