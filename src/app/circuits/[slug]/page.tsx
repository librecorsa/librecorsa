import type { Metadata } from "next";
import Link from "next/link";
import { CatalogueCredit } from "@/components/home/CatalogueCredit";
import { HostedOnlyPage } from "@/components/home/HostedOnlyPage";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { CARS, type CarDefinition } from "@/lib/cars/car-registry";
import { homeQualityText } from "@/lib/home/quality";
import { trackModelSource } from "@/lib/model-source";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_FAQ_URL, SITE_NAME, SITE_URL } from "@/lib/site";
import { CIRCUIT_COMMUNITY_META, CIRCUIT_TYPE_LABELS, CIRCUIT_VENUES, circuitType, groupVenues, isCommunityVenue, isFreeRoam, LISTED_TRACKS, type CircuitVenue } from "@/lib/track-registry";

export const dynamicParams = false;

const km = (m: number) => `${(m / 1000).toFixed(2)} km`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const TH = "lc-lbl py-2 pe-4 text-start font-semibold";
const TD = "py-2.5 pe-4 align-top";

export function generateStaticParams() {
  return CIRCUIT_VENUES.length ? CIRCUIT_VENUES.map((v) => ({ slug: v.id })) : [{ slug: "hosted-only" }];
}

function pickPopularCars(): CarDefinition[] {
  const preferredIds = ["lc26", "amg-gt3", "lc-lmdh", "bmw-m1-procar"];
  const picked: CarDefinition[] = [];
  for (const id of preferredIds) {
    const match = CARS.find((c) => c.id === id);
    if (match && !picked.some((p) => p.id === match.id)) picked.push(match);
  }
  for (const c of CARS) {
    if (picked.length >= 4) break;
    if (!picked.some((p) => p.id === c.id)) picked.push(c);
  }
  return picked.slice(0, 4);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const venue = CIRCUIT_VENUES.find((v) => v.id === slug);
  if (!venue) {
    return {
      title: "Circuit",
      robots: { index: false, follow: true },
    };
  }
  const primary = venue.layouts[0];
  const description = `Drive ${venue.name} (${venue.city}, ${venue.country}) in ${SITE_NAME}, free in your browser. ${venue.layouts.length} ${venue.layouts.length === 1 ? "layout" : "layouts"}, starting at ${km(primary.lengthM)} and ${primary.turns} turns.`;
  return {
    title: venue.name,
    description,
    alternates: { canonical: `/circuits/${venue.id}` },
    openGraph: {
      type: "website",
      url: `/circuits/${venue.id}`,
      siteName: SITE_NAME,
      title: `${venue.name} | ${SITE_NAME}`,
      description,
      locale: "en_US",
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: `${venue.name} | ${SITE_NAME}`,
      description,
    },
  };
}

