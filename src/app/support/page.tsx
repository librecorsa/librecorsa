import type { Metadata } from "next";
import Link from "next/link";
import { READ, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { SupportButton } from "@/components/SupportButton";
import { DonateButton, ModderName, ModderPicture, ModdersDisclosure, MonthlyButton, OutsideStore, PlayLink, SupporterBadgeSection, SupporterThanks, SupportGoal } from "@/components/support/support-parts";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { CONTACT_EMAIL, SITE_NAME, SITE_URL, SUPPORT_URL } from "@/lib/site";
import { supportModders, worksLine, type ModderRole, type SupportModder } from "@/lib/support-page";

// Where the title menu's and the home page's Donate lead: a note from me with my tip link, then the modders
// whose circuits and cars the game is built on, each with their own donation link
const DESCRIPTION = "Support LibreCorsa and the modders who made its circuits and cars.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Support",
  description: DESCRIPTION,
  alternates: { canonical: "/support" },
  openGraph: { type: "website", url: "/support", siteName: SITE_NAME, title: `Support | ${SITE_NAME}`, description: DESCRIPTION, locale: "en_US", images: [SHARE_IMAGE] },
  twitter: { card: "summary", title: `Support | ${SITE_NAME}`, description: DESCRIPTION },
};

const GROUPS: { role: ModderRole; title: string }[] = [
  { role: "circuits", title: "Circuits" },
  { role: "cars", title: "Cars" },
  { role: "parts", title: "Tyres, physics and sound" },
];

const FAQS = [
  {
    q: "Does supporting LibreCorsa unlock anything in the game?",
    a: "No. Support is completely voluntary and unlocks no gameplay advantages, cars, or circuits. Every car, circuit, and online race stays free for everyone, with no ads. Supporters only receive an optional Supporter badge beside their driver name.",
  },
  {
    q: "How are payments handled, and can I cancel a monthly membership?",
    a: `Payments are handled by Buy Me a Coffee. Support is voluntary; monthly memberships renew automatically each month at the amount shown on Buy Me a Coffee until cancelled, and can be cancelled anytime from your Buy Me a Coffee account. Refund questions can be sent to ${CONTACT_EMAIL}.`,
  },
  {
    q: "Can I support the community modders who built the circuits and cars?",
    a: "Yes. Every link in the modders section goes straight to the modder’s own page—nothing passes through LibreCorsa.",
  },
  {
    q: "How does the Supporter badge work?",
    a: "Copy your random supporter code from this page in the browser you drive in and include it in your Buy Me a Coffee message to link the badge automatically. If you forget to include the code, email your driver name and it can be added manually. You can also opt in to be thanked by name in the credits.",
  },
] as const;

const supportJsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebPage",
      "@id": `${SITE_URL}/support#webpage`,
      url: `${SITE_URL}/support`,
      name: `Support | ${SITE_NAME}`,
      description: DESCRIPTION,
      dateModified: LAST_MODIFIED,
      isPartOf: { "@id": `${SITE_URL}/#website` },
      potentialAction: {
        "@type": "DonateAction",
        target: SUPPORT_URL,
        recipient: { "@type": "Person", name: "Alp Yalay" },
      },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/support#faq`,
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

/** One modder: a small picture of their work, their name, what they made, and their donation button */
function ModderRow({ m }: { m: SupportModder }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 border-t border-lc-line py-3 last:border-b max-sm:grid-cols-[auto_minmax(0,1fr)]">
      <ModderPicture src={m.picture} icon={m.partIcon} className="aspect-video w-24 shrink-0 rounded-lc-nub phone:w-20" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <ModderName name={m.name} url={m.url} support={m.support} className={`self-start ${TEXT_LINK}`} />
        <span className="lc-hint text-lc-ui-sm">{worksLine(m.works, 4)}</span>
      </span>
      <SupportButton support={m.support} maker={m.name} variant="secondary" className="max-sm:col-start-2 max-sm:justify-self-start" />
    </li>
  );
}

export default function SupportPage() {
  const modders = supportModders();
  return (
    <SitePage action={<PlayLink />}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(supportJsonLd).replace(/</g, "\\u003c") }}
      />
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
          <p className="lc-hint m-0 text-lc-ui">
            Payments are handled by Buy Me a Coffee. Support is voluntary; monthly memberships renew automatically each
            month at the amount shown on Buy Me a Coffee until cancelled, and can be cancelled anytime from your Buy Me
            a Coffee account. Refund questions can be sent to{" "}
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
        <p className="lc-body m-0 pt-2 text-lc-row-lg text-lc-slate">Alp</p>
        <p className="lc-hint m-0 text-lc-caption">
          Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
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
    </SitePage>
  );
}
