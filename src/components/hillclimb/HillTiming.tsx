"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Card, EmptyState, Tabs } from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { HILL_BATCH_IDS, type HillBatchId } from "@/lib/hillclimb/batches";
import { entryOf, festivalBoard, finalKnown, qualifying, SHOOTOUT_ENTRIES, shootout, type HillWeekend } from "@/lib/hillclimb/weekend";
import { TimingTable, timingRows, type HillWho } from "./hill-ui";

type View = "overall" | HillBatchId;

/** Every time of the weekend: over all batches, and batch by batch */
export const HillTiming: React.FC<{ weekend: HillWeekend; who: (id: string) => HillWho }> = ({ weekend, who }) => {
  const tx = useTranslations("menu.hillClimb");
  const [view, setView] = useState<View>("overall");
  const board = festivalBoard(weekend);
  const batch = view === "overall" ? null : view;
  // On Saturday the other batches come out with the player's own first runs, as on the overall board
  const quali = batch && (entryOf(weekend, batch) || board.some((r) => r.batch === batch)) ? qualifying(weekend, batch).filter((r) => r.run !== null) : [];
  const final = batch && finalKnown(weekend, batch) ? shootout(weekend, batch) : [];
  const nothing = <EmptyState icon={<Icon name="lapTimes" />}>{tx("noTimes")}</EmptyState>;

  return (
    <div className="flex min-w-0 flex-col gap-3 short:gap-2">
      <Tabs
        aria-label={tx("batches")}
        size="sm"
        tabs={[{ id: "overall" as View, label: tx("overall") }, ...HILL_BATCH_IDS.map((b) => ({ id: b as View, label: tx(`batch.${b}`) }))]}
        value={view}
        onChange={setView}
      />
      {batch === null ? (
        <Card title={tx("overallTitle")} description={tx("overallDetail")}>
          {board.length ? <TimingTable label={tx("overallTitle")} rows={timingRows(board, who, tx)} className="mt-2" /> : nothing}
        </Card>
      ) : (
        <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2 short:gap-2">
          <Card title={tx("qualifying")}>{quali.length ? <TimingTable label={tx("qualifying")} rows={timingRows(quali, who, tx)} cut={SHOOTOUT_ENTRIES} className="mt-2" /> : nothing}</Card>
          <Card title={tx("shootout")}>{final.length ? <TimingTable label={tx("shootout")} rows={timingRows(final, who, tx)} className="mt-2" /> : <EmptyState icon={<Icon name="podium" />}>{tx("noShootout")}</EmptyState>}</Card>
        </div>
      )}
    </div>
  );
};
