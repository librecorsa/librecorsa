import type { Metadata } from "next";
import Link from "next/link";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/icons";
import { withBasePath } from "@/lib/base-path";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const DESCRIPTION =
  "Improve FPS and fix black screens in LibreCorsa: enable hardware acceleration, pick the right quality preset (Low to WebGPU Ultra), tune Automatic quality, and cap mobile frame rate.";
const LAST_MODIFIED = new Date().toISOString().slice(0, 10);

export const metadata: Metadata = {
  title: "Performance & FPS Guide",
  description: DESCRIPTION,
  alternates: { canonical: "/guides/performance-fps" },
  openGraph: {
    type: "article",
    url: "/guides/performance-fps",
    siteName: SITE_NAME,
    title: `Performance & FPS Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary",
    title: `Performance & FPS Guide | ${SITE_NAME}`,
    description: DESCRIPTION,
  },
};

const FAQS = [
  {
    q: "Why does LibreCorsa say 3D graphics are off in my browser?",
    a: "Hardware acceleration is disabled, so the browser cannot expose WebGL2. Enable graphics/hardware acceleration in your browser's system settings (in Chrome: Settings > System > Use graphics acceleration when available) and reload.",
  },
  {
    q: "Does lowering Quality or turning on Automatic quality affect physics?",
    a: "No. Graphics presets, render resolution, Automatic quality scaling, and frame-rate caps affect rendering only. Input polling, 500 Hz physics, multiplayer networking, and lap timing always run at full rate.",
  },
  {
    q: "How do I stop my phone from overheating during longer races?",
    a: "Keep Automatic quality enabled and set Frame rate to 30 fps under Settings > Display > Graphics. Mobile devices also automatically load compressed KTX2 textures and cap memory budgets.",
  },
] as const;

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "TechArticle",
      "@id": `${SITE_URL}/guides/performance-fps#article`,
      headline: "Performance & FPS Tuning Guide",
      description: DESCRIPTION,
      url: `${SITE_URL}/guides/performance-fps`,
      dateModified: LAST_MODIFIED,
      inLanguage: "en",
      author: { "@id": `${SITE_URL}/#author` },
      publisher: { "@id": `${SITE_URL}/#author` },
      isPartOf: { "@id": `${SITE_URL}/#website` },
    },
    {
      "@type": "FAQPage",
      "@id": `${SITE_URL}/guides/performance-fps#faq`,
      mainEntity: FAQS.map((item) => ({
        "@type": "Question",
        name: item.q,
        acceptedAnswer: { "@type": "Answer", text: item.a },
      })),
    },
  ],
};

export default function PerformanceFpsGuidePage() {
  return (
    <SitePage>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />

      <SiteIntro title="Performance & FPS tuning">
        <p className={LEAD}>
          Get smooth frame pacing in {SITE_NAME} on laptops, desktops, phones, and standalone VR headsets—without
          affecting the 500 Hz physics simulation.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Button href={withBasePath("/play")} native variant="primary" size="lg" icon={<Icon name="drive" />}>
            Play now
          </Button>
          <Button href={`${DOCS_URL}/playing/performance/`} target="_blank" rel="noopener" variant="secondary" size="lg">
            Full performance guide
          </Button>
        </div>
        <p className="lc-hint m-0 text-lc-caption">
          Updated <time dateTime={LAST_MODIFIED}>{LAST_MODIFIED}</time>
        </p>
      </SiteIntro>

      <SiteSection id="basics" title="Essential checks">
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Hardware acceleration &amp; WebAssembly.</span> Required in
            every browser. On dual-GPU Windows laptops, assign Chrome or Edge to your dedicated GPU under{" "}
            <strong>Windows Settings &gt; System &gt; Display &gt; Graphics</strong>. In Edge, allow{" "}
            <span className="lc-mono">librecorsa.org</span> if Enhanced Security mode disables WebAssembly.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Recommended browsers.</span> Chrome, Edge, or Brave on desktop
            enable parallel shader compilation (faster first loads), WebHID wheel/DualSense support, and WebGPU for the{" "}
            <strong>Ultra</strong> preset.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">First-load hitches.</span> Brief pauses during your first few
            seconds on a new circuit come from GPU shader compilation; once cached by the browser, repeat visits load
            much faster.
          </li>
        </ul>
      </SiteSection>

      <SiteSection id="presets" title="Quality presets & Automatic quality">
        <ul className="lc-body m-0 flex max-w-[68ch] list-disc flex-col gap-2.5 ps-5 leading-[1.6] marker:text-lc-dim">
          <li>
            <span className="font-semibold text-lc-chalk">Low / Sharp Low:</span> Disables shadows, bloom, MSAA, and
            live car reflections for integrated GPUs and older phones. Sharp Low draws Low effects at Medium resolution.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Medium (mobile &amp; VR default):</span> Adds sun shadows,
            live car reflections, atmospheric sky with clouds, and FXAA.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">High (desktop default):</span> Full WebGL2 effects including
            bloom, 4× MSAA, soft sun shadows, ambient occlusion, and 4K textures.
          </li>
          <li>
            <span className="font-semibold text-lc-chalk">Ultra (desktop WebGPU):</span> WebGPU renderer with TRAA/TAAU
            upscaling, 4-cascade shadows, screen-space wet reflections, volumetric fog, and GPU particles/rain.
          </li>
        </ul>
        <p className={READ}>
          Enable <strong>Automatic quality</strong> under <strong>Settings &gt; Display &gt; Graphics</strong> to step
          expensive effects or resolution down smoothly after sustained slowdowns without overwriting your saved preset.
          On phones, the <strong>30 fps</strong> cap significantly lowers heat and battery drain.
        </p>
      </SiteSection>

      <SiteSection id="recovery" title="Context loss recovery & caching">
        <p className={READ}>
          If a tab backgrounds or your GPU driver resets, you may see a black screen with a recovery dialog such as{" "}
          <strong>Switch to Low and reload</strong> or <strong>Try again</strong>. After a visible GPU reset,{" "}
          {SITE_NAME} automatically enters gentle-start mode for two weeks to keep startup reliable.
        </p>
        <p className={READ}>
          Circuits and cars download only when picked and cache locally (browser service worker capped at 1 GB or half
          your site storage quota, pruned after 45 days unused). For offline play and larger persistent local caching,
          install the{" "}
          <Link href="/download" className={TEXT_LINK}>
            desktop app
          </Link>
          . Before clearing browser site data, back up your <strong>Identity key</strong> under{" "}
          <strong>Settings &gt; Profile and data &gt; Data</strong>.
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
          <Link href="/guides/controls" className={TEXT_LINK}>
            Controls guide
          </Link>
          {" · "}
          <Link href="/guides/force-feedback-wheels" className={TEXT_LINK}>
            Force-feedback wheels
          </Link>
          {" · "}
          <Link href="/download" className={TEXT_LINK}>
            System requirements &amp; downloads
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
