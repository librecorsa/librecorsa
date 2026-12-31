import type { Metadata } from "next";
import Link from "next/link";
import { CatalogueCredit } from "@/components/home/CatalogueCredit";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { withBasePath } from "@/lib/base-path";
import { homeQualityText } from "@/lib/home/quality";
import { trackModelSource } from "@/lib/model-source";
import { circuitsCopy } from "@/lib/seo/catalogue-copy";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_FAQ_URL, SITE_NAME, SITE_URL } from "@/lib/site";
import { CIRCUIT_COMMUNITY_META, CIRCUIT_TYPE_LABELS, CIRCUIT_VENUES, circuitType, isCommunityVenue, type CircuitVenue } from "@/lib/track-registry";

// Every listed circuit and layout as a page that reads without any script, for search engines and anyone without the
// game running: the home page's Circuits section says the same only once the page runs. Built from the same list as
// the game's menus (unlisted circuits are left out), so it changes with every circuit added.

const isHillClimb = (v: CircuitVenue) => v.layouts.every((t) => circuitType(t) === "hillclimb");
const CIRCUITS = CIRCUIT_VENUES.filter((v) => !isHillClimb(v));
const HILL_CLIMBS = CIRCUIT_VENUES.filter(isHillClimb);
const LAYOUTS = CIRCUITS.reduce((n, v) => n + v.layouts.length, 0);
const LIST = [...CIRCUITS, ...HILL_CLIMBS];
const COPY = circuitsCopy(
  CIRCUITS.map((v) => v.id),
  HILL_CLIMBS.length,
);
const FULL_TITLE = `${COPY.title} | ${SITE_NAME}`;

export const metadata: Metadata = {
  title: COPY.title,
  description: COPY.description,
  alternates: { canonical: "/circuits" },
  openGraph: { type: "website", url: "/circuits", siteName: SITE_NAME, title: FULL_TITLE, description: COPY.description, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary_large_image", title: FULL_TITLE, description: COPY.description },
};

const itemList = {
  "@context": "https://schema.org",
  "@type": "ItemList",
  name: COPY.heading,
  numberOfItems: LIST.length,
  itemListElement: LIST.map((v, i) => ({ "@type": "ListItem", position: i + 1, name: v.name, url: `${SITE_URL}/circuits/${v.id}` })),
};

const km = (m: number) => `${(m / 1000).toFixed(2)} km`;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const TH = "lc-lbl py-2 pe-4 text-start font-semibold";
const TD = "py-2.5 pe-4 align-top";

function Venue({ v }: { v: CircuitVenue }) {
  const grade = homeQualityText().circuits[v.layouts[0].quality];
  const kinds = [...new Set(v.layouts.map((t) => CIRCUIT_TYPE_LABELS[circuitType(t)]))];
  const source = trackModelSource(v.layouts[0]);
  return (
    <li id={v.id} className="flex scroll-mt-6 flex-col gap-3 border-t border-lc-line py-6 last:border-b">
      <h3 className="lc-h3 m-0 text-lc-chalk">
        <Link href={`/circuits/${v.id}`} className="text-inherit no-underline hover:underline decoration-lc-keyline underline-offset-4">
          {v.name}
        </Link>
      </h3>
      <p className="lc-hint m-0 text-lc-ui">
        {v.city}, {v.country} · {kinds.join(", ")}
      </p>
      <p className="lc-body m-0 max-w-[68ch] text-lc-ui leading-[1.55]">
        <span className="font-semibold text-lc-chalk">{grade.filterLabel}.</span> {grade.description}
        {isCommunityVenue(v) ? (
          <>
            {" "}
            <span className="font-semibold text-lc-chalk">{CIRCUIT_COMMUNITY_META.filterLabel}.</span> {CIRCUIT_COMMUNITY_META.description}
          </>
        ) : null}
      </p>
      {/* relative: the hidden header labels sit inside this scroll box, not against the page, which they would widen */}
      <div className="relative max-w-full overflow-x-auto">
        <table className="lc-body w-full border-collapse text-lc-ui sm:min-w-[440px]">
          <caption className="sr-only">Layouts of {v.name}</caption>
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
              {/* Phones leave it out, so the Drive links fit without scrolling sideways */}
              <th scope="col" className={`${TH} max-sm:hidden`}>
                Direction
              </th>
              <th scope="col" className={TH}>
                <span className="sr-only">Drive it</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {v.layouts.map((t) => (
              <tr key={t.id} className="border-b border-lc-line last:border-b-0">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>
                  {t.layout}
                </th>
                <td className={`${TD} lc-mono tabular-nums`}>{km(t.lengthM)}</td>
                <td className={`${TD} lc-mono tabular-nums`}>{t.turns}</td>
                <td className={`${TD} max-sm:hidden`}>{capital(t.direction)}</td>
                <td className={TD}>
                  <a href={withBasePath(`/play?track=${encodeURIComponent(t.id)}`)} className={TEXT_LINK} aria-label={`Drive ${v.name}, ${t.layout}`}>
                    Drive
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {source ? <CatalogueCredit label="Circuit" source={source} /> : null}
    </li>
  );
}

export default function CircuitsPage() {
  return (
    <SitePage>
      {LIST.length ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(itemList).replace(/</g, "\\u003c") }} />
      ) : null}
      <SiteIntro title={COPY.heading}>
        <p className={LEAD}>
          {CIRCUITS.length} circuits ({LAYOUTS} layouts) and {HILL_CLIMBS.length} hill climbs, free to drive in your
          browser. Every listing includes layout details and creator credits.
        </p>
        <p className={READ}>
          <a href="#circuits" className={TEXT_LINK}>
            Circuits
          </a>
          {" · "}
          <a href="#hill-climbs" className={TEXT_LINK}>
            Hill climbs
          </a>
        </p>
      </SiteIntro>

      <SiteSection id="circuits" title="Circuits">
        <ul className="m-0 flex list-none flex-col p-0">
          {CIRCUITS.map((v) => (
            <Venue key={v.id} v={v} />
          ))}
        </ul>
      </SiteSection>

      {HILL_CLIMBS.length ? (
        <SiteSection id="hill-climbs" title="Hill climbs">
          <p className={READ}>Point-to-point timed runs from start line to finish.</p>
          <ul className="m-0 flex list-none flex-col p-0">
            {HILL_CLIMBS.map((v) => (
              <Venue key={v.id} v={v} />
            ))}
          </ul>
        </SiteSection>
      ) : null}

      <SiteSection id="more" title="More">
        <p className={READ}>
          <Link href="/cars" className={TEXT_LINK}>
            Every car
          </Link>
          {" · "}
          <a href={DOCS_FAQ_URL} className={TEXT_LINK}>
            FAQ
          </a>
          {" · "}
          <Link href="/about" className={TEXT_LINK}>
            About {SITE_NAME}
          </Link>
        </p>
      </SiteSection>
    </SitePage>
  );
}