export default async function CircuitDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const venue = CIRCUIT_VENUES.find((v) => v.id === slug);
  if (CIRCUIT_VENUES.length === 0 || !venue) return <HostedOnlyPage missing="circuits" />;

  const primary = venue.layouts[0];
  const grade = homeQualityText().circuits[primary.quality];
  const kinds = [...new Set(venue.layouts.map((t) => CIRCUIT_TYPE_LABELS[circuitType(t)]))];
  const source = trackModelSource(primary);
  const popularCars = pickPopularCars();
  // The first eight of the circuit list's own order, which starts with the main ones (CIRCUIT_VENUES is from A to Z)
  const otherVenues: CircuitVenue[] = groupVenues(LISTED_TRACKS.filter((t) => !isFreeRoam(t))).filter((v) => v.id !== venue.id).slice(0, 8);

  const faqs = [
    {
      q: `How do I drive ${venue.name} in ${SITE_NAME}?`,
      a: `Click "Drive ${venue.name}" to open librecorsa.org/play?track=${primary.id} directly in your browser. No download or account is required.`,
    },
    {
      q: `How many layouts does ${venue.name} include?`,
      a: `${venue.name} includes ${venue.layouts.length} ${venue.layouts.length === 1 ? "layout" : "layouts"}: ${venue.layouts.map((l) => `${l.layout} (${km(l.lengthM)}, ${l.turns} turns)`).join(", ")}.`,
    },
    {
      q: `What is the surface quality grade for ${venue.name}?`,
      a: `${grade.filterLabel}. ${grade.description}`,
    },
  ];

  const pageUrl = `${SITE_URL}/circuits/${venue.id}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${pageUrl}#webpage`,
        url: pageUrl,
        name: `${venue.name} | ${SITE_NAME}`,
        description: `Drive ${venue.name} (${venue.city}, ${venue.country}) in ${SITE_NAME} with 500 Hz browser physics.`,
        isPartOf: { "@id": `${SITE_URL}/#website` },
      },
      {
        "@type": "FAQPage",
        "@id": `${pageUrl}#faq`,
        mainEntity: faqs.map((item) => ({
          "@type": "Question",
          name: item.q,
          acceptedAnswer: {
            "@type": "Answer",
            text: item.a,
          },
        })),
      },
    ],
  };

  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title={venue.name}>
        <p className={LEAD}>
          {venue.city}, {venue.country} · {kinds.join(", ")} · {venue.layouts.length}{" "}
          {venue.layouts.length === 1 ? "layout" : "layouts"}
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            href={withBasePath(`/play?track=${encodeURIComponent(primary.id)}`)}
            native
            variant="primary"
            size="lg"
            icon={<Icon name="drive" />}
          >
            Drive {venue.name}
          </Button>
          <Button href="/circuits" variant="secondary" size="lg">
            All circuits
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Free in your browser on librecorsa.org
        </p>
      </SiteIntro>

      <SiteSection id="layouts" title="Layouts & track details">
        <p className={READ}>
          <span className="font-semibold text-lc-chalk">{grade.filterLabel}.</span> {grade.description}
          {isCommunityVenue(venue) ? (
            <>
              {" "}
              <span className="font-semibold text-lc-chalk">{CIRCUIT_COMMUNITY_META.filterLabel}.</span> {CIRCUIT_COMMUNITY_META.description}
            </>
          ) : null}
        </p>
        <div className="relative max-w-full overflow-x-auto">
          <table className="lc-body w-full max-w-[68ch] border-collapse text-lc-ui sm:min-w-[440px]">
            <caption className="sr-only">Layouts of {venue.name}</caption>
            <thead>
              <tr className="border-b border-lc-line">
                <th scope="col" className={TH}>
                  Layout
                </th>
                <th scope="col" className={TH}>
                  Length
                </th>
                <th scope="col" className={TH}>
                  Turns
                </th>
                <th scope="col" className={`${TH} max-sm:hidden`}>
                  Direction
                </th>
                <th scope="col" className={TH}>
                  <span className="sr-only">Drive it</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {venue.layouts.map((t) => (
                <tr key={t.id} className="border-b border-lc-line last:border-b-0">
                  <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>
                    {t.layout}
                  </th>
                  <td className={`${TD} lc-mono tabular-nums`}>{km(t.lengthM)}</td>
                  <td className={`${TD} lc-mono tabular-nums`}>{t.turns}</td>
                  <td className={`${TD} max-sm:hidden`}>{capital(t.direction)}</td>
                  <td className={TD}>
                    <a
                      href={withBasePath(`/play?track=${encodeURIComponent(t.id)}`)}
                      className={TEXT_LINK}
                      aria-label={`Drive ${venue.name}, ${t.layout}`}
                    >
                      Drive
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {source ? <CatalogueCredit label="Circuit" source={source} /> : null}
      </SiteSection>

      {popularCars.length > 0 ? (
        <SiteSection id="cars" title="Popular car pairings">
          <p className={READ}>Jump onto {venue.name} directly in a popular car:</p>
          <ul className="m-0 flex max-w-[68ch] list-none flex-col p-0">
            {popularCars.map((car) => (
              <li key={car.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-lc-line py-3 last:border-b">
                <span className="flex flex-col gap-0.5">
                  <Link href={`/cars/${car.id}`} className={`self-start ${TEXT_LINK}`}>
                    {car.title}
                  </Link>
                  <span className="lc-hint text-lc-ui-sm">{car.sub}</span>
                </span>
                <a
                  href={withBasePath(`/play?track=${encodeURIComponent(primary.id)}&car=${encodeURIComponent(car.id)}`)}
                  className={`text-lc-ui ${TEXT_LINK}`}
                >
                  Drive this pairing
                </a>
              </li>
            ))}
          </ul>
        </SiteSection>
      ) : null}

      {otherVenues.length > 0 ? (
        <SiteSection id="other" title="More circuits">
          <ul className="m-0 flex max-w-[68ch] list-none flex-wrap gap-x-5 gap-y-2 p-0">
            {otherVenues.map((other) => (
              <li key={other.id}>
                <Link href={`/circuits/${other.id}`} className={TEXT_LINK}>
                  {other.name}
                </Link>
              </li>
            ))}
          </ul>
        </SiteSection>
      ) : null}

      <SiteSection id="faq" title="Common questions">
        <dl className="m-0 flex max-w-[68ch] flex-col">
          {faqs.map((item) => (
            <div key={item.q} className="flex flex-col gap-2 border-t border-lc-line py-4 last:border-b">
              <dt className="lc-body font-semibold text-lc-chalk">{item.q}</dt>
              <dd className="lc-body m-0 text-lc-fog">{item.a}</dd>
            </div>
          ))}
        </dl>
      </SiteSection>

      <SiteSection id="more" title="More">
        <p className={READ}>
          <Link href="/circuits" className={TEXT_LINK}>
            All circuits
          </Link>
          {" · "}
          <Link href="/cars" className={TEXT_LINK}>
            All cars
          </Link>
          {" · "}
          <Link href="/guides" className={TEXT_LINK}>
            Guides
          </Link>
          {" · "}
          <a href={DOCS_FAQ_URL} className={TEXT_LINK}>
            FAQ
          </a>
        </p>
      </SiteSection>
    </SitePage>
  );
}
