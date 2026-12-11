import type { ReactNode } from "react";
import { PlayI18nProvider } from "@/i18n/PlayI18nProvider";

/** Full-catalogue i18n boundary for /play and /play/error.tsx (all 9 namespaces + src/lib/text.ts binding) */
export default function PlayLayout({ children }: { children: ReactNode }) {
  return <PlayI18nProvider>{children}</PlayI18nProvider>;
}
