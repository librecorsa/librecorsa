import type { Metadata } from "next";
import { existsSync } from "node:fs";
import { join } from "node:path";
import Link from "next/link";
import { CatalogueCredit } from "@/components/home/CatalogueCredit";
import { HostedOnlyPage } from "@/components/home/HostedOnlyPage";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { withBasePath } from "@/lib/base-path";
import { CAR_CLASSES, CARS, carThumbUrl, type CarDefinition } from "@/lib/cars/car-registry";
import { REPO_CAR_IDS } from "@/lib/hosted-content";
import { homeQualityText } from "@/lib/home/quality";
import { carModelSource } from "@/lib/model-source";
import { carsCopy } from "@/lib/seo/catalogue-copy";
import { classSentence } from "@/lib/seo/class-sentences";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

// Every listed car as a page that reads without any script, for search engines and anyone without the game running:
// the home page's Cars section says the same only once the page runs. Built from the same list as the game's menus
// (preview cars are left out), so it changes with every car added.

const GROUPS = CAR_CLASSES.map((k) => ({ k, cars: CARS.filter((c) => c.classId === k.id).sort((a, b) => b.year - a.year) })).filter(
  (g) => g.cars.length > 0,
);
const COPY = carsCopy(CARS.length);
const FULL_TITLE = `${COPY.title} | ${SITE_NAME}`;

export const metadata: Metadata = {
  title: COPY.title,
  description: COPY.description,
  alternates: { canonical: "/cars" },
  openGraph: { type: "website", url: "/cars", siteName: SITE_NAME, title: FULL_TITLE, description: COPY.description, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary_large_image", title: FULL_TITLE, description: COPY.description },
};

/** The car's picture, or null when this copy has none (a repository car would keep its own in git, and there are none now; hosted cars' come from the asset bucket) */
function thumbOf(c: CarDefinition): string | null {
  const url = carThumbUrl(c.id);
  if (REPO_CAR_IDS.has(c.id) && !existsSync(join(process.cwd(), "public", url))) return null;
  return withBasePath(url);
}

export default function CarsPage() {
  // A copy that lists no car (a clone without the hosted content) says where they are
  if (CARS.length === 0) return <HostedOnlyPage missing="cars" />;
  const grade = homeQualityText().cars;
  const list = {
    "@context": "https://schema.org",
    "@type": "ItemList",
    name: COPY.heading,
    numberOfItems: CARS.length,
    itemListElement: GROUPS.flatMap((g) => g.cars).map((c, i) => ({ "@type": "ListItem", position: i + 1, name: c.title, url: `${SITE_URL}/cars/${c.id}` })),
  };
  return (
    <SitePage>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(list).replace(/</g, "\\u003c") }} />
      <SiteIntro title={COPY.heading}>
        <p className={LEAD}>
          {CARS.length} cars across {GROUPS.length} classes, free to drive in your browser on keyboard, controller,
          touch, or wheel. Every entry credits its 3D model creator and notes its physics model.
        </p>
        <p className={READ}>
          {GROUPS.map((g, i) => (
            <span key={g.k.id}>
              {i > 0 ? " · " : null}
              <a href={`#${g.k.id}`} className={TEXT_LINK}>
                {g.k.title}
              </a>
            </span>
          ))}
        </p>
      </SiteIntro>

      {GROUPS.map(({ k, cars }) => (
        <SiteSection key={k.id} id={k.id} title={k.title}>
          <p className={READ}>{classSentence(k.id, cars) ?? k.sub}</p>
          <ul className="m-0 flex list-none flex-col p-0">
            {cars.map((c) => {
              const thumb = thumbOf(c);
              const g = grade[c.quality];
              return (
                <li key={c.id} id={c.id} className="flex scroll-mt-6 gap-5 border-t border-lc-line py-6 last:border-b max-sm:flex-col">
                  {thumb ? (
                    // A plain img: the static export has no image optimiser
                    <img
                      src={thumb}
                      alt={`${c.title}, ${c.year}`}
                      width={480}
                      height={270}
                      loading="lazy"
                      decoding="async"
                      className="h-auto w-60 shrink-0 self-start rounded-lc-row bg-lc-carbon object-contain max-sm:w-full"
                    />
                  ) : null}
                  <div className="flex min-w-0 flex-col gap-2">
                    <h3 className="lc-h3 m-0 text-lc-chalk">
                      <Link href={`/cars/${c.id}`} className="text-inherit no-underline hover:underline decoration-lc-keyline underline-offset-4">
                        {c.title}
                      </Link>
                    </h3>
                    <p className="lc-hint m-0 text-lc-ui">{c.sub.includes(String(c.year)) ? c.sub : `${c.year} · ${c.sub}`}</p>
                    <p className="lc-body m-0 max-w-[68ch] text-lc-ui leading-[1.55]">
                      <span className="font-semibold text-lc-chalk">{g.filterLabel}.</span> {g.description}
                    </p>
                    <CatalogueCredit label="Model" source={carModelSource(c)} />
                    <a href={withBasePath(`/play?car=${encodeURIComponent(c.id)}`)} className={`self-start text-lc-ui ${TEXT_LINK}`}>
                      Drive the {c.title}
                    </a>
                  </div>
                </li>
              );
            })}
          </ul>
        </SiteSection>
      ))}

      <SiteSection id="more" title="More">
        <p className={READ}>
          <Link href="/circuits" className={TEXT_LINK}>
            Every circuit
          </Link>
          {" · "}
          <a href={DOCS_CONTROLS_URL} className={TEXT_LINK}>
            Controls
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
