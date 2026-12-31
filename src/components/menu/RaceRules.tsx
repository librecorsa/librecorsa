"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, Card, Disclosure, Segmented, Select, SettingRow, Slider, StatusBanner, Stepper } from "@/components/ui";
import { AI_SKILL_DEFAULT, aiSkillLabel } from "@/lib/sim/ai-tuning";
import { DAMAGE_LEVEL_LABELS, DAMAGE_LEVELS, type DamageLevel } from "@/lib/sim/car-damage";
import {
  AI_GRID_LABELS,
  DEFAULT_RACE_SETUP,
  PLAYER_GRID_LABELS,
  RACE_AGGRESSION_LABELS,
  RACE_MINUTE_OPTIONS,
  RACE_START_LABELS,
  raceOpponentCap,
  type AiCars,
  type AiGridOrder,
  type PlayerGridSlot,
  type RaceAggression,
  type RaceLengthMode,
  type RaceSetup,
} from "@/lib/sim/race-setup";
import { RACE_START_MODE_HINTS, RACE_START_MODE_LABELS, RACE_START_MODES, type RaceStartMode } from "@/lib/sim/race-start";
import {
  RULE_PRESET_HINTS,
  RULE_PRESET_LABELS,
  TRACK_LIMITS_CHOICE_LABELS,
  type RaceStartChoice,
  type RulePresetId,
  type TrackLimitsChoice,
} from "@/lib/sim/race-rules";
import { QUALIFYING_MINUTES, type QualifyingMinutes } from "@/lib/sim/qualifying";
import { shownKg } from "@/lib/sim/race-fuel";
import { quickRaceCars } from "@/lib/sim/race-field-cars";
import { v4RaceFuelShort } from "@/lib/sim/v4-race-fuel";
import { carById, type CarId } from "@/lib/cars/car-registry";
import { hasClassmates } from "@/lib/cars/race-groups";
import { activeGridCap, v4FieldRequested } from "@/lib/sim/v4-realism";
import { mobileClassGpu } from "@/lib/vr/headset";
import { useUnits } from "@/lib/settings/ui-prefs";
import type { VehicleModelId } from "@/types/f1";

/** The segmented control's ids are strings: "0" (off), "5", "10", "15" */
type QualifyingOption = `${QualifyingMinutes}`;
const qualifyingOption = (m: QualifyingMinutes): QualifyingOption => `${m}`;
import { DISTANCE_LABEL, distanceIn } from "@/lib/settings/units";

/** Above this many AI cars, slower machines lose frame rate: every car runs the full vehicle model */
const HEAVY_FIELD = 7;

/** The page's AI races are V4's (`?sim=v4&v4field=1`) */
const v4Races = (): boolean => v4FieldRequested(typeof location === "undefined" ? null : location.search);
/** The field sizes on offer, the same list on the title's Race panel and in pause */
/** 1…11 AI cars, or 1…19 on a V4 race's grid (`?sim=v4&v4field=1`), capped by the device/worker grid cap */
const currentOpponentCap = (): number => raceOpponentCap(v4Races(), activeGridCap(mobileClassGpu()));
const opponentCounts = (cap: number): number[] => Array.from({ length: cap }, (_, i) => i + 1);
/** Pause in practice or an AI race: the same list, with no field at all first */
const OFF = "off";

export interface RaceRulesProps {
  /** Where the rules are shown: the title's Race panel, or the pause menu while a session runs */
  context: "title" | "pause";
  setup?: RaceSetup;
  onChange: (patch: Partial<RaceSetup>) => void;
  /** AI level, 0 (Rookie) to 100 (Alien); applies at once, mid-race too */
  aiSkill?: number;
  onChangeAiSkill?: (skill: number) => void;
  /**
   * Pause only: AI opponents on or off (turning them on or off restarts the run). With the switch, the AI opponents
   * row offers Off beside the field sizes, and in practice the race and its rules wait behind a fold
   */
  aiOpponents?: boolean;
  onToggleAiOpponents?: () => void;
  /** Pause only: Start race, where it does more than switch the AI opponents on (the pause menu closes after it) */
  onStartRace?: () => void;
  /** Pause: the qualifying (min) Start race drives before the race; 0 or absent: the race starts at once */
  qualifyingFirst?: number;
  /** Circuit length in metres, for the race distance under Laps */
  trackLengthM?: number;
  /**
   * The player's car, the field's too unless it races the cars of its class: its vehicle model and name, for whether Fuel
   * use fits its tank. `own`: on physics of its own
   */
  car?: { id: CarId; vehicle: VehicleModelId; title: string; own?: boolean };
  /** Automatic gearbox disables manual clutch starts */
  autoGearbox?: boolean;
  /**
   * Pause in practice, opened from Race the AI: a race is being set up, so its rows are open and Start race is offered
   * from the first look, on the field last chosen (no Off to pick: Resume leaves practice as it is)
   */
  setUp?: boolean;
  /** Rows to add at the end of the field card */
  extraFieldRows?: React.ReactNode;
  className?: string;
}

