import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "How LibreCorsa simulates 2026 F1-style rules on the LC26 Prototype: Z-Mode and X-Mode active aero, Low Grip rear-flap lockouts, 350 kW MGU-K taper, 4 MJ battery, Overtake Mode, and wet tyres.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "2026 F1 Active Aero & Hybrid Rules Guide",
  description: DESCRIPTION,
  alternates: { canonical: "/guides/2026-f1-rules" },
  openGraph: {
    type: "article",
    url: "/guides/2026-f1-rules",
    siteName: SITE_NAME,
    title: `2026 F1 Rules Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary",
    title: `2026 F1 Rules Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const FAQS = [
  {
    q: "Do I need to be within 1 second to use X-Mode active aero in 2026 cars?",
    a: "No. On the LC26 Prototype, Straight Mode (X-Mode) opens both front and rear flaps on every designated straight at least 250 m long with no gap requirement to the car ahead. The 1-second gap rule applies to unlocking Overtake Mode hybrid deployment instead.",
  },
  {
    q: "What happens to active aero when it rains?",
    a: "Above 0.2 mm of water on the racing line, race control declares Low Grip Conditions. Rear flaps lock out above 0.25 wetness so only front flaps open, and activation zones shift 50 m further down the straight. Local yellow flags also lock out flaps and Overtake Mode.",
  },
  {
    q: "Is LibreCorsa affiliated with Formula 1 or the FIA?",
    a: "No. LibreCorsa is an independent, free, open-source racing simulator unaffiliated with Formula 1, the FIA, any team, or any circuit.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "@id": `${SITE_URL}/guides/2026-f1-rules#article`,
      headline: "2026 F1 Active Aero & Hybrid Rules in LibreCorsa",
      description: DESCRIPTION,
      url: `${SITE_URL}/guides/2026-f1-rules`,
      dateModified: LAST_MODIFIED,
      inLanguage: "en",
      author: { "@id": `${SITE_URL}/#author` },
      publisher: { "@id": `${SITE_URL}/#author` },
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/guides/2026-f1-rules#faq`,
      mainEntity: FAQS.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ],
};

export default function Rules2026GuidePage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="2026 F1 active aero & hybrid rules">
        <p className={LEAD}>
          The LC26 Prototype brings 2026-style open-wheel regulations into {SITE_NAME}: active aero{" "}
          <strong>Z-Mode / X-Mode</strong>, a <strong>350 kW MGU-K</strong> with a <strong>4 MJ</strong> battery window,{" "}
          <strong>Overtake Mode</strong>, and evolving wet-track physics.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play?car=lc26")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Drive the LC26 Prototype
          </Button>
          <Button href="/f1-browser-game" variant="secondary" size="lg">
            F1 browser game
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Independent open-source simulator, unaffiliated with Formula 1 or the FIA · Updated{" "}
          <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="active-aero" title="Active aero: Z-Mode & X-Mode (Straight Mode)">
        <p className={READ}>
          Press <strong>Active aero</strong> (<span className="lc-mono">X</span> on keyboard,{" "}
          <span className="lc-mono">Y</span> / <span className="lc-mono">△</span> on controller) to switch between{" "}
          <strong>Z-Mode</strong> (high downforce for cornering) and <strong>X-Mode</strong> (low-drag Straight Mode).
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">No gap requirement.</span> Both front and rear flaps open on
            every designated straight at least 250 m long (radius ≥ 800 m) regardless of how far ahead the next car is.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Pre-queueing.</span> A notice appears 150 m before a Straight
            Mode zone. Press the button up to 250 m before the line to queue activation (held up to 12 s) and open
            instantly on entry.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Low Grip wet lockout.</span> Above 0.2 mm of water on the
            racing line, race control declares <strong>Low Grip Conditions</strong> (cleared below 0.08 mm): rear flaps
            lock out above 0.25 wetness, only front flaps open, and zones shift 50 m down the straight. Local yellow
            flags also lock out flaps and Overtake Mode.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="hybrid" title="350 kW MGU-K, 4 MJ battery & Overtake Mode">
        <p className={READ}>
          The 2026 power unit pairs a 1.6 L V6 turbo with a <strong>350 kW MGU-K</strong>, a{" "}
          <strong>4 MJ usable battery window</strong>, and an <strong>8.5 MJ per-lap harvest limit</strong> (with
          full-throttle superclipping up to 350 kW on long straights). From a standing start, deployment begins above 50 km/h:
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Standard deployment:</span> Up to 350 kW through 290 km/h,
            tapering linearly to 100 kW at 340 km/h and 0 kW at 345 km/h.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Overtake Mode (<span className="lc-mono">Z</span>):</span>{" "}
            Holds full 350 kW to 337.5 km/h before tapering to 0 kW at 355 km/h, and adds <strong>+0.5 MJ</strong> to
            the lap’s harvest limit (9.0 MJ total). In a race, cross the Overtake Detection Line within 1.0 s of the car
            ahead to unlock it for the next lap (always on in practice and qualifying).
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Boost (<span className="lc-mono">Space</span> / <span className="lc-mono">Shift</span> / <span className="lc-mono">B</span>):</span>{" "}
            Overrides automatic energy-management cuts to hold or deploy power on demand.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="wet-track" title="Wet tyres & dynamic track evolution">
        <p className={READ}>
          Every lap updates surface rubber and water film depth across 64 sectors. <strong>Slicks</strong> clear
          0.42 mm at 200 km/h, <strong>Intermediates</strong> clear 1.25 mm (working window -30 °C), and{" "}
          <strong>Full wets</strong> clear 2.65 mm (-42 °C). On drying asphalt, rain tyres overheat and wear 3×–4×
          faster, and above 0.18 wetness polished rubber on the racing line turns slicker than unrubbered tarmac—rewarding
          wider wet-line entries.
        </p>
        <p className={READ}>
          Read the full setup and weather details in the{" "}
          <a href={`${DOCS_URL}/playing/driving/`} className={TEXT_LINK}>
            driving documentation
          </a>
          .
        </p>
      </SiteSection>

      <SiteSection id="faq" title="Common questions">
        <dl className="m-0 flex max-w-[68ch] flex-col">
          {FAQS.map((item) => (
            <div key={item.q} className="flex flex-col gap-2 border-t border-lc-line py-4 last:border-b">
              <dt className="lc-body font-semibold text-lc-chalk">{item.q}</dt>
              <dd className="lc-body m-0 text-lc-fog">{item.a}</dd>
            </div>
          ))}
        </dl>
      </SiteSection>

      <SiteSection id="more" title="Related pages">
        <p className={READ}>
          <Link href="/f1-browser-game" className={TEXT_LINK}>
            F1 browser game
          </Link>
          {" · "}
          <Link href="/cars/lc26" className={TEXT_LINK}>
            LC26 Prototype page
          </Link>
          {" · "}
          <Link href="/guides/controls" className={TEXT_LINK}>
            Controls guide
          </Link>
          {" · "}
          <Link href="/guides" className={TEXT_LINK}>
            All guides
          </Link>
        </p>
      </SiteSection>
    </SitePage>
  );
}
