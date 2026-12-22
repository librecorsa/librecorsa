"use client";

import React, { useMemo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocale, useTranslations } from "use-intl/react";
import {
  adjacentTab,
  Button,
  IconButton,
  NavList,
  NotificationSlot,
  notifications,
  ScreenTransition,
  Tabs,
} from "@/components/ui";
import { Icon } from "@/components/ui/icons";
import { KeyCap, PadGlyph, PromptBar, type Prompt } from "@/components/ui/prompts";
import { keyLabel } from "@/lib/input/bindings";
import { useBackGesture } from "@/lib/back-gesture";
import { useMenuLayout } from "@/lib/touch-ui";
import styles from "./SettingsScreen.module.css";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { focusables, scrollPast, tabStops, useFocusNav, useMoveHandler } from "@/components/menu/useFocusNav";
import { isMenuNavSuspended } from "@/components/menu/useMenuNav";
import { currentInputMode, useInputMode } from "@/components/menu/input-mode";
import { t } from "@/i18n/runtime";
import { SettingsEnvProvider, type SettingsEnv } from "./env";
import { isTouchDevice } from "@/lib/input/touch-input";
import { accountActions, useAccountState } from "@/lib/account/account-store";
import { CURSOR_ROW } from "@/components/ui/styles";
import { SettingsSearch, type SettingsDestination } from "./SettingsSearch";
import { settingsSections, type SettingsCategory } from "./sections";

export type { SettingsCategory } from "./sections";

const PANE = "settings-pane";
const TABS = "settings-tabs";
const NAV = "settings-nav";

const isTextEntry = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement && !["range", "checkbox", "radio", "button", "submit", "color"].includes(el.type));

export interface SettingsScreenProps {
  env: SettingsEnv;
  /** The category (and tab) it opens on */
  initialCategory?: SettingsCategory;
  initialTab?: string;
  onClose: () => void;
}

