import type { Metadata } from "next";
import Link from "next/link";
import { READ, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { SupportButton } from "@/components/SupportButton";
import { DonateButton, ModderName, ModderPicture, ModdersDisclosure, MonthlyButton, OutsideStore, PlayLink, SupporterBadgeSection, SupporterThanks, SupportGoal } from "@/components/support/support-parts";
import { CONTACT_EMAIL, SITE_NAME } from "@/lib/site";
import { supportModders, worksLine, type ModderRole, type SupportModder } from "@/lib/support-page";

// Where the title menu's and the home page's Donate lead: a note from me with my tip link, then the modders
// whose circuits and cars the game is built on, each with their own donation link
const DESCRIPTION = "Support LibreCorsa and the modders who made its circuits and cars.";

export const metadata: Metadata = {
  title: "Support",
  description: DESCRIPTION,
  alternates: { canonical: "/support" },
  openGraph: { type: "website", url: "/support", siteName: SITE_NAME, title: `Support | ${SITE_NAME}`, description: DESCRIPTION, locale: "en_US" },
  twitter: { card: "summary", title: `Support | ${SITE_NAME}`, description: DESCRIPTION },
};

const GROUPS: { role: ModderRole; title: string }[] = [
  { role: "circuits", title: "Circuits" },
  { role: "cars", title: "Cars" },
  { role: "parts", title: "Tyres, physics and sound" },
];

/** One modder: a small picture of their work, their name, what they made, and their donation button */
function ModderRow({ m }: { m: SupportModder }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-t border-lc-line py-3 last:border-b max-sm:grid-cols-[auto_minmax(0,1fr)]">
      <ModderPicture src={m.picture} icon={m.partIcon} className="aspect-video w-24 shrink-0 rounded-lc-nub phone:w-20" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <ModderName name={m.name} url={m.url} support={m.support} className={`self-start ${TEXT_LINK}`} />
        <span className="lc-hint text-[13px]">{worksLine(m.works, 4)}</span>
      </span>
      <SupportButton support={m.support} maker={m.name} variant="secondary" className="max-sm:col-start-2 max-sm:justify-self-start" />
    </li>
  );
}

export default function SupportPage() {
  const modders = supportModders();
  return (
    <SitePage action={<PlayLink />}>
      <article className="flex max-w-[68ch] flex-col gap-5">
        <h1 className="lc-h1 text-balance">Thanks for driving</h1>
        <p className={READ}>
          I’m Alp. I build LibreCorsa solo as a side project. It’s free for everyone, with no ads.
        </p>
        <OutsideStore>
          <SupportGoal />
          <div className="flex flex-wrap items-center gap-x-3 gap-y-3 pt-1">
            <MonthlyButton placement="support-page" />
            <DonateButton variant="secondary" placement="support-page" />
          </div>
          <p className="lc-hint m-0 text-[14px]">
            Payments are handled by Buy Me a Coffee. Support is voluntary, monthly memberships can be cancelled anytime
            from your Buy Me a Coffee account, and refund questions can be sent to{" "}
            <a href={`mailto:${CONTACT_EMAIL}`} className={TEXT_LINK}>
              {CONTACT_EMAIL}
            </a>
            . See{" "}
            <Link href="/terms#support" className={TEXT_LINK}>
              terms
            </Link>
            .
          </p>
        </OutsideStore>
        <p className="lc-body m-0 pt-2 text-[16px] text-lc-slate">Alp</p>
      </article>

      <OutsideStore>
        <SupporterBadgeSection />
      </OutsideStore>

      <SupporterThanks />

      <SiteSection id="modders" title="The modders">
        <p className={READ}>
          LibreCorsa also relies on the community modders behind most of its circuits and cars. Every link below goes
          straight to the modder’s own page—nothing passes through me.
        </p>
        <ModdersDisclosure count={modders.length}>
          <div className="flex flex-col gap-10 pt-2">
            {GROUPS.map((g) => {
              const list = modders.filter((m) => m.role === g.role);
              return list.length ? (
                <section key={g.role} aria-labelledby={`modders-${g.role}`} className="flex flex-col gap-3">
                  <h3 id={`modders-${g.role}`} className="lc-h3">
                    {g.title}
                  </h3>
                  <ul className="m-0 flex list-none flex-col p-0">
                    {list.map((m) => (
                      <ModderRow key={m.name} m={m} />
                    ))}
                  </ul>
                </section>
              ) : null;
            })}
          </div>
        </ModdersDisclosure>
      </SiteSection>
    </SitePage>
  );
}
