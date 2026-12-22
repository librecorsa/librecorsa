import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { AUTHOR_LINKS, DISCORD_NAME, DISCORD_URL, DOCS_URL, REPO_URL, SITE_NAME, SITE_URL, SUBREDDIT_NAME, SUBREDDIT_URL } from "@/lib/site";

const DESCRIPTION =
  "Is LibreCorsa safe? Yes—when you play on librecorsa.org, the only official site. Zero ads, zero pop-ups, zero trackers, and no browser install required. Avoid copycat domains.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Is LibreCorsa Safe? Official Site Verification",
  description: DESCRIPTION,
  keywords: [
    "is librecorsa safe",
    "is librecorsa.org safe",
    "is libre corsa safe",
    "official librecorsa site",
    "librecorsa.com fake",
  ],
  alternates: { canonical: "/safe" },
  openGraph: {
    type: "website",
    url: "/safe",
    siteName: SITE_NAME,
    title: `Is ${SITE_NAME} Safe? | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
  },
  twitter: {
    card: "summary",
    title: `Is ${SITE_NAME} Safe? | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const FAQS = [
  {
    q: "Is librecorsa.org safe to play on?",
    a: "Yes. librecorsa.org has no ads, no pop-ups, no third-party trackers, and playing in a browser installs nothing on your device. Accounts are optional and store only the provider account ID returned by Google, Discord, Steam, or your passkey—never your email, name, or avatar.",
  },
  {
    q: "Are librecorsa.com, librecorsa.shop, librecorsa.games, or librecorsaplay.com official?",
    a: "No. librecorsa.org is the only official LibreCorsa website. Every other domain using the LibreCorsa name—including librecorsa.com, librecorsa.shop, librecorsa.games, librecorsaplay.com, and third-party “guide”, “play”, or “unblocked” sites—is unofficial and unaffiliated.",
  },
  {
    q: "Why did a site using the LibreCorsa name show pop-ups or fake virus warnings?",
    a: "Those pop-ups and “your phone is hacked” alerts come from ads on unofficial copycat sites using the name without permission. Close those tabs, do not install anything they offer, and play directly at librecorsa.org.",
  },
  {
    q: "Where can I safely download the desktop or Android apps?",
    a: "Official desktop (Windows, macOS, Linux) and Android apps are distributed only from librecorsa.org/download and the project’s GitHub Releases page at github.com/librecorsa/librecorsa/releases.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/safe#webpage`,
      url: `${SITE_URL}/safe`,
      name: `Is ${SITE_NAME} Safe? | ${SITE_NAME}`,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/safe#faq`,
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

export default function SafePage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title={`Is ${SITE_NAME} safe?`}>
        <p className={LEAD}>
          Yes—when you use <strong className="font-semibold text-lc-chalk">librecorsa.org</strong>, the only official{" "}
          {SITE_NAME} website. It has zero ads, zero pop-ups, zero third-party trackers, and requires no browser
          installs.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play on librecorsa.org
          </Button>
          <Button href="/download" variant="secondary" size="lg">
            Official downloads
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Official verification page · Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="official" title="Official website & channels">
        <p className={READ}>
          Always check your browser address bar before playing, signing in, or downloading an app. These are the only
          official {SITE_NAME} addresses:
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Website &amp; browser game:</span>{" "}
            <a href={`${SITE_URL}/`} className={TEXT_LINK}>
              {SITE_URL}/
            </a>
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Official app downloads:</span>{" "}
            <Link href="/download" className={TEXT_LINK}>
              librecorsa.org/download
            </Link>{" "}
            and{" "}
            <a href={`${REPO_URL}/releases`} className={TEXT_LINK}>
              GitHub Releases
            </a>
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Source code (open source, AGPLv3):</span>{" "}
            <a href={REPO_URL} className={TEXT_LINK}>
              {REPO_URL}
            </a>
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Documentation:</span>{" "}
            <a href={`${DOCS_URL}/`} className={TEXT_LINK}>
              {DOCS_URL}/
            </a>
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Community &amp; creator accounts:</span>{" "}
            <a href={SUBREDDIT_URL} className={TEXT_LINK}>
              {SUBREDDIT_NAME}
            </a>
            {", "}
            <a href={DISCORD_URL} className={TEXT_LINK}>
              {DISCORD_NAME}
            </a>
            {AUTHOR_LINKS.map((link) => (
              <span key={link.href}>
                {", "}
                <a href={link.href} className={TEXT_LINK}>
                  {link.label}
                </a>
              </span>
            ))}
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="copycats" title="Watch out for unofficial copycat sites">
        <p className={READ}>
          Every other website with {SITE_NAME} in its address or title is unofficial, regardless of what it claims. I do
          not run or endorse any of them, including <span className="lc-mono text-lc-chalk">librecorsa.com</span>,{" "}
          <span className="lc-mono text-lc-chalk">librecorsa.shop</span>,{" "}
          <span className="lc-mono text-lc-chalk">librecorsa.games</span>,{" "}
          <span className="lc-mono text-lc-chalk">librecorsaplay.com</span>, and third-party “guide”, “play”, or
          “unblocked” sites.
        </p>
        <p className={READ}>
          Many unofficial sites use the name without permission to serve ads that trigger pop-ups or fake virus
          warnings. {SITE_NAME} has no ads and earns nothing from those sites. If you encounter pop-ups or warnings that
          claim your device is hacked, close the tab immediately and do not install anything it offers.
        </p>
        <p className={READ}>
          Sites that rehost {SITE_NAME}’s cars and circuits without permission—or run ads around non-commercial modder
          assets and RISE Motordrome (all rights reserved)—violate their creators’ licences and copyright. In December
          2026, <span className="lc-mono">librecorsaplay.com</span> ran ads around a copy of RISE Motordrome (since
          taken offline), and <span className="lc-mono">librecorsa.games</span> began running ads on a page hosting its
          own copy of RISE Motordrome.
        </p>
      </SiteSection>

      <SiteSection id="privacy" title="What stays private">
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">No ads or trackers.</span> There are no ad scripts, no pop-ups,
            and no third-party analytics trackers anywhere on librecorsa.org.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">No browser installs.</span> Driving in your browser runs in
            the normal WebGL2/WebGPU sandbox and installs nothing on your computer or phone.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">No account required.</span> Settings, setups, and careers live
            in your browser storage. Optional sign-ins (Google, Discord, Steam, or passkey) only store a provider
            account ID—never your email, name, or photo.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Auditable code.</span> The web app, physics, online API, and
            desktop launcher are all open source on{" "}
            <a href={REPO_URL} className={TEXT_LINK}>
              GitHub
            </a>
            .
          </li>
        </ul>
        <p className={READ}>
          Read the full{" "}
          <Link href="/privacy" className={TEXT_LINK}>
            privacy policy
          </Link>{" "}
          and{" "}
          <Link href="/terms" className={TEXT_LINK}>
            terms of service
          </Link>{" "}
          for complete details on data storage and deletion.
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
    </SitePage>
  );
}
