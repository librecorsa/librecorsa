"use client";

import React, { useState } from "react";
import { useLocale, useTranslations } from "use-intl/react";
import {
  Button,
  Card,
  ConfirmDialog,
  OptionTile,
  OptionTileGroup,
  type OptionTileProps,
  Segmented,
  Select,
  SettingRow,
  Slider,
  Toggle,
  useSettingsDetail,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { t } from "@/i18n/runtime";
import { defaultPlayerSettings, type PlayerSettings } from "@/lib/settings/player-settings";
import { useSettingsEnv, type SettingsEnv } from "./env";

/**
 * One definition per setting: its label, hint, control, how to read and write it and its default. The Settings
 * screen and first-run setup draw the same definition, so a setting has one label and one control everywhere.
 *
 * Text is read in the current language each time a row is drawn: a label may be a getter (`get label() { return
 * t(...) }`); a hint, the options and an off reason may be functions. The row makers below keep getters as getters.
 */

type Text = string | ((env: SettingsEnv) => string | undefined);

interface RowBase<T> {
  id: string;
  label: string;
  hint?: Text;
  /** Omitted from first-run setup */
  advanced?: boolean;
  /** Why the row cannot be used right now (missing hardware); null or undefined when it can */
  off?: (env: SettingsEnv) => string | null | undefined;
  /** Not drawn right now, as it has no meaning with the other settings (its card's Reset still covers it) */
  hidden?: (env: SettingsEnv) => boolean;
  // Method syntax on purpose: a row of a narrower value type (a union of ids) still fits
  read(env: SettingsEnv): T;
  write(env: SettingsEnv, value: T): void;
  initial(env: SettingsEnv): T;
}

export interface ToggleDef extends RowBase<boolean> {
  kind: "toggle";
}

export interface SliderDef extends RowBase<number> {
  kind: "slider";
  min: number;
  max: number | ((env: SettingsEnv) => number);
  step: number;
  bigStep?: number;
  format?: (value: number, env: SettingsEnv) => string;
  /**
   * A value named under the track at its place: 1 (100 %) on a slider whose range goes past 100 %, so 100 % is never
   * taken for the end of the range
   */
  mark?: number;
}

export interface ChoiceOption {
  id: string;
  label: string;
  /** One line under the label (tiles, the select's list) */
  detail?: string;
  disabled?: boolean;
}

export interface ChoiceDef extends RowBase<string> {
  /** Segmented: cheap, changes as the cursor moves. Select and tiles: change once, on A / Enter / click */
  kind: "segmented" | "select" | "tiles";
  options: readonly ChoiceOption[] | ((env: SettingsEnv) => readonly ChoiceOption[]);
  /** Tiles: columns from `sm` up (from the env when the options it shows vary) */
  columns?: 2 | 3 | 4 | 5 | ((env: SettingsEnv) => 2 | 3 | 4 | 5);
  /** Tiles: a picture above each title */
  media?: (id: string, chosen: boolean) => React.ReactNode;
  /** Tiles: a picture edge to edge over each tile (`OptionTile`'s `picture`), in place of `media` */
  picture?: (id: string) => React.ReactNode;
  /** ...and its height, where the tiles have room for a tall one (default `md`) */
  pictureSize?: OptionTileProps["pictureSize"];
}

export type RowDef = ToggleDef | SliderDef | ChoiceDef;

type S = PlayerSettings;

/** Read, write and default of a value inside the saved settings; the default is this device's (Medium on a touch screen) */
export function lens<T>(get: (s: S) => T, put: (s: S, value: T) => S) {
  return {
    read: (env: SettingsEnv) => get(env.settings),
    write: (env: SettingsEnv, value: T) => env.update((s) => put(s, value)),
    initial: () => get(defaultPlayerSettings()),
  };
}

type Group = "hud" | "graphics" | "touch" | "wheel" | "padTuning" | "keyboardTuning" | "mousePedals" | "audio" | "profile";

/** A field of one of the settings' groups (`hud.radar`, `wheel.ffbGain`) */
const inGroup =
  <G extends Group>(group: G) =>
  <K extends keyof S[G]>(key: K) =>
    lens<S[G][K]>(
      (s) => s[group][key],
      (s, value) => ({ ...s, [group]: { ...(s[group] as object), [key]: value } }) as S,
    );

export const hud = inGroup("hud");
export const graphics = inGroup("graphics");
export const touch = inGroup("touch");
export const wheel = inGroup("wheel");
export const pad = inGroup("padTuning");
export const kb = inGroup("keyboardTuning");
export const mouse = inGroup("mousePedals");
export const audio = inGroup("audio");
export const profile = inGroup("profile");
export const top = <K extends keyof S>(key: K) => lens<S[K]>((s) => s[key], (s, value) => ({ ...s, [key]: value }));

/** A row of `kind` from its definition, copied property by property so a getter (a label in the current language) stays one */
const makeRow = <K extends RowDef["kind"], D extends object>(kind: K, d: D) =>
  Object.defineProperties({ kind } as { kind: K } & D, Object.getOwnPropertyDescriptors(d));

export const toggle = (d: Omit<ToggleDef, "kind">): ToggleDef => makeRow("toggle", d);
export const slider = (d: Omit<SliderDef, "kind">): SliderDef => makeRow("slider", d);
export const choice = (kind: ChoiceDef["kind"], d: Omit<ChoiceDef, "kind">): ChoiceDef => makeRow(kind, d);

/**
 * The same choice drawn with another control (the pause menu's quick settings: the graphics preset as a list, not as
 * tiles), its label still read in the current language
 */
export const asKind = (def: ChoiceDef, kind: ChoiceDef["kind"]): ChoiceDef =>
  Object.defineProperties({} as ChoiceDef, { ...Object.getOwnPropertyDescriptors(def), kind: { value: kind, enumerable: true } });

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const pctOrOff = (v: number) => (v <= 0 ? t("settings.values.off") : pct(v));

const same = (a: unknown, b: unknown) =>
  typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-6 : a === b;

const textOf = (t: Text | undefined, env: SettingsEnv) => (typeof t === "function" ? t(env) : t);

/** The row's state: whether it differs from its default, and putting the default back */
export function rowState(def: RowDef, env: SettingsEnv) {
  const value = def.read(env);
  const initial = def.initial(env);
  return {
    value,
    changed: !same(value, initial),
    reset: () => (def as RowBase<typeof initial>).write(env, initial),
  };
}

/** A setting, drawn from its definition: a `SettingRow` with the control its kind asks for */
export function SettingField({ def, first }: { def: RowDef; first?: boolean }) {
  const env = useSettingsEnv();
  // Also what draws the row again in a new language: its label, hint and options are read below
  const tx = useTranslations("settings.field");
  const locale = useLocale();
  const { value, changed, reset } = rowState(def, env);
  const off = def.off?.(env) ?? null;
  const row = {
    settingId: def.id,
    label: def.label,
    hint: textOf(def.hint, env),
    advanced: def.advanced,
    disabled: off !== null,
    disabledReason: off ?? undefined,
    changed,
    onReset: reset,
    resetLabel: tx("resetRow", { setting: def.label.toLocaleLowerCase(locale) }),
    navDefault: first,
  };
  switch (def.kind) {
    case "toggle":
      return (
        <SettingRow {...row}>
          <Toggle checked={value as boolean} onChange={(v) => def.write(env, v)} />
        </SettingRow>
      );
    case "slider": {
      const max = typeof def.max === "function" ? def.max(env) : def.max;
      const format = def.format ? (v: number) => def.format!(v, env) : undefined;
      return (
        <SettingRow {...row} holdReset>
          <Slider
            value={Math.min(max, value as number)}
            min={def.min}
            max={max}
            step={def.step}
            bigStep={def.bigStep}
            defaultValue={def.initial(env)}
            mark={def.mark !== undefined ? { value: def.mark, label: format ? format(def.mark) : String(def.mark) } : undefined}
            format={format}
            onChange={(v) => def.write(env, v)}
          />
        </SettingRow>
      );
    }
    default: {
      const options = typeof def.options === "function" ? def.options(env) : def.options;
      if (def.kind === "segmented") {
        return (
          <SettingRow {...row}>
            <Segmented
              size="sm"
              options={options.map((o) => ({ id: o.id, label: o.label, disabled: o.disabled }))}
              value={value as string}
              onChange={(id) => def.write(env, id)}
            />
          </SettingRow>
        );
      }
      if (def.kind === "select") {
        return (
          <SettingRow {...row}>
            <Select options={options} value={value as string} onChange={(id) => def.write(env, id)} />
          </SettingRow>
        );
      }
      return (
        <SettingRow {...row} stacked>
          <OptionTileGroup aria-label={def.label} columns={(typeof def.columns === "function" ? def.columns(env) : def.columns) ?? 3} className="w-full">
            {options.map((o) => {
              const chosen = o.id === value;
              return (
                <OptionTile
                  key={o.id}
                  checked={chosen}
                  onSelect={() => def.write(env, o.id)}
                  title={o.label}
                  description={o.detail}
                  media={def.media?.(o.id, chosen)}
                  picture={def.picture?.(o.id)}
                  pictureSize={def.pictureSize}
                  disabled={off !== null}
                  navDefault={first && chosen}
                />
              );
            })}
          </OptionTileGroup>
        </SettingRow>
      );
    }
  }
}

/** Every row in a card, laid out in order (the first one is where the cursor lands on the tab) */
export function Fields({ rows, first }: { rows: readonly RowDef[]; first?: boolean }) {
  const env = useSettingsEnv();
  const detail = useSettingsDetail();
  const drawn = rows.filter((r) => !r.hidden?.(env));
  const shown = detail === "simple" ? drawn.filter((r) => !r.advanced) : drawn;
  return (
    <>
      {drawn.map((def) => (
        <SettingField key={def.id} def={def} first={first && def === shown[0]} />
      ))}
    </>
  );
}

export interface SettingsCardProps {
  title: string;
  /** One line under the title */
  description?: React.ReactNode;
  /** The card's rows, drawn in order; its Reset puts these back */
  rows?: readonly RowDef[];
  /** Where the cursor lands on the tab: the first visible row */
  first?: boolean;
  /** Omit the whole card during first-run setup */
  advanced?: boolean;
  /** Content before / after the rows (lists, live meters, actions) */
  before?: React.ReactNode;
  children?: React.ReactNode;
  /** More the card's Reset puts back, beyond its rows: whether any of it differs, and how */
  extraReset?: { changed: boolean; reset: () => void };
  /** What the confirm says goes back, in the current language (default: "these settings") */
  resetWhat?: string;
  className?: string;
}

/**
 * A titled group with one Reset. Only the first-run wizard limits the controls it shows.
 */
export function SettingsCard({
  title,
  description,
  rows = [],
  first,
  advanced,
  before,
  children,
  extraReset,
  resetWhat,
  className,
}: SettingsCardProps) {
  const env = useSettingsEnv();
  const detail = useSettingsDetail();
  const tx = useTranslations("settings.field");
  const locale = useLocale();
  const [asking, setAsking] = useState(false);
  const advancedCard = Boolean(advanced) || (rows.length > 0 && rows.every((r) => r.advanced));
  if (detail === "simple" && advancedCard) {
    return null;
  }
  const states = rows.map((r) => rowState(r, env));
  const changed = states.some((s) => s.changed) || Boolean(extraReset?.changed);
  return (
    <Card
      title={title}
      data-settings-card=""
      description={description}
      className={className}
      action={
        changed ? (
          <Button variant="ghost" size="sm" icon={<Icon name="reset" />} onClick={() => setAsking(true)} data-card-reset="">
            {tx("reset")}
          </Button>
        ) : undefined
      }
    >
      {before}
      <Fields rows={rows} first={first} />
      {children}
      <ConfirmDialog
        open={asking}
        title={tx("resetTitle", { card: title.toLocaleLowerCase(locale) })}
        confirmLabel={tx("resetConfirm")}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          for (const s of states) if (s.changed) s.reset();
          if (extraReset?.changed) extraReset.reset();
          setAsking(false);
        }}
      >
        {resetWhat !== undefined ? tx("resetBody", { what: resetWhat }) : tx("resetBodyDefault")}
      </ConfirmDialog>
    </Card>
  );
}
