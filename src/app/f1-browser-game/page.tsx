import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { CARS, OPEN_WHEEL_CLASSES, carClass, carOvertakingRules } from "@/lib/cars/car-registry";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const TITLE = "F1-Style Browser Game, Free & Unofficial";
const FULL_TITLE = `${TITLE} | ${SITE_NAME}`;
const DESCRIPTION =
  "Drive F1-style open-wheel cars free in your browser: active aero on 2026 rules, DRS on 2025 rules. Unofficial, not affiliated with Formula 1 or the FIA.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);
const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "A LibreCorsa open-wheeler on the start-finish straight of RISE Motordrome",
};

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: [
    "f1 browser game",
    "f1 game on browser",
    "f1 simulator online",
    "browser formula racing game",
    "free open-wheel racing sim",
  ],
  alternates: { canonical: "/f1-browser-game" },
  openGraph: {
    type: "website",
    url: "/f1-browser-game",
    siteName: SITE_NAME,
    title: FULL_TITLE,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: FULL_TITLE,
    description: DESCRIPTION,
    images: [SHARE_IMAGE],
  },
};

const FAQS = [
  {
    q: "Is LibreCorsa an official Formula 1 game?",
    a: "No. LibreCorsa is an independent, free, open-source fan project and is not affiliated with Formula 1, the FIA, any team, or any circuit.",
  },
  {
    q: "Can I play this F1-style game directly in my browser without downloading?",
    a: "Yes. Open librecorsa.org/play in any modern desktop, phone, or tablet browser with WebGL2 and hardware acceleration enabled. No installer, account, or ad-filled wrapper is required.",
  },
  {
    q: "How realistic are the open-wheel physics and aero rules?",
    a: "LibreCorsa runs a 500 Hz vehicle dynamics model with tyre temperatures, suspension geometry, ground-effect aero, and hybrid power delivery. Era-appropriate rules apply automatically: 2026+ single-seaters use Straight Mode and Overtake Mode, 2025 cars use MGU-H and rear-flap DRS, and pre-2011 cars race without DRS.",
  },
  {
    q: "Do steering wheels, controllers, and keyboards work?",
    a: "Yes. Drive with keyboard, mouse steering, Xbox or PlayStation gamepads (including DualSense adaptive triggers in Chrome or Edge), mobile touch or tilt controls, or force-feedback wheels via direct browser WebHID support or a lightweight Windows bridge.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/f1-browser-game#webpage`,
      url: `${SITE_URL}/f1-browser-game`,
      name: FULL_TITLE,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/f1-browser-game#faq`,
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

function aeroNote(car: (typeof CARS)[number]): string {
  const rules = carOvertakingRules(car);
  if (!rules) return "Open-cockpit single-seater without Formula overtaking aids.";
  if (car.year >= 2026) return "2026 regulations: Straight Mode active aero and Overtake Mode.";
  if (car.year >= 2011) return "Rear-flap DRS by the 1-second detection rule and hybrid deployment.";
  return "Pre-DRS era single-seater with mechanical grip and high-revving aero balance.";
}

export default function F1BrowserGamePage() {
  const openWheelers = CARS.filter((c) => OPEN_WHEEL_CLASSES.has(c.classId)).sort((a, b) => b.year - a.year);

  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="F1-style browser game & online simulator">
        <p className={LEAD}>
          Race open-wheelers directly in your browser with {SITE_NAME}. No download, no account, and no ads—just a
          500 Hz physics engine with active aero, hybrid energy management, dynamic weather, and wheel force feedback.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play?car=lc26")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Drive the LC26 now
          </Button>
          <Button href="/cars" variant="secondary" size="lg">
            Browse all cars
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Disclaimer: {SITE_NAME} is an independent open-source simulator, unaffiliated with Formula 1, the FIA, any
          team, or any circuit. Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>.
        </p>
      </SiteIntro>

      <SiteSection id="cars" title="Open-wheelers you can drive right now">
        <p className={READ}>
          Every open-wheel car below launches straight into a session in your browser. Choose a modern active-aero
          prototype, a 2025 ground-effect racer, the classic 2007 V8 era, or a lightweight Formula Student single-seater.
        </p>
        {openWheelers.length > 0 ? (
          <ul className="m-0 flex max-w-[68ch] list-none flex-col p-0">
            {openWheelers.map((car) => (
              <li key={car.id} className="flex flex-col gap-1.5 border-t border-lc-line py-4 last:border-b">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h3 className="lc-h3 m-0 text-lc-chalk">
                    {car.title} <span className="lc-hint font-normal text-lc-ui">({car.year})</span>
                  </h3>
                  <span className="lc-lbl">{carClass(car.classId).title}</span>
                </div>
                <p className="lc-hint m-0 text-lc-ui">{car.sub}</p>
                <p className="lc-body m-0 text-lc-ui text-lc-fog">{aeroNote(car)}</p>
                <a
                  href={withBasePath(`/play?car=${encodeURIComponent(car.id)}`)}
                  className={`self-start text-lc-ui ${TEXT_LINK}`}
                >
                  Launch {car.title} on track
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className={READ}>
            Open-wheel cars are hosted exclusively on librecorsa.org. Visit the{" "}
            <Link href="/cars" className={TEXT_LINK}>
              cars catalogue
            </Link>{" "}
            to see the full lineup.
          </p>
        )}
      </SiteSection>

      <SiteSection id="physics" title="500 Hz physics, active aero & hybrid rules">
        <p className={READ}>
          Unlike arcade F1 browser games, {SITE_NAME} steps its vehicle dynamics at 500 Hz so weight transfer, kerb
          strikes, braking lock-ups, and tyre temperatures respond accurately across every corner.
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Season-accurate aero &amp; overtaking aids.</span> 2026
            prototypes use Straight Mode across open zones plus Overtake Mode energy deployment. 2025 cars feature
            MGU-H recovery and rear-flap DRS. Older single-seaters race with pure mechanical and aerodynamic grip.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Hybrid &amp; setup tuning.</span> Adjust front and rear wings,
            ride height, differential, brake bias and migration, suspension, camber, tyre pressures, and motor
            deployment directly from the garage or live MFD.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Dynamic weather &amp; online racing.</span> Drive dry slicks,
            intermediates, or full wets on drying or soaking tracks against AI opponents, in Career mode, on global
            leaderboards, or in scheduled 15-minute multiplayer races and private rooms.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="controls" title="Wheel, controller & keyboard support">
        <p className={READ}>
          Use whatever hardware you have handy. Keyboard and mouse steering work immediately with zero setup, Xbox and
          PlayStation controllers include rumble (with DualSense adaptive triggers, haptics, and lightbar support in
          Chrome or Edge), phones offer touch or tilt steering, and force-feedback steering wheels connect directly in
          Chrome or Edge via WebHID or through an optional Windows bridge. See the{" "}
          <a href={DOCS_CONTROLS_URL} className={TEXT_LINK}>
            controls and wheel compatibility guide
          </a>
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
          <a href={withBasePath("/play")} className={TEXT_LINK}>
            Play now
          </a>
          {" · "}
          <Link href="/circuits" className={TEXT_LINK}>
            Circuits &amp; layouts
          </Link>
          {" · "}
          <Link href="/browser-racing-simulator" className={TEXT_LINK}>
            Browser racing simulator
          </Link>
          {" · "}
          <Link href="/open-source-racing-sim" className={TEXT_LINK}>
            Open-source racing sim
          </Link>
          {" · "}
          <Link href="/download" className={TEXT_LINK}>
            Desktop &amp; Android apps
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
