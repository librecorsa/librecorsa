import type { MetadataRoute } from "next";
import { CARS } from "@/lib/cars/car-registry";
import { LOCALIZED_SLUGS } from "@/lib/seo/localized-types";
import { SITE_URL } from "@/lib/site";
import { CIRCUIT_VENUES } from "@/lib/track-registry";

export const dynamic = "force-static";

const GUIDE_SLUGS = [
  "controls",
  "force-feedback-wheels",
  "performance-fps",
  "2026-f1-rules",
] as const;

// The home page, the game, car and circuit catalogues & detail pages, guides, focused landing pages, localized landing
// pages, safety verification, download, stats, league standings, press, about, support, privacy and terms. Addresses
// only: nothing here knows when a page last really changed (a build date is not that), and Google ignores the other fields
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${SITE_URL}/` },
    { url: `${SITE_URL}/play` },
    { url: `${SITE_URL}/circuits` },
    { url: `${SITE_URL}/cars` },
    { url: `${SITE_URL}/f1-browser-game` },
    { url: `${SITE_URL}/browser-racing-simulator` },
    { url: `${SITE_URL}/open-source-racing-sim` },
    { url: `${SITE_URL}/guides` },
    ...GUIDE_SLUGS.map((slug) => ({ url: `${SITE_URL}/guides/${slug}` })),
    { url: `${SITE_URL}/safe` },
    { url: `${SITE_URL}/download` },
    ...LOCALIZED_SLUGS.map((slug) => ({ url: `${SITE_URL}/${slug}` })),
    ...CARS.map((car) => ({ url: `${SITE_URL}/cars/${car.id}` })),
    ...CIRCUIT_VENUES.map((venue) => ({ url: `${SITE_URL}/circuits/${venue.id}` })),
    { url: `${SITE_URL}/stats` },
    { url: `${SITE_URL}/leagues` },
    { url: `${SITE_URL}/press` },
    { url: `${SITE_URL}/about` },
    { url: `${SITE_URL}/support` },
    { url: `${SITE_URL}/privacy` },
    { url: `${SITE_URL}/terms` },
  ];
}
