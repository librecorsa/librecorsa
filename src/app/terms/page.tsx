import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { CONTACT_EMAIL, REPO_URL, SITE_NAME, TAKEDOWN_URL } from "@/lib/site";

// Plain-language terms for librecorsa.org, its online features and the apps.
// Keep this page in sync with what the site and online API actually do.
const DESCRIPTION = "Terms for using LibreCorsa, its online boards, open races, accounts and apps.";
const UPDATED = "22 December 2026";

export const metadata: Metadata = {
  title: "Terms",
  description: DESCRIPTION,
  alternates: { canonical: "/terms" },
  openGraph: { type: "website", url: "/terms", siteName: SITE_NAME, title: `Terms | ${SITE_NAME}`, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary", title: `Terms | ${SITE_NAME}`, description: DESCRIPTION },
};

const LIST = "lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-3 ps-5 text-[16px] leading-[1.6] marker:text-lc-dim";
const B = "font-semibold text-lc-chalk";

export default function TermsPage() {
  return (
    <SitePage>
      <SiteIntro title="Terms of service">
        <p className={LEAD}>
          These are the terms for using librecorsa.org, its online features (lap boards, open races, multiplayer rooms
          and optional accounts) and the LibreCorsa apps. By playing online or creating an account, you agree to them.
        </p>
        <p className="lc-hint m-0">Last changed {UPDATED}</p>
      </SiteIntro>

      <SiteSection id="game" title="The game and its licences">
        <p className={READ}>
          LibreCorsa is free and made as an independent, non-commercial project by Alp Yalay. Its source code is
          licensed under the{" "}
          <a href={`${REPO_URL}/blob/main/LICENSE`} className={TEXT_LINK}>
            GNU AGPL v3.0 or later
          </a>{" "}
          (code released before 15 November 2026 under MIT). Cars, circuits, textures and sounds keep their own licences
          or author permissions (see{" "}
          <a href={`${REPO_URL}/blob/main/CREDITS.md`} className={TEXT_LINK}>
            CREDITS.md
          </a>
          ), and the LibreCorsa name and logos are covered by the{" "}
          <a href={`${REPO_URL}/blob/main/TRADEMARK.md`} className={TEXT_LINK}>
            trademark policy
          </a>
          .
        </p>
        <p className={READ}>
          LibreCorsa is unofficial and is not affiliated with Formula 1, the FIA, any automaker, racing team or circuit.
        </p>
      </SiteSection>

      <SiteSection id="online" title="Online play, accounts and conduct">
        <ul className={LIST}>
          <li>
            <span className={B}>Accounts and driver keys.</span> You don’t need an account to play. You must be at least
            13 years old (or the minimum digital consent age in your country) to create an account. If you create one,
            you are responsible for keeping your sign-in method and driver key safe.
          </li>
          <li>
            <span className={B}>Fair play.</span> Don’t submit cheated or tampered lap times, deliberately wreck or
            grief other drivers in open races, use abusive or impersonating driver names or liveries, or abuse the API,
            report system or servers.
          </li>
          <li>
            <span className={B}>Moderation.</span> I may remove laps, apply safety-rating penalties, reject or rename
            abusive driver names, or ban a driver name, driver key or account from the boards and open races if these
            rules are broken.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="content" title="Your content and mods">
        <p className={READ}>
          Laps, car setups, ghost recordings and race results you post to the boards or open races are public and may be
          shown to and raced against by other players.
        </p>
        <p className={READ}>
          If you import third-party mods locally in the browser or desktop app, they stay on your device, and you are
          responsible for having the right to use them.
        </p>
      </SiteSection>

      <SiteSection id="support" title="Voluntary support">
        <p className={READ}>
          One-off tips and monthly support go through Buy Me a Coffee under its own terms. Support is voluntary, helps
          pay for servers, and unlocks nothing in the game apart from the cosmetic Supporter badge.
        </p>
        <p className={READ}>
          Monthly memberships renew automatically each month at the rate shown on Buy Me a Coffee until cancelled, and
          can be cancelled at any time from your Buy Me a Coffee account. For refund requests or help with a Supporter
          badge, email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </SiteSection>

      <SiteSection id="warranty" title="No warranty and limits on liability">
        <p className={READ}>
          LibreCorsa is provided “as is”, with no guarantee that the site, online boards, cloud saves or multiplayer
          servers will always be available, error-free or kept forever.
        </p>
        <p className={READ}>
          Force-feedback steering wheels can exert strong forces; configure strength safely for your hardware and hands.
          To the extent permitted by law, Alp Yalay is not liable for hardware damage, data loss or indirect damages
          arising from using the game or third-party mods.
        </p>
      </SiteSection>

      <SiteSection id="rights" title="Rights holders and takedowns">
        <p className={READ}>
          If you hold rights to a model, texture, sound or other asset shown on the site and want it credited, corrected
          or removed, open a{" "}
          <a href={TAKEDOWN_URL} className={TEXT_LINK}>
            rights or takedown request
          </a>{" "}
          or email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>
          . Requests are normally handled within 7 days.
        </p>
        <p className={READ}>
          For copyright takedown notices (including DMCA § 512(c)(3) notices), include: identification of the
          copyrighted work, the exact URL or location of the material on the site, your contact details, a statement
          that you have a good-faith belief the use is unauthorised, a statement that the notice is accurate and (under
          penalty of perjury) that you are authorised to act for the rights holder, and your physical or electronic
          signature. Accounts or keys responsible for repeat infringement may be restricted or removed.
        </p>
      </SiteSection>

      <SiteSection id="changes" title="Privacy, changes and contact">
        <p className={READ}>
          What the site stores and how to delete your data is explained on the{" "}
          <Link href="/privacy" className={TEXT_LINK}>
            privacy page
          </Link>
          . I may update these terms when the game or its online side changes; continuing to use the online features
          after a change means you accept the updated terms. For questions, email{" "}
          <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
            {CONTACT_EMAIL}
          </a>
          .
        </p>
      </SiteSection>
    </SitePage>
  );
}
