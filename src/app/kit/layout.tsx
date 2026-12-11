import type { ReactNode } from "react";
import { PlayI18nProvider } from "@/i18n/PlayI18nProvider";

/** Development UI kit routes render controls and simulator harnesses across all namespaces */
export default function KitLayout({ children }: { children: ReactNode }) {
  return <PlayI18nProvider>{children}</PlayI18nProvider>;
}
