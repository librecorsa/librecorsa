import type { Metadata } from "next";
import { I18nProvider } from "@/i18n/I18nProvider";
import enCommon from "@/i18n/messages/en/common.json";
import type { MessageNamespace, PartialMessages } from "@/i18n/types";
import { SITE_NAME } from "@/lib/site";
import { LeagueStandings } from "./LeagueStandings";

const LEAGUES_NAMESPACES: readonly MessageNamespace[] = ["common"];
const LEAGUES_ENGLISH: PartialMessages = { common: enCommon };

const DESCRIPTION =
  "Championship standings for a LibreCorsa league from its races' results files: F1, MotoGP, IndyCar or your own points, pole and fastest lap bonuses, dropped rounds and teams. Made in your browser; nothing goes to LibreCorsa's servers.";

const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "A LibreCorsa open-wheeler on the start-finish straight of the Rwanda International Circuit",
};

export const metadata: Metadata = {
  title: "League standings",
  description: DESCRIPTION,
  alternates: { canonical: "/leagues" },
  openGraph: {
    type: "website",
    url: "/leagues",
    siteName: SITE_NAME,
    title: `League standings | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: { card: "summary_large_image", title: `League standings | ${SITE_NAME}`, description: DESCRIPTION, images: [SHARE_IMAGE] },
};

export default function LeaguesPage() {
  return (
    <I18nProvider namespaces={LEAGUES_NAMESPACES} english={LEAGUES_ENGLISH} fullNamespaces={LEAGUES_NAMESPACES}>
      <LeagueStandings />
    </I18nProvider>
  );
}
