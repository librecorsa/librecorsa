/**
 * For suites that render components outside the game: wraps an element in the English messages, as I18nProvider does on
 * a page, so components that call useTranslations render their English text.
 */
import React from "react";
import { IntlProvider } from "use-intl/react";
import en from "../../src/i18n/messages/en";
import { registerEnglishMessages } from "../../src/i18n/runtime";
import { ALL_NAMESPACES } from "../../src/i18n/types";

/** Populates the i18n runtime with all English namespaces for headless verify scripts that call `t(...)` directly */
export function registerEnglishForTests(): void {
  registerEnglishMessages(en, { fullNamespaces: ALL_NAMESPACES });
}

export const withEnglish = (element: React.ReactElement): React.ReactElement => {
  registerEnglishForTests();
  return React.createElement(IntlProvider, { locale: "en", messages: en, timeZone: "UTC", children: element });
};
