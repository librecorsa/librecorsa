import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { CAR_CLASSES, CARS } from "@/lib/cars/car-registry";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";
import { CIRCUIT_VENUES, circuitType, type CircuitVenue } from "@/lib/track-registry";

const isHillClimb = (v: CircuitVenue) => v.layouts.every((t) => circuitType(t) === "hillclimb");

const CIRCUIT_COUNT = CIRCUIT_VENUES.filter((v) => !isHillClimb(v)).length;
const HILL_CLIMB_COUNT = CIRCUIT_VENUES.filter(isHillClimb).length;
const LAYOUT_COUNT = CIRCUIT_VENUES.filter((v) => !isHillClimb(v)).reduce((n, v) => n + v.layouts.length, 0);
const CLASS_COUNT = CAR_CLASSES.filter((k) => CARS.some((c) => c.classId === k.id)).length;

const DESCRIPTION =
  "A free online browser racing simulator with 500 Hz physics, dynamic rain, AI races, scheduled 15-minute multiplayer races, and wheel force feedback. No install required.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);
const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "LibreCorsa browser racing simulator on the start-finish straight",
};

export const metadata: Metadata = {
  title: "Browser Racing Simulator",
  description: DESCRIPTION,
  keywords: [
    "browser racing simulator",
    "browser racing games",
    "online racing simulator",
    "web racing sim",
    "free sim racing in browser",
  ],
  alternates: { canonical: "/browser-racing-simulator" },
  openGraph: {
    type: "website",
    url: "/browser-racing-simulator",
    siteName: SITE_NAME,
    title: `Browser Racing Simulator | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: `Browser Racing Simulator | ${SITE_NAME}`,
    description: DESCRIPTION,
    images: [SHARE_IMAGE],
  },
};

const FAQS = [
  {
    q: "What makes LibreCorsa a racing simulator instead of an arcade browser game?",
    a: "LibreCorsa runs a 500 Hz physics loop with tyre temperature and wear models, wet-weather grip and standing water, aerodynamic downforce, hybrid energy systems, and detailed car setups. It also supports force-feedback steering wheels and online telemetry leaderboards.",
  },
  {
    q: "Do I have to install anything or create an account?",
    a: "No. Everything runs in a WebGL2 browser tab on desktop, phone, or tablet with zero install and no ads. Accounts (Google, Discord, Steam, or passkey) are optional and only used to sync saves and driver names across devices. Native desktop and Android apps are also available if you want offline caching or mod support.",
  },
  {
    q: "Can I race online against real people?",
    a: "Yes. Join a scheduled open race every 15 minutes (with a 30-to-45-minute race on the hour) or host a private multiplayer room with an invite link or six-character code for up to 16 drivers.",
  },
  {
    q: "Does it support dynamic weather and night racing?",
    a: "Yes. Choose clear skies, overcast, light or heavy rain, drying tracks, or fully dynamic weather alongside custom time-of-day lighting from dawn through night.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/browser-racing-simulator#webpage`,
      url: `${SITE_URL}/browser-racing-simulator`,
      name: `Browser Racing Simulator | ${SITE_NAME}`,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/browser-racing-simulator#faq`,
      mainEntity: FAQS.map((item) => ({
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

export default function BrowserRacingSimulatorPage() {
  const hasCounts = CARS.length > 0 && CIRCUIT_VENUES.length > 0;
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="Online browser racing simulator">
        <p className={LEAD}>
          {SITE_NAME} brings full 500 Hz sim racing into a web browser tab—no multi-gigabyte download, no subscription,
          and no ads. Drive single-seaters, GT racers, endurance prototypes, classics, and road cars against AI or real
          players online.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play in browser
          </Button>
          <Button href="/download" variant="secondary" size="lg">
            Download desktop &amp; Android apps
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Official site: librecorsa.org · Free and ad-free · Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="content" title="Cars, circuits & hill climbs">
        <p className={READ}>
          {hasCounts ? (
            <>
              Drive{" "}
              <Link href="/cars" className={TEXT_LINK}>
                {CARS.length} cars across {CLASS_COUNT} classes
              </Link>{" "}
              on{" "}
              <Link href="/circuits" className={TEXT_LINK}>
                {CIRCUIT_COUNT} circuits ({LAYOUT_COUNT} layouts) and {HILL_CLIMB_COUNT} point-to-point hill climbs
              </Link>
              . Every entry credits its 3D model creator and clearly notes whether its physics are bespoke, shared, or
              mod-sourced.
            </>
          ) : (
            <>
              Explore the full{" "}
              <Link href="/cars" className={TEXT_LINK}>
                cars
              </Link>{" "}
              and{" "}
              <Link href="/circuits" className={TEXT_LINK}>
                circuits
              </Link>{" "}
              catalogues hosted on librecorsa.org, spanning open-wheelers, GT3/GTE racers, hypercars, prototypes,
              classics, road cars, and hill climbs.
            </>
          )}
        </p>
        <dl className="m-0 grid max-w-[68ch] grid-cols-3 gap-6 border-y border-lc-line py-5 max-sm:grid-cols-1">
          <div>
            <dt className="lc-lbl">Physics rate</dt>
            <dd className="lc-h3 m-0 pt-1 text-lc-chalk">500 Hz</dd>
          </div>
          <div>
            <dt className="lc-lbl">Open races</dt>
            <dd className="lc-h3 m-0 pt-1 text-lc-chalk">Every 15 min</dd>
          </div>
          <div>
            <dt className="lc-lbl">Private rooms</dt>
            <dd className="lc-h3 m-0 pt-1 text-lc-chalk">Up to 16 drivers</dd>
          </div>
        </dl>
      </SiteSection>

      <SiteSection id="features" title="Built for serious racing in any tab">
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Dynamic rain &amp; track evolution.</span> Race dry, overcast,
            light rain, heavy rain, drying, or dynamic sessions across custom times of day with night lighting.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">AI races, Career &amp; Time Trials.</span> Climb through
            Career mode, benchmark your pace in Weekly Challenges and Time Trials with ghost recordings, or customize AI
            difficulty and grid size.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Multiplayer racing.</span> Jump into scheduled open races
            every 15 minutes (with longer endurance races on the hour), track safety ratings and standings, or share a
            six-character invite code to race friends privately.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Wheel force feedback &amp; controller features.</span> Direct
            browser WebHID force feedback works on compatible wheel bases in Chrome or Edge, alongside a lightweight
            Windows bridge for additional hardware. DualSense controllers support adaptive triggers and haptics.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Desktop, mobile &amp; experimental VR.</span> Run straight in
            WebGL2 (with WebGPU Ultra on compatible desktops), install the native desktop app for offline caching and
            local mods, use the full-screen Android app, or try WebXR cockpit VR on Quest, Pico, or PCVR.
          </li>
        </ul>
        <p className={READ}>
          Check wheel compatibility in the{" "}
          <a href={DOCS_CONTROLS_URL} className={TEXT_LINK}>
            controls guide
          </a>
          , or view anonymous live activity on{" "}
          <Link href="/stats" className={TEXT_LINK}>
            public stats
          </Link>
          .
        </p>
      </SiteSection>

      <SiteSection id="faq" title="Frequently asked questions">
        <dl className="m-0 flex max-w-[68ch] flex-col">
          {FAQS.map((item) => (
            <div key={item.q} className="flex flex-col gap-2 border-t border-lc-line py-4 last:border-b">
              <dt className="lc-body font-semibold text-lc-chalk">{item.q}</dt>
              <dd className="lc-body m-0 text-lc-fog">{item.a}</dd>
            </div>
          ))}
        </dl>
      </SiteSection>

      <SiteSection id="more" title="Explore more">
        <p className={READ}>
          <Link href="/f1-browser-game" className={TEXT_LINK}>
            F1 browser game
          </Link>
          {" · "}
          <Link href="/open-source-racing-sim" className={TEXT_LINK}>
            Open-source racing sim
          </Link>
          {" · "}
          <Link href="/cars" className={TEXT_LINK}>
            Cars
          </Link>
          {" · "}
          <Link href="/circuits" className={TEXT_LINK}>
            Circuits
          </Link>
          {" · "}
          <Link href="/download" className={TEXT_LINK}>
            Downloads
          </Link>
          {" · "}
          <Link href="/safe" className={TEXT_LINK}>
            Is {SITE_NAME} safe?
          </Link>
        </p>
      </SiteSection>
    </SitePage>
  );
}