type FuelShort = NonNullable<ReturnType<typeof v4RaceFuelShort>> & { title: string };
/** Of two cars whose tanks are too small for a race, the one that gets less far */
const shorter = (a: FuelShort | null, b: FuelShort): FuelShort | null => (a && a.lapsPossible <= b.lapsPossible ? a : b);

/** "26.7 km" in the player's units */
export function useRaceDistance(laps: number, trackLengthM: number | undefined): string | null {
  const units = useUnits();
  if (!trackLengthM) return null;
  return `${distanceIn((laps * trackLengthM) / 1000, units.speed).toFixed(1)} ${DISTANCE_LABEL[units.speed]}`;
}

/**
 * The pinned Start bar's two parts, here and on the title's Race panel: the button goes to its own line, full width,
 * where the words beside it would get less than their 7 rem (a long language on a phone), and its label wraps there
 * rather than being cut
 */
export const PINNED_START = {
  words: "flex min-w-0 grow-999 basis-28 flex-col gap-0.5",
  button: "grow h-auto! min-h-13 py-1 phone:min-h-11 [&_.lc-title]:text-center [&_.lc-title]:leading-tight [&_.lc-title]:text-balance [&_.lc-title]:whitespace-normal",
} as const;

/**
 * The rules of an AI race, the same rows, labels, controls and ranges wherever they are shown: the title's Race panel
 * and the pause menu's session. In pause a row that restarts the race says so; the rest apply from the next start.
 */
