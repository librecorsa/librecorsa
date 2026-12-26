import type { Metadata } from "next";
import { DeviceCheck } from "@/components/home/DeviceCheck";
import { HomeDownloads } from "@/components/home/HomeDownloads";
import { LEAD, READ, SiteIntro, SitePage, SiteSection, TEXT_LINK } from "@/components/home/SitePage";
import { artifactHref, DESKTOP_RELEASE, PLATFORM_DOWNLOADS } from "@/lib/downloads";
import { SHARE_IMAGE } from "@/lib/seo/share-image";
import { DOCS_URL, SITE_NAME, SITE_URL } from "@/lib/site";

const TITLE = "Download for Windows, Mac, Linux & Android";
const DESCRIPTION =
  "Free apps for Windows, macOS, Linux and Android. The desktop app adds offline play and mods, and on Windows force feedback for wheels the browser can't drive.";

// The desktop app, from the release the buttons below download (src/lib/downloads.ts)
const DESKTOP_PLATFORMS = PLATFORM_DOWNLOADS.filter((p) => p.release === DESKTOP_RELEASE);
const DESKTOP_APP = {
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "@id": `${SITE_URL}/download#desktop-app`,
  name: `${SITE_NAME} desktop app`,
  url: `${SITE_URL}/download`,
  applicationCategory: "GameApplication",
  operatingSystem: DESKTOP_PLATFORMS.map((p) => p.name).join(", "),
  softwareVersion: DESKTOP_RELEASE.version,
  downloadUrl: DESKTOP_PLATFORMS.flatMap((p) => p.artifacts.map((a) => artifactHref(a, p.release))),
  offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
};

const DESKTOP_SPECS = [
  {
    label: "OS",
    minimum: "Windows 10/11 (64-bit), macOS 13+, Linux (64-bit)",
    recommended: "Windows 10/11 (64-bit), macOS 14+, Linux (64-bit)",
    ultra: "Windows 10/11 (64-bit) or macOS 14+ (Linux needs --webgpu)",
  },
  {
    label: "Browser",
    minimum: "WebGL2 (hardware acceleration on) + WebAssembly",
    recommended: "Chrome, Edge, or Brave (WebHID + parallel shader compile)",
    ultra: "Chrome or Edge with core-profile WebGPU",
  },
  {
    label: "CPU",
    minimum: "4 logical cores (Core i5 8th gen / Ryzen 3 3000)",
    recommended: "6+ cores / 8+ threads (Core i5-12400 / Ryzen 5 5600 / Apple M1+)",
    ultra: "6 to 8+ modern cores (Core i5-13600K / Ryzen 5 7600 / Apple M2 Pro+)",
  },
  {
    label: "GPU",
    minimum: "WebGL2 iGPU (Intel UHD 620 / Iris, AMD Vega, Adreno X1/8cx)",
    recommended: "GTX 1650 / RTX 2060+, RX 5500 XT / 6600+, Arc A380+, Apple M1 Pro / M2+",
    ultra: "RTX 3060 / 4060+, RX 6700 XT / 7600+, Apple M2 Pro / M3 Pro / M4",
  },
  {
    label: "Memory",
    minimum: "8 GB RAM · 2 GB VRAM",
    recommended: "16 GB RAM · 4 to 6 GB VRAM",
    ultra: "16 GB+ RAM · 8 GB+ VRAM",
  },
  {
    label: "Storage",
    minimum: "500 MB free (browser cache up to 1 GB)",
    recommended: "2 to 4 GB free (+800 MB for optional mod converter)",
    ultra: "4 GB+ free",
  },
] as const;

const MOBILE_SPECS = [
  {
    label: "OS",
    minimum: "iOS / iPadOS 17+ or Android 7+ with Chrome",
    recommended: "iOS / iPadOS 17+ or Android 12+ with Chrome",
  },
  {
    label: "Chip / GPU",
    minimum: "Apple A13 (iPhone 11) or Snapdragon 7xx / 855 (WebGL2 + ETC2/ASTC)",
    recommended: "Apple A15+ / M-series iPad or Snapdragon 8 Gen 1 / 8 Gen 2+",
  },
  {
    label: "RAM & Storage",
    minimum: "4 GB RAM · 500 MB to 1 GB free",
    recommended: "6 to 8 GB+ RAM · 1 to 2 GB free",
  },
] as const;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: "/download" },
  openGraph: {
    type: "website",
    url: "/download",
    siteName: SITE_NAME,
    title: `${TITLE} | ${SITE_NAME}`,
    description: DESCRIPTION,
    locale: "en_US",
    images: [SHARE_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: `${TITLE} | ${SITE_NAME}`,
    description: DESCRIPTION,
    images: [SHARE_IMAGE],
  },
};

