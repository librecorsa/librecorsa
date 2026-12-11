"use client";

import type { ReactNode } from "react";
import { bindText } from "@/lib/text";
import { I18nProvider } from "./I18nProvider";
import en from "./messages/en";
import { currentLocale, t } from "./runtime";
import { ALL_NAMESPACES } from "./types";

// The game's own code reads its words through src/lib/text.ts: on /play (and /kit), in the page's language
bindText(t, currentLocale);

/** Full-catalogue I18nProvider for the simulator (/play) and dev UI kit (/kit): all 9 namespaces + lib/text.ts binding */
export function PlayI18nProvider({ children }: { children: ReactNode }) {
  return (
    <I18nProvider namespaces={ALL_NAMESPACES} english={en} fullNamespaces={ALL_NAMESPACES}>
      {children}
    </I18nProvider>
  );
}
