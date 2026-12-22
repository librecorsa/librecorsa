export const LOCALIZED_SLUGS = ["es", "pt", "id", "de", "it", "fr", "ko", "ja", "tr", "zh-tw", "zh-cn", "vi", "ar"] as const;
export type LocalizedSlug = (typeof LOCALIZED_SLUGS)[number];

export const HREFLANG_MAP: Record<LocalizedSlug, string> = {
  es: "es",
  pt: "pt-BR",
  id: "id",
  de: "de",
  it: "it",
  fr: "fr",
  ko: "ko",
  ja: "ja",
  tr: "tr",
  "zh-tw": "zh-Hant",
  "zh-cn": "zh-Hans",
  vi: "vi",
  ar: "ar",
};

export interface LocalizedLanding {
  slug: LocalizedSlug;
  hreflang: string;
  appLocale: string;
  dir?: "ltr" | "rtl";
  nativeName: string;
  metaTitle: string;
  metaDescription: string;
  h1: string;
  lead: string;
  playCta: string;
  downloadCta: string;
  featuresTitle: string;
  features: { title: string; body: string }[];
  contentTitle: string;
  contentBody: string;
  officialTitle: string;
  officialBody: string;
  faqTitle: string;
  faqs: { q: string; a: string }[];
  linksTitle: string;
  allLanguagesLabel: string;
}

/** Language alternate map for hreflang tags on `/` and every localized landing page */
export function localizedAlternates(): Record<string, string> {
  const languages: Record<string, string> = {
    en: "/",
    "x-default": "/",
  };
  for (const slug of LOCALIZED_SLUGS) {
    languages[HREFLANG_MAP[slug]] = `/${slug}`;
  }
  return languages;
}
