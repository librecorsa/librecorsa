import type { Metadata } from "next";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { SITE_NAME } from "@/lib/site";
import { LeagueStandings } from "./LeagueStandings";

const DESCRIPTION =
  "Standings for a LibreCorsa league from its results files: F1, MotoGP, IndyCar or your own points, bonuses, dropped rounds, teams. Made in your browser, nothing uploaded.";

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
  return <LeagueStandings />;
}
