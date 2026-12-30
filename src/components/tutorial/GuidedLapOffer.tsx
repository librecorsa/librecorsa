"use client";

import React, { useRef, useState } from "react";
import { useTranslations } from "use-intl/react";
import { useInputMode } from "@/components/menu/input-mode";
import { useFocusNav } from "@/components/menu/useFocusNav";
import { useBackGesture } from "@/lib/back-gesture";
import { Button } from "@/components/ui";
import { LibreCorsaLogo } from "@/components/ui/LibreCorsaLogo";
import { KeyCap, PadGlyph } from "@/components/ui/prompts";

/**
 * After the first-run setup, before the drive asked for: the guided lap or straight out, each one press away (Enter or A,
 * Esc or B, a click or a tap). Never shown to someone others wait for (useGuidedLap.ts `offerAfterSetup`)
 */
export function GuidedLapOffer({
  circuit,
  ownCircuit,
  onTake,
  onSkip,
}: {
  /** The circuit it is taught on, by name, where that isn't the player's own; null: their own */
  circuit: string | null;
  ownCircuit: string;
  onTake: () => void;
  onSkip: () => void;
}) {
  const tx = useTranslations("hud.guidedLap");
  const rootRef = useRef<HTMLDivElement>(null);
  const { mode, family } = useInputMode();
  const pad = mode === "pad";
  // Enter presses what has the cursor: the cap is drawn on that one
  const [onSkipButton, setOnSkipButton] = useState(false);
  useFocusNav(rootRef, { onBack: onSkip, onStart: onTake });
  useBackGesture(true, onSkip);
  return (
    <div
      ref={rootRef}
      className="lc-menu-screen lc-ui-zoom lc-scrim-menu pointer-events-auto fixed inset-0 z-(--z-lc-menu) flex overflow-y-auto pt-[max(1.25rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))]"
    >
      <main className="m-auto flex w-full max-w-[34rem] flex-col gap-7 short:gap-4">
        <LibreCorsaLogo variant="compact" size="sm" className="short:hidden" />
        <div className="flex flex-col gap-3 short:gap-2">
          <h1 className="lc-h1 m-0">{tx("title")}</h1>
          <p className="lc-body m-0 text-lc-row-lg leading-normal">{tx("offerBody")}</p>
          {circuit !== null ? <p className="lc-body m-0 text-lc-row-lg leading-normal">{tx("offerElsewhere", { circuit, own: ownCircuit })}</p> : null}
          <p className="lc-hint m-0 text-lc-ui-sm">{tx("offerLater")}</p>
        </div>
        <div data-nav-zone="" className="flex flex-wrap items-center gap-3">
          <Button
            variant="primary"
            size="lg"
            data-nav-default=""
            onClick={onTake}
            prompt={pad ? <PadGlyph button="menu" family={family} /> : onSkipButton ? undefined : <KeyCap tone="ink">Enter</KeyCap>}
          >
            {tx("title")}
          </Button>
          <Button
            variant="secondary"
            size="lg"
            onClick={onSkip}
            onFocus={() => setOnSkipButton(true)}
            onBlur={() => setOnSkipButton(false)}
            prompt={pad ? <PadGlyph button="b" family={family} /> : <KeyCap>Esc</KeyCap>}
          >
            {tx("skip")}
          </Button>
        </div>
      </main>
    </div>
  );
}