export default function DownloadPage() {
  return (
    <SitePage>
      {DESKTOP_RELEASE.published ? (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(DESKTOP_APP).replace(/</g, "\\u003c") }} />
      ) : null}
      <SiteIntro title="Download LibreCorsa">
        <p className={LEAD}>
          Get the desktop app for offline play, mods and, on Windows, force feedback for wheels the browser can&rsquo;t
          drive. There&rsquo;s a full-screen Android app too, or play straight in your browser.
        </p>
      </SiteIntro>

      <HomeDownloads variant="page" />

      <SiteSection id="requirements" title="System requirements">
        <p className={READ}>
          Every browser needs WebGL2 with hardware acceleration and WebAssembly. Chrome or Edge is recommended on
          desktop for WebHID wheel force feedback, DualSense features, faster shader loads, and WebGPU Ultra. See the{" "}
          <a href={`${DOCS_URL}/playing/performance/#system-requirements`} className={TEXT_LINK}>
            full requirements guide
          </a>{" "}
          for VR headsets, console browsers, triple screens, and network details.
        </p>

        <DeviceCheck />

        <div className="flex flex-col gap-3">
          <h3 className="lc-h3 m-0 text-lc-chalk">Desktop (browser and desktop app)</h3>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-start">
              <thead>
                <tr className="border-b border-lc-line">
                  <th scope="col" className="lc-lbl py-2.5 pe-4 text-start">Spec</th>
                  <th scope="col" className="lc-lbl py-2.5 pe-4 text-start">Minimum (Low)</th>
                  <th scope="col" className="lc-lbl py-2.5 pe-4 text-start">Recommended (High)</th>
                  <th scope="col" className="lc-lbl py-2.5 text-start">Ultra / Triple / PCVR</th>
                </tr>
              </thead>
              <tbody>
                {DESKTOP_SPECS.map((row) => (
                  <tr key={row.label} className="border-b border-lc-line align-top">
                    <th scope="row" className="lc-lbl py-3 pe-4 text-start font-normal whitespace-nowrap">
                      {row.label}
                    </th>
                    <td className="lc-body py-3 pe-4 text-lc-fog">{row.minimum}</td>
                    <td className="lc-body py-3 pe-4 text-lc-chalk">{row.recommended}</td>
                    <td className="lc-body py-3 text-lc-fog">{row.ultra}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="flex flex-col gap-3 pt-2">
          <h3 className="lc-h3 m-0 text-lc-chalk">Mobile and tablet</h3>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-start">
              <thead>
                <tr className="border-b border-lc-line">
                  <th scope="col" className="lc-lbl py-2.5 pe-4 text-start">Spec</th>
                  <th scope="col" className="lc-lbl py-2.5 pe-4 text-start">Minimum (Low / Medium)</th>
                  <th scope="col" className="lc-lbl py-2.5 text-start">Recommended (Medium, 60 fps)</th>
                </tr>
              </thead>
              <tbody>
                {MOBILE_SPECS.map((row) => (
                  <tr key={row.label} className="border-b border-lc-line align-top">
                    <th scope="row" className="lc-lbl py-3 pe-4 text-start font-normal whitespace-nowrap">
                      {row.label}
                    </th>
                    <td className="lc-body py-3 pe-4 text-lc-fog">{row.minimum}</td>
                    <td className="lc-body py-3 text-lc-chalk">{row.recommended}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="lc-hint m-0 max-w-[68ch]">
            Phones, tablets, and standalone VR headsets automatically use mobile-class defaults (Medium graphics,
            Automatic quality, Sharpen, KTX2 circuit textures, and a 96 MB per-car texture budget). Enable the 30 fps
            cap in Settings on older phones for longer sessions.
          </p>
        </div>
      </SiteSection>
    </SitePage>
  );
}
