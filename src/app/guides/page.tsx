import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "Guides for LibreCorsa: keyboard, controller, and touch controls, force-feedback wheel setup, performance & FPS tuning, and 2026 F1 active aero & hybrid rules.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Guides",
  description: DESCRIPTION,
  alternates: { canonical: "/guides" },
  openGraph: {
    type: "website",
    url: "/guides",
    siteName: SITE_NAME,
    title: `Guides | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary",
    title: `Guides | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const GUIDES = [
  {
    href: "/guides/controls",
    title: "Controls: keyboard, controller & touch",
    summary: "Default WASD and Arrows bindings, mouse steering, Xbox/PlayStation layouts, DualSense adaptive triggers, mobile touch/tilt, clutch, gearbox, and assists.",
  },
  {
    href: "/guides/force-feedback-wheels",
    title: "Force-feedback wheels & pedals",
    summary: "Browser WebHID setup in Chrome or Edge, Windows DirectInput bridge fallback, MOZA R9 and PXN V99 status, calibration, rotation, and safety checks.",
  },
  {
    href: "/guides/performance-fps",
    title: "Performance & FPS tuning",
    summary: "Hardware acceleration, Low/Medium/High/Ultra (WebGPU) presets, Automatic quality scaling, mobile 30 fps cap, WebGL context-loss recovery, and caching.",
  },
  {
    href: "/guides/2026-f1-rules",
    title: "2026 F1 active aero & hybrid rules",
    summary: "How the LC26 Prototype models Z-Mode and X-Mode Straight Mode, Low Grip rear-flap lockouts, 350 kW MGU-K taper, 4 MJ battery, Overtake Mode, and Boost.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "CollectionPage",
      "@id": `${SITE_URL}/guides#page`,
      url: `${SITE_URL}/guides`,
      name: `Guides | ${SITE_NAME}`,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
  ],
};

export default function GuidesHubPage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title={`${SITE_NAME} guides`}>
        <p className={LEAD}>
          Practical guides for getting the most out of {SITE_NAME} in your browser or desktop app—covering controls,
          force-feedback wheels, frame-rate tuning, and 2026 open-wheel rules.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play now
          </Button>
          <Button href={`${DOCS_URL}/`} target="_blank" rel="noopener" variant="secondary" size="lg">
            Full documentation
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="guides" title="Start here">
        <ul className="m-0 grid max-w-[68ch] list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2">
          {GUIDES.map((guide) => (
            <li key={guide.href} className="flex flex-col gap-2 rounded-lc-row border border-lc-line bg-lc-well/40 p-5">
              <h3 className="lc-h3 m-0 text-lc-chalk">
                <Link href={guide.href} className="text-inherit no-underline hover:underline decoration-lc-keyline underline-offset-4">
                  {guide.title}
                </Link>
              </h3>
              <p className="lc-body m-0 text-lc-ui text-lc-fog leading-[1.55]">{guide.summary}</p>
              <Link href={guide.href} className={`mt-auto self-start pt-1 text-lc-ui ${TEXT_LINK}`}>
                Read guide
              </Link>
            </li>
          ))}
        </ul>
      </SiteSection>

      <SiteSection id="more" title="More resources">
        <p className={READ}>
          <a href={`${DOCS_URL}/`} className={TEXT_LINK}>
            Documentation (docs.librecorsa.org)
          </a>
          {" · "}
          <Link href="/cars" className={TEXT_LINK}>
            Cars
          </Link>
          {" · "}
          <Link href="/circuits" className={TEXT_LINK}>
            Circuits
          </Link>
          {" · "}
          <Link href="/safe" className={TEXT_LINK}>
            Is {SITE_NAME} safe?
          </Link>
          {" · "}
          <Link href="/download" className={TEXT_LINK}>
            Downloads
          </Link>
        </p>
      </SiteSection>
    </SitePage>
  );
}
