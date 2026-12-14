import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { UiSound } from "@/components/ui/sound/UiSound";
import { AdditionsSection } from "./sections/AdditionsSection";
import { CoreSection } from "./sections/CoreSection";
import { LayersSection } from "./sections/LayersSection";
import { LogoSection } from "./sections/LogoSection";
import { NotificationsSection } from "./sections/NotificationsSection";
import { PolishSection } from "./sections/PolishSection";
import { ShapesSection } from "./sections/ShapesSection";
import { SoundSection } from "./sections/SoundSection";
import { SymbolsSection } from "./sections/SymbolsSection";
import { TokensSection } from "./sections/TokensSection";

export const metadata: Metadata = {
  title: "UI kit",
  robots: { index: false, follow: false },
};

const SECTIONS = [
  { id: "shapes", label: "The cursor" },
  { id: "polish", label: "Motion and feedback" },
  { id: "sound", label: "Sound" },
  { id: "controls", label: "Controls" },
  { id: "layers", label: "Motion and layers" },
  { id: "notifications", label: "Notifications" },
  { id: "symbols", label: "Symbols and badges" },
  { id: "logo", label: "Logo" },
  { id: "tokens", label: "Tokens" },
  { id: "additions", label: "Additions" },
] as const;

/** The UI standard as it is built: every part, size and state on one page. Development only. */
export default function KitPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    // body is overflow: hidden for the game, so the page scrolls in its own container
    <div className="h-dvh overflow-y-auto bg-lc-void text-lc-chalk">
      {/* The interface sound for the whole page (silent until it is turned on in the Sound section) */}
      <UiSound enabled />
      <header className="sticky top-0 z-(--z-lc-menu) border-b border-white/7 bg-lc-void/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center gap-x-8 gap-y-3 px-[max(1.5rem,env(safe-area-inset-left))] py-3.5">
          <LibreCorsaLogo variant="compact" />
          <nav aria-label="Kit sections" className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                className="lc-row-label text-lc-slate transition-colors duration-lc-base ease-lc hover:text-lc-chalk"
              >
                {s.label}
              </a>
            ))}
          </nav>
        </div>
      </header>
      <main className="mx-auto flex max-w-[1320px] flex-col gap-20 px-[max(1.5rem,env(safe-area-inset-left))] pt-10 pb-24">
        <section id="shapes" className="scroll-mt-28">
          <ShapesSection />
        </section>
        <section id="polish" className="scroll-mt-28">
          <PolishSection />
        </section>
        <section id="sound" className="scroll-mt-28">
          <SoundSection />
        </section>
        <section id="controls" className="scroll-mt-20">
          <CoreSection />
        </section>
        <section id="layers" className="scroll-mt-20">
          <LayersSection />
        </section>
        <section id="notifications" className="scroll-mt-20">
          <NotificationsSection />
        </section>
        <section id="symbols" className="scroll-mt-20">
          <SymbolsSection />
        </section>
        <section id="logo" className="scroll-mt-20">
          <LogoSection />
        </section>
        <section id="tokens" className="scroll-mt-20">
          <TokensSection />
        </section>
        <section id="additions" className="scroll-mt-20">
          <AdditionsSection />
        </section>
      </main>
    </div>
  );
}
