import { useSyncExternalStore } from "react";
import { createTranslator, IntlErrorCode, type IntlError } from "use-intl/core";
import { CATALOGS, formatLocale, loadEnglishNamespace, loadLocaleNamespaces, PSEUDO_LOCALE, resolveLocale, SOURCE_LOCALE } from "./catalogs";
import type { MessageKey, MessageNamespace, Messages, PartialMessages } from "./types";

/**
 * The language the game shows, held once for the page. React reads it through I18nProvider (useTranslations), and
 * code outside React (a toast the simulation raises, a label a canvas draws) through `t` below.
 *
 * English namespaces are registered on demand by each route's I18nProvider (or lazily via `loadNamespace`), so static
 * pages download zero translation JSON and lightweight pages like `/` download only the namespaces they render.
 * The page always starts in English, as the static export was rendered, and switches once it has run: the saved
 * Language setting (applyInterfaceSettings → applyLanguage), else the browser's languages. `?lang=<code>` overrides
 * both for the visit, which is how the pseudo-language is reached. A message a locale lacks shows in English.
 */
export interface I18nState {
  locale: string;
  dir: "ltr" | "rtl";
  messages: Messages;
}

let englishMessages: Record<string, unknown> = {};
const fullEnglishNamespaces = new Set<MessageNamespace>();
const requiredNamespaces = new Set<MessageNamespace>();
const registeredObjects = new WeakSet<object>();
/** Raw (already RTL-isolated if rtl) translations loaded per locale */
const localeRawMessages = new Map<string, Record<string, unknown>>();
/** Namespaces already loaded per locale */
const localeLoadedNamespaces = new Map<string, Set<MessageNamespace>>();
/** Deduplicates concurrent namespace loads per locale */
const inFlightLoads = new Map<string, Promise<void>>();

let englishSnapshot: I18nState = { locale: SOURCE_LOCALE, dir: "ltr", messages: englishMessages as Messages };
let state: I18nState = englishSnapshot;
let translate = makeTranslator(state);
let wanted = "";
const listeners = new Set<() => void>();

function makeTranslator(s: I18nState) {
  return createTranslator({ locale: formatLocale(s.locale), messages: s.messages, onError, getMessageFallback });
}

/** A message that fails to format shows its key in development and its English in production */
export function onError(error: IntlError) {
  if (error.code === IntlErrorCode.MISSING_MESSAGE) return;
  if (process.env.NODE_ENV !== "production") console.warn("[i18n]", error.message);
}

export function getMessageFallback({ namespace, key }: { namespace?: string; key: string }) {
  const path = namespace ? `${namespace}.${key}` : key;
  const english = path
    .split(".")
    .reduce<unknown>(
      (node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined),
      englishMessages,
    );
  return typeof english === "string" ? english : path;
}

/** Deep-merges `over` into `base`, returning a new object only if at least one key changed */
function mergeEnglish(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  let out: Record<string, unknown> | null = null;
  for (const [k, v] of Object.entries(over)) {
    if (v === undefined) continue;
    const b = base[k];
    if (typeof v === "string") {
      if (b !== v) {
        out ??= { ...base };
        out[k] = v;
      }
    } else if (v && typeof v === "object") {
      const next =
        b && typeof b === "object"
          ? mergeEnglish(b as Record<string, unknown>, v as Record<string, unknown>)
          : mergeEnglish({}, v as Record<string, unknown>);
      if (next !== b) {
        out ??= { ...base };
        out[k] = next;
      }
    }
  }
  return out ?? base;
}

/** English underneath, the translation over it, key by key */
function merge(base: Record<string, unknown>, over: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!over) return base;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) {
    const b = base[k];
    if (typeof v === "string" && typeof b === "string" && v.trim()) out[k] = v;
    else if (v && typeof v === "object" && b && typeof b === "object") out[k] = merge(b as Record<string, unknown>, v as Record<string, unknown>);
  }
  return out;
}

function browserLanguages(): string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? [...navigator.languages] : navigator.language ? [navigator.language] : [];
}

/** `?lang=` for this visit, if the page was opened with one */
function linkLanguage(): string | null {
  if (typeof location === "undefined") return null;
  const lang = new URLSearchParams(location.search).get("lang");
  return lang && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,4})?$/.test(lang) ? lang : null;
}

function set(next: I18nState, notify = true) {
  state = next;
  translate = makeTranslator(next);
  if (typeof document !== "undefined") {
    document.documentElement.lang = next.locale;
    document.documentElement.dir = next.dir;
  }
  if (notify) for (const l of listeners) l();
}

function rebuildState(target: string, notify = true) {
  if (target === SOURCE_LOCALE) {
    set(englishSnapshot, notify);
    return;
  }
  const catalog = CATALOGS[target];
  const raw = localeRawMessages.get(target);
  set(
    {
      locale: target,
      dir: catalog?.dir ?? "ltr",
      messages: merge(englishMessages, raw) as Messages,
    },
    notify,
  );
}

/**
 * Synchronously registers English messages (full or partial namespaces) for this route so SSR and initial hydration
 * render immediately with zero network fetches. Safe to call during render: repeated calls with the same object
 * reference are O(1) no-ops and never trigger listener notifications during render.
 */
