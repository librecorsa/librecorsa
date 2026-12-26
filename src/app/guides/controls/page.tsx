import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_CONTROLS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "LibreCorsa controls guide: WASD and Arrows keyboard bindings, mouse steering, Xbox and PlayStation controllers, DualSense adaptive triggers, mobile touch/tilt, and assists.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Controls Guide",
  description: DESCRIPTION,
  alternates: { canonical: "/guides/controls" },
  openGraph: {
    type: "article",
    url: "/guides/controls",
    siteName: SITE_NAME,
    title: `Controls Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary",
    title: `Controls Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const FAQS = [
  {
    q: "What are the default keyboard controls in LibreCorsa?",
    a: "In the default WASD layout, W/S accelerate and brake, A/D steer, E/Q shift up and down, N selects neutral, Space/Shift hold boost, X toggles active aero, Z toggles 2026 Overtake Mode, C cycles cameras, and Esc pauses. You can also switch to the Arrows layout under Settings > Controls > Keyboard.",
  },
  {
    q: "Does DualSense get adaptive triggers and haptics in the browser?",
    a: "Yes, in Chrome and Edge via WebHID. Connect a DualSense under Settings > Controls > Controller to enable adaptive brake resistance on L2, ABS/wheelspin vibration, HD haptics over USB, lightbar rev lights, and gyro steering.",
  },
  {
    q: "Can I steer with my mouse or phone tilt?",
    a: "Yes. Press V (or enable Mouse steering in Settings) to steer horizontally with your cursor, with optional mouse-height or mouse-button pedals. On phones and tablets, choose Tilt with auto pedals, Tilt and pedals, Sliders, or Buttons.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "@id": `${SITE_URL}/guides/controls#article`,
      headline: "Controls Guide: Keyboard, Controller & Touch",
      description: DESCRIPTION,
      url: `${SITE_URL}/guides/controls`,
      dateModified: LAST_MODIFIED,
      inLanguage: "en",
      author: { "@id": `${SITE_URL}/#author` },
      publisher: { "@id": `${SITE_URL}/#author` },
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/guides/controls#faq`,
      mainEntity: FAQS.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ],
};

const TH = "lc-lbl py-2 pe-4 text-start font-semibold";
const TD = "py-2.5 pe-4 align-top";

export default function ControlsGuidePage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="Controls: keyboard, controller & touch">
        <p className={LEAD}>
          {SITE_NAME} saves your control settings locally and supports keyboards, mouse steering, Xbox and PlayStation
          gamepads, DualSense WebHID features, mobile touch or tilt controls, and racing wheels.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play now
          </Button>
          <Button href={DOCS_CONTROLS_URL} target="_blank" rel="noopener" variant="secondary" size="lg">
            Full controls reference
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="keyboard" title="Keyboard & mouse steering">
        <p className={READ}>
          Default bindings follow physical key positions, so AZERTY keyboards automatically map <span className="lc-mono">Z</span> where QWERTY uses <span className="lc-mono">W</span>. Switch between <strong>WASD</strong> and <strong>Arrows</strong> layouts under <strong>Settings &gt; Controls &gt; Keyboard</strong>; the MFD stays under your non-steering hand.
        </p>
        <div className="relative max-w-full overflow-x-auto">
          <table className="lc-body w-full max-w-[68ch] border-collapse text-lc-ui">
            <caption className="sr-only">Default WASD keyboard controls</caption>
            <thead>
              <tr className="border-b border-lc-line">
                <th scope="col" className={TH}>Action</th>
                <th scope="col" className={TH}>Default keys</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Throttle / Brake</th>
                <td className={`${TD} lc-mono`}>W / S</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Steer left / Steer right</th>
                <td className={`${TD} lc-mono`}>A / D</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Gear up / Gear down / Neutral</th>
                <td className={`${TD} lc-mono`}>E / Q / N</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Boost (hold / latch)</th>
                <td className={`${TD} lc-mono`}>Space or Shift / B</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Active aero X / Z · Overtake Mode</th>
                <td className={`${TD} lc-mono`}>X · Z</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Half throttle / Half brake</th>
                <td className={`${TD} lc-mono`}>F / G</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Mouse steering · Racing line · Autopilot</th>
                <td className={`${TD} lc-mono`}>V · R · P</td>
              </tr>
              <tr className="border-b border-lc-line">
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Camera · Instant replay · Pause</th>
                <td className={`${TD} lc-mono`}>C · T · Esc</td>
              </tr>
              <tr>
                <th scope="row" className={`${TD} text-start font-medium text-lc-chalk`}>Open/close MFD · Next tab · Navigate</th>
                <td className={`${TD} lc-mono`}>O · Enter or I · Arrow keys</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p className={READ}>
          Press <span className="lc-mono">V</span> to toggle mouse steering alongside optional mouse pedals (height or left/right click) and click-to-shift. Steering keys automatically cap front lock to available grip, and pedal rise and smoothing can be tuned under <strong>Settings &gt; Controls &gt; Keyboard</strong>.
        </p>
      </SiteSection>

      <SiteSection id="controller" title="Xbox, PlayStation & DualSense controllers">
        <p className={READ}>
          Controllers work out of the box via the browser Gamepad API. Default <strong>GT style</strong> uses the left stick to steer, triggers for throttle/brake, right stick to look around in cockpit views, and face buttons for gears. Choose from five presets: <strong>GT style</strong>, <strong>GT classic</strong>, <strong>Formula style</strong>, <strong>Forza style</strong>, and <strong>Bumper shift</strong>.
        </p>
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">DualSense &amp; DualShock 4 (WebHID).</span> In Chrome or Edge, click <strong>Connect DualSense</strong> under <strong>Settings &gt; Controls &gt; Controller</strong> for adaptive trigger resistance, ABS/wheelspin pulses, USB HD haptics, rev-lightbar LEDs, and gyro steering.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Controller steering assist.</span> Enabled by default when a controller is active; caps steering angle to front-tyre grip and helps catch slides without killing responsiveness.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="touch" title="Touch & tilt on phones and tablets">
        <p className={READ}>
          On mobile, pick <strong>Tilt, auto pedals</strong>, <strong>Tilt and pedals</strong>, <strong>Sliders</strong>, or <strong>Buttons</strong>. Use <strong>Edit layout</strong> to drag or resize steering, pedals, buttons, and HUD panels separately for portrait and landscape, or tap <strong>Swap sides</strong> for left-handed play. On iOS and iPadOS, tilt steering requires HTTPS and motion permission.
        </p>
      </SiteSection>

      <SiteSection id="assists" title="Clutch, gearbox & driving assists">
        <p className={READ}>
          Choose <strong>Beginner</strong>, <strong>Intermediate</strong>, or <strong>Sim</strong> presets—or set traction control, ABS, racing line, automatic gearbox, standing-start launch mode (Assisted or Manual), and auto-clutch individually. Gears follow <span className="lc-mono">R, N, 1, 2…</span> like a sequential box, and neutral/reverse engage below roughly 7 km/h (or anytime via <span className="lc-mono">N</span> / both shift buttons together).
        </p>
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
          <Link href="/guides/force-feedback-wheels" className={TEXT_LINK}>
            Force-feedback wheels
          </Link>
          {" · "}
          <Link href="/guides/performance-fps" className={TEXT_LINK}>
            Performance &amp; FPS
          </Link>
          {" · "}
          <Link href="/guides/2026-f1-rules" className={TEXT_LINK}>
            2026 F1 rules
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
