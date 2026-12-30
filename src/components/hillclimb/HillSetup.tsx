"use client";

import React, { useMemo, useState } from "react";
import { useFormatter, useTranslations } from "use-intl/react";
import { CareerCircuitOutline, carTitle, damageLevelLabel, SeriesCarThumb } from "@/components/career/career-ui";
import { Button, Card, EmptyState, OptionTile, OptionTileGroup, Segmented, Select, SettingRow, Stepper, Well } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { carPhysics } from "@/lib/cars/f1-mod-physics";
import { CARS, type CarId } from "@/lib/cars/car-registry";
import { batchOfPhysics, curatedGrid, slotOfBatch, type HillBatchId, type HillSlotId } from "@/lib/hillclimb/batches";
import { HILL_WEATHERS } from "@/lib/hillclimb/forecast";
import { hillVenues, isFestival, weekendVenue } from "@/lib/hillclimb/venue";
import { DEFAULT_HILL_SETTINGS, HILL_MAX_MULLIGANS, SHOOTOUT_ENTRIES, type HillFormat, type HillSettings } from "@/lib/hillclimb/weekend";
import { AI_SKILL_LEVELS } from "@/lib/sim/ai-tuning";
import { DAMAGE_LEVELS } from "@/lib/sim/car-damage";
import type { HillStart } from "./useHillClimbWeekend";

interface Pick {
  slot: HillSlotId | "own";
  car: CarId;
}

/** Every car of this copy of the game with a batch to run in: a mod car's is that of the car it drives as */
function useEntrants(): { car: CarId; batch: HillBatchId }[] {
  return useMemo(
    () =>
      CARS.flatMap((c) => {
        const batch = batchOfPhysics(carPhysics(c.id));
        return batch ? [{ car: c.id, batch }] : [];
      }),
    [],
  );
}