export function registerEnglishMessages(
  partial: PartialMessages,
  options?: { fullNamespaces?: readonly MessageNamespace[]; notify?: boolean },
): void {
  if (!partial || typeof partial !== "object") return;
  if (options?.fullNamespaces) {
    for (const ns of options.fullNamespaces) fullEnglishNamespaces.add(ns);
  }
  if (!options?.notify && registeredObjects.has(partial)) return;
  registeredObjects.add(partial);
  const merged = mergeEnglish(englishMessages, partial as Record<string, unknown>);
  if (merged === englishMessages) return;
  englishMessages = merged;
  englishSnapshot = { locale: SOURCE_LOCALE, dir: "ltr", messages: englishMessages as Messages };
  if (state.locale === SOURCE_LOCALE) {
    state = englishSnapshot;
    translate = makeTranslator(state);
    if (options?.notify) for (const l of listeners) l();
  } else {
    rebuildState(state.locale, Boolean(options?.notify));
  }
}

/** Marks namespaces as needed by the active page so `applyLanguage` loads them for non-English locales */
export function requireNamespaces(namespaces: readonly MessageNamespace[]): void {
  for (const ns of namespaces) requiredNamespaces.add(ns);
}

/** Loads any missing namespaces for `target` (non-English) and caches them in `localeRawMessages` */
async function ensureLocaleNamespaces(target: string, namespaces: readonly MessageNamespace[]): Promise<void> {
  if (target === SOURCE_LOCALE) return;
  const catalog = CATALOGS[target];
  if (!catalog) return;
  let loadedSet = localeLoadedNamespaces.get(target);
  if (!loadedSet) {
    loadedSet = new Set();
    localeLoadedNamespaces.set(target, loadedSet);
  }
  const missing = namespaces.filter((ns) => !loadedSet.has(ns));
  if (missing.length === 0) return;

  const key = `${target}:${[...missing].sort().join(",")}`;
  let pending = inFlightLoads.get(key);
  if (!pending) {
    pending = (async () => {
      let loaded = await loadLocaleNamespaces(target, missing, englishMessages);
      // Right to left, the values filled into a message are isolated so numbers and Latin codes keep their order
      if (catalog.dir === "rtl") loaded = (await import("./isolate")).isolateMessages(loaded);
      const prev = localeRawMessages.get(target) ?? {};
      localeRawMessages.set(target, mergeEnglish(prev, loaded as Record<string, unknown>));
      for (const ns of missing) loadedSet.add(ns);
    })();
    inFlightLoads.set(key, pending);
    try {
      await pending;
    } finally {
      inFlightLoads.delete(key);
    }
  } else {
    await pending;
  }
}

/**
 * Lazily loads a namespace (English base + active non-English locale if any), e.g. `board` when Lap times opens.
 */
export async function loadNamespace(ns: MessageNamespace): Promise<void> {
  requiredNamespaces.add(ns);
  if (!fullEnglishNamespaces.has(ns)) {
    const enTree = await loadEnglishNamespace(ns);
    registerEnglishMessages({ [ns]: enTree } as PartialMessages, { fullNamespaces: [ns], notify: true });
  }
  const target = wanted || state.locale;
  if (target === SOURCE_LOCALE) return;
  try {
    await ensureLocaleNamespaces(target, [ns]);
    if ((wanted || state.locale) === target) rebuildState(target, true);
  } catch (err) {
    console.warn(`[i18n] could not load ${target}/${ns}; keeping English fallback`, err);
  }
}

/**
 * Show the language a saved choice ("auto", or a language code) stands for. Safe to call on every settings change:
 * it does nothing while that language is already shown with all required namespaces loaded.
 */
export async function applyLanguage(choice: string): Promise<void> {
  const link = linkLanguage();
  const target = link && (link === PSEUDO_LOCALE || link in CATALOGS || link === SOURCE_LOCALE) ? link : resolveLocale(choice, browserLanguages());
  const needed = [...requiredNamespaces];
  const alreadyLoaded =
    target === SOURCE_LOCALE ||
    needed.every((ns) => localeLoadedNamespaces.get(target)?.has(ns));
  if ((target === wanted || (target === state.locale && !wanted)) && alreadyLoaded) return;
  wanted = target;
  if (target === SOURCE_LOCALE) {
    set(englishSnapshot);
    return;
  }
  try {
    await ensureLocaleNamespaces(target, needed);
    if (wanted !== target) return; // another choice came in while this one loaded
    rebuildState(target, true);
  } catch (err) {
    console.warn(`[i18n] could not load ${target}; staying in ${state.locale}`, err);
    wanted = state.locale;
  }
}

/** The current language and messages, re-rendering when they change */
export function useI18nState(): I18nState {
  return useSyncExternalStore(subscribe, () => state, () => englishSnapshot);
}

export function subscribeLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const subscribe = subscribeLanguage;

export const currentLocale = () => state.locale;

/**
 * A message by its full key, for code outside React: `t("game.trackLimits.cut")`. Resolve it when the text is shown,
 * not once at start-up, so a change of language reaches it. Components use useTranslations instead.
 */
export function t(key: MessageKey, values?: Record<string, string | number | Date>): string {
  return (translate as unknown as (k: string, v?: Record<string, string | number | Date>) => string)(key, values);
}

/** Upper case as the current language writes it (Turkish i → İ), for text drawn on a canvas or built in code */
export const upper = (text: string) => text.toLocaleUpperCase(state.locale);

/** Resets in-memory runtime state (for verification scripts only) */
export function resetI18nForTests(): void {
  englishMessages = {};
  fullEnglishNamespaces.clear();
  requiredNamespaces.clear();
  localeRawMessages.clear();
  localeLoadedNamespaces.clear();
  inFlightLoads.clear();
  englishSnapshot = { locale: SOURCE_LOCALE, dir: "ltr", messages: englishMessages as Messages };
  state = englishSnapshot;
  translate = makeTranslator(state);
  wanted = "";
}
