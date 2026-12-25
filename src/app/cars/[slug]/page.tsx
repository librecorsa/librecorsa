import type { Metadata } from "next";
import { existsSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { CatalogueCredit } from "@/components/home/CatalogueCredit";
import { HostedOnlyPage } from "@/components/home/HostedOnlyPage";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { CARS, carClass, carOvertakingRules, carThumbUrl, type CarDefinition } from "@/lib/cars/car-registry";
import { REPO_CAR_IDS } from "@/lib/hosted-content";
import { homeQualityText } from "@/lib/home/quality";
import { carModelSource } from "@/lib/model-source";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";
import { CIRCUIT_VENUES, circuitType, type CircuitVenue } from "@/lib/track-registry";

export const dynamicParams = false;

const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export function generateStaticParams() {
  return CARS.length ? CARS.map((c) => ({ slug: c.id })) : [{ slug: "hosted-only" }];
}

function thumbOf(c: CarDefinition): string | null {
  const url = carThumbUrl(c.id);
  if (REPO_CAR_IDS.has(c.id) && !existsSync(join(process.cwd(), "public", url))) return null;
  return withBasePath(url);
}

function pickRecommendedVenues(car: CarDefinition): CircuitVenue[] {
  const isHillClimb = (v: CircuitVenue) => v.layouts.every((t) => circuitType(t) === "hillclimb");
  const permanent = CIRCUIT_VENUES.filter((v) => !isHillClimb(v));
  const preferredIds =
    car.classId === "f1"
      ? ["rwanda_official", "monaco", "spielberg", "istanbul_park"]
      : car.classId === "gt3" || car.classId === "hypercar" || car.classId === "proto"
        ? ["rwanda_official", "watkins_glen", "road_america", "sebring", "daytona"]
        : car.classId === "stock"
          ? ["daytona", "riverside", "watkins_glen", "barbagallo"]
          : ["rwanda_official", "dunsfold", "okayama", "sachsenring"];
  const picked: CircuitVenue[] = [];
  for (const id of preferredIds) {
    const match = permanent.find((v) => v.id === id);
    if (match && !picked.some((p) => p.id === match.id)) picked.push(match);
  }
  for (const v of permanent) {
    if (picked.length >= 4) break;
    if (!picked.some((p) => p.id === v.id)) picked.push(v);
  }
  return picked.slice(0, 4);
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const car = CARS.find((c) => c.id === slug);
  if (!car) {
    return {
      title: "Car",
      robots: { index: false, follow: true },
    };
  }
  const cls = carClass(car.classId);
  const description = `Drive the ${car.title} (${car.year}) in ${SITE_NAME}, free in your browser with 500 Hz physics, dynamic rain, and wheel force feedback. ${cls.title} class.`;
  const thumb = thumbOf(car);
  return {
    title: `${car.title} (${car.year})`,
    description,
    alternates: { canonical: `/cars/${car.id}` },
    openGraph: {
      type: "website",
      url: `/cars/${car.id}`,
      siteName: SITE_NAME,
      title: `${car.title} (${car.year}) | ${SITE_NAME}`,
      description,
      locale: "en_US",
      ...(thumb ? { images: [{ url: thumb, alt: `${car.title}, ${car.year}` }] } : {}),
    },
    twitter: {
      card: "summary_large_image",
      title: `${car.title} (${car.year}) | ${SITE_NAME}`,
      description,
    },
  };
}

export default async function CarDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const car = CARS.find((c) => c.id === slug);
  if (CARS.length === 0 || !car) return <HostedOnlyPage missing="cars" />;

  const cls = carClass(car.classId);
  const grade = homeQualityText().cars[car.quality];
  const thumb = thumbOf(car);
  const source = carModelSource(car);
  const rules = carOvertakingRules(car);
  const recommendedVenues = pickRecommendedVenues(car);
  const sameClass = CARS.filter((other) => other.classId === car.classId && other.id !== car.id).sort((a, b) => b.year - a.year);
  const liveryCount = car.skins?.length ?? 0;

  const faqs = [
    {
      q: `How do I drive the ${car.title} in ${SITE_NAME}?`,
      a: `Click "Drive the ${car.title}" to open librecorsa.org/play?car=${car.id} directly in your WebGL2 browser. No install, account, or ad-supported download is required.`,
    },
    {
      q: `Does the ${car.title} have its own physics model?`,
      a: `${grade.filterLabel}. ${grade.description}`,
    },
    {
      q: `Which controls work with the ${car.title}?`,
      a: "Drive with keyboard, mouse steering, Xbox or PlayStation gamepads (including DualSense adaptive triggers in Chrome or Edge), mobile touch or tilt controls, or force-feedback steering wheels.",
    },
  ];

  const pageUrl = `${SITE_URL}/cars/${car.id}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "WebPage",
        "@id": `${pageUrl}#webpage`,
        url: pageUrl,
        name: `${car.title} (${car.year}) | ${SITE_NAME}`,
        description: `Drive the ${car.title} (${car.year}) in ${SITE_NAME} with 500 Hz browser physics.`,
        dateModified: LAST_MODIFIED,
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

      <SiteIntro title={car.title}>
        <p className={LEAD}>
          {car.year} · {cls.title} · {car.sub.includes(String(car.year)) ? car.sub : `${car.sub}`}
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button
            href={withBasePath(`/play?car=${encodeURIComponent(car.id)}`)}
            native
            variant="primary"
            size="lg"
            icon={<Icon name="drive" />}
          >
            Drive the {car.title}
          </Button>
          <Button href="/cars" variant="secondary" size="lg">
            All cars
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Free in your browser on librecorsa.org · Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      {thumb ? (
        <section aria-label={`${car.title} preview`} className="max-w-[68ch]">
          {/* Plain img: static export has no image optimiser */}
          <img
            src={thumb}
            alt={`${car.title}, ${car.year}`}
            width={960}
            height={540}
            className="h-auto w-full rounded-lc-card bg-lc-carbon object-contain"
          />
        </section>
      ) : null}

      <SiteSection id="details" title="Specifications & physics tier">
        <dl className="m-0 flex max-w-[68ch] flex-col">
          <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
            <dt className="lc-lbl pt-0.5">Class</dt>
            <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">{cls.title}</dd>
          </div>
          <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
            <dt className="lc-lbl pt-0.5">Year</dt>
            <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">{car.year}</dd>
          </div>
          <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
            <dt className="lc-lbl pt-0.5">Physics tier</dt>
            <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">
              <span className="font-semibold">{grade.filterLabel}.</span> {grade.description}
            </dd>
          </div>
          {rules ? (
            <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
              <dt className="lc-lbl pt-0.5">Aero rules</dt>
              <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">
                {car.year >= 2026
                  ? "2026 active aero (Straight Mode X/Z) and Overtake Mode hybrid deployment."
                  : car.year >= 2011
                    ? "Rear-flap DRS by the 1-second detection rule and hybrid deployment."
                    : "Fixed-wing pre-DRS era."}
              </dd>
            </div>
          ) : null}
          {liveryCount > 1 ? (
            <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 last:border-b max-sm:grid-cols-1 max-sm:gap-y-1">
              <dt className="lc-lbl pt-0.5">Liveries</dt>
              <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">{liveryCount} selectable liveries</dd>
            </div>
          ) : null}
        </dl>
        <CatalogueCredit label="Model" source={source} />
      </SiteSection>

      {recommendedVenues.length > 0 ? (
        <SiteSection id="circuits" title="Recommended circuits">
          <p className={READ}>Launch the {car.title} directly onto a circuit in one click:</p>
          <ul className="m-0 flex max-w-[68ch] list-none flex-col p-0">
            {recommendedVenues.map((venue) => {
              const primary = venue.layouts[0];
              return (
                <li key={venue.id} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-lc-line py-3 last:border-b">
                  <span className="flex flex-col gap-0.5">
                    <Link href={`/circuits/${venue.id}`} className={`self-start ${TEXT_LINK}`}>
                      {venue.name}
                    </Link>
                    <span className="lc-hint text-lc-ui-sm">
                      {venue.city}, {venue.country} · {(primary.lengthM / 1000).toFixed(2)} km · {primary.turns} turns
                    </span>
                  </span>
                  <a
                    href={withBasePath(`/play?car=${encodeURIComponent(car.id)}&track=${encodeURIComponent(primary.id)}`)}
                    className={`text-lc-ui ${TEXT_LINK}`}
                  >
                    Drive here
                  </a>
                </li>
              );
            })}
          </ul>
        </SiteSection>
      ) : null}

      {sameClass.length > 0 ? (
        <SiteSection id="related" title={`More ${cls.title} cars`}>
          <ul className="m-0 flex max-w-[68ch] list-none flex-wrap gap-x-5 gap-y-2 p-0">
            {sameClass.map((other) => (
              <li key={other.id}>
                <Link href={`/cars/${other.id}`} className={TEXT_LINK}>
                  {other.title} ({other.year})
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
          <Link href="/cars" className={TEXT_LINK}>
            All cars
          </Link>
          {" · "}
          <Link href="/circuits" className={TEXT_LINK}>
            All circuits
          </Link>
          {" · "}
          <Link href="/guides" className={TEXT_LINK}>
            Guides
          </Link>
          {" · "}
          <a href={DOCS_CONTROLS_URL} className={TEXT_LINK}>
            Controls &amp; wheels
          </a>
        </p>
      </SiteSection>
    </SitePage>
  );
}
