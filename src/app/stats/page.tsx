import type { Metadata } from "next";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { SITE_NAME } from "@/lib/site";
import { PublicStats } from "./PublicStats";

const DESCRIPTION =
  "Live and 30-day public stats for LibreCorsa: hours and laps driven, popular circuits and cars, inputs, assists, weekly challenges, and open races.";

export const metadata: Metadata = {
  title: "Stats",
  description: DESCRIPTION,
  alternates: { canonical: "/stats" },
  openGraph: {
    type: "website",
    url: "/stats",
    siteName: SITE_NAME,
    title: `Stats | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: { card: "summary_large_image", title: `Stats | ${SITE_NAME}`, description: DESCRIPTION, images: [SHARE_IMAGE] },
};

export default function StatsPage() {
  return <PublicStats />;
}
