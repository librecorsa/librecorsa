import type { Metadata } from "next";
import Link from "next/link";
import { GAME_FACTS } from "@/components/home/home-data";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { PoweredByLibreCorsa } from "@/components/ui/PoweredByLibreCorsa";
import enHome from "@/i18n/messages/en/home.json";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { CONTACT_EMAIL, DISCORD_NAME, DISCORD_URL, DOCS_URL, REPO_URL, SITE_NAME } from "@/lib/site";

// What LibreCorsa is and what signing in is for, as a page that reads the same without running any script: the home
// page's About tab says the same only once the page runs. It is also the home page link on Google's sign-in consent
// screen, which Google's review reads this way.
const TITLE = "About LibreCorsa: Who Makes It and Why It's Free";
const DESCRIPTION =
  "What LibreCorsa is, who makes it and why it's free: an independent, open-source racing simulator by one developer, with no ads and no account needed.";

export const metadata: Metadata = {
  // The title has the site's name already, so the root layout's template must not add it
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/about" },
  openGraph: { type: "website", url: "/about", siteName: SITE_NAME, title: TITLE, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary", title: TITLE, description: DESCRIPTION },
};

export default function AboutPage() {
  return (
    <SitePage>
      <SiteIntro title={`About ${SITE_NAME}`}>
        <p className={LEAD}>
          {SITE_NAME} is a free, open-source racing simulator that runs straight in your browser. Drive hot laps, career
          seasons, time trials, AI races, and online multiplayer on desktop, phone, or tablet, with no install needed.
        </p>
      </SiteIntro>

      <SiteSection id="game" title="What’s included">
        <p className={READ}>
          Browse the full{" "}
          <Link href="/cars" className={TEXT_LINK}>
            car
          </Link>{" "}
          and{" "}
          <Link href="/circuits" className={TEXT_LINK}>
            circuit
          </Link>{" "}
          lists, complete with creator credits. Mods are used with permission from their original modders, unless their
          credits say otherwise.
        </p>
        <dl className="m-0 flex max-w-[68ch] flex-col">
          {GAME_FACTS.map((fact) => {
            const { label, text } = enHome.hub.facts[fact];
            return (
              <div key={fact} className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-5 border-t border-lc-line py-3.5 max-sm:grid-cols-1 max-sm:gap-y-1">
                <dt className="lc-lbl pt-0.5">{label}</dt>
                <dd className="lc-body m-0 text-lc-row-lg text-lc-chalk">{text}</dd>
              </div>
            );
          })}
        </dl>
      </SiteSection>

      <SiteSection id="accounts" title="Accounts and sign-in">
        <p className={READ}>
          No account is required to play. Signing in with Google, Discord, Steam, or a passkey is optional and syncs your
          driver names and save data across devices.
        </p>
        <p className={READ}>
          Google sign-in requests basic authentication only. {SITE_NAME} stores only the account ID Google returns, never
          your email, name, or photo, and never shares, sells, or uses account data for ads. Read the{" "}
          <Link href="/privacy" className={TEXT_LINK}>
            privacy policy
          </Link>{" "}
          for details on stored data and account deletion.
        </p>
      </SiteSection>

      <SiteSection id="maker" title="Behind the project">
        <p className={READ}>
          {SITE_NAME} is made by Alp Yalay, a solo developer, as a side project. It&apos;s free for good: there are no ads,
          no paid content and no paid tiers. Donations pay for the servers and support development without unlocking
          anything in the game. The source code lives on{" "}
          <a href={REPO_URL} className={TEXT_LINK}>
            GitHub
          </a>
          , and the{" "}
          <a href={DOCS_URL} className={TEXT_LINK}>
            documentation
          </a>{" "}
          covers how everything works. Questions? Email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
        <p className={READ}>
          librecorsa.org is the only official site. librecorsa.com and other third-party guide sites are unaffiliated.
        </p>
        <p className={READ}>
          <Link href="/guides" className={TEXT_LINK}>
            Guides
          </Link>
          {" · "}
          <Link href="/safe" className={TEXT_LINK}>
            Is LibreCorsa safe?
          </Link>
          {" · "}
          <Link href="/f1-browser-game" className={TEXT_LINK}>
            F1-style browser game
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
          <Link href="/stats" className={TEXT_LINK}>
            Public stats
          </Link>
          {" · "}
          <Link href="/press" className={TEXT_LINK}>
            Press &amp; media
          </Link>
          {" · "}
          <Link href="/privacy" className={TEXT_LINK}>
            Privacy policy
          </Link>
          {" · "}
          <a href={DISCORD_URL} className={TEXT_LINK}>
            {DISCORD_NAME}
          </a>
          {" · "}
          <Link href="/terms" className={TEXT_LINK}>
            Terms of service
          </Link>
        </p>
        <PoweredByLibreCorsa />
      </SiteSection>
    </SitePage>
  );
}
