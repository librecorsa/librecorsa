import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { DOCS_URL, REPO_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "LibreCorsa is a free, open-source racing simulator under AGPLv3 on GitHub. Zero ads, zero paywalls, local modding & livery pipeline, and full 500 Hz browser physics.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);
const SHARE_IMAGE = {
  url: "/opengraph-image.jpg",
  width: 1200,
  height: 630,
  alt: "LibreCorsa open-source racing simulator",
};

export const metadata: Metadata = {
  title: "Open-Source Racing Simulator",
  description: DESCRIPTION,
  keywords: [
    "open source racing games",
    "open source racing simulator",
    "free sim racing games",
    "agpl racing game",
    "github racing simulator",
  ],
  alternates: { canonical: "/open-source-racing-sim" },
  openGraph: {
    type: "website",
    url: "/open-source-racing-sim",
    siteName: SITE_NAME,
    title: `Open-Source Racing Simulator | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: `Open-Source Racing Simulator | ${SITE_NAME}`,
    description: DESCRIPTION,
    images: [SHARE_IMAGE],
  },
};

const FAQS = [
  {
    q: "What licence is LibreCorsa released under?",
    a: "The simulator code is released under the GNU Affero General Public License v3.0 or later (AGPLv3), with additional terms. Code released before 15 November 2026 remains under its original MIT License. Anyone hosting a modified version over a network must offer players its source code under the same licence.",
  },
  {
    q: "Are the cars and circuits also open source?",
    a: "No. Most cars and circuits hosted on librecorsa.org are community-made mods used with their authors’ permission for librecorsa.org only, and many are non-commercial. RISE Motordrome is all rights reserved. Those assets are not bundled in the GitHub repository and may not be redistributed or monetised.",
  },
  {
    q: "Is LibreCorsa really free with no paywalls or ads?",
    a: "Yes. Every feature, car, circuit, and online race is free, with zero ads and zero paid tiers. Voluntary donations on Buy Me a Coffee pay for server and hosting costs and unlock nothing in gameplay.",
  },
  {
    q: "How do local mods and custom liveries work?",
    a: "The desktop app supports local mod packages and includes an optional converter workflow for adding your own cars, circuits, and liveries on your machine. Laps driven with local mods stay off the official online leaderboards.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/open-source-racing-sim#webpage`,
      url: `${SITE_URL}/open-source-racing-sim`,
      name: `Open-Source Racing Simulator | ${SITE_NAME}`,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/open-source-racing-sim#faq`,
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

export default function OpenSourceRacingSimPage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="Open-source racing simulator">
        <p className={LEAD}>
          {SITE_NAME} is a free sim racing game whose engine, physics, rendering, multiplayer server, and web app live
          in the open on GitHub under AGPLv3. Zero ads, zero paywalls, zero required accounts—inspect the code, report
          bugs, or send pull requests.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play now
          </Button>
          <Button href={REPO_URL} target="_blank" rel="noopener" variant="secondary" size="lg">
            View source on GitHub
          </Button>
          <Button href="/download" variant="secondary" size="lg">
            Download apps
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Engine licence: AGPLv3 · Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="code-vs-assets" title="Open-source code vs. community assets">
        <p className={READ}>
          It is important to separate the simulator code from the cars and circuits played on librecorsa.org:
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">The code is open source.</span> The 500 Hz physics engine,
            WebGL2/WebGPU renderers, HUD, race server, API worker, and launcher live in{" "}
            <a href={REPO_URL} className={TEXT_LINK}>
              github.com/librecorsa/librecorsa
            </a>{" "}
            under AGPLv3 (with additional terms; pre-15 November 2026 commits remain MIT).
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Most cars and circuits are not open source.</span> Community
            modders granted permission to host their work on librecorsa.org only, and many models carry non-commercial
            licences. RISE Motordrome is copyright Alp Yalay, all rights reserved. Every asset’s creator and licence are
            credited in-game, on the{" "}
            <Link href="/cars" className={TEXT_LINK}>
              cars
            </Link>{" "}
            and{" "}
            <Link href="/circuits" className={TEXT_LINK}>
              circuits
            </Link>{" "}
            pages, and in CREDITS.md.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Forks and self-hosting.</span> You can fork and study the code,
            or contribute pull requests. Before hosting a fork for players, you must rename it, replace its logos (see
            TRADEMARK.md), keep the “Powered by LibreCorsa” notice, provide your modified source under AGPLv3, and ship
            only assets you have the right to distribute.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="modding" title="Modding, liveries & documentation">
        <p className={READ}>
          The desktop app for Windows, macOS, and Linux supports local mod packages and keeps your converted cars,
          circuits, and custom liveries on your own computer. Browse architecture notes, physics documentation, and
          modding guides at{" "}
          <a href={`${DOCS_URL}/`} className={TEXT_LINK}>
            docs.librecorsa.org
          </a>
          .
        </p>
        <p className={READ}>
          Built with Rust (the physics, compiled to WebAssembly), TypeScript, Next.js, Three.js (WebGL2 &amp; WebGPU), Cloudflare Workers/Durable Objects for online
          races and leaderboards, and Go/Android native shells—all auditable right in the repository.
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
          <Link href="/browser-racing-simulator" className={TEXT_LINK}>
            Browser racing simulator
          </Link>
          {" · "}
          <Link href="/f1-browser-game" className={TEXT_LINK}>
            F1 browser game
          </Link>
          {" · "}
          <Link href="/support" className={TEXT_LINK}>
            Support development
          </Link>
          {" · "}
          <Link href="/about" className={TEXT_LINK}>
            About {SITE_NAME}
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
