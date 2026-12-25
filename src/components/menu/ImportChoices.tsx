"use client";

import React, { useState } from "react";
import { useTranslations } from "use-intl/react";
import { Button, CHOSEN_PILL, Disclosure, HOVER_PILL, Select, TONE_HAIRLINE, Toggle, Well, cx } from "@/components/ui";
import { Icon } from "@/components/ui/icons/Icon";
import { Segmented } from "@/components/ui/Segmented";
import {
  FIX_MODES,
  type CarImportOptions,
  type FixMode,
  type ImportChoice,
  type JobFix,
  type LauncherConverterOptions,
  type LauncherJob,
  type OlderPackage,
} from "@/lib/mods/launcher-imports";

type Tx = ReturnType<typeof useTranslations<"menu.modConvert">>;

/** A choice left to the importer, as the lists show it ("" isn't an id a list can hold) */
const AUTO = "auto";
type Physics = typeof AUTO | NonNullable<CarImportOptions["physics"]>;

/** Where the player's answer to a car's problems is kept, for the next visit. A car's other choices are that car's alone */
const FIXES_KEY = "librecorsa.convert-fixes";

export const savedFixMode = (): FixMode => {
  try {
    const saved = localStorage.getItem(FIXES_KEY);
    if (FIX_MODES.includes(saved as FixMode)) return saved as FixMode;
  } catch {
    // Storage unavailable: the default
  }
  return "fix";
};

const saveFixMode = (mode: FixMode) => {
  try {
    localStorage.setItem(FIXES_KEY, mode);
  } catch {
    // Storage unavailable: chosen for this visit only
  }
};

const fixLabel = (tx: Tx, kind: string): string => {
  switch (kind) {
    case "brake-balance":
      return tx("fixBrakeBalance");
    case "idle":
      return tx("fixIdle");
    case "engine":
      return tx("fixEngine");
    default:
      return kind;
  }
};

/** What a conversion does about a car that can't drive as it was made */
export const FixModeRow: React.FC<{ mode: FixMode; disabled: boolean; onChange: (mode: FixMode) => void }> = ({ mode, disabled, onChange }) => {
  const tx = useTranslations("menu.modConvert");
  const hint = { fix: tx("fixesOnHint"), ask: tx("fixesAskHint"), leave: tx("fixesOffHint") }[mode];
  return (
    <Well className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <span className="lc-body font-semibold text-lc-chalk">{tx("fixesLabel")}</span>
        <Segmented
          aria-label={tx("fixesLabel")}
          aria-describedby="lc-convert-fixes-hint"
          size="sm"
          value={mode}
          disabled={disabled}
          onChange={(next) => {
            saveFixMode(next);
            onChange(next);
          }}
          options={[
            { id: "fix", label: tx("fixesOn") },
            { id: "ask", label: tx("fixesAsk") },
            { id: "leave", label: tx("fixesOff") },
          ]}
        />
      </div>
      <p id="lc-convert-fixes-hint" className="lc-hint m-0 max-w-[70ch]">
        {hint}
      </p>
    </Well>
  );
};

const FixText: React.FC<{ tx: Tx; fix: JobFix }> = ({ tx, fix }) => (
  <span className="flex min-w-0 flex-col">
    <span className="text-lc-chalk">
      {fix.name ? `${fix.name}: ` : ""}
      {fixLabel(tx, fix.kind)}
      {fix.from && fix.to ? <span className="text-lc-slate">{` · ${tx("fixChange", { from: fix.from, to: fix.to })}`}</span> : null}
    </span>
    <span className="lc-hint break-words">{fix.why}</span>
  </span>
);

/** What a conversion changed in the cars' data so that they drive */
export const FixList: React.FC<{ fixes: JobFix[] }> = ({ fixes }) => {
  const tx = useTranslations("menu.modConvert");
  if (!fixes.length) return null;
  return (
    <div className="flex flex-col gap-1">
      <p className="lc-body m-0">{tx("fixesMade", { count: fixes.length })}</p>
      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {fixes.map((f, i) => (
          <li key={i} className="lc-body m-0 flex gap-2">
            <Icon name="garage" className="mt-0.5 shrink-0 text-lc-slate" />
            <FixText tx={tx} fix={f} />
          </li>
        ))}
      </ul>
    </div>
  );
};

/** The warnings that aren't a fix said again (the converter says each fix as a warning too, for older panels) */
export const besideFixes = (warnings: string[], fixes: JobFix[]): string[] => {
  const said = new Set(fixes.flatMap((f) => [f.why, `${f.name}: ${f.why}`]));
  return warnings.filter((w) => !said.has(w));
};

/** A choice: its name beside its control (which carries the same name for a screen reader) */
const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
    <span className="lc-body text-lc-chalk">{label}</span>
    {children}
  </div>
);

