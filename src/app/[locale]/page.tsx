import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { LOCALIZED_LANDINGS } from "@/lib/seo/localized-landing";
import { LOCALIZED_SLUGS, localizedAlternates, type LocalizedSlug } from "@/lib/seo/localized-types";
import { DOCS_URL, REPO_URL, SITE_NAME, SITE_URL } from "@/lib/site";

export const dynamicParams = false;

const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

const OG_LOCALE: Record<LocalizedSlug, string> = {
  es: "es_ES",
  pt: "pt_BR",
  id: "id_ID",
  de: "de_DE",
  it: "it_IT",
  fr: "fr_FR",
  ko: "ko_KR",
  ja: "ja_JP",
  tr: "tr_TR",
  "zh-tw": "zh_TW",
  "zh-cn": "zh_CN",
  vi: "vi_VN",
  ar: "ar_AR",
};

const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "LibreCorsa browser racing simulator",
};

export function generateStaticParams() {
  return LOCALIZED_SLUGS.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const entry = LOCALIZED_LANDINGS[locale as LocalizedSlug];
  if (!entry) return {};
  return {
    title: { absolute: entry.metaTitle },
    description: entry.metaDescription,
    alternates: {
      canonical: `/${entry.slug}`,
      languages: localizedAlternates(),
    },
    openGraph: {
      type: "website",
      url: `/${entry.slug}`,
      siteName: SITE_NAME,
      title: entry.metaTitle,
      description: entry.metaDescription,
      locale: OG_LOCALE[entry.slug],
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: entry.metaTitle,
      description: entry.metaDescription,
      images: [SHARE_IMAGE],
    },
  };
}

export default async function LocalizedLandingPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const entry = LOCALIZED_LANDINGS[locale as LocalizedSlug];
  if (!entry) notFound();

  const pageUrl = `${SITE_URL}/${entry.slug}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": ["VideoGame", "SoftwareApplication", "WebApplication"],
        "@id": `${pageUrl}#game`,
        name: SITE_NAME,
        url: pageUrl,
        description: entry.metaDescription,
        inLanguage: entry.hreflang,
        image: `${SITE_URL}/opengraph-image.jpg`,
        applicationCategory: "GameApplication",
        genre: ["Racing", "Simulation", "Sim racing"],
        gamePlatform: "Web browser",
        operatingSystem: "Any (runs in a WebGL2 browser)",
        playMode: ["SinglePlayer", "MultiPlayer"],
        isAccessibleForFree: true,
        dateModified: LAST_MODIFIED,
        offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
        license: "https://www.gnu.org/licenses/agpl-3.0.html",
        codeRepository: REPO_URL,
      },
      {
        "@type": "WebPage",
        "@id": `${pageUrl}#webpage`,
        url: pageUrl,
        name: entry.metaTitle,
        description: entry.metaDescription,
        inLanguage: entry.hreflang,
        dateModified: LAST_MODIFIED,
        isPartOf: { "@id": `${SITE_URL}/#website` },
        mainEntity: { "@id": `${pageUrl}#game` },
      },
      {
        "@type": "FAQPage",
        "@id": `${pageUrl}#faq`,
        inLanguage: entry.hreflang,
        mainEntity: entry.faqs.map((item) => ({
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

  const otherLanguages = LOCALIZED_SLUGS.filter((slug) => slug !== entry.slug).map((slug) => LOCALIZED_LANDINGS[slug]);

  return (
    <SitePage
      action={
        <Button
          href={withBasePath(`/play?lang=${encodeURIComponent(entry.appLocale)}`)}
          native
          variant="primary"
          size="md"
          icon={<Icon name="drive" />}
        >
          {entry.playCta}
        </Button>
      }
    >
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <div dir={entry.dir ?? "ltr"} lang={entry.hreflang} className="flex flex-col gap-16 phone:gap-12">
        <SiteIntro title={entry.h1}>
          <p className={LEAD}>{entry.lead}</p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button
              href={withBasePath(`/play?lang=${encodeURIComponent(entry.appLocale)}`)}
              native
              variant="primary"
              size="lg"
              icon={<Icon name="drive" />}
            >
              {entry.playCta}
            </Button>
            <Button href="/download" variant="secondary" size="lg">
              {entry.downloadCta}
            </Button>
          </div>
          <p className="lc-hint m-0 text-lc-caption">
            <span dir="ltr">librecorsa.org</span> ·{" "}
            <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
          </p>
        </SiteIntro>

        <SiteSection id="features" title={entry.featuresTitle}>
          <ul className="m-0 grid max-w-[68ch] list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2">
            {entry.features.map((feat) => (
              <li key={feat.title} className="flex flex-col gap-2 rounded-lc-row border border-lc-line bg-lc-well/40 p-4">
                <h3 className="lc-h3 m-0 text-lc-chalk">{feat.title}</h3>
                <p className="lc-body m-0 text-lc-ui text-lc-fog leading-[1.55]">{feat.body}</p>
              </li>
            ))}
          </ul>
        </SiteSection>

        <SiteSection id="content" title={entry.contentTitle}>
          <p className={READ}>{entry.contentBody}</p>
          <p className={READ}>
            <Link href="/cars" className={TEXT_LINK}>
              Cars
            </Link>
            {" · "}
            <Link href="/circuits" className={TEXT_LINK}>
              Circuits
            </Link>
            {" · "}
            <Link href="/guides" className={TEXT_LINK}>
              Guides
            </Link>
            {" · "}
            <a href={`${DOCS_URL}/`} className={TEXT_LINK}>
              Docs
            </a>
          </p>
        </SiteSection>

        <SiteSection id="official" title={entry.officialTitle}>
          <p className={READ}>{entry.officialBody}</p>
          <p className={READ}>
            <Link href="/safe" className={TEXT_LINK}>
              librecorsa.org/safe
            </Link>
            {" · "}
            <Link href="/privacy" className={TEXT_LINK}>
              Privacy
            </Link>
            {" · "}
            <Link href="/terms" className={TEXT_LINK}>
              Terms
            </Link>
            {" · "}
            <a href={REPO_URL} className={TEXT_LINK}>
              GitHub
            </a>
          </p>
        </SiteSection>

        <SiteSection id="faq" title={entry.faqTitle}>
          <dl className="m-0 flex max-w-[68ch] flex-col">
            {entry.faqs.map((item) => (
              <div key={item.q} className="flex flex-col gap-2 border-t border-lc-line py-4 last:border-b">
                <dt className="lc-body font-semibold text-lc-chalk">{item.q}</dt>
                <dd className="lc-body m-0 text-lc-fog">{item.a}</dd>
              </div>
            ))}
          </dl>
        </SiteSection>

        <SiteSection id="links" title={entry.linksTitle}>
          <p className="lc-hint m-0 text-lc-ui">{entry.allLanguagesLabel}</p>
          <ul className="m-0 flex max-w-[68ch] list-none flex-wrap gap-x-4 gap-y-2 p-0">
            <li>
              <Link href="/" hrefLang="en" className={TEXT_LINK}>
                English
              </Link>
            </li>
            {otherLanguages.map((other) => (
              <li key={other.slug}>
                <Link href={`/${other.slug}`} hrefLang={other.hreflang} className={TEXT_LINK}>
                  {other.nativeName}
                </Link>
              </li>
            ))}
          </ul>
        </SiteSection>
      </div>
    </SitePage>
  );
}
