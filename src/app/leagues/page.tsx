import type { Metadata } from "next";
import { SITE_NAME } from "@/lib/site";
import { LeagueStandings } from "./LeagueStandings";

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
  return <LeagueStandings />;
}
