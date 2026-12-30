"use client";

import React from "react";
import { useTranslations } from "use-intl/react";
import { carTitle, SeriesCarThumb } from "@/components/career/career-ui";
import { formatLapTime } from "@/components/hud/hud-format";
import { Button, Card, Select, SettingRow, StatusBanner, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { COMPOUND_CHOICES, COMPOUNDS } from "@/components/ui/badges/compounds";
import { Icon } from "@/components/ui/icons";
import { carTyreCompounds } from "@/lib/cars/vehicle-models";
import { targetOf } from "@/lib/hillclimb/run-card";
import { canMulligan, driveOf, type HillWeekend } from "@/lib/hillclimb/weekend";
import { recommendedCompound } from "@/lib/sim/wet-tyres";
import type { TireCompound } from "@/types/f1";
import { RoadBadges, useRoadWords, type HillWho } from "./hill-ui";
import type { HillClimbWeekend } from "./useHillClimbWeekend";

/** Takes the entry's last run back, while there are mulligans for it */
export const MulliganButton: React.FC<{ hill: HillClimbWeekend; weekend: HillWeekend; entry: number }> = ({ hill, weekend, entry }) => {
  const tx = useTranslations("menu.hillClimb");
  if (!canMulligan(weekend, entry)) return null;
  return (
    <Button size="md" variant="secondary" icon={<Icon name="restart" />} disabled={!hill.ready} onClick={() => hill.mulligan(entry)}>
      {tx("takeBack", { count: weekend.mulligansLeft })}
    </Button>
  );
};

/** The entry's next run: its road and time to beat, the tyre for it, the garage, and the way to the start line */
export const NextRun: React.FC<{
  hill: HillClimbWeekend;
  weekend: HillWeekend;
  entry: number;
  who: (id: string) => HillWho;
  onGoToStart: (entry: number) => void;
  onGarage: () => void;
  /** Buttons of the day beside the start's */
  children?: React.ReactNode;
}> = ({ hill, weekend, entry, who, onGoToStart, onGarage, children }) => {
  const tx = useTranslations("menu.hillClimb");
  const words = useRoadWords();
  const e = weekend.entries[entry];
  const run = driveOf(weekend, entry);
  if (!run) return null;
  const missing = hill.missingCar(entry);
  const target = hill.ready ? targetOf(weekend, entry, run.session, hill.recordMs(e.car), hill.aheadOf(weekend, entry) ? 1 : 0) : null;
  const compounds = carTyreCompounds(e.physics);
  const advised = recommendedCompound(run.waterMm);
  const wetAdvice = run.waterMm > 0 && compounds.includes(advised) ? COMPOUNDS[advised].name : null;
  const picked = hill.tyre && compounds.includes(hill.tyre) ? hill.tyre : "auto";

  return (
    <Card
      title={tx(`session.${run.session}`)}
      titleAs="h2"
      bodyClassName="flex flex-col gap-3 short:gap-2"
    >
      <span className="flex flex-wrap gap-1.5">
        <RoadBadges weather={run.weather} weatherLabel={words.weather(run.weather)} timeLabel={words.time(run.timeOfDay)} gripLabel={tx("grip", { grip: words.grip(run.rubber) })} />
      </span>
      <div className="flex items-center gap-3">
        <Well className="relative h-20 w-36 overflow-hidden shrink-0 p-1.5 phone:w-28 short:h-14 short:w-24">
          <SeriesCarThumb carId={e.car} />
        </Well>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="lc-h3 truncate">{carTitle(e.car)}</span>
          <span>
            <Badge tone="info" size="sm">
              {tx(`batch.${e.batch}`)}
            </Badge>
          </span>
          <span className="lc-body">
            {target ? tx(`target.${target.kind}`, { name: target.driver ? who(target.driver).name : "", time: formatLapTime(target.ms) }) : tx(run.session === "practice" ? "noTargetPractice" : "noTargetYet")}
          </span>
        </div>
      </div>

      {missing ? (
        <StatusBanner tone="warn">{tx("missingCar", { car: carTitle(e.car) })}</StatusBanner>
      ) : (
        <>
          <SettingRow label={tx("tyre")} hint={run.waterMm > 0 ? tx("tyreHintWet") : undefined}>
            <Select<TireCompound | "auto">
              options={[{ id: "auto", label: wetAdvice ? tx("tyreAutoNamed", { tyre: wetAdvice }) : tx("tyreAuto") }, ...COMPOUND_CHOICES.filter((c) => compounds.includes(c.id)).map((c) => ({ id: c.id, label: c.name }))]}
              value={picked}
              onChange={(id) => hill.setTyre(id === "auto" ? null : id)}
            />
          </SettingRow>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button variant="primary" size="lg" icon={<Icon name="chequered" />} disabled={!hill.ready} onClick={() => onGoToStart(entry)} data-nav-default="">
              {tx("goToStart")}
            </Button>
            <Button variant="secondary" size="md" icon={<Icon name="garage" />} onClick={onGarage}>
              {tx("garage")}
            </Button>
            <MulliganButton hill={hill} weekend={weekend} entry={entry} />
            {children}
          </div>
        </>
      )}
    </Card>
  );
};