/** What is sent for the choices: nothing at all where every one is left to the importer */
const cleaned = (o: CarImportOptions): CarImportOptions | undefined => {
  const out: CarImportOptions = {
    ...(o.class ? { class: o.class } : {}),
    ...(o.base ? { base: o.base } : {}),
    ...(o.physics ? { physics: o.physics } : {}),
    ...(o.sound ? { sound: o.sound } : {}),
    ...(o.skins?.length ? { skins: o.skins } : {}),
    ...(o.skipFixes?.length ? { skipFixes: o.skipFixes } : {}),
  };
  return Object.keys(out).length ? out : undefined;
};

export interface CarCheckProps {
  /** A finished check with what it found out of a car */
  job: LauncherJob;
  lists: LauncherConverterOptions;
  mode: FixMode;
  disabled: boolean;
  onConvert: (options: CarImportOptions | undefined) => void;
  onCheck: (options: CarImportOptions | undefined) => void;
}

/**
 * What a check found out of a car, and the choices for its conversion: the changes to make, its class and base car,
 * whose physics, the engine sound and the liveries. Everything starts as the importer would have it.
 */
export const CarCheck: React.FC<CarCheckProps> = ({ job, lists, mode, disabled, onConvert, onCheck }) => {
  const tx = useTranslations("menu.modConvert");
  const car = job.car!;
  const checked = job.options ?? {};
  const fixes = job.fixes ?? [];
  // The changes there are to make: those the check made, and those it was told to leave
  const kinds = [...new Set([...fixes.map((f) => f.kind), ...(checked.skipFixes ?? []).filter((k) => k !== "all")])];
  const [skip, setSkip] = useState<string[]>(checked.skipFixes ?? (mode === "leave" ? kinds : []));
  const [classId, setClassId] = useState(checked.class ?? AUTO);
  const [base, setBase] = useState(checked.base ?? AUTO);
  const [sound, setSound] = useState(checked.sound ?? AUTO);
  const [physics, setPhysics] = useState<Physics>(checked.physics ?? AUTO);
  const [skins, setSkins] = useState<string[]>(checked.skins?.length ? checked.skins : car.liveries);

  const chosen = cleaned({
    class: classId === AUTO ? undefined : classId,
    base: base === AUTO ? undefined : base,
    sound: sound === AUTO ? undefined : sound,
    physics: physics === AUTO ? undefined : physics,
    // In the folder's order, so the same choice always makes the same mod
    skins: skins.length === car.liveries.length ? undefined : car.liveries.filter((s) => skins.includes(s)),
    // With nothing to change, "leave them" still says so: the test drive may find something this check didn't
    skipFixes: kinds.length ? skip : mode === "leave" ? ["all"] : undefined,
  });
  // Whether the check still says how the car would drive with what is chosen
  const drives = (o: CarImportOptions | undefined) => JSON.stringify([o?.class, o?.base, o?.physics, [...(o?.skipFixes ?? [])].sort()]);
  const stale = drives(chosen) !== drives(cleaned(checked));

  const listed = (choices: ImportChoice[], auto: string) => [{ id: AUTO, label: auto }, ...choices.map((c) => ({ id: c.id, label: c.title }))];
  const soundTitle = lists.car.sounds.find((s) => s.id === car.sound)?.title ?? car.sound;
  const physicsOptions: { id: Physics; label: string }[] | null =
    checked.physics === "base" || (car.physics === "own" && checked.physics !== "keep")
      ? [
          { id: AUTO, label: tx("physicsOwn") },
          { id: "base", label: tx("physicsBase") },
        ]
      : checked.physics === "keep" || car.keepable
        ? [
            { id: AUTO, label: tx("physicsBase") },
            { id: "keep", label: tx("physicsOwn") },
          ]
        : null;

  return (
    <div className="flex flex-col gap-3">
      <p className="lc-body m-0">
        {car.physics === "own" ? tx("checkOwn", { base: car.base.title }) : tx("checkBase", { base: car.base.title })}
        {car.keepable ? ` ${tx("checkKeepable")}` : ""}
      </p>
      {kinds.length ? (
        <div className="flex flex-col gap-1.5">
          <p className="lc-body m-0">{tx("fixesFound", { count: kinds.length })}</p>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {kinds.map((kind) => (
              <li key={kind} className="flex items-start justify-between gap-3">
                <span className="flex min-w-0 flex-col gap-1">
                  {fixes.some((f) => f.kind === kind) ? (
                    fixes.filter((f) => f.kind === kind).map((f, i) => <FixText key={i} tx={tx} fix={f} />)
                  ) : (
                    <span className="lc-body text-lc-chalk">{fixLabel(tx, kind)}</span>
                  )}
                </span>
                <Toggle
                  aria-label={fixLabel(tx, kind)}
                  checked={!skip.includes(kind) && !skip.includes("all")}
                  disabled={disabled}
                  onChange={(on) => setSkip((s) => (on ? s.filter((k) => k !== kind && k !== "all") : [...s.filter((k) => k !== kind), kind]))}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Disclosure moreLabel={tx("choices")} lessLabel={tx("hideChoices")}>
        <div className="flex flex-col gap-2.5 pt-1">
          {physicsOptions ? (
            <Row label={tx("choicePhysics")}>
              <Segmented aria-label={tx("choicePhysics")} size="sm" value={physics} disabled={disabled} onChange={setPhysics} options={physicsOptions} />
            </Row>
          ) : null}
          <Row label={tx("choiceBase")}>
            <Select
              aria-label={tx("choiceBase")}
              value={base}
              disabled={disabled}
              onChange={setBase}
              options={listed(lists.car.bases, checked.base ? tx("automatic") : tx("automaticIs", { choice: car.base.title }))}
            />
          </Row>
          <Row label={tx("choiceClass")}>
            <Select
              aria-label={tx("choiceClass")}
              value={classId}
              disabled={disabled}
              onChange={setClassId}
              options={listed(lists.car.classes, checked.class ? tx("automatic") : tx("automaticIs", { choice: car.class.title }))}
            />
          </Row>
          <Row label={tx("choiceSound")}>
            <Select
              aria-label={tx("choiceSound")}
              value={sound}
              disabled={disabled}
              onChange={setSound}
              options={listed(lists.car.sounds, car.ownSound ? tx("soundOwn") : tx("automaticIs", { choice: soundTitle }))}
            />
          </Row>
          {car.liveries.length > 1 ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="lc-body text-lc-chalk">{tx("choiceLiveries", { chosen: skins.length, total: car.liveries.length })}</span>
                {skins.length < car.liveries.length ? (
                  <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setSkins(car.liveries)}>
                    {tx("allLiveries")}
                  </Button>
                ) : (
                  <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setSkins(car.liveries.slice(0, 1))}>
                    {tx("firstLivery")}
                  </Button>
                )}
              </div>
              <div role="group" aria-label={tx("choiceLiveries", { chosen: skins.length, total: car.liveries.length })} className="flex max-h-56 flex-wrap gap-1.5 overflow-auto p-1">
                {car.liveries.map((s) => {
                  const on = skins.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      aria-pressed={on}
                      // A car needs one paint
                      disabled={disabled || (on && skins.length === 1)}
                      onClick={() => setSkins((all) => (on ? all.filter((x) => x !== s) : [...all, s]))}
                      className={cx("lc-chip-text max-w-full truncate rounded-full border-0 px-3 py-1.5 pointer-coarse:min-h-11", on ? CHOSEN_PILL : cx("bg-transparent text-lc-slate", HOVER_PILL))}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>
      </Disclosure>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="primary" disabled={disabled} onClick={() => onConvert(chosen)}>
          {chosen ? tx("convertChosen") : tx("convert")}
        </Button>
        {stale ? (
          <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onCheck(chosen)}>
            {tx("checkAgain")}
          </Button>
        ) : null}
      </div>
    </div>
  );
};

/** The installed mods an older version of their importer made, to be converted again */
export const OlderMods: React.FC<{ older: OlderPackage[]; disabled: boolean; onUpdate: () => void }> = ({ older, disabled, onUpdate }) => {
  const tx = useTranslations("menu.modConvert");
  if (!older.length) return null;
  const found = older.filter((p) => p.found);
  const missing = older.filter((p) => !p.found);
  const names = (ps: OlderPackage[]) => ps.map((p) => p.name).join(", ");
  return (
    <Well className={cx("flex flex-col gap-2 px-3.5 py-3", TONE_HAIRLINE.info)} role="region" aria-labelledby="lc-older-title">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <p id="lc-older-title" className="lc-body m-0 font-semibold text-lc-chalk">
          {tx("olderTitle", { count: older.length })}
        </p>
        {found.length ? (
          <Button size="sm" variant="secondary" icon={<Icon name="refresh" />} disabled={disabled} onClick={onUpdate}>
            {tx("olderUpdate")}
          </Button>
        ) : null}
      </div>
      {found.length ? <p className="lc-body m-0 break-words">{names(found)}</p> : null}
      <p className="lc-hint m-0 max-w-[70ch]">{tx("olderBody")}</p>
      {missing.length ? <p className="lc-hint m-0 max-w-[70ch] break-words">{tx("olderMissing", { names: names(missing) })}</p> : null}
    </Well>
  );
};
