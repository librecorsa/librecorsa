import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "Set up force-feedback steering wheels in LibreCorsa: browser WebHID in Chrome or Edge, local Windows DirectInput bridge, MOZA R9 and PXN V99 status, calibration, and safety checks.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Force-Feedback Wheels Guide",
  description: DESCRIPTION,
  alternates: { canonical: "/guides/force-feedback-wheels" },
  openGraph: {
    type: "article",
    url: "/guides/force-feedback-wheels",
    siteName: SITE_NAME,
    title: `Force-Feedback Wheels Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary",
    title: `Force-Feedback Wheels Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const FAQS = [
  {
    q: "Which browsers support direct force feedback without installing anything?",
    a: "Chrome and Edge over HTTPS (including librecorsa.org) support direct WebHID force feedback. Firefox and Safari do not expose WebHID, so Windows users on other wheels or browsers can use the desktop app or local DirectInput bridge instead.",
  },
  {
    q: "Which steering wheels have been hardware-confirmed so far?",
    a: "The maintainer drives a MOZA R9 V2 with the KS rim (tested end-to-end over WebHID), and a player confirmed browser WebHID force feedback on the PXN V99 in Chrome on Windows. Many other Logitech, Thrustmaster, Simucube, VRS, and Fanatec bases are implemented in code as expected or bridge-supported; check the full compatibility table in the docs.",
  },
  {
    q: "What should I do before clicking Test direction?",
    a: "Disable the desktop centring spring in your wheel software, start with a sensible Strength setting, and hold the rim firmly before clicking Test. The wheel should tug right then left; if it pulls left first, enable Invert.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "@id": `${SITE_URL}/guides/force-feedback-wheels#article`,
      headline: "Force-Feedback Wheels Setup Guide",
      description: DESCRIPTION,
      url: `${SITE_URL}/guides/force-feedback-wheels`,
      dateModified: LAST_MODIFIED,
      inLanguage: "en",
      author: { "@id": `${SITE_URL}/#author` },
      publisher: { "@id": `${SITE_URL}/#author` },
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/guides/force-feedback-wheels#faq`,
      mainEntity: FAQS.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ],
};

export default function ForceFeedbackWheelsGuidePage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="Force-feedback wheels & pedals">
        <p className={LEAD}>
          {SITE_NAME} reads steering, pedals, and buttons through the Gamepad API and sends force feedback directly in
          Chrome or Edge via WebHID—or through an automatic DirectInput bridge in the Windows desktop app.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play now
          </Button>
          <Button href={`${DOCS_CONTROLS_URL}#supported-wheels`} target="_blank" rel="noopener" variant="secondary" size="lg">
            Wheel compatibility table
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="setup" title="Quick WebHID setup (Chrome or Edge)">
        <ol className="lc-body m-0 flex max-w-[68ch] list-decimal flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>Disable the desktop centring spring in your wheel base’s software.</li>
          <li>
            Open <strong>Settings &gt; Wheel &amp; FFB &gt; Wheel</strong>, choose <strong>Direct drive</strong> (1080° default)
            or <strong>Belt or gear</strong> (900° default), match <strong>Rotation</strong> to your driver lock, and run{" "}
            <strong>Calibrate all</strong>.
          </li>
          <li>
            Open <strong>Settings &gt; Wheel &amp; FFB &gt; Force feedback</strong>, turn on <strong>Force feedback</strong>, click{" "}
            <strong>Connect wheel</strong>, and select your wheel base in the browser prompt.
          </li>
          <li>
            Hold the rim firmly and click <strong>Test</strong> next to <strong>Test direction</strong>. It should tug
            right then left—if it pulls left first, turn on <strong>Invert</strong>.
          </li>
          <li>
            Tune <strong>Strength</strong> (0%–200%), plus per-car multipliers from the FFB meter if a car clips or
            feels light.
          </li>
        </ol>
      </SiteSection>

      <SiteSection id="bridge" title="Windows desktop app & local bridge">
        <p className={READ}>
          If your wheel base is not exposed through WebHID (for example Logitech G PRO, Thrustmaster T500RS, or bases
          that require DirectInput), use the{" "}
          <Link href="/download" className={TEXT_LINK}>
            Windows desktop app
          </Link>
          . It launches the game in a Chromium browser and runs the local DirectInput bridge automatically. While the
          desktop app is running, librecorsa.org in your browser can also use that bridge automatically.
        </p>
        <p className={READ}>
          Manual fallback: clone the repository, install dependencies, and run{" "}
          <span className="lc-mono">FFB_ALLOW_ORIGIN=https://librecorsa.org npm run ffb</span> on Windows.
        </p>
      </SiteSection>

      <SiteSection id="compatibility" title="Hardware status & safety tips">
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Tested hardware.</span> MOZA R9 V2 + KS rim (maintainer) and
            PXN V99 in Chrome on Windows (player confirmed). Other HID PID, Logitech (G25/G27/G29/G920/G923), and
            Thrustmaster bases are listed by protocol status in the{" "}
            <a href={`${DOCS_CONTROLS_URL}#supported-wheels`} className={TEXT_LINK}>
              supported wheels table
            </a>
            .
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Logitech G920 / G923 (Xbox).</span> Switch the wheel to PC mode
            in Logitech G HUB before opening the browser picker.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Safety tips.</span> Direct-drive wheels can apply strong
            torque during impacts or direction tests. Enable <strong>Collision protection</strong> under{" "}
            <strong>Wheel &amp; FFB &gt; Force feedback</strong>, keep hands clear when testing, and never leave a wheel paired in two browser tabs at once.
          </li>
        </ul>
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

      <SiteSection id="more" title="Related guides">
        <p className={READ}>
          <Link href="/guides/controls" className={TEXT_LINK}>
            Controls guide
          </Link>
          {" · "}
          <Link href="/guides/performance-fps" className={TEXT_LINK}>
            Performance &amp; FPS
          </Link>
          {" · "}
          <Link href="/download" className={TEXT_LINK}>
            Downloads
          </Link>
          {" · "}
          <Link href="/guides" className={TEXT_LINK}>
            All guides
          </Link>
        </p>
      </SiteSection>
    </SitePage>
  );
}
