"use client";

import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslations } from "use-intl/react";
import { liveDefault, useCursorFollowsLayer } from "@/components/career/layer-focus";
import { useInputMode } from "@/components/menu/input-mode";
import { tabStops, useFocusNav } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";
import { adjacentTab, Button, Card, ConfirmDialog, cx, EmptyState, IconButton, ScreenTransition, StatusBanner, Tabs } from "@/components/ui";
import { Badge } from "@/components/ui/Badge";
import { Icon } from "@/components/ui/icons";
import { KeyCap, PadGlyph, PromptBar, type Prompt } from "@/components/ui/prompts";
import type { CarId } from "@/lib/cars/car-registry";
import { driveOf, nextEntry } from "@/lib/hillclimb/weekend";
import { keyLabel } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { getTrackInfo } from "@/lib/track-registry";
import { useWho, weekendName } from "./hill-ui";
import { HillPaddock } from "./HillPaddock";
import { HillResult } from "./HillResult";
import { HillSetup } from "./HillSetup";
import { HillShootout } from "./HillShootout";
import { HillTiming } from "./HillTiming";
import { HillTrophies } from "./HillTrophies";
import type { HillClimbWeekend } from "./useHillClimbWeekend";

type HillTab = "setup" | "paddock" | "timing" | "trophies";

/**
 * The hill climb weekend's screen (the career screen's shell, with the hill itself from the air behind it): a new
 * weekend, its paddock from Friday to the podium, every time of it, and the trophy cabinet
 */