export const RaceRules: React.FC<RaceRulesProps> = ({
  context,
  setup = DEFAULT_RACE_SETUP,
  onChange,
  aiSkill = AI_SKILL_DEFAULT,
  onChangeAiSkill,
  aiOpponents,
  onToggleAiOpponents,
  onStartRace,
  qualifyingFirst = 0,
  trackLengthM,
  car,
  autoGearbox = false,
  setUp = false,
  extraFieldRows,
  className,
}) => {
  const distance = useRaceDistance(setup.laps, trackLengthM);
  const tx = useTranslations("menu.raceRules");
  const stx = useTranslations("settings.rows");
  const mtx = useTranslations("hud.multiplayerPanel");
  const pause = context === "pause";
  const aggressionHint: Record<RaceAggression, string> = {
    clean: tx("aggressionClean"),
    normal: tx("aggressionNormal"),
    hard: tx("aggressionHard"),
  };
  // A distance longer than a tank runs without Fuel use (no fuel goes in during a race): said here, where it can be
  // changed. V4's own cars only: a TS race, and one in a car with physics of its own, says it on its grid
  const opponentCap = currentOpponentCap();
  const effectiveOpponents = Math.min(setup.opponents, opponentCap);
  /** The cars in the field, the player's first */
  const fieldCars = car ? [...new Set([car.id, ...quickRaceCars(car.id, setup.aiCars, effectiveOpponents)])] : [];
  // With several cars in the field, the one that gets the least far on its tank decides (`fillRaceFuel`)
  const fuelShort =
    car && !car.own && v4Races()
      ? fieldCars
          .flatMap((id) => {
            const { physics, title } = id === car.id ? { physics: car.vehicle, title: car.title } : carById(id);
            const short = v4RaceFuelShort(setup, physics, trackLengthM);
            return short ? [{ ...short, title }] : [];
          })
          .reduce<ReturnType<typeof shorter>>(shorter, null)
      : null;
  const opponentOptions = opponentCounts(opponentCap).map((n) => ({ id: String(n), label: tx("opponents", { count: n }) }));
  // Pause with the switch at hand (not online, not on a hill climb): one row says whether there is a field and how big
  const canSwitch = pause && onToggleAiOpponents !== undefined;
  const racing = aiOpponents === true;
  const fieldOff = canSwitch && !racing;
  /**
   * In practice, a field picked for a race not started yet: the race waits for Start race, so the player can set it
   * up first (#21: picking a field used to restart the session into the race at once)
   */
  const [picked, setPicked] = useState(setUp);
  const waiting = fieldOff && picked;
  // In practice the race and its rules are for an AI race that is not running: they wait behind a fold, until a field
  // is picked for one
  const folded = fieldOff && !picked;
  const heavy = !fieldOff && effectiveOpponents > HEAVY_FIELD;
  // Any change of field restarts: the shell rebuilds a running AI race from the lights, and the switch restarts the
  // session either way
  const fieldHint = canSwitch
    ? racing
      ? heavy
        ? tx("restartRaceHeavy")
        : tx("restartRace")
      : waiting
        ? qualifyingFirst
          ? tx("startQualifyingWhenReady", { minutes: String(qualifyingFirst) })
          : tx("startWhenReady")
        : tx("pickToSetUp")
    : heavy
      ? tx("heavyField")
      : undefined;

  const pickField = (id: string) => {
    if (id === OFF) {
      setPicked(false);
      if (racing) onToggleAiOpponents?.();
      return;
    }
    const opponents = Number(id);
    // The title, an online race, or an AI race running (the shell restarts it with the new field)
    if (!fieldOff) {
      onChange({ opponents });
      return;
    }
    // From practice: the field is kept, and the race waits for Start race
    if (opponents !== setup.opponents) onChange({ opponents });
    setPicked(true);
  };
  /** Start race from practice: the session switches to the AI race with the field and rules set here */
  const startRace = () => {
    setPicked(false);
    (onStartRace ?? onToggleAiOpponents)?.();
  };

  const raceRows = (
    <>
      {/* Laps, or a time (race-length.ts): when the time is up the leader finishes its lap, then everyone else theirs */}
      <SettingRow label={tx("length")} hint={setup.length === "time" ? tx("lengthTimeHint") : undefined}>
        <Segmented<RaceLengthMode>
          options={[
            { id: "laps", label: tx("lengthLaps") },
            { id: "time", label: tx("lengthTime") },
          ]}
          value={setup.length}
          onChange={(length) => onChange({ length })}
        />
      </SettingRow>
      {setup.length === "time" ? (
        <SettingRow label={tx("raceTime")}>
          <Segmented<string>
            options={RACE_MINUTE_OPTIONS.map((m) => ({ id: String(m), label: tx("raceMinutes", { minutes: String(m) }) }))}
            value={String(setup.minutes)}
            onChange={(m) => onChange({ minutes: Number(m) })}
          />
        </SettingRow>
      ) : (
        <SettingRow label={tx("laps")} hint={distance ?? undefined}>
          <Stepper value={setup.laps} min={1} max={50} onChange={(laps) => onChange({ laps })} />
        </SettingRow>
      )}
      {/* Required stops (pit/ai-pit.ts): the AI cars make them too; a race too short for one has none */}
      <SettingRow label={tx("pitStops")} hint={setup.pitStops ? tx("pitStopsHint") : undefined}>
        <Segmented<"0" | "1" | "2">
          options={[
            { id: "0", label: tx("pitStopsNone") },
            { id: "1", label: "1" },
            { id: "2", label: "2" },
          ]}
          value={String(Math.min(2, setup.pitStops ?? 0)) as "0" | "1" | "2"}
          onChange={(n) => onChange({ pitStops: Number(n) })}
        />
      </SettingRow>
      <SettingRow label={tx("qualifying")} hint={setup.qualifying ? tx("qualifyingHint") : undefined}>
        <Segmented<QualifyingOption>
          options={QUALIFYING_MINUTES.map((m) => ({ id: qualifyingOption(m), label: m ? tx("qualifyingMinutes", { minutes: String(m) }) : tx("qualifyingOff") }))}
          value={qualifyingOption(setup.qualifying)}
          onChange={(m) => onChange({ qualifying: Number(m) as QualifyingMinutes })}
        />
      </SettingRow>
      {/* Qualifying sets the grid: the slot and the AI order are the setup's only without it */}
      {setup.qualifying ? null : (
        <>
          <SettingRow label={tx("gridSlot")}>
            <Segmented<PlayerGridSlot>
              options={(["front", "middle", "back", "random"] as const).map((id) => ({ id, label: PLAYER_GRID_LABELS[id] }))}
              value={setup.grid}
              onChange={(grid) => onChange({ grid })}
            />
          </SettingRow>
          <SettingRow label={tx("aiGrid")} hint={setup.aiGrid === "qualifying" ? tx("aiGridHint") : undefined}>
            <Segmented<AiGridOrder>
              options={(["qualifying", "pace", "reversed"] as const).map((id) => ({ id, label: AI_GRID_LABELS[id] }))}
              value={setup.aiGrid}
              onChange={(aiGrid) => onChange({ aiGrid })}
            />
          </SettingRow>
        </>
      )}
      <SettingRow label={tx("start")} hint={setup.startMode === "auto" ? tx("startHint") : undefined}>
        <Segmented<RaceStartChoice>
          options={(["auto", "standing", "rolling"] as const).map((id) => ({ id, label: RACE_START_LABELS[id] }))}
          value={setup.startMode}
          onChange={(startMode) => onChange({ startMode })}
        />
      </SettingRow>
      {/* The same choice as Settings > Driving > Launch */}
      <SettingRow
        label={tx("launch")}
        hint={
          setup.startMode === "rolling"
            ? tx("launchRolling")
            : autoGearbox
              ? stx("autoClutch.off.gearbox")
              : RACE_START_MODE_HINTS[setup.launch]
        }
      >
        <Segmented<RaceStartMode>
          options={RACE_START_MODES.map((id) => ({
            id,
            label: RACE_START_MODE_LABELS[id],
            disabled: autoGearbox && id === "manual",
          }))}
          value={autoGearbox ? "assisted" : setup.launch}
          onChange={(launch) => onChange({ launch })}
        />
      </SettingRow>
    </>
  );

  const rulesRows = (
    <>
      <SettingRow label={tx("rules")} hint={RULE_PRESET_HINTS[setup.rulePreset]}>
        <Segmented<RulePresetId>
          options={(["auto", "open_wheel", "endurance_sprint"] as const).map((id) => ({ id, label: RULE_PRESET_LABELS[id] }))}
          value={setup.rulePreset}
          onChange={(rulePreset) => onChange({ rulePreset })}
        />
      </SettingRow>
      <SettingRow label={tx("trackLimits")} hint={setup.trackLimits === "off" ? tx("trackLimitsOff") : undefined}>
        <Segmented<TrackLimitsChoice>
          options={(["auto", "off"] as const).map((id) => ({ id, label: TRACK_LIMITS_CHOICE_LABELS[id] }))}
          value={setup.trackLimits}
          onChange={(trackLimits) => onChange({ trackLimits })}
        />
      </SettingRow>
      <SettingRow label={tx("damage")}>
        <Segmented<DamageLevel>
          options={DAMAGE_LEVELS.map((id) => ({ id, label: DAMAGE_LEVEL_LABELS[id] }))}
          value={setup.damage}
          onChange={(damage) => onChange({ damage })}
        />
      </SettingRow>
      {/* The race alone burns fuel (race-fuel.ts): practice and qualifying keep their fixed load, so the hint says so */}
      <SettingRow label={tx("fuelUse")} hint={setup.fuelUse ? tx("fuelUseHint") : tx("fuelUseOffHint")}>
        <Segmented<"off" | "on">
          options={[
            { id: "off", label: tx("fuelUseOff") },
            { id: "on", label: tx("fuelUseOn") },
          ]}
          value={setup.fuelUse ? "on" : "off"}
          onChange={(v) => onChange({ fuelUse: v === "on" })}
        />
      </SettingRow>
      <StatusBanner
        tone="warn"
        politeness="polite"
        className="py-1"
        action={
          fuelShort ? (
            <span className="flex flex-wrap gap-2">
              {fuelShort.shorten ? (
                <Button size="sm" variant="secondary" onClick={() => onChange(fuelShort.shorten!)}>
                  {fuelShort.shorten.minutes !== undefined
                    ? tx("fuelShortenTime", { minutes: String(fuelShort.shorten.minutes) })
                    : tx("fuelShortenLaps", { laps: fuelShort.shorten.laps ?? 1 })}
                </Button>
              ) : null}
              <Button size="sm" variant="secondary" onClick={() => onChange({ fuelUse: false })}>
                {tx("fuelRaceWithout")}
              </Button>
            </span>
          ) : undefined
        }
      >
        {fuelShort
          ? tx("fuelTooLong", {
              need: shownKg(fuelShort.needKg, "up"),
              tank: shownKg(fuelShort.tankKg, "down"),
              laps: fuelShort.lapsPossible,
              car: fuelShort.title,
            })
          : null}
      </StatusBanner>
    </>
  );

  return (
    // data-nav-columns: up / down read down the field card, the race card, then the rules (menu-shell's reading order).
    // Two columns once there is room: the rules under the short field card, the race beside both
    <div className={className ?? "@container"}>
      <div
        data-nav-columns=""
        className="grid grid-cols-1 items-start gap-3 @min-[732px]:grid-cols-2 @min-[732px]:[grid-template-areas:'field_race'_'rules_race']"
      >
        <Card title={tx("field")} className="@min-[732px]:[grid-area:field]">
          {/* One control for the field on both screens: a list, which commits once (in pause a new field restarts the
              race, where a stepper would restart it on every step). Pause adds Off, for practice */}
          <SettingRow label={tx("aiOpponents")} hint={fieldHint}>
            <Select
              options={canSwitch && !(setUp && fieldOff) ? [{ id: OFF, label: tx("fieldOff") }, ...opponentOptions] : opponentOptions}
              value={fieldOff && !picked ? OFF : String(effectiveOpponents)}
              onChange={pickField}
              className="w-32"
            />
          </SettingRow>
          {car && hasClassmates(car.id) ? (
            <SettingRow
              label={tx("aiCars")}
              hint={racing ? tx("restartRace") : setup.aiCars === "class" ? tx("aiCarsHint", { cars: fieldCars.slice(1).map((id) => carById(id).title).join(", ") }) : undefined}
            >
              <Segmented<AiCars>
                options={[
                  { id: "same", label: tx("aiCarsSame") },
                  { id: "class", label: tx("aiCarsClass") },
                ]}
                value={setup.aiCars}
                onChange={(aiCars) => onChange({ aiCars })}
              />
            </SettingRow>
          ) : null}
          {onChangeAiSkill ? (
            <SettingRow label={tx("aiLevel")}>
              <Slider
                value={Math.round(aiSkill)}
                min={0}
                max={100}
                step={1}
                bigStep={5}
                defaultValue={AI_SKILL_DEFAULT}
                format={(v) => `${aiSkillLabel(v)} ${v}`}
                onChange={onChangeAiSkill}
              />
            </SettingRow>
          ) : null}
          <SettingRow label={tx("aiAggression")} hint={aggressionHint[setup.aggression]}>
            <Segmented<RaceAggression>
              options={(["clean", "normal", "hard"] as const).map((id) => ({ id, label: RACE_AGGRESSION_LABELS[id] }))}
              value={setup.aggression}
              onChange={(aggression) => onChange({ aggression })}
            />
          </SettingRow>
          {extraFieldRows}
        </Card>

        {folded ? (
          // Every row still one press away, in the same order, without two cards of them for a race that is not on
          <Card title={tx("aiRace")} description={tx("aiRaceHint")} className="@min-[732px]:[grid-area:race]">
            <Disclosure moreLabel={tx("showRows")} lessLabel={tx("hideRows")}>
              {raceRows}
              {rulesRows}
            </Disclosure>
          </Card>
        ) : (
          <>
            <Card title={tx("race")} description={pause ? tx("raceApplies") : undefined} className="@min-[732px]:[grid-area:race]">
              {raceRows}
            </Card>
            <Card title={tx("rulesCard")} description={pause ? tx("rulesApplies") : undefined} className="@min-[732px]:[grid-area:rules]">
              {rulesRows}
            </Card>
          </>
        )}
      </div>
      {/* Pause, a race set up from practice and waiting to start: Start race is pinned to the bottom of the screen while
          the rows scroll under it, as the title's Race panel pins its own (RaceSetupPanel). It was a small row in the
          Field card, and players could not find how to start (playtest) */}
      {waiting ? (
        <div className="pointer-events-none sticky bottom-0 z-10 pt-3 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <div
            data-nav-pinned=""
            className="pointer-events-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lc-card border border-lc-line bg-lc-carbon py-2.5 pe-2.5 ps-4.5 shadow-lc-pop phone:gap-x-3"
          >
            <span className={PINNED_START.words}>
              <span className="lc-row-label truncate">{tx("readyToRace")}</span>
              <span className="lc-hint truncate phone:hidden">{tx("opponents", { count: effectiveOpponents })}</span>
            </span>
            <Button variant="primary" size="lg" className={PINNED_START.button} onClick={startRace} data-sound="start">
              {qualifyingFirst ? mtx("drivers.startQualifying", { minutes: qualifyingFirst }) : tx("startRace")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
};
