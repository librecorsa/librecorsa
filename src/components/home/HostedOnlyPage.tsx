import enGame from "@/i18n/messages/en/game.json";
import enHome from "@/i18n/messages/en/home.json";
import { HOSTED_ORIGIN } from "@/lib/hosted-content";
import { LEAD, READ, SiteIntro, SitePage, TEXT_LINK } from "@/components/home/SitePage";

/**
 * The home page and the car list of a copy that lists no circuit or no car: a static export of a clone, without the
 * hosted files (`hosted-content.ts`). Kept as a pure Server Component so `/cars` never pulls client i18n code into
 * production bundles.
 */
export function HostedOnlyPage({ missing }: { missing: "circuits" | "cars" }) {
  const title = missing === "cars" ? enGame.trackGate.noCarsTitle : enGame.trackGate.noCircuitsTitle;
  return (
    <SitePage action={null}>
      <SiteIntro title={title}>
        <p className={LEAD}>{enHome.hostedOnly.lead}</p>
        <p className={READ}>
          Play at{" "}
          <a href={`${HOSTED_ORIGIN}/play`} translate="no" className={TEXT_LINK}>
            librecorsa.org
          </a>
          , or run <code translate="no">npm run fetch-dev-content</code> to try a build with RISE Motordrome, the LC26
          and the LC25.
        </p>
      </SiteIntro>
    </SitePage>
  );
}