/** A new weekend: where, one car or four, the weather and the rivals */
export const HillSetup: React.FC<{ trackId: string; carId: CarId; onStart: (o: HillStart) => void }> = ({ trackId, carId, onStart }) => {
  const tx = useTranslations("menu.hillClimb");
  const tc = useTranslations("menu.career");
  const format = useFormatter();
  const entrants = useEntrants();
  const venues = useMemo(() => hillVenues(), []);
  const batchOf = (car: CarId) => entrants.find((e) => e.car === car)?.batch ?? null;

  const [venue, setVenue] = useState(() => weekendVenue(trackId) ?? "");
  const [kind, setKind] = useState<HillFormat>("single");
  const [settings, setSettings] = useState<HillSettings>({ ...DEFAULT_HILL_SETTINGS });
  const set = (patch: Partial<HillSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const curated = useMemo(() => curatedGrid({ car: carId, batch: entrants.find((e) => e.car === carId)?.batch ?? null }), [carId, entrants]);
  const [single, setSingle] = useState<CarId | null>(() => (batchOf(carId) ? carId : (curated[0]?.car ?? null)));
  const [grid, setGrid] = useState<Pick[]>(() => curated.map(({ slot, car }) => ({ slot, car })));

  if (!venue || !single) return <EmptyState icon={<Icon name="trackHillClimb" />}>{tx("noVenue")}</EmptyState>;
  const picks: Pick[] = kind === "single" ? [{ slot: "own", car: single }] : grid;
  const curatedNow = grid.length === curated.length && grid.every((g, i) => g.car === curated[i].car);

  return (
    <div className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(320px,1fr)] short:gap-2">
      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        {venues.length > 1 ? (
          <Card title={tx("hill")}>
            <OptionTileGroup aria-label={tx("hill")} columns={venues.length > 2 ? 3 : 2}>
              {venues.map((v) => (
                <OptionTile
                  key={v.id}
                  checked={v.id === venue}
                  onSelect={() => setVenue(v.id)}
                  title={v.name}
                  description={[tx(isFestival(v.id) ? "festivalWeekend" : "weekend"), tx("km", { km: format.number(v.lengthM / 1000, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) })].join(" · ")}
                  media={<CareerCircuitOutline trackId={v.id} className="mx-auto h-14 short:hidden" />}
                />
              ))}
            </OptionTileGroup>
          </Card>
        ) : null}

        {/* A copy of the game with cars for one slot only has no full festival to run */}
        {curated.length > 1 ? (
          <Card title={tx("format")}>
            <OptionTileGroup aria-label={tx("format")} columns={2}>
              <OptionTile checked={kind === "single"} onSelect={() => setKind("single")} title={tx("formatSingle")} description={tx("formatSingleDetail")} />
              <OptionTile checked={kind === "festival"} onSelect={() => setKind("festival")} title={tx("formatFull")} description={tx("formatFullDetail", { count: curated.length })} />
            </OptionTileGroup>
          </Card>
        ) : null}

        <Card
          title={tx(kind === "single" ? "yourCar" : "yourCars")}
          action={
            kind === "festival" ? (
              <Button size="sm" variant="secondary" icon={<Icon name="reset" />} disabled={curatedNow} onClick={() => setGrid(curated.map(({ slot, car }) => ({ slot, car })))}>
                {tx("curated")}
              </Button>
            ) : undefined
          }
          bodyClassName="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {picks.map((p, i) => {
            const batch = batchOf(p.car);
            const slot = p.slot;
            const options = entrants
              .filter((e) => slot === "own" || slotOfBatch(e.batch) === slot)
              .map((e) => ({ id: e.car, label: carTitle(e.car), detail: tx(`batch.${e.batch}`) }));
            return (
              <Well key={slot} className={`flex min-w-0 flex-col gap-2 p-3 ${kind === "single" ? "sm:col-span-2" : ""}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="lc-field-label truncate">{slot === "own" ? tx("entry") : tx(`slot.${slot}`)}</span>
                  {batch ? (
                    <Badge tone="info" size="sm">
                      {tx(`batch.${batch}`)}
                    </Badge>
                  ) : null}
                </div>
                <div className="relative h-20 overflow-hidden short:hidden">
                  <SeriesCarThumb carId={p.car} />
                </div>
                <Select
                  aria-label={slot === "own" ? tx("entry") : tx(`slot.${slot}`)}
                  options={options}
                  value={p.car}
                  onChange={(car) => (slot === "own" ? setSingle(car) : setGrid((g) => g.map((x, k) => (k === i ? { ...x, car } : x))))}
                  className="w-full"
                />
              </Well>
            );
          })}
        </Card>
      </div>

      <div className="flex min-w-0 flex-col gap-3 short:gap-2">
        <Card title={tx("settings")}>
          <SettingRow label={tx("weather")} hint={tx(`weatherHint.${settings.weather}`)} hintLive="polite" stacked>
            <Segmented size="sm" fill options={HILL_WEATHERS.map((id) => ({ id, label: tx(`weatherPreset.${id}`) }))} value={settings.weather} onChange={(weather) => set({ weather })} />
          </SettingRow>
          <SettingRow label={tx("rivals")} hint={tx(settings.adaptive ? "adaptiveHint" : "fixedHint")} hintLive="polite" stacked>
            <Segmented
              size="sm"
              fill
              byContent
              options={[{ id: "adaptive", label: tc("aiAdaptive") }, ...AI_SKILL_LEVELS.map((l) => ({ id: l.id as string, label: l.label }))]}
              value={settings.adaptive ? "adaptive" : (AI_SKILL_LEVELS.find((l) => l.value === settings.skill)?.id ?? "pro")}
              onChange={(id) => {
                const level = AI_SKILL_LEVELS.find((l) => l.id === id);
                set(level ? { adaptive: false, skill: level.value } : { adaptive: true });
              }}
            />
          </SettingRow>
          <SettingRow label={tc("damage")}>
            <Segmented size="sm" className="pointer-coarse:[&>button]:min-w-11" options={DAMAGE_LEVELS.map((id) => ({ id, label: damageLevelLabel(id, tc) }))} value={settings.damage} onChange={(damage) => set({ damage })} />
          </SettingRow>
          <SettingRow label={tc("mulligans")} hint={tx("mulligansHint")}>
            <Stepper min={0} max={HILL_MAX_MULLIGANS} value={settings.mulligans} onChange={(mulligans) => set({ mulligans })} />
          </SettingRow>
        </Card>

        <Card title={tx("howTitle")}>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {(["friday", "saturday", "sunday"] as const).map((day) => (
              <li key={day} className="flex flex-col">
                <span className="lc-row-label">{tx(`day.${day}`)}</span>
                <span className="lc-hint">{tx(`how.${day}`, { count: SHOOTOUT_ENTRIES })}</span>
              </li>
            ))}
          </ul>
          <p className="lc-hint m-0 mt-2 border-t border-lc-line pt-2">{tx("how.clean")}</p>
        </Card>

        <Button
          variant="primary"
          size="lg"
          icon={<Icon name="chequered" />}
          data-nav-default=""
          onClick={() => onStart({ trackId: venue, format: kind, settings, picks: picks.map((p) => ({ car: p.car, batch: batchOf(p.car)! })) })}
        >
          {tx("start")}
        </Button>
      </div>
    </div>
  );
};
