"use client";
import { useEffect, type ReactNode } from "react";
import { IntlProvider } from "use-intl/react";
import { parseInterface, SETTINGS_STORAGE_KEY } from "@/lib/settings/interface-settings";
import { bindLanguageHandler } from "@/lib/settings/ui-prefs";
import { formatLocale } from "./catalogs";
import {
  applyLanguage,
  getMessageFallback,
  onError,
  registerEnglishMessages,
  requireNamespaces,
  useI18nState,
} from "./runtime";
import type { MessageNamespace, PartialMessages } from "./types";

// Keep ui-prefs.ts free of i18n runtime imports: any page mounting I18nProvider hooks language changes here
bindLanguageHandler((choice) => void applyLanguage(choice));

export interface I18nProviderProps {
  children: ReactNode;
  /** Namespaces this route or client island reads (loaded on demand for non-English locales) */
  namespaces: readonly MessageNamespace[];
  /** Preloaded English messages (full or subset) for synchronous SSR and hydration */
  english: PartialMessages;
  /** Optional list of namespaces in `english` that are complete (not subsets) */
  fullNamespaces?: readonly MessageNamespace[];
}

/**
 * The messages for every component under it (useTranslations), in the language runtime.ts holds. After the
 * first render it switches to the saved Language setting, or the browser's language for a first visit; the game
 * applies later changes as the player makes them (applyInterfaceSettings).
 */
export function I18nProvider({ children, namespaces, english, fullNamespaces }: I18nProviderProps) {
  registerEnglishMessages(english, fullNamespaces ? { fullNamespaces } : undefined);
  requireNamespaces(namespaces);
  const { locale, messages } = useI18nState();
  const nsKey = namespaces.join(",");
  useEffect(() => {
    let choice = "auto";
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      const json: unknown = raw ? JSON.parse(raw) : null;
      if (json && typeof json === "object") choice = parseInterface((json as { ui?: unknown }).ui).language;
    } catch {
      // Storage unavailable or a corrupt save: follow the browser
    }
    void applyLanguage(choice);
  }, [nsKey]);
  return (
    <IntlProvider locale={formatLocale(locale)} messages={messages} onError={onError} getMessageFallback={getMessageFallback} timeZone="UTC">
      {children}
    </IntlProvider>
  );
}
