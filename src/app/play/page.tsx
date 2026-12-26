import type { Metadata } from "next";
import { TrackGate } from "@/components/TrackGate";
import { AccountDialogs } from "@/components/account/AccountDialogs";
import { OfficialSiteGate } from "@/components/OfficialSiteGate";
import { NoBrowserTranslate } from "@/components/NoBrowserTranslate";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { SITE_NAME } from "@/lib/site";

const TITLE = "Play LibreCorsa: Online Racing Simulator, No Download";
const DESCRIPTION =
  "Play a free browser racing game in this tab: pick a car and a circuit, race the AI, set a lap time or join an online race. No account. Keyboard, pad, touch or wheel.";

export const metadata: Metadata = {
  // The title has the site's name already, so the root layout's template must not add it
  title: { absolute: TITLE },
  description: DESCRIPTION,
  alternates: { canonical: "/play" },
  openGraph: { type: "website", url: "/play", siteName: SITE_NAME, title: TITLE, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION },
};

/** The game itself. The home page (src/app/page.tsx) links here; nothing of the simulator loads before that. */
export default function PlayPage() {
  return (
    <main translate="no" className="h-dvh w-screen overflow-hidden bg-lc-void">
      <NoBrowserTranslate />
      {/* Read by screen readers and search engines; the game itself draws to a canvas */}
      <h1 className="sr-only">Play LibreCorsa in your browser</h1>
      <p className="sr-only">{DESCRIPTION}</p>
      {/* In another site's frame, a card that sends the player to librecorsa.org instead of the game */}
      <OfficialSiteGate>
        <TrackGate />
        {/* Once for the whole page, across circuit reloads: starts the account side and asks its questions */}
        <AccountDialogs />
      </OfficialSiteGate>
    </main>
  );
}
