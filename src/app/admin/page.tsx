import type { Metadata } from "next";
import { I18nProvider } from "@/i18n/I18nProvider";
import enBoard from "@/i18n/messages/en/board.json";
import type { MessageNamespace, PartialMessages } from "@/i18n/types";
import { AdminStats } from "./AdminStats";

const ADMIN_NAMESPACES: readonly MessageNamespace[] = ["board"];
const ADMIN_ENGLISH: PartialMessages = { board: { driverBadges: enBoard.driverBadges } };

// The owner's numbers. Not linked from anywhere, not in the sitemap and not indexed; the title and the page say nothing
// until the key opens it. The page holds no data: it asks the online side with the key (cloudflare/api/admin.ts),
// which answers no one else
export const metadata: Metadata = {
  title: { absolute: "LibreCorsa" },
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export default function AdminPage() {
  return (
    <I18nProvider namespaces={ADMIN_NAMESPACES} english={ADMIN_ENGLISH}>
      <AdminStats />
    </I18nProvider>
  );
}
