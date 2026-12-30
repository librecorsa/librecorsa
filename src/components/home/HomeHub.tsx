"use client";

import React, { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "use-intl/react";
import { currentInputMode, useInputMode } from "@/components/menu/input-mode";
import { focusables, focusOnHover, useBackHandler, useFocusNav } from "@/components/menu/useFocusNav";
import { SourceChip } from "@/components/SourceChip";
import { Button, EmptyState, MediaTile, Modal, Select, Tabs } from "@/components/ui";
import { CarLiveryPicker } from "./CarLiveryPicker";
import { VenueLayoutPicker } from "./VenueLayoutPicker";
import { Icon } from "@/components/ui/icons";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { KeyCap, PadGlyph, PromptBar, type Prompt } from "@/components/ui/prompts";
import { keyLabel } from "@/lib/input/bindings";
import { useKeyLayout } from "@/lib/input/use-key-layout";
import { CURSOR_TILE, cx, MOTION } from "@/components/ui/styles";
import { withBasePath } from "@/lib/base-path";
import { closeBmcPopup, openBmcPopup } from "@/lib/bmc";
import { countSupportPress } from "@/lib/support-press";
import { BmcCodePanel } from "@/components/support/BmcCodePanel";
import { useSavedInterfaceSettings, useUnits } from "@/lib/settings/ui-prefs";
import { DISTANCE_LABEL, distanceIn, SPEED_LABEL, speedIn } from "@/lib/settings/units";
import { AUTHOR_LINKS, DISCORD_NAME, DISCORD_URL, DOCS_CONTROLS_URL, DOCS_FAQ_URL, DOCS_URL, REPO_URL, SUBREDDIT_NAME, SUBREDDIT_URL } from "@/lib/site";
import { CODE_CONTRIBUTORS } from "@/lib/contributors";
import { useStoreBuild } from "@/lib/use-store-build";
import { APPLE_APP } from "@/lib/store-mode";
import { HolidayGreeting, HolidayLights, HolidaySnow } from "@/components/holiday/Holiday";
import { FeaturedBadges } from "./FeaturedBadges";
import { SupportButton } from "@/components/SupportButton";
import { day, GAME_FACTS, whatsNewCommitsUrl, type HomeCar, type HomeData, type HomeLayout, type HomeLivery, type HomeQualityTexts, type HomeVenue } from "./home-data";
import { useLocalizedHome } from "./home-labels";
import { CommunityBadge } from "@/components/ui/badges/CommunityBadge";
import { CarQualityTag, carQualityText, CarThumb, CircuitQualityTag, OutlineThumb } from "./home-ui";
import styles from "./HomeHub.module.css";
import { useCarLiveries, useCircuitOutlines } from "@/lib/home/home-lazy-data";
import { markWhatsNewSeen, useWhatsNewDays, whatsNewUnseen } from "@/lib/whats-new-seen";
import { preloadVenueHero, VenueHero } from "./VenueHero";
import { LapMap } from "./LapMap";
import { HomeDownloads } from "./HomeDownloads";
import { RELEASE_LINKS } from "@/lib/downloads";
import { HomeLapTimes } from "./HomeLapTimes";
import { bestLapForCircuit } from "@/lib/sim/ghost-summaries";
import { useBestLapSummaries } from "@/lib/sim/use-best-laps";
import { workText } from "@/lib/modder-work";
import { formatLapTime } from "@/components/hud/hud-format";
import type { CustomLiveryColors } from "@/types/f1";
import { CAREER_HREF, DRIVE_HREF, PLAY_HREF, rememberCarSkin, rememberF1Livery, rememberPicks, storedPicks } from "./play";
import { TEXT_LINK } from "./SitePage";

/*
 * The home page, laid out like a console racer's home hub. Sections across the top (Q / E, or a controller's
 * bumpers), big picture tiles underneath: Drive takes most of the screen, the circuit's lap runs in its own tile, the
 * car and the press sit beside it. Circuits and Cars are walls of picture tiles to pick from, each with the game's own
 * badge (Original, Sim grade or Scan; Own or Shared physics); Drive stays in the corner of every section and opens the
 * game (/play) on the picks.
 *
 * A controller or the keyboard drives it like the game's own menus (useFocusNav): the D-pad, stick or arrows move a
 * volt cursor between tiles and cards, A / Enter picks, B / Esc goes back to Home, LB / RB or Q / E switch sections
 * and Start drives.
 */

type Tab = "home" | "circuits" | "cars" | "laps" | "whats-new" | "download" | "about";
/** The sections, each with its label's key (home.hub.tabs in the messages) */
const ALL_TABS = [
  { id: "home", key: "home" },
  { id: "circuits", key: "circuits" },
  { id: "cars", key: "cars" },
  { id: "laps", key: "laps" },
  { id: "whats-new", key: "whatsNew" },
  { id: "download", key: "download" },
  { id: "about", key: "about" },
] as const satisfies readonly { id: Tab; key: string }[];

/** The App Store app is the download: it offers no other platform's (guideline 2.3.10) */
const TABS = APPLE_APP ? ALL_TABS.filter((t) => t.id !== "download") : ALL_TABS;

/** The cyan dot after "What's new" while it holds notes the visitor has not opened (colour is not alone: it is named) */
const UNREAD_DOT = (name: string) => (
  <>
    <span aria-hidden className="inline-flex size-1.5 shrink-0 rounded-full bg-lc-cyan" />
    <span className="sr-only"> {name}</span>
  </>
);

const GUTTER = styles.gutter;
const TILE = cx("group relative cursor-pointer overflow-hidden rounded-lc-card border border-transparent text-start text-lc-chalk no-underline", MOTION, CURSOR_TILE);

const SECTION_ICONS = {
  home: "home", circuits: "circuit", cars: "car", laps: "lapTimes", "whats-new": "press", about: "info", download: "download",
} as const;

/** The phone dock keeps the four driving sections one tap away. The remaining pages share a sheet so their
 * translated names never have to fit into the last few pixels of a sideways tab strip. */
function MobileSections({ tab, go, unread }: { tab: Tab; go: (tab: Tab) => void; unread: boolean }) {
  const tx = useTranslations("home.hub");
  const more = useTranslations("common.disclosure")("more");
  const [open, setOpen] = useState(false);
  const extra = TABS.slice(4);
  const secondary = extra.find((item) => item.id === tab);
  return (
    <nav aria-label={tx("sections")} className={styles.dock} data-nav-zone="sections" data-nav-enter="choice">
      {TABS.slice(0, 4).map(({ id, key }) => (
        <button
          key={id}
          type="button"
          aria-current={tab === id ? "page" : undefined}
          aria-controls={PANEL_ID}
          // Screen readers hear the full label where the button shows the short one
          aria-label={tx(`tabs.${key}`)}
          onClick={() => go(id)}
        >
          <Icon name={SECTION_ICONS[id]} size="md" />
          <span>{tx(key === "laps" ? "lapsShort" : `tabs.${key}`)}</span>
        </button>
      ))}
      <button type="button" aria-haspopup="dialog" aria-expanded={open} aria-current={secondary ? "page" : undefined} onClick={() => setOpen(true)}>
        <Icon name={secondary ? SECTION_ICONS[secondary.id] : "more"} size="md" />
        <span>{more}</span>
        {unread ? <i className={styles.unread}>{UNREAD_DOT(tx("unread"))}</i> : null}
      </button>
      <Modal open={open} onClose={() => setOpen(false)} title={tx("sections")} size="md">
        {extra.map(({ id, key }) => (
          <Button
            key={id}
            variant="secondary"
            data-nav-default={tab === id ? "" : undefined}
            aria-current={tab === id ? "page" : undefined}
            icon={<Icon name={SECTION_ICONS[id]} />}
            onClick={() => {
              setOpen(false);
              go(id);
            }}
          >
            {tx(`tabs.${key}`)}
            {id === "whats-new" && unread ? UNREAD_DOT(tx("unread")) : null}
          </Button>
        ))}
      </Modal>
    </nav>
  );
}

/**
 * The Circuits and Cars walls: tiles at least 280 px or 17 % of the screen wide, so they grow with a wide screen
 * (four across at 1280 to 1440 px, five at 1920 px and up) instead of turning into more, smaller tiles; one across on
 * a phone
 */
const WALL = "grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,max(280px,17vw)),1fr))]";
/** The page's panel id, which the tabs control and the skip link lands on */
const PANEL_ID = "home-panel";

/** The Circuits filters: one pick each, narrowing the wall together (named in home.hub.venueFilters) */
type VenueFilterKey = "type" | "country" | "modder";
const VENUE_FILTERS: readonly { key: VenueFilterKey; of: (v: HomeVenue) => readonly string[] }[] = [
  { key: "type", of: (v) => v.types },
  { key: "country", of: (v) => [v.country] },
  { key: "modder", of: (v) => v.modders },
];
const NO_VENUE_FILTERS: Record<VenueFilterKey, string> = { type: "", country: "", modder: "" };

/**
 * The Cars filters: one pick each, narrowing the wall together (named in home.hub.carFilters). Physics is the game's
 * car browser filter, in its words
 */
type CarFilterKey = "class" | "physics" | "modder";
const CAR_FILTERS: readonly { key: CarFilterKey; of: (c: HomeCar, text: HomeQualityTexts) => string }[] = [
  { key: "class", of: (c) => c.classTitle },
  { key: "physics", of: (c, text) => carQualityText(c, text).filterLabel },
  { key: "modder", of: (c) => c.source.author },
];
const NO_CAR_FILTERS: Record<CarFilterKey, string> = { class: "", physics: "", modder: "" };

/** The prompt bar's links: TEXT_LINK in slate, so they stay as quiet as the bar's own words */
const BAR_LINK =
  "text-lc-slate no-underline transition-colors duration-lc-base hover:text-lc-chalk hover:underline focus-visible:text-lc-chalk";
/** The foot's links under the home tiles: a touch brighter than the sentence over them */
const FOOT_LINK =
  "text-lc-fog no-underline transition-colors duration-lc-base hover:text-lc-chalk hover:underline focus-visible:text-lc-chalk";

/**
 * When the Home tab's footer row has no room for a link, by the width of the row itself (what the key prompts leave it),
 * so it holds for a pad's longer prompts too. In the order they step aside, each for three lengths of link labels:
 * short (en, ar, ko, zh), middling (ja, tr) and long (the rest). Circuits and Cars, tabs at the top, also stay off
 * below 1600 px as in the other sections' row
 */
const HOME_ROW_DROP = {
  faq: ["@max-[974px]:hidden", "@max-[1064px]:hidden", "@max-[1304px]:hidden"],
  controls: ["@max-[936px]:hidden", "@max-[1026px]:hidden", "@max-[1264px]:hidden"],
  circuits: ["@max-[872px]:hidden", "@max-[962px]:hidden", "@max-[1194px]:hidden"],
  cars: ["@max-[812px]:hidden", "@max-[886px]:hidden", "@max-[1126px]:hidden"],
  download: ["@max-[770px]:hidden", "@max-[834px]:hidden", "@max-[1078px]:hidden"],
  about: ["@max-[696px]:hidden", "@max-[782px]:hidden", "@max-[1002px]:hidden"],
  f1Style: ["@max-[646px]:hidden", "@max-[714px]:hidden", "@max-[930px]:hidden"],
  browserGame: ["@max-[502px]:hidden", "@max-[580px]:hidden", "@max-[750px]:hidden"],
  // Last of all: German with a pad's prompts at 1152 px
  github: ["@max-[368px]:hidden", "@max-[452px]:hidden", "@max-[580px]:hidden"],
} as const;

/** Which of HOME_ROW_DROP's three a language takes: an unlisted one takes the long one, the safe side */
const labelWidthOf = (locale: string): 0 | 1 | 2 => {
  const language = locale.split("-")[0];
  return ["en", "ar", "ko", "zh"].includes(language) ? 0 : ["ja", "tr"].includes(language) ? 1 : 2;
};
/**
 * The header's menu button shows one short word where its full label would be cut off. In English, Turkish and Arabic
 * that is only the smallest phones (upright under 22rem, sideways under 45rem); in the other languages whose label is
 * cut off at all, it is the whole phone layout (under 64rem).
 */
const menuLabelOf = (locale: string) =>
  ["en", "tr", "ar"].includes(locale.split("-")[0])
    ? {
        short: "hidden max-[22rem]:inline landscape:min-[36rem]:max-[45rem]:inline",
        full: "max-[22rem]:hidden landscape:min-[36rem]:max-[45rem]:hidden",
      }
    : { short: "lg:hidden", full: "max-lg:hidden" };
const EMPTY_LIVERIES: readonly HomeLivery[] = [];
/** Default F1 livery id: matches car.thumb, so returning players on it don't need the liveries chunk on Home */
const DEFAULT_F1_LIVERY_ID = "librecorsa";

/** A controller's press is a click() with no gesture behind it, which a popup blocker stops from opening a tab: the
 *  link then opens in this one */
function openFromPad(e: React.MouseEvent<HTMLAnchorElement>): void {
  if (e.nativeEvent.isTrusted) return;
  e.preventDefault();
  const url = e.currentTarget.href;
  let tab: Window | null = null;
  try {
    tab = window.open(url, "_blank");
    if (tab) tab.opener = null;
  } catch {
    // The tab opened, but in another browsing context group (a cross-origin isolated page): nothing to cut
  }
  if (!tab) window.location.assign(url);
}

export const HomeHub: React.FC<{ data: HomeData }> = ({ data: built }) => {
  // The Q / E caps name physical keys as printed on this keyboard
  useKeyLayout();
  const data = useLocalizedHome(built);
  const tx = useTranslations("home.hub");
  const td = useTranslations("home.downloads");
  const tm = useTranslations("menu.title");
  const tc = useTranslations("common");
  // The site's own pages, as quiet links for players and search engines: at the end of the Home tab's footer row, and in
  // the foot under the tiles where there is no bar. The App Store build has none (store-mode.ts)
  const pageLinks = APPLE_APP
    ? []
    : ([
        ["f1Style", tx("about.links.f1Style"), withBasePath("/f1-browser-game")],
        ["browserGame", tx("about.links.browserGame"), withBasePath("/browser-racing-simulator")],
        ["download", tx("tabs.download"), withBasePath("/download")],
        ["about", tx("tabs.about"), withBasePath("/about")],
      ] as const);
  const locale = useLocale();
  const labelWidth = labelWidthOf(locale);
  const menuLabel = menuLabelOf(locale);
  const [tab, setTab] = useState<Tab>("home");
  const homeRow = tab === "home" && pageLinks.length > 0;
  const drop = (link: keyof typeof HOME_ROW_DROP) => HOME_ROW_DROP[link][labelWidth];
  // The foot's pairs: the two long labels of a long-worded language don't share a phone's line, so each takes a short one
  const footLinks = labelWidth === 2 && pageLinks.length === 4 ? [pageLinks[0], pageLinks[2], pageLinks[1], pageLinks[3]] : pageLinks;
  const [layoutId, setLayoutId] = useState(data.defaultTrackId);
  const [carId, setCarId] = useState(data.defaultCarId);
  const { mode, family } = useInputMode();
  const pad = mode === "pad";
  useSavedInterfaceSettings();
  const units = useUnits();
  const bestLaps = useBestLapSummaries();
  const storeBuild = useStoreBuild();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const driveRef = useRef<HTMLAnchorElement | null>(null);
  /** Set when a section is opened from the controller or keys: the cursor moves into it once it has rendered */
  const focusOnOpen = useRef(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const speedRef = useRef<HTMLSpanElement | null>(null);
  /** The Lap times board is on screen (the prompt bar then names its page keys) */
  const [boardShown, setBoardShown] = useState(false);
  /** Every layout for the board's circuit picker, named with its layout where a venue has more than one */
  const boardCircuits = useMemo(
    () =>
      data.venues
        .flatMap((v) => v.layouts.map((l) => ({ id: l.id, label: v.layouts.length > 1 ? `${v.name} · ${l.layout}` : v.name })))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [data.venues],
  );
  /** What's new holds notes this visitor has not opened yet */
  const [unseenUpdates, setUnseenUpdates] = useState(false);
  const whatsNewToken = data.whatsNewToken;
  const whatsNewDays = useWhatsNewDays(tab === "whats-new");
  useEffect(() => {
    if (whatsNewToken) setUnseenUpdates(whatsNewUnseen(whatsNewToken));
  }, [whatsNewToken]);
  // A link to a section by its id (/#whats-new, as the RSS feed's items link) opens that section
  useEffect(() => {
    const openFromHash = () => {
      const id = window.location.hash.slice(1);
      const named = TABS.find((t) => t.id === id);
      if (named) setTab(named.id);
    };
    openFromHash();
    window.addEventListener("hashchange", openFromHash);
    return () => window.removeEventListener("hashchange", openFromHash);
  }, []);
  // Opening the section marks this feed read
  useEffect(() => {
    if (tab !== "whats-new" || !whatsNewToken) return;
    setUnseenUpdates(false);
    markWhatsNewSeen(whatsNewToken);
  }, [tab, whatsNewToken]);
  const tabs = useMemo(
    () =>
      TABS.map(({ id, key }) => ({
        id: id as Tab,
        label: tx(`tabs.${key}`),
        ...(id === "whats-new" && unseenUpdates ? { badge: UNREAD_DOT(tx("unread")) } : {}),
      })),
    [unseenUpdates, tx],
  );

  // A returning player's last circuit, car and liveries (the page is built with the defaults)
  const [f1LiveryId, setF1LiveryId] = useState<string | null>(null);
  const [customLivery, setCustomLivery] = useState<CustomLiveryColors | null>(null);
  const [carSkins, setCarSkins] = useState<Record<string, string>>({});
  useEffect(() => {
    const { trackId, carId: stored, f1LiveryId: savedF1, customLivery: savedCustom, carSkins: savedSkins } = storedPicks();
    if (trackId && data.venues.some((v) => v.layouts.some((l) => l.id === trackId))) setLayoutId(trackId);
    if (stored && data.cars.some((c) => c.id === stored)) setCarId(stored);
    if (savedF1) setF1LiveryId(savedF1);
    if (savedCustom) setCustomLivery(savedCustom);
    if (Object.keys(savedSkins).length) setCarSkins(savedSkins);
  }, [data.venues, data.cars]);

  const [venueFilters, setVenueFilters] = useState(NO_VENUE_FILTERS);
  const [carFilters, setCarFilters] = useState(NO_CAR_FILTERS);
  /** Which venue's layout popover is open on the Circuits wall (at most one at a time) */
  const [openLayoutsFor, setOpenLayoutsFor] = useState<string | null>(null);
  /** Which car's livery popover is open on the Cars wall (at most one at a time) */
  const [openLiveriesFor, setOpenLiveriesFor] = useState<string | null>(null);
  /** Last layout picked per venue, so switching away and back keeps the player's choice */
  const [venueLayoutMemory, setVenueLayoutMemory] = useState<Record<string, string>>({});
  const lazyOutlines = useCircuitOutlines(tab === "circuits" || layoutId !== data.defaultTrackId);
  const venues = useMemo(
    () =>
      lazyOutlines
        ? data.venues.map((v) => ({
            ...v,
            layouts: v.layouts.map((l) => ({ ...l, outline: l.outline ?? lazyOutlines[l.id] ?? null })),
          }))
        : data.venues,
    [data.venues, lazyOutlines],
  );

  /** The venues the filters leave, `except` one of them (for that filter's own options and their counts) */
  const venuesWith = (except?: VenueFilterKey) =>
    venues.filter((v) => VENUE_FILTERS.every((f) => f.key === except || !venueFilters[f.key] || f.of(v).includes(venueFilters[f.key])));
  const shownVenues = venuesWith();
  const venuesFiltered = VENUE_FILTERS.some((f) => venueFilters[f.key]);
  /** The cars the filters leave, `except` one of them (for that filter's own options and their counts) */
  const carsWith = (except?: CarFilterKey) =>
    data.cars.filter((c) => CAR_FILTERS.every((f) => f.key === except || !carFilters[f.key] || f.of(c, data.qualityText) === carFilters[f.key]));
  const shownCars = carsWith();
  const carsFiltered = CAR_FILTERS.some((f) => carFilters[f.key]);

  const venue = venues.find((v) => v.layouts.some((l) => l.id === layoutId)) ?? venues[0];
  const layout = venue.layouts.find((l) => l.id === layoutId) ?? venue.layouts[0];
  const car = data.cars.find((c) => c.id === carId) ?? data.cars[0];
  const picks = { trackId: layout.id, carId: car.id };

  const needLiveries =
    tab === "cars" ||
    (car.liveryStore === "settings" && Boolean(f1LiveryId) && f1LiveryId !== "custom" && f1LiveryId !== DEFAULT_F1_LIVERY_ID) ||
    (car.liveryStore === "skin" && Boolean(carSkins[car.id]));
  const lazyLiveries = useCarLiveries(needLiveries);
  const liveriesOf = (c: HomeCar): readonly HomeLivery[] => lazyLiveries?.[c.id] ?? EMPTY_LIVERIES;

  // Keep per-venue layout memory seeded from restored/default picks so switching venues and back restores it
  useEffect(() => {
    setVenueLayoutMemory((m) => (m[venue.name] === layout.id ? m : { ...m, [venue.name]: layout.id }));
  }, [venue.name, layout.id]);

  // The home straight has its own race photograph. Other venues retain their individual scenic stills.
  const hero = venue.layouts.some((l) => l.id === data.defaultTrackId) ? null : venue.hero;
  useEffect(() => {
    if (tab !== "home") preloadVenueHero(hero);
  }, [tab, hero]);
  /** A layout's length and corners, in the player's units */
  const lengthOf = (l: HomeLayout) =>
    tx("length", { distance: distanceIn(l.lengthM / 1000, units.speed).toFixed(2), unit: DISTANCE_LABEL[units.speed], turns: l.turns });

  const activeLiveryIdOf = (c: HomeCar): string => {
    const liveries = liveriesOf(c);
    if (c.liveryStore === "settings") {
      if (f1LiveryId === "custom") return "custom";
      if (f1LiveryId && liveries.some((l) => l.id === f1LiveryId)) return f1LiveryId;
      return liveries[0]?.id ?? "";
    }
    if (c.liveryStore === "skin") {
      const saved = carSkins[c.id];
      if (saved && liveries.some((l) => l.id === saved)) return saved;
      return liveries[0]?.id ?? "";
    }
    return "";
  };
  const activeThumbOf = (c: HomeCar): string | null => {
    const lid = activeLiveryIdOf(c);
    if (!lid || lid === "custom") return c.thumb;
    return liveriesOf(c).find((l) => l.id === lid)?.thumb ?? c.thumb;
  };
  const selectCarLivery = (c: HomeCar, liveryId: string) => {
    setCarId(c.id);
    if (c.liveryStore === "settings") {
      setF1LiveryId(liveryId);
      rememberF1Livery(liveryId);
    } else if (c.liveryStore === "skin") {
      setCarSkins((prev) => ({ ...prev, [c.id]: liveryId }));
      rememberCarSkin(c.id, liveryId);
    }
  };

  const go = useCallback((next: Tab, moveCursor = false) => {
    focusOnOpen.current = moveCursor && currentInputMode() !== "pointer";
    setOpenLayoutsFor(null);
    setOpenLiveriesFor(null);
    setTab(next);
    panelRef.current?.scrollTo({ top: 0 });
  }, []);
  const cycle = useCallback(
    (by: 1 | -1) => {
      const at = TABS.findIndex((t) => t.id === tab);
      go(TABS[(at + by + TABS.length) % TABS.length].id, true);
    },
    [tab, go]
  );

  // A section opened from the controller or keys starts on what is in use there (Drive, the circuit, the car)
  useEffect(() => {
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    const panel = panelRef.current;
    if (!panel) return;
    const items = focusables(panel);
    const el = items.find((x) => x.hasAttribute("data-nav-default")) ?? items[0];
    if (!el) return;
    (el.focus as (o?: object) => void)({ preventScroll: true, focusVisible: true });
    el.scrollIntoView({ block: "nearest" });
  }, [tab]);

  // Enter with nothing focused is Drive (with a control focused, Enter presses that control)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (document.activeElement && document.activeElement !== document.body) return;
      e.preventDefault();
      driveRef.current?.click();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Ⓑ / Esc closes the Donate tile's tip popup first (its frame can't be driven with a controller)
  useBackHandler(closeBmcPopup);

  useFocusNav(rootRef, {
    onPrevTab: () => cycle(-1),
    onNextTab: () => cycle(1),
    onStart: () => driveRef.current?.click(),
    onBack: () => {
      if (tab !== "home") go("home", true);
    },
    // Nothing is focused until the controller or the keys are used: a mouse visitor sees no cursor
    autoFocus: false,
  });

  /** The prompts along the bottom: the controller's buttons once one is used, else the keys */
  // The lap times' pages turn with the triggers (Z / C) while the board is on the Lap times section
  const pagePrompt: Prompt[] = tab === "laps" && boardShown ? [{ action: "pages", label: tx("prompts.page") }] : [];
  const prompts: Prompt[] = pad
    ? [
        { action: "move", label: tx("prompts.move") },
        { action: "select", label: tx("prompts.select") },
        ...(tab !== "home" ? [{ action: "back", label: tx("prompts.back") } as const] : []),
        { action: "tabs", label: tx("prompts.switchSection") },
        ...pagePrompt,
        { action: "start", label: tx("prompts.drive") },
      ]
    : [
        { action: "tabs", label: tx("prompts.switchSection") },
        ...pagePrompt,
        { action: "start", label: tx("prompts.drive"), key: "Enter" },
      ];

  return (
    <>
      <div className="sr-only focus-within:not-sr-only focus-within:fixed focus-within:top-3 focus-within:start-3 focus-within:z-(--z-lc-notice)">
        <Button href={`#${PANEL_ID}`} native variant="secondary" size="sm">
          {tx("skip")}
        </Button>
      </div>
      <div ref={rootRef} className={cx(styles.hub, "bg-lc-void text-lc-chalk")}>
        <header className={cx(styles.header, GUTTER)}>
          <LibreCorsaLogo variant="compact" size="sm" />
          {/* A pointer click picks a tab without leaving the cursor's volt on it (Drive keeps the one volt fill); keys
              and a pad keep the cursor where they put it. `contents` keeps the strip a child of the header's row. */}
          <div
            className="contents"
            onClick={(e) => {
              if (e.detail > 0 && (e.target as Element).closest('[role="tab"]')) (document.activeElement as HTMLElement | null)?.blur();
            }}
          >
            <Tabs
              tabs={tabs}
              value={tab}
              onChange={(id) => go(id)}
              aria-label={tx("sections")}
              panelId={PANEL_ID}
              size="sm"
              prevPrompt={pad ? <PadGlyph button="lb" family={family} /> : <KeyCap>{keyLabel("KeyQ")}</KeyCap>}
              nextPrompt={pad ? <PadGlyph button="rb" family={family} /> : <KeyCap>{keyLabel("KeyE")}</KeyCap>}
              className={styles.sections}
            />
          </div>
          {tab === "home" ? (
            <Button
              href={PLAY_HREF}
              native
              size="md"
              icon={<Icon name="menu" />}
              onClick={() => rememberPicks(picks)}
              className={styles.headerAction}
              // Screen readers hear the full label where the button shows the short word
              aria-label={tm("mainMenu")}
            >
              <span className={menuLabel.short}>{tx("menuShort")}</span>
              <span className={menuLabel.full}>{tm("mainMenu")}</span>
            </Button>
          ) : (
            <Button
              ref={driveRef}
              href={DRIVE_HREF}
              native
              variant="primary"
              size="md"
              icon={<Icon name="drive" />}
              onClick={() => rememberPicks(picks)}
              className={styles.headerAction}
            >
              {tx("drive")}
            </Button>
          )}
          <HolidayLights className={styles.lights} />
        </header>

        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* The page's name for screen readers */}
          <h1 className="sr-only">{tx("heading")}</h1>
          {/* pt-2: room for the cursor's ring round the top row, which the scrolling box would clip */}
          <div
            ref={panelRef}
            id={PANEL_ID}
            role="tabpanel"
            aria-label={tabs.find((t) => t.id === tab)?.label}
            tabIndex={-1}
            data-nav-scroll
            className={cx(styles.content, GUTTER, "min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none")}
          >
            {tab === "home" ? (
              <div className={styles.start}>
                <a
                  ref={driveRef}
                  href={DRIVE_HREF}
                  onClick={() => rememberPicks(picks)}
                  onPointerEnter={focusOnHover}
                  data-nav-default=""
                  aria-label={tx("driveTile.label", { venue: venue.name, layout: layout.layout, car: car.title })}
                  className={cx(TILE, styles.drive)}
                >
                  <VenueHero venueId={venue.id} hero={hero} />
                  <HolidaySnow />
                  <span className={styles.driveCopy}>
                    <span className={cx("lc-disp", styles.driveLabel)}>
                      <Icon name="drive" size="lg" />
                      {tx("driveTile.title")}
                    </span>
                    <span className={styles.entry}>
                      <span><Icon name="circuit" />{venue.name}</span>
                      <span><Icon name="car" />{car.title}</span>
                    </span>
                  </span>
                </a>
                {/* On the Drive tile, not in it: the tile is one link, and this holds a button */}
                <HolidayGreeting className={styles.greeting} />

                <button
                  type="button"
                  onClick={() => go("circuits", true)}
                  onPointerEnter={focusOnHover}
                  aria-label={tx("circuitTile.label", { venue: venue.name, layout: layout.layout })}
                  className={cx(TILE, styles.selection)}
                >
                  <span className={styles.spec}>
                    <span className="lc-h2">{venue.name}</span>
                    <span className="lc-body">{layout.layout}</span>
                    <span className="lc-mono text-lc-ui-sm text-lc-fog">{lengthOf(layout)}</span>
                    <CircuitQualityTag layout={layout} text={data.qualityText} size="sm" className={styles.grade} />
                    {venue.community ? <CommunityBadge maker={venue.community} size="sm" className={styles.grade} /> : null}
                    {venue.permissionBy ? <span className="lc-hint">{tx("includedWithPermission", { author: venue.permissionBy })}</span> : null}
                  </span>
                  {layout.outline ? (
                    <span className={styles.map}>
                      <LapMap
                        key={layout.id}
                        outline={layout.outline}
                        speedRef={speedRef}
                        label={tx("circuitTile.map", { venue: venue.name, layout: layout.layout })}
                        className="block h-auto min-h-0 w-full shrink"
                      />
                      {layout.outline.kmh.length ? (
                        <span className={styles.pace}>
                          <span ref={speedRef} className="lc-data inline-block min-w-[3ch] text-end text-lc-stat text-lc-chalk">
                            {Math.round(speedIn(layout.outline.kmh[0], units.speed))}
                          </span>
                          {SPEED_LABEL[units.speed]}
                          <span>{tx("circuitTile.onLine")}</span>
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                  <span className={styles.change}>{tx("circuitTile.more")}<Icon name="next" /></span>
                </button>

                <button
                  type="button"
                  onClick={() => go("cars", true)}
                  onPointerEnter={focusOnHover}
                  aria-label={tx("carTile.label", { car: car.title })}
                  className={cx(TILE, styles.selection)}
                >
                  <span className={cx(styles.spec, styles.besideCar)}>
                    <span className="lc-h2">{car.title}</span>
                    <span className="lc-body">{tx("classYear", { class: car.classTitle, year: String(car.year) })}</span>
                    <CarQualityTag car={car} text={data.qualityText} size="sm" className={styles.grade} />
                    {car.permissionBy ? <span className="lc-hint">{tx("includedWithPermission", { author: car.permissionBy })}</span> : null}
                  </span>
                  <CarThumb key={car.id} src={activeThumbOf(car)} fallbackSrc={car.thumb} eager className={styles.car} />
                  <span className={styles.change}>{tx("carTile.more")}<Icon name="next" /></span>
                </button>

                <div className={styles.links}>
                  <a href={CAREER_HREF} onPointerEnter={focusOnHover} aria-label={tx("careerTile.label")} className={TILE}>
                    <Icon name="podium" size="lg" />
                    <span>
                      <span className="lc-h3">{tx("careerTile.title")}</span>
                      <span className="lc-hint">{tx("careerTile.hint")}</span>
                    </span>
                    <Icon name="next" />
                  </a>
                  <a
                    href={withBasePath("/press")}
                    onPointerEnter={focusOnHover}
                    aria-label={tx("press.label", { count: data.coverageCount, n: String(data.coverageCount) })}
                    className={TILE}
                  >
                    <Icon name="press" size="lg" />
                    <span>
                      <span className="lc-h3">{tx("press.title")}</span>
                      <span className="lc-hint">{tx("press.count", { count: data.coverageCount, n: String(data.coverageCount) })}</span>
                    </span>
                    <Icon name="next" />
                  </a>
                  <a
                    href={DISCORD_URL}
                    target="_blank"
                    rel="noopener"
                    onPointerEnter={focusOnHover}
                    onClick={openFromPad}
                    aria-label={`${tx("discordTile.label")} ${tc("newTab")}`}
                    className={TILE}
                  >
                    <Icon name="discord" size="lg" />
                    <span>
                      <span className="lc-h3" translate="no">{DISCORD_NAME}</span>
                      <span className="lc-hint">{tx("discordTile.hint")}</span>
                    </span>
                    <Icon name="next" />
                  </a>
                  {storeBuild ? null : (
                    <a
                      href={data.supportUrl}
                      onPointerEnter={focusOnHover}
                      onClick={(e) => {
                        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        countSupportPress("home-tile", "once");
                        openBmcPopup(tx("donateTile.hint"));
                      }}
                      aria-label={tx("donateTile.label")}
                      className={TILE}
                    >
                      <Icon name="support" size="lg" />
                      <span>
                        <span className="lc-h3">{tx("donateTile.title")}</span>
                        <span className="lc-hint">{tx("donateTile.hint")}</span>
                      </span>
                      <Icon name="next" />
                    </a>
                  )}
                </div>
              </div>
            ) : null}
            {/* Below the tiles' own screenful, so they stay as they were; scrolled to, like any page's foot */}
            {tab === "home" && pageLinks.length > 0 ? (
              <div data-nav-skip="" className={cx(styles.homeFoot, !pad && styles.homeFootTouch, "text-lc-caption")}>
                <p className="m-0 max-w-[68ch] text-pretty text-lc-slate">{tx("siteSentence")}</p>
                {/* The targets' own padding spaces them, so the first stays on the sentence's edge. Where one row can't hold
                    all four they go two and two, none left on a line of its own, and each pair's words sit at the edge
                    of their targets that faces the other pair: 44 px targets, lines as close as a paragraph's */}
                <div className="-mt-3 flex flex-wrap font-medium @min-[440px]:mt-0">
                  {footLinks.map(([id, label, href], index) => (
                    <Fragment key={id}>
                      {index === 2 ? <span aria-hidden className="basis-full @min-[440px]:hidden" /> : null}
                      <a
                        href={href}
                        className={cx(
                          FOOT_LINK,
                          "inline-flex min-h-11 items-center pe-4",
                          index < 2 ? "@max-[440px]:items-end @max-[440px]:pb-1" : "@max-[440px]:items-start @max-[440px]:pt-1",
                        )}
                      >
                        {label}
                      </a>
                    </Fragment>
                  ))}
                </div>
              </div>
            ) : null}

            {/* The online board of every car, loaded when the section is opened; it starts on the hub's circuit */}
            {tab === "laps" ? (
              <HomeLapTimes
                circuits={boardCircuits}
                circuit={layout.id}
                carTags={data.boardCars}
                carChoices={data.boardCarChoices}
                carTitles={data.carTitles}
                scrollRoot={panelRef}
                onShown={setBoardShown}
              />
            ) : null}

            {/* Day-by-day patch notes, newest first. On a wide screen a day's notes run in two or three columns, so the
                lines keep a reading length and the feed still fills the width */}
            {tab === "whats-new" ? (
              <div className="flex max-w-[880px] flex-col xl:max-w-[1800px]">
                <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 pb-4">
                  <p className="lc-body m-0 text-lc-slate">{tx("whatsNew.intro")}</p>
                  <a href={`${data.repoUrl}/commits/main`} target="_blank" rel="noopener" onPointerEnter={focusOnHover} className={`inline-flex items-center gap-1 ${TEXT_LINK}`}>
                    {tx("whatsNew.commitLog")}
                    <Icon name="externalLink" />
                  </a>
                </div>
                {/* The notes arrive as a chunk of their own (useWhatsNewDays): nothing under the intro until then */}
                {whatsNewDays === null ? null : whatsNewDays.length === 0 ? (
                  <EmptyState icon={<Icon name="info" size="lg" />}>{tx("whatsNew.empty")}</EmptyState>
                ) : (
                  <ol className="m-0 flex list-none flex-col p-0">
                    {whatsNewDays.map((entry, index) => (
                      <li key={`${entry.date}-${entry.part ?? 1}`} className="grid gap-x-8 gap-y-2 border-t border-lc-line py-5 last:border-b sm:grid-cols-[150px_minmax(0,1fr)]">
                        <div className="flex items-baseline justify-between gap-3 sm:flex-col sm:items-start sm:justify-start sm:gap-1.5">
                          {/* The notes are English in every language: they read left to right under a right-to-left page too */}
                          <span lang="en" dir="ltr" className="lc-data text-lc-ui text-lc-chalk">
                            {day(entry.date)}
                          </span>
                          <a
                            href={whatsNewCommitsUrl(data.repoUrl, whatsNewDays, index)}
                            target="_blank"
                            rel="noopener"
                            onPointerEnter={focusOnHover}
                            data-nav-default={index === 0 ? "" : undefined}
                            className="inline-flex items-center gap-1 rounded-lc-nub text-lc-caption text-lc-slate no-underline transition-colors duration-lc-base hover:text-lc-chalk focus-visible:text-lc-chalk pointer-coarse:min-h-11"
                          >
                            <span className="lc-data">{tx("whatsNew.commits", { count: entry.commits })}</span>
                            <Icon name="externalLink" size="sm" />
                          </a>
                        </div>
                        <div lang="en" dir="ltr" className="flex min-w-0 flex-col gap-2">
                          <h2 className="lc-title m-0 text-lc-tile leading-snug text-lc-chalk">{entry.title}</h2>
                          <ul className="m-0 -mb-1.5 list-none p-0 xl:columns-[26rem] xl:gap-x-10">
                            {entry.items.map((item) => (
                              <li key={item} className="relative break-inside-avoid pb-1.5 ps-4 text-lc-ui leading-relaxed text-lc-fog">
                                <span aria-hidden className="absolute top-[9px] start-0 size-1 rounded-full bg-lc-slate" />
                                {item}
                              </li>
                            ))}
                          </ul>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ) : null}

            {tab === "circuits" ? (
              <div className="flex flex-col gap-5">
                <div role="group" aria-label={tx("circuits.filter")} className="flex flex-wrap items-center gap-2">
                  {VENUE_FILTERS.map((f) => {
                    const pool = venuesWith(f.key);
                    const all = [...new Set(data.venues.flatMap((v) => f.of(v)))].sort((a, b) => a.localeCompare(b));
                    // A filter with one option narrows nothing
                    if (all.length < 2) return null;
                    const picked = venueFilters[f.key];
                    const countOf = (o: string) => pool.filter((v) => f.of(v).includes(o)).length;
                    // Only what the other filters leave a circuit for (and the pick itself)
                    const options = all.filter((o) => o === picked || countOf(o) > 0);
                    return (
                      <Select
                        key={f.key}
                        aria-label={tx(`venueFilters.${f.key}.label`)}
                        value={picked}
                        onChange={(v) => setVenueFilters((cur) => ({ ...cur, [f.key]: v }))}
                        options={[
                          { id: "", label: tx(`venueFilters.${f.key}.all`) },
                          ...options.map((o) => ({ id: o, label: tx("filterOption", { option: o, count: String(countOf(o)) }) })),
                        ]}
                      />
                    );
                  })}
                  {venuesFiltered ? (
                    <Button variant="ghost" size="sm" icon={<Icon name="reset" />} onClick={() => setVenueFilters(NO_VENUE_FILTERS)}>
                      {tx("clearFilters")}
                    </Button>
                  ) : null}
                  {/* Mounted from the start, so the first change of filter is announced */}
                  <p role="status" className="lc-data m-0 ms-auto text-lc-caption font-medium text-lc-slate">
                    {venuesFiltered ? tx("circuits.shown", { shown: String(shownVenues.length), total: String(data.venues.length) }) : ""}
                  </p>
                </div>
                {shownVenues.length ? null : (
                  <EmptyState
                    icon={<Icon name="filter" />}
                    action={
                      <Button size="sm" onClick={() => setVenueFilters(NO_VENUE_FILTERS)}>
                        {tx("clearFilters")}
                      </Button>
                    }
                  >
                    {tx("circuits.empty")}
                  </EmptyState>
                )}
                <div className={WALL}>
                  {shownVenues.map((v) => {
                    const on = v === venue;
                    const multi = v.layouts.length > 1;
                    const shown = on ? layout : (v.layouts.find((l) => l.id === venueLayoutMemory[v.name]) ?? v.layouts[0]);
                    const pb = bestLapForCircuit(bestLaps, shown.id, car.vehicle);
                    const pbCarLabel = pb ? (data.boardCars[pb.vehicle]?.label ?? pb.vehicle) : "";
                    return (
                      <div key={v.name} data-venue-card={v.name} className="min-w-0">
                        <MediaTile
                          className="h-full"
                          controlProps={{ "data-venue-tile-btn": "" }}
                          onSelect={() => {
                            if (on && multi) {
                              setOpenLayoutsFor((cur) => (cur === v.name ? null : v.name));
                              return;
                            }
                            setOpenLayoutsFor(null);
                            setLayoutId(shown.id);
                          }}
                          aria-pressed={on}
                          chosen={on}
                          navDefault={on}
                          media={
                            <OutlineThumb
                              outline={shown.outline}
                              className={cx("p-4", v.community ? "pt-14" : "pt-10", multi ? "pb-10" : undefined, on ? "text-lc-chalk" : "text-lc-slate")}
                            />
                          }
                          overlay={
                            <>
                              <CircuitQualityTag layout={shown} text={data.qualityText} size="sm" />
                              {v.community ? <CommunityBadge maker={v.community} size="sm" /> : null}
                            </>
                          }
                          title={v.name}
                          meta={
                            <>
                              <span className={pb ? "block truncate" : "block"}>
                                {v.country} <span aria-hidden>·</span> <span className="lc-mono">{lengthOf(shown)}</span>
                              </span>
                              {pb ? (
                                <span className="mt-0.5 flex items-center gap-1.5 text-lc-caption">
                                  <Icon
                                    name="lapTimes"
                                    label={tx("circuits.personalBest")}
                                    size="xs"
                                    className={pb.forCurrentCar && !pb.legacyPhysics ? "text-lc-best" : "text-lc-slate"}
                                  />
                                  <span
                                    className={cx(
                                      "lc-mono font-semibold",
                                      pb.legacyPhysics ? "text-lc-fog" : pb.forCurrentCar ? "text-lc-chalk" : "text-lc-fog",
                                    )}
                                  >
                                    {formatLapTime(pb.lapTimeMs)}
                                  </span>
                                  {pb.legacyPhysics ? (
                                    <span className="truncate text-lc-micro text-lc-slate">
                                      {pb.forCurrentCar ? tx("circuits.oldPhysics") : tx("circuits.carOldPhysics", { car: pbCarLabel })}
                                    </span>
                                  ) : !pb.forCurrentCar ? (
                                    <span className="truncate text-lc-micro text-lc-slate">{pbCarLabel}</span>
                                  ) : null}
                                </span>
                              ) : null}
                            </>
                          }
                          action={v.source ? <SourceChip source={v.source} /> : undefined}
                          mediaFooter={
                            multi ? (
                              <VenueLayoutPicker
                                venueName={v.name}
                                layouts={v.layouts}
                                value={shown.id}
                                chosen={on}
                                open={openLayoutsFor === v.name}
                                onOpenChange={(next) => setOpenLayoutsFor(next ? v.name : null)}
                                lengthOf={lengthOf}
                                bestLapOf={(id) => {
                                  const lpb = bestLapForCircuit(bestLaps, id, car.vehicle);
                                  return lpb
                                    ? {
                                        text: formatLapTime(lpb.lapTimeMs),
                                        forCurrentCar: lpb.forCurrentCar,
                                        legacyPhysics: lpb.legacyPhysics,
                                      }
                                    : null;
                                }}
                                onSelect={(id) => {
                                  setVenueLayoutMemory((m) => ({ ...m, [v.name]: id }));
                                  setLayoutId(id);
                                }}
                              />
                            ) : undefined
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {tab === "cars" ? (
              <div className="flex flex-col gap-5">
                <div role="group" aria-label={tx("cars.filter")} className="flex flex-wrap items-center gap-2">
                  {CAR_FILTERS.map((f) => {
                    const pool = carsWith(f.key);
                    const all = [...new Set(data.cars.map((c) => f.of(c, data.qualityText)).filter(Boolean))];
                    if (f.key === "modder") all.sort((a, b) => a.localeCompare(b));
                    // A filter with one option narrows nothing
                    if (all.length < 2) return null;
                    const picked = carFilters[f.key];
                    const countOf = (o: string) => pool.filter((c) => f.of(c, data.qualityText) === o).length;
                    const options = all.filter((o) => o === picked || countOf(o) > 0);
                    return (
                      <Select
                        key={f.key}
                        aria-label={tx(`carFilters.${f.key}.label`)}
                        value={picked}
                        onChange={(v) => {
                          setOpenLiveriesFor(null);
                          setCarFilters((cur) => ({ ...cur, [f.key]: v }));
                        }}
                        options={[
                          { id: "", label: tx(`carFilters.${f.key}.all`) },
                          ...options.map((o) => ({ id: o, label: tx("filterOption", { option: o, count: String(countOf(o)) }) })),
                        ]}
                      />
                    );
                  })}
                  {carsFiltered ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<Icon name="reset" />}
                      onClick={() => {
                        setOpenLiveriesFor(null);
                        setCarFilters(NO_CAR_FILTERS);
                      }}
                    >
                      {tx("clearFilters")}
                    </Button>
                  ) : null}
                  {/* Mounted from the start, so the first change of filter is announced */}
                  <p role="status" className="lc-data m-0 ms-auto text-lc-caption font-medium text-lc-slate">
                    {carsFiltered ? tx("cars.shown", { shown: String(shownCars.length), total: String(data.cars.length) }) : ""}
                  </p>
                </div>
                {shownCars.length ? null : (
                  <EmptyState
                    icon={<Icon name="filter" />}
                    action={
                      <Button size="sm" onClick={() => setCarFilters(NO_CAR_FILTERS)}>
                        {tx("clearFilters")}
                      </Button>
                    }
                  >
                    {tx("cars.empty")}
                  </EmptyState>
                )}
                <div className={WALL}>
                  {shownCars.map((c) => {
                    const on = c === car;
                    const multi = c.liveryCount > 1;
                    const carLiveries = liveriesOf(c);
                    const activeLiveryId = activeLiveryIdOf(c);
                    const customSwatch = customLivery
                      ? `linear-gradient(130deg, ${customLivery.primary} 0 52%, ${customLivery.accent} 52% 64%, ${customLivery.secondary} 64% 100%)`
                      : undefined;
                    return (
                      <div key={c.id} data-car-card={c.id} className="min-w-0">
                        <MediaTile
                          className="h-full"
                          controlProps={{ "data-car-tile-btn": "" }}
                          onSelect={() => {
                            if (on && multi) {
                              setOpenLiveriesFor((cur) => (cur === c.id ? null : c.id));
                              return;
                            }
                            setOpenLiveriesFor(null);
                            setCarId(c.id);
                          }}
                          aria-pressed={on}
                          chosen={on}
                          navDefault={on}
                          media={
                            <CarThumb
                              src={activeThumbOf(c)}
                              fallbackSrc={c.thumb}
                              className={cx("object-contain p-2.5 pt-8", multi ? "pb-9" : undefined)}
                            />
                          }
                          overlay={<CarQualityTag car={c} text={data.qualityText} size="sm" />}
                          title={c.title}
                          meta={tx("classYear", { class: c.classTitle, year: String(c.year) })}
                          action={<SourceChip source={c.source} />}
                          mediaFooter={
                            multi ? (
                              <CarLiveryPicker
                                carTitle={c.title}
                                liveries={carLiveries}
                                totalCount={c.liveryCount}
                                value={activeLiveryId}
                                customSwatch={customSwatch}
                                fallbackThumb={c.thumb}
                                chosen={on}
                                open={openLiveriesFor === c.id}
                                onOpenChange={(next) => setOpenLiveriesFor(next ? c.id : null)}
                                onSelect={(id) => selectCarLivery(c, id)}
                              />
                            ) : undefined
                          }
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {tab === "download" ? <HomeDownloads variant="hub" /> : null}

            {tab === "about" ? (
              <div className="grid gap-x-16 gap-y-12 pt-4 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]">
                <div className="flex min-w-0 flex-col gap-8">
                  <p className="m-0 max-w-[34ch] text-[clamp(22px,1.5vw,30px)] leading-[1.4] font-medium text-lc-chalk">
                    {tx("about.lead")}
                  </p>
                  <dl className="m-0 flex flex-col">
                    {GAME_FACTS.map((fact) => (
                      <div key={fact} className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
                        <dt className="lc-lbl pt-0.5">{tx(`facts.${fact}.label`)}</dt>
                        <dd className="lc-body m-0 text-lc-chalk">{tx(`facts.${fact}.text`)}</dd>
                      </div>
                    ))}
                  </dl>
                  <section aria-labelledby="add-your-mod" className="flex flex-col gap-4 pt-2">
                    <h2 id="add-your-mod" className="lc-h2">
                      {tx("about.addMod")}
                    </h2>
                    <p className="lc-body m-0 max-w-[60ch] text-lc-row-lg leading-[1.6]">
                      {tx.rich("about.addModText", {
                        email: data.contactEmail,
                        mail: (chunks) => (
                          <a href={`mailto:${data.contactEmail}`} translate="no" className={TEXT_LINK}>
                            {chunks}
                          </a>
                        ),
                      })}
                    </p>
                  </section>
                  {/* Who made the circuits and cars, those who take donations first, each with their link */}
                  {data.modders.length ? (
                    <section aria-labelledby="the-modders" className="flex flex-col gap-4 pt-2">
                      <h2 id="the-modders" className="lc-h2">
                        {tx("about.modders")}
                      </h2>
                      <p className="lc-body m-0 max-w-[60ch] text-lc-row-lg leading-[1.6]">{tx("about.moddersText")}</p>
                      <ul className="m-0 flex list-none flex-col p-0">
                        {data.modders.map((m) => (
                          <li key={m.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-lc-line py-3 last:border-b">
                            <span className="flex min-w-0 flex-col gap-0.5">
                              {(storeBuild && m.support && m.url === m.support.url) || !m.url ? (
                                <span className="self-start text-lc-chalk">{m.name}</span>
                              ) : (
                                <span className="flex flex-wrap items-baseline gap-x-2">
                                  <a href={m.url} target="_blank" rel="noopener" onPointerEnter={focusOnHover} className={`self-start inline-flex items-center pointer-coarse:min-h-11 ${TEXT_LINK}`}>
                                    {m.name}
                                  </a>
                                  {!m.support && m.url.includes("overtake.gg/members/") ? (
                                    <a href={m.url} target="_blank" rel="noopener" className="lc-hint underline decoration-lc-keyline underline-offset-2 hover:text-lc-chalk">
                                      {m.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
                                    </a>
                                  ) : null}
                                </span>
                              )}
                              <span className="lc-hint text-lc-ui-sm">{m.works.map((w) => workText(w, (part, title) => tc(`modderWork.${part}`, { title }))).join(", ")}</span>
                            </span>
                            <SupportButton support={m.support} maker={m.name} variant="secondary" />
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {/* The people whose pull requests are in the game, each linking to their GitHub and their pull requests */}
                  <section aria-labelledby="code-contributors" className="flex flex-col gap-4 pt-2">
                    <h2 id="code-contributors" className="lc-h2">
                      {tx("about.contributors")}
                    </h2>
                    <p className="lc-body m-0 max-w-[60ch] text-lc-row-lg leading-[1.6]">{tx("about.contributorsText")}</p>
                    <ul className="m-0 flex list-none flex-col p-0">
                      {CODE_CONTRIBUTORS.map((c) => (
                        <li key={c.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-lc-line py-3 last:border-b">
                          <a href={c.url} target="_blank" rel="noopener" onPointerEnter={focusOnHover} className={`inline-flex items-center pointer-coarse:min-h-11 ${TEXT_LINK}`}>
                            {c.name}
                          </a>
                          <span className="lc-hint flex flex-wrap gap-x-3 text-lc-ui-sm">
                            {c.pulls.map((n) => (
                              <a key={n} href={`${REPO_URL}/pull/${n}`} target="_blank" rel="noopener" onPointerEnter={focusOnHover} className={`inline-flex items-center tabular-nums pointer-coarse:min-h-11 ${TEXT_LINK}`}>
                                #{n}
                              </a>
                            ))}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </section>
                </div>
                <section aria-labelledby="press-and-media" className="flex min-w-0 flex-col gap-5">
                  <h2 id="press-and-media" className="lc-h2">
                    {tx("press.title")}
                  </h2>
                  <ul className="m-0 flex list-none flex-col p-0">
                    {data.coverage.map((a) => (
                      <li key={a.url} className="border-t border-lc-line last:border-b">
                        <a
                          href={a.url}
                          target="_blank"
                          rel="noopener"
                          onPointerEnter={focusOnHover}
                          className="group flex items-start justify-between gap-4 rounded-lc-nub py-3.5 text-lc-chalk no-underline"
                        >
                          <span className="flex min-w-0 flex-col gap-1">
                            <span className="text-lc-ui leading-snug font-semibold text-lc-fog transition-colors duration-lc-base group-hover:text-lc-chalk">
                              {a.title}
                            </span>
                            <span className="lc-hint text-lc-ui-sm">
                              {a.outlet} <span aria-hidden>·</span> <span className="lc-mono">{day(a.date)}</span>
                            </span>
                          </span>
                          <Icon name="externalLink" className="mt-0.5 text-lc-slate transition-colors duration-lc-base group-hover:text-lc-chalk" />
                          <span className="sr-only">{tc("newTab")}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-x-6 gap-y-3 text-lc-ui">
                    {[
                      [tx("tabs.circuits"), withBasePath("/circuits")],
                      [tx("tabs.cars"), withBasePath("/cars")],
                      ...(APPLE_APP
                        ? []
                        : [
                            [tx("about.links.download"), withBasePath("/download")],
                            [tx("about.links.press"), withBasePath("/press")],
                          ]),
                      [tx("about.links.stats"), withBasePath("/stats")],
                      [tx("about.links.docs"), DOCS_URL],
                      [tx("about.links.controls"), DOCS_CONTROLS_URL],
                      [tx("about.links.faq"), DOCS_FAQ_URL],
                      [tx("about.links.privacy"), withBasePath("/privacy")],
                      [tx("about.links.terms"), withBasePath("/terms")],
                      ["GitHub", data.repoUrl],
                      [SUBREDDIT_NAME, SUBREDDIT_URL],
                      [DISCORD_NAME, DISCORD_URL],
                      // Not in the Android app (store-mode.ts)
                      ...(storeBuild ? [] : [[tx("about.links.support"), data.supportUrl]]),
                      ...AUTHOR_LINKS.map(({ label, href }) => [label, href]),
                    ].map(([label, href]) => (
                      <a key={href} href={href} onPointerEnter={focusOnHover} className={`inline-flex items-center pointer-coarse:min-h-11 ${TEXT_LINK}`}>
                        {label}
                      </a>
                    ))}
                  </div>
                  <FeaturedBadges className="pt-2" />
                </section>
              </div>
            ) : null}
          </div>
        </main>

        <MobileSections tab={tab} go={go} unread={unseenUpdates} />

        {/* The prompt bar: the controller's buttons once one is used (on any screen), else the keys */}
        <footer
          className={cx(styles.footer, GUTTER, !pad && "pointer-coarse:hidden")}
        >
          <PromptBar prompts={prompts} rule={false} />
          {/* SignPath Foundation's terms want the words "Code signing policy" on the home page. The arrows and the pad
              pass over these; Tab reaches them. GitHub, the docs and the policy open in a new tab. This bar is in the
              page's HTML whatever section is open, so the docs pages players search for (FAQ, controls) are linked here */}
          {/* The Home tab's tiles lead to Press, Discord and Donate, so there the row leaves those out and ends with the
              site's pages. It takes the room the key prompts leave, and its links step aside before it takes two lines */}
          <div
            data-nav-skip=""
            className={cx(
              "flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-2 text-lc-caption font-medium max-lg:hidden",
              homeRow && "@container flex-1",
            )}
          >
            {(
              [
                ["GitHub", data.repoUrl, true, homeRow ? drop("github") : ""],
                // Hidden below 1152px, where it would fold the key prompts (Spanish, Portuguese, Indonesian): the tile is on screen
                ...(homeRow ? [] : ([[DISCORD_NAME, DISCORD_URL, true, "max-[1152px]:hidden"]] as const)),
                [tx("about.links.docs"), DOCS_URL, true, ""],
                // On screen only where they fit: narrower, they fold the key prompts beside them onto two rows (in French,
                // Spanish, Portuguese). They stay in the page for search engines
                [tx("about.links.faq"), DOCS_FAQ_URL, true, homeRow ? drop("faq") : "max-[1366px]:hidden"],
                [tx("about.links.controls"), DOCS_CONTROLS_URL, true, homeRow ? drop("controls") : "max-[1366px]:hidden"],
                [tx("tabs.circuits"), withBasePath("/circuits"), false, cx("max-[1600px]:hidden", homeRow && drop("circuits"))],
                [tx("tabs.cars"), withBasePath("/cars"), false, cx("max-[1600px]:hidden", homeRow && drop("cars"))],
                [td("signingPolicy"), RELEASE_LINKS.codeSigningPolicyUrl, true, ""],
                [tm("stats"), withBasePath("/stats"), false, ""],
                [tm("privacy"), withBasePath("/privacy"), false, ""],
                [tm("terms"), withBasePath("/terms"), false, ""],
                ...(homeRow
                  ? pageLinks.map(([id, label, href]) => [label, href, false, drop(id)] as const)
                  : ([
                      [tm("press"), withBasePath("/press"), false, ""],
                      ...(storeBuild ? [] : ([[tx("about.links.support"), data.supportUrl, false, ""]] as const)),
                    ] as const)),
              ] as const
            ).map(([label, href, external, hideBelow]) => (
              <a
                key={href}
                href={href}
                onClick={href === data.supportUrl ? () => countSupportPress("footer", "page") : undefined}
                {...(external ? { target: "_blank", rel: "noopener" } : {})}
                className={cx(BAR_LINK, hideBelow)}
              >
                {label}
                {external ? <span className="sr-only"> {tc("newTab")}</span> : null}
              </a>
            ))}
          </div>
        </footer>
      </div>
      {/* The Supporter code beside the Donate tile's tip popup, while it is open */}
      {storeBuild ? null : <BmcCodePanel />}
    </>
  );
};