export const HillClimbScreen: React.FC<{
  hill: HillClimbWeekend;
  trackId: string;
  carId: CarId;
  playerName: string;
  playerCode: string;
  /** The garage of the car that is loaded (the entry's own: `hill.readyCar`) */
  garage: React.ReactNode;
  onGoToStart: (entry: number) => void;
  onGoToVenue: (trackId: string) => void;
}> = ({ hill, trackId, carId, playerName, playerCode, garage, onGoToStart, onGoToVenue }) => {
  useKeyLayout();
  const tx = useTranslations("menu.hillClimb");
  const tc = useTranslations("menu.career");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const panelId = useId();
  const { mode, family } = useInputMode();
  const pad = mode === "pad";
  const { weekend, closeScreen, readyCar, setEntry, atVenue } = hill;
  const who = useWho(weekend, playerName, playerCode);

  const tabs = useMemo<{ id: HillTab; label: string }[]>(
    () =>
      weekend
        ? [
            { id: "paddock", label: tx("tab.paddock") },
            { id: "timing", label: tx("tab.timing") },
            { id: "trophies", label: tx("tab.trophies") },
          ]
        : [
            { id: "setup", label: tx("tab.setup") },
            { id: "trophies", label: tx("tab.trophies") },
          ],
    [weekend !== null, tx], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const [picked, setPicked] = useState<HillTab>(tabs[0].id);
  // A weekend starting or ending changes the tabs: the first of the new ones, unless the tab is still there
  const tab = tabs.some((t) => t.id === picked) ? picked : tabs[0].id;
  const [inGarage, setInGarage] = useState(false);
  const garageOpen = inGarage && tab === "paddock" && atVenue;
  const [givingUp, setGivingUp] = useState(false);
  // Sunday's runs are on: the picture is theirs
  const [air, setAir] = useState(false);
  const onAir = air && tab === "paddock" && !garageOpen;
  // The runs are watched, not read over: the title screen's scrim goes with this one's
  useLayoutEffect(() => {
    if (!onAir) return;
    document.documentElement.setAttribute("data-hill-on-air", "");
    return () => document.documentElement.removeAttribute("data-hill-on-air");
  }, [onAir]);

  // The entry being looked at: the player's pick, else the next one with something to run
  const [entryPick, setEntryPick] = useState<number | null>(null);
  const entry = !weekend ? 0 : weekend.day === "sunday" ? nextEntry(weekend) : (entryPick ?? nextEntry(weekend));
  const toRun = weekend !== null && weekend.day !== "done" && driveOf(weekend, entry) !== null;
  // (a shootout already run too: its car stands by the finish while it leads)
  const shown = weekend?.entries[entry];
  const onShow = weekend?.day === "sunday" && shown !== undefined && shown.final !== null && !shown.closed;
  useEffect(() => {
    if (atVenue && (toRun || onShow)) readyCar(entry);
  }, [atVenue, toRun, onShow, entry, readyCar]);
  useEffect(() => setEntry(entry), [entry, setEntry]);

  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    // The career's attribute: the title menu and its notices step aside for either screen
    root.setAttribute("data-career-open", "");
    requestAnimationFrame(() => liveDefault(rootRef.current, "hill-main")?.focus({ preventScroll: true }));
    return () => {
      root.removeAttribute("data-career-open");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  const handleBack = useCallback(() => {
    if (!garageOpen) return closeScreen();
    setInGarage(false);
    requestAnimationFrame(() => liveDefault(rootRef.current, "hill-main")?.focus({ preventScroll: true }));
  }, [garageOpen, closeScreen]);
  const switchTab = useCallback((dir: 1 | -1) => flushSync(() => setPicked(adjacentTab(tabs, tab, dir))), [tabs, tab]);

  const layer = `${weekend?.id ?? "none"}:${tab}:${garageOpen ? "garage" : (weekend?.day ?? "")}:${atVenue}`;
  useCursorFollowsLayer(rootRef, layer, "hill-main");
  useFocusNav(rootRef, {
    enabled: !givingUp,
    onBack: handleBack,
    onPrevTab: () => switchTab(-1),
    onNextTab: () => switchTab(1),
    keyboardBack: false,
    autoFocus: false,
  });

  // Esc and the Tab trap, as on the career screen (a dialog above this one keeps its own)
  const backRef = useRef(handleBack);
  backRef.current = handleBack;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isMenuNavSuspended()) return;
      const holder = document.activeElement;
      if (e.key === "Tab") {
        if (e.defaultPrevented || (holder && holder !== document.body && !rootRef.current?.contains(holder))) return;
        const items = tabStops(rootRef.current ?? document.body);
        if (!items.length) return;
        e.preventDefault();
        const i = items.indexOf(holder as HTMLElement);
        items[(i + (e.shiftKey ? -1 : 1) + items.length + (i === -1 && e.shiftKey ? 1 : 0)) % items.length].focus();
        return;
      }
      if (e.key !== "Escape") return;
      const dialogs = document.querySelectorAll('[role="dialog"], [role="alertdialog"]');
      if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== rootRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      backRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  const heading = weekendName(weekend?.trackId ?? trackId, tx);
  const venue = weekend ? getTrackInfo(weekend.trackId) : null;
  const prompts: Prompt[] = [
    { action: "move", label: tc("prompts.move") },
    { action: "select", label: tc("prompts.select") },
    { action: "tabs", label: tc("prompts.tabs") },
    { action: "back", label: tc("prompts.back") },
  ];
  const goToStart = (i: number) => {
    setInGarage(false);
    onGoToStart(i);
  };
  const openGarage = () => {
    setInGarage(true);
    requestAnimationFrame(() => liveDefault(rootRef.current, "hill-main")?.focus({ preventScroll: true }));
  };

  const paddock = !weekend ? null : !atVenue ? (
    <Card title={tx("elsewhereTitle", { hill: venue?.name ?? weekend.trackId })} titleAs="h2" description={tx("elsewhereBody")}>
      <div className="mt-3">
        <Button variant="primary" size="lg" icon={<Icon name="trackHillClimb" />} disabled={!venue} onClick={() => onGoToVenue(weekend.trackId)} data-nav-default="">
          {tx("goToHill", { hill: venue?.name ?? weekend.trackId })}
        </Button>
      </div>
    </Card>
  ) : garageOpen ? (
    <div className="flex min-w-0 flex-col gap-3 short:gap-2">
      <span>
        <Button variant="secondary" size="md" icon={<Icon name="back" />} onClick={handleBack} data-nav-default="">
          {tx("backToPaddock")}
        </Button>
      </span>
      {garage}
    </div>
  ) : !hill.ready ? (
    <EmptyState icon={<Icon name="time" />}>{tx("workingOutTimes")}</EmptyState>
  ) : weekend.day === "done" ? (
    <HillResult
      onCue={hill.cue}
      weekend={weekend}
      who={who}
      onFinish={() => {
        hill.endWeekend();
        setPicked("trophies");
      }}
    />
  ) : weekend.day === "sunday" ? (
    <HillShootout key={weekend.entries[entry].batch} hill={hill} weekend={weekend} entry={entry} who={who} onGoToStart={goToStart} onGarage={openGarage} onAir={setAir} />
  ) : (
    <HillPaddock hill={hill} weekend={weekend} entry={entry} onEntry={setEntryPick} who={who} onGoToStart={goToStart} onGarage={openGarage} />
  );

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={heading}
      data-hill-screen=""
      className={cx(onAir ? "from-lc-void/20 via-transparent to-lc-void/30" : "from-lc-void/88 via-lc-void/60 to-lc-void/80", "lc-menu-screen lc-ui-zoom pointer-events-auto fixed inset-0 z-(--z-lc-menu) flex flex-col overflow-y-auto [scrollbar-gutter:stable_both-edges] bg-linear-to-b pt-[max(1.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:pr-[max(2.5rem,env(safe-area-inset-right))] sm:pl-[max(2.5rem,env(safe-area-inset-left))] short:pt-[max(0.5rem,env(safe-area-inset-top))] short:pb-[max(0.5rem,env(safe-area-inset-bottom))]")}
    >
      <div className={cx("mx-auto flex w-full flex-1 flex-col gap-5 short:gap-2", !onAir && "max-w-[1280px]")}>
        <header hidden={onAir} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-lc-line pb-4 short:flex-nowrap short:gap-2 short:pb-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 short:flex-nowrap short:gap-2">
            {/* ui-allow: text-arbitrary a display heading stepped down for a short screen or a long name */}
            <h1 className="lc-h1 m-0 min-w-0 break-words max-sm:text-[30px] short:truncate short:text-[20px] short:leading-normal">{heading}</h1>
            {weekend ? (
              <Badge tone="info" size="md" className="short:h-5 short:px-2">
                {venue?.name ?? weekend.trackId}
              </Badge>
            ) : null}
          </div>
          <div className="flex max-w-full min-w-0 items-center gap-3 short:gap-1.5">
            <Tabs
              aria-label={tx("tabsLabel")}
              navZone="hill-tabs"
              panelId={panelId}
              size="sm"
              tabs={tabs}
              value={tab}
              onChange={setPicked}
              prevPrompt={<span className="inline-flex short:hidden">{pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}</span>}
              nextPrompt={<span className="inline-flex short:hidden">{pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}</span>}
            />
            <span className="inline-flex shrink-0 max-sm:hidden short:hidden">
              <Button size="sm" variant="ghost" icon={<Icon name="close" />} prompt={pad ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>} onClick={closeScreen}>
                {tc("close")}
              </Button>
            </span>
            <span className="hidden shrink-0 max-sm:inline-flex short:inline-flex">
              <IconButton size="sm" variant="ghost" icon={<Icon name="close" />} aria-label={tc("close")} onClick={closeScreen} />
            </span>
          </div>
        </header>

        <StatusBanner tone="warn" emptyClassName="-mt-5 short:-mt-2">
          {hill.settled && tab === "paddock" ? tx("settled") : null}
        </StatusBanner>

        <main id={panelId} data-nav-zone="hill-main" className="flex min-w-0 flex-1 flex-col">
          <ScreenTransition id={layer} direction={garageOpen ? "forward" : "back"} className="flex min-w-0 flex-1 flex-col" layerClassName="flex min-w-0 flex-1 flex-col">
            {tab === "setup" ? (
              <HillSetup
                trackId={trackId}
                carId={carId}
                onStart={(o) => {
                  setEntryPick(null);
                  hill.startWeekend(o);
                }}
              />
            ) : tab === "trophies" ? (
              <HillTrophies save={hill.save} trackId={weekend?.trackId ?? trackId} />
            ) : tab === "timing" && weekend ? (
              <HillTiming weekend={weekend} who={who} />
            ) : (
              paddock
            )}
          </ScreenTransition>
        </main>

        <footer hidden={onAir} className={cx("flex items-center gap-4", weekend && weekend.day !== "done" && tab === "paddock" && !garageOpen ? "justify-between" : "phone:hidden")}>
          <PromptBar prompts={prompts} className="flex-1 phone:hidden" />
          {weekend && weekend.day !== "done" && tab === "paddock" && !garageOpen ? (
            <Button size="sm" variant="ghost" icon={<Icon name="delete" />} onClick={() => setGivingUp(true)}>
              {tx("giveUp")}
            </Button>
          ) : null}
        </footer>
      </div>

      <ConfirmDialog
        open={givingUp}
        tone="danger"
        icon={<Icon name="delete" />}
        title={tx("giveUpTitle")}
        confirmLabel={tx("giveUp")}
        cancelLabel={tx("keepGoing")}
        onCancel={() => setGivingUp(false)}
        onConfirm={() => {
          setGivingUp(false);
          setInGarage(false);
          hill.endWeekend();
        }}
      >
        {tx("giveUpBody")}
      </ConfirmDialog>
    </div>
  );
};