/** Title and pause share the same destinations. A portrait screen shows the index and the page one at a time. */
export function SettingsScreen({ env, initialCategory, initialTab, onClose }: SettingsScreenProps) {
  useKeyLayout();
  const layout = useMenuLayout();
  const single = layout === "portrait";
  const [pageOpen, setPageOpen] = useState(Boolean(initialCategory) || !single);
  const directory = single && !pageOpen;
  const [searching, setSearching] = useState(false);
  const [touch] = useState(isTouchDevice);
  const tx = useTranslations("settings.screen");
  const locale = useLocale();
  const accounts = useAccountState().phase !== "off";
  const categories = useMemo(() => settingsSections(touch, accounts), [locale, accounts, touch]);
  const list = useMemo(() => new Intl.ListFormat(locale, { type: "unit", style: "short" }), [locale]);
  const items = categories.map((c) => ({
    id: c.id,
    label: c.label,
    icon: <Icon name={c.icon} size="md" />,
    description: list.format(c.summary ?? c.tabs.map((page) => page.label)),
  }));
  const showDirectory = () => setPageOpen(false);
  useBackGesture(true, onClose);
  useBackGesture(single && pageOpen, showDirectory);
  const rootRef = useRef<HTMLDivElement | null>(null);
  // Closing Settings is a save point: what changed here goes to the account's cloud save shortly after. Its own
  // notices go with it, or the store would keep one for the next time Settings opens
  useEffect(
    () => () => {
      accountActions.pushSoon();
      notifications.dismissAll("settings");
    },
    [],
  );
  const paneId = useId();
  const [category, setCategory] = useState<SettingsCategory>(initialCategory ?? "driving");
  const [tabFor, setTabFor] = useState<Partial<Record<SettingsCategory, string>>>(() =>
    initialTab ? { [category]: initialTab } : {},
  );
  const cat = categories.find((c) => c.id === category) ?? categories[0];
  const tab = cat.tabs.find((t) => t.id === tabFor[category]) ?? cat.tabs[0];
  const hasTabs = !directory && cat.tabs.length > 1;
  const { mode, family } = useInputMode();
  const pad = mode === "pad";

  // The page shown: its key is what the pane's transition follows
  const pageKey = `${category}/${tab.id}`;
  // A short tab should not inherit the scroll position of a long one. Restore focus separately
  // so a shoulder press from a control can bring the chosen row into view.
  const paneRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, [pageKey, directory]);
  const [changedBy, setChangedBy] = useState<"category" | "tab">("tab");
  const chooseCategory = (id: SettingsCategory) => {
    setChangedBy("category");
    setCategory(id);
    setPageOpen(true);
  };
  const chooseTab = (id: string) => {
    setChangedBy("tab");
    setTabFor((m) => ({ ...m, [category]: id }));
  };

  const zone = (name: string) => rootRef.current?.querySelector<HTMLElement>(`[data-nav-zone="${name}"]`) ?? null;
  const inZone = (name: string) => {
    const z = zone(name);
    return Boolean(z && document.activeElement && z.contains(document.activeElement));
  };
  const focusEl = (el: HTMLElement | null | undefined) => {
    if (!el) return false;
    (el.focus as (o?: object) => void)({ preventScroll: true, focusVisible: currentInputMode() !== "pointer" });
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  };
  const focusNav = () => focusEl(zone(NAV)?.querySelector<HTMLElement>('[data-nav-default]'));
  const focusBack = () => focusEl(rootRef.current?.querySelector<HTMLElement>("[data-settings-back]"));
  const focusTabs = () => focusEl(zone(TABS)?.querySelector<HTMLElement>('[aria-selected="true"]'));
  /** Into the pane on its first row (never a card's Reset); a choice row on the option it is set to */
  const enterPane = (): boolean => {
    const pane = zone(PANE);
    if (!pane) return false;
    const items = focusables(pane).filter((el) => !el.closest("[data-card-reset]"));
    const first = items.find((el) => el.hasAttribute("data-nav-default")) ?? items[0];
    const checked = first?.closest('[role="radiogroup"]')?.querySelector<HTMLElement>('[aria-checked="true"]');
    return focusEl(checked ?? first);
  };

  const goTo = (result: SettingsDestination) => {
    flushSync(() => {
      setSearching(false);
      chooseCategory(result.category);
      setTabFor((prev) => ({ ...prev, [result.category]: result.tab }));
    });
    // The new page is live immediately. Ignore the leaving page and let the dialog restore focus first.
    requestAnimationFrame(() => {
      const pane = paneRef.current;
      if (!pane) return;
      const label = Array.from(pane.querySelectorAll<HTMLElement>("label, h3, button")).find((el) =>
        !el.closest("[inert]") && el.textContent?.trim() === result.label,
      );
      const target = result.row
        ? pane.querySelector<HTMLElement>(`[data-setting-row="${CSS.escape(result.row)}"]`)
        : label?.closest<HTMLElement>("[data-setting-row], [data-settings-card]");
      if (!target || target.closest("[inert]")) return void enterPane();
      const stops = focusables(target).filter((el) => !el.hasAttribute("data-card-reset"));
      const first = stops.find((el) => el.getAttribute("aria-checked") === "true") ?? stops[0];
      if (first && !isTextEntry(first)) focusEl(first);
      else {
        target.tabIndex = -1;
        target.focus({ preventScroll: true });
      }
      target.scrollIntoView({ block: "center", inline: "nearest" });
    });
  };

  /**
   * Up / down inside the pane stay inside it (row by row, never across to the category list beside it); up from the
   * top row goes to the tab strip
   */
  const moveInPane = (dir: "up" | "down"): boolean => {
    const pane = zone(PANE);
    const from = document.activeElement as HTMLElement | null;
    if (!pane || !from) return false;
    // A control alone in its row is seen as the row; a row of several (tiles, a key's slots) keeps each one's own box
    const boxOf = (el: HTMLElement) => {
      const row = el.closest("[data-setting-row]");
      return (row && focusables(row).length === 1 ? row : el).getBoundingClientRect();
    };
    const a = boxOf(from);
    const ax = a.left + a.width / 2;
    let best: HTMLElement | null = null;
    let bestScore = Infinity;
    for (const el of focusables(pane)) {
      if (el === from || el.closest("[data-card-reset]")) continue;
      const b = boxOf(el);
      const ahead = dir === "down" ? b.top - (a.bottom - 4) : a.top + 4 - b.bottom;
      if (ahead < 0) continue;
      const side = Math.max(0, b.left - a.right, a.left - b.right) || Math.abs(b.left + b.width / 2 - ax) * 0.05;
      const score = ahead + side * 2.5;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best) {
      // A choice row is entered on the option it is set to
      const group = best.closest('[role="radiogroup"]');
      const checked = group && !group.contains(from) ? group.querySelector<HTMLElement>('[aria-checked="true"]') : null;
      return focusEl(checked ?? best);
    }
    if (dir === "up" && hasTabs) return focusTabs();
    if (dir === "up") return single ? focusBack() : focusNav();
    // Nothing further that way in the pane: it scrolls on instead, so a card below the last control (Fixed keys) still
    // comes into view, and the cursor stays in the pane
    scrollPast(from, dir);
    return true;
  };

  // Right from the category list enters the pane at its first row; up / down in the pane stay in it
  useMoveHandler((dir) => {
    const rtl = document.documentElement.dir === "rtl";
    if (inZone(NAV) && dir === (rtl ? "left" : "right")) {
      if (directory) {
        (document.activeElement as HTMLElement).click();
        return true;
      }
      return enterPane();
    }
    if (single && inZone(TABS) && dir === "up") return focusBack();
    if (inZone(TABS) && dir === "down") return enterPane();
    if ((dir === "up" || dir === "down") && inZone(PANE)) return moveInPane(dir);
    return false;
  });

  /** One level per press: row, tab strip, category list, close */
  const back = () => {
    if (inZone(PANE) && hasTabs) return void focusTabs();
    if (single) return pageOpen ? showDirectory() : onClose();
    if (!inZone(NAV) && (inZone(PANE) || inZone(TABS))) return void focusNav();
    onClose();
  };

  const switchTab = (dir: 1 | -1) => {
    if (!hasTabs) return;
    const wasInPane = inZone(PANE) || !rootRef.current?.contains(document.activeElement);
    flushSync(() => chooseTab(adjacentTab(cat.tabs, tab.id, dir)));
    // From a row, the new tab starts on its first row; from the strip, the strip follows the choice itself
    if (wasInPane) enterPane();
  };

  useFocusNav(rootRef, {
    onBack: back,
    onPrevTab: () => switchTab(-1),
    onNextTab: () => switchTab(1),
    onAlt: () => setSearching(true),
    keyboardBack: false,
    autoFocus: false,
    // Delete / pad X reset the focused row here, and only here (the prompt bar shows it when the row can)
    rowReset: true,
  });

  // Esc, before anything else hears it: a dialog, a list or a key capture of this screen takes it first (they listen
  // on window, which comes before document); the pause key behind this screen never sees it
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" && !isMenuNavSuspended()) {
        // An open list took it already (it closes and keeps the focus on its control), or something modal over
        // Settings holds the focus (a confirm dialog, a list): theirs, not ours
        const holder = document.activeElement;
        if (e.defaultPrevented || (holder && holder !== document.body && !rootRef.current?.contains(holder))) return;
        // Tab stays inside Settings: past its ends it would reach the menu behind, where Enter starts a drive. Only
        // what Tab itself stops on (a roving option or tab at -1 is not), and every press is ours, so no end leaks
        const items = tabStops(rootRef.current ?? document.body);
        if (!items.length) return;
        e.preventDefault();
        const active = holder;
        let i = items.indexOf(active as HTMLElement);
        // Focus on a part Tab skips (a roving option): count from where it sits
        if (i === -1 && active && rootRef.current?.contains(active)) {
          const after = items.findIndex((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
          i = after === -1 ? items.length : after;
          if (!e.shiftKey) i -= 1;
        }
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i === -1 || i >= items.length - 1 ? 0 : i + 1;
        items[next].focus();
        return;
      }
      if (e.key !== "Escape" || isMenuNavSuspended()) return;
      e.preventDefault();
      e.stopPropagation();
      const target = e.target as Element | null;
      if (isTextEntry(target)) {
        // Out of the field, onto the next control in the pane
        const list = focusables(rootRef.current ?? document.body);
        const next = list.slice(list.indexOf(target as HTMLElement) + 1).find((x) => !isTextEntry(x));
        (target as HTMLElement).blur();
        focusEl(next);
        return;
      }
      backRef.current();
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  // Opens on the category list; closing hands the focus back to where the player was. While open, <html> carries
  // data-settings-open: the title menu under it is not drawn, as its bright parts glowed through the scrim. Set before
  // the first paint, and cleared before the focus goes back, so the menu is drawn again when its entry takes it
  useLayoutEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const root = document.documentElement;
    root.setAttribute("data-settings-open", "");
    return () => {
      root.removeAttribute("data-settings-open");
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
    // Mount only
  }, []);

  // A rotation may replace the rail with the index. Keep a live control focused if it survived.
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (!rootRef.current || rootRef.current.contains(document.activeElement) || searching) return;
      if (single && !directory) {
        if (!focusTabs()) enterPane();
      } else focusNav();
    });
    return () => cancelAnimationFrame(frame);
  }, [single, directory]);

  // Whether the focused row can be reset (Delete / X): the prompt bar says so
  const [rowResettable, setRowResettable] = useState(false);
  useEffect(() => {
    const check = () =>
      setRowResettable(Boolean(document.activeElement?.closest("[data-setting-row]")?.querySelector("[data-row-reset]")));
    check();
    document.addEventListener("focusin", check);
    return () => document.removeEventListener("focusin", check);
  }, [env.settings]);

  const prompts: Prompt[] = [
    { action: "move", label: tx("prompts.move") },
    { action: "select", label: t("menu.prompts.select") },
    ...(!directory ? [{ action: "adjust" as const, label: tx("prompts.change") }] : []),
    ...(hasTabs ? [{ action: "tabs" as const, label: tx("prompts.tabs") }] : []),
    ...(rowResettable ? [{ action: "select" as const, label: tx("prompts.resetRow"), key: "Delete", pad: "x" as const }] : []),
    { action: "back", label: tx("prompts.back") },
  ];

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label={tx("dialogLabel")}
      data-layout={layout}
      className={`lc-menu-screen lc-ui-zoom lc-scrim-menu pointer-events-auto fixed inset-0 z-(--z-lc-menu) ${styles.screen}`}
    >
      <SettingsEnvProvider value={env}>
        <div className={styles.frame}>
          <header className={styles.header}>
            {single && pageOpen ? (
              <IconButton
                data-settings-back=""
                aria-label={tx("categoriesLabel")}
                variant="ghost"
                icon={<Icon name="back" />}
                onClick={showDirectory}
              />
            ) : null}
            <h2 className="lc-h1 m-0">{single && pageOpen ? cat.label : tx("title")}</h2>
            <div className={styles.actions}>
              {layout === "wide" ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Icon name="search" />}
                    prompt={pad ? <PadGlyph button="y" family={family} /> : <KeyCap>{keyLabel("KeyY")}</KeyCap>}
                    onClick={() => setSearching(true)}
                  >
                    {tx("search")}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    prompt={pad ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
                    onClick={onClose}
                  >
                    {tx("close")}
                  </Button>
                </>
              ) : (
                <>
                  <IconButton variant="ghost" icon={<Icon name="search" />} aria-label={tx("search")} onClick={() => setSearching(true)} />
                  <IconButton variant="secondary" icon={<Icon name="close" />} aria-label={tx("close")} onClick={onClose} />
                </>
              )}
            </div>
          </header>

          {directory ? (
            <nav className={styles.directory} data-nav-zone={NAV} data-nav-scroll="" aria-label={tx("categoriesLabel")}>
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`${styles.link} ${CURSOR_ROW}`}
                  data-nav-id={item.id}
                  data-nav-default={item.id === category ? "" : undefined}
                  onClick={() => chooseCategory(item.id)}
                >
                  {item.icon}
                  <span>
                    <span className="lc-title text-lc-tile">{item.label}</span>
                    <span className="lc-hint">{item.description}</span>
                  </span>
                  <Icon name="next" />
                </button>
              ))}
            </nav>
          ) : (
            <div className={styles.body}>
              {!single ? (
                <div
                  className={styles.categories}
                  onClickCapture={(e) => {
                    if (e.detail === 0 && (e.target as Element).closest('[role="tab"]')) requestAnimationFrame(() => enterPane());
                  }}
                >
                  <NavList
                    aria-label={tx("categoriesLabel")}
                    navZone={NAV}
                    panelId={paneId}
                    value={category}
                    onChange={chooseCategory}
                    items={items}
                    vertical
                  />
                </div>
              ) : null}
              <div className={styles.content}>
                {hasTabs ? (
                  <Tabs
                    aria-label={tx("sectionsLabel", { category: cat.label })}
                    navZone={TABS}
                    size={layout === "wide" ? "md" : "sm"}
                    panelId={paneId}
                    tabs={cat.tabs}
                    value={tab.id}
                    onChange={chooseTab}
                    squeeze={layout !== "wide"}
                    prevPrompt={pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}
                    nextPrompt={pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}
                  />
                ) : null}
                <section
                  ref={paneRef}
                  id={paneId}
                  role="tabpanel"
                  aria-label={hasTabs ? tx("paneLabel", { category: cat.label, tab: tab.label }) : cat.label}
                  data-nav-zone={PANE}
                  data-nav-scroll=""
                  className={styles.pane}
                >
                  <ScreenTransition
                    id={pageKey}
                    direction={changedBy === "category" ? "fade" : "lateral"}
                    index={cat.tabs.indexOf(tab)}
                    className="min-w-0"
                    layerClassName="flex min-w-0 flex-col gap-3"
                  >
                    {tab.page}
                  </ScreenTransition>
                </section>
              </div>
            </div>
          )}
          <PromptBar prompts={prompts} className={styles.prompt} />
        </div>
        <div className="pointer-events-none sticky bottom-16 z-10 flex h-0 flex-col justify-end phone:bottom-4">
          <NotificationSlot slot="settings" edge="bottom" max={1} />
        </div>
        {searching ? (
          <SettingsSearch categories={categories} env={env} onPick={goTo} onClose={() => setSearching(false)} />
        ) : null}
      </SettingsEnvProvider>
    </div>
  );
}
